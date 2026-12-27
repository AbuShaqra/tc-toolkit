/**
 * @file core/localStubs.js
 * @description Local stub packs for installed `.library` libraries that the public stub releases do not carry.
 *
 * A `.library` archive is the vendor's source library file: it holds the library's declarations as ST text
 * (read by `core/libraryFormat.js`, the public `.library` extractor). When a project references such a
 * library and it has no entry in the public stub index, this module creates a stub `.stlib` from its
 * declarations and places it in the local stubs library (`~/.tc-toolkit/library-stubs/local`), so the
 * Libraries view, completion, diagnostics and unit-test runs can load its definitions like any stub pack.
 *
 * The declarations are emitted with empty bodies; the archive's documentation comments are written only to
 * the local `.docs.json` beside the pack, never into the emitted ST source. The bundled compiler (a separate
 * process) compiles the emitted ST to the `.stlib`. A `.local.json` sidecar beside the pack records the source
 * archive's identity so it is regenerated when the installed library changes, and both the sidecar and the
 * `.docs.json` carry the local-stub notice (provenance and local-use disclaimer).
 *
 * vscode-free: `stubPacks.js`, the extension and the tests all drive it under plain Node.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const libraryFormat = require('./libraryFormat');
const { discoverInstalledLibraries } = require('./libraryReferences');
const { parseProjectInfo } = require('./libraryProjectInfo');
const { integerInType, plainLiteral, literalFits } = require('./stLiterals');

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENUM_BASES = new Set(['SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT', 'ULINT', 'BYTE', 'WORD', 'DWORD', 'LWORD']);
/** The notice written into every generated local stub pack: provenance and a local-use disclaimer, not a license. */
const LOCAL_STUB_NOTICE = 'Generated locally by TC Toolkit from the library file installed on this machine. '
    + 'Declarations only (names, types, parameters, default values); every function block, function and method has an empty body. '
    + 'No license is granted to the underlying library declarations; the TC Toolkit license covers TC Toolkit itself, not this generated file. '
    + 'Not affiliated with or endorsed by Beckhoff Automation. TwinCAT is a trademark of Beckhoff Automation GmbH & Co. KG. '
    + 'For local compilation and unit tests on a PC only; never use it on a real controller or machine, and do not redistribute it without checking the vendor library\'s terms.';

/** Written into the sidecar; raised when the generated declarations or the C++ the compiler makes of them change, so that older packs are made again. */
const STUB_REVISION = 10;

/** The default cache root (same as stubPacks.defaultCacheDir, kept independent to avoid a require cycle). */
function defaultCacheDir() {
    return path.join(os.homedir(), '.tc-toolkit', 'library-stubs');
}

/** The local stubs library root: packs generated from installed `.library` archives. */
function localStubsDir(cacheDir = defaultCacheDir()) {
    return path.join(cacheDir, 'local');
}

/** One local pack's folder `<localStubsDir>/<name>`. */
function localStubDir(name, cacheDir) {
    return path.join(localStubsDir(cacheDir), String(name));
}

/** One local pack file `<localStubsDir>/<name>/<name>.stlib`. */
function localStubFile(name, cacheDir) {
    return path.join(localStubDir(name, cacheDir), `${String(name)}.stlib`);
}

/** The sidecar recording the source `.library` archive of a local pack. */
function localMetaFile(packName, cacheDir) {
    return path.join(localStubDir(packName, cacheDir), `${String(packName)}.local.json`);
}

/** The docs file written beside a local pack. */
function localDocsFile(packName, cacheDir) {
    return path.join(localStubDir(packName, cacheDir), `${String(packName)}.docs.json`);
}

/**
 * Whether a local pack's docs file is present, readable and carries the auto-description and notice.
 * @param {string} packName
 * @param {string} cacheDir
 * @returns {boolean}
 */
function localDocsReady(packName, cacheDir) {
    try {
        const docs = JSON.parse(fs.readFileSync(localDocsFile(packName, cacheDir), 'utf8'));
        return Boolean(docs && docs.formatVersion === 1 && docs.library === packName
            && typeof docs.description === 'string' && docs.description.trim() !== ''
            && docs.notice === LOCAL_STUB_NOTICE && Array.isArray(docs.symbols));
    } catch {
        return false;
    }
}

/**
 * The initial value a stub can carry without pulling in the library's own functions, or '': a plain literal or a
 * string, when the compiler takes it for a variable of `type` (not given: any), or for a STRUCT member of it.
 */
function safeDefault(value, type = '', structMember = false) {
    const text = String(value == null ? '' : value).trim();
    const literal = /^'[^']*'$/.test(text) ? text : plainLiteral(text);
    return literal && literalFits(type, literal, structMember) ? literal : '';
}

/** `VAR_*` block lines of a declaration's input/output/in_out rows. */
function sectionLines(keyword, rows) {
    const usable = (rows || []).filter((r) => r && IDENT.test(r.name) && String(r.type || '').trim());
    if (usable.length === 0) return [];
    return [
        keyword,
        ...usable.map((r) => {
            const def = safeDefault(r.default, r.type);
            return `    ${r.name} : ${r.type}${def ? ` := ${def}` : ''};`;
        }),
        'END_VAR'
    ];
}

/** A declaration's parameter blocks, in the order the library declares the parameters: positional arguments go by it. */
function parameterLines(d) {
    const of = (keyword, rows) => (rows || []).map((r) => ({ r, keyword: keyword === 'VAR_IN_OUT' && r.constant ? 'VAR_IN_OUT CONSTANT' : keyword }));
    const all = [...of('VAR_INPUT', d.inputs), ...of('VAR_OUTPUT', d.outputs), ...of('VAR_IN_OUT', d.in_out)];
    if (all.every(({ r }) => r.at !== undefined)) all.sort((a, b) => a.r.at - b.r.at);
    const lines = [];
    for (let i = 0, end; i < all.length; i = end) {
        for (end = i; end < all.length && all[end].keyword === all[i].keyword;) end++;
        lines.push(...sectionLines(all[i].keyword, all.slice(i, end).map(({ r }) => r)));
    }
    return lines;
}

/** The text split at the commas outside parentheses, brackets and strings. */
function splitArguments(text) {
    const parts = [];
    let depth = 0;
    let quoted = false;
    let from = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === "'") quoted = !quoted;
        else if (quoted) continue;
        else if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (c === ',' && depth === 0) { parts.push(text.slice(from, i)); from = i + 1; }
    }
    parts.push(text.slice(from));
    return parts.map((p) => p.trim()).filter(Boolean);
}

/** The type of `FB_init` input `input` of a block of the archive, looked for from the block to its bases. */
function initInputType(block, input, records) {
    const seen = new Set();
    for (let name = String(block).toUpperCase(); name && !seen.has(name);) {
        seen.add(name);
        const entry = records.entries.get(name);
        const d = entry && entry.record;
        if (!d) return '';
        const init = (d.methods || []).find((m) => /^FB_init$/i.test(m.name));
        const row = init && (init.inputs || []).find((r) => r.name.toUpperCase() === input.toUpperCase());
        if (row) return String(row.type || '').trim();
        name = String(d.extends || '').split('.').pop().toUpperCase();
    }
    return '';
}

/**
 * A block's own variables as a stub can declare them. An init argument that names something else of the
 * library (`Alarm(Entry := EVENTS.Lost)`) becomes a variable of the input's type, as nothing runs it; a
 * variable with an argument of unknown type is left out.
 */
function stubLocals(rows, records) {
    const out = [];
    for (const row of rows || []) {
        const call = /^((?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*))\s*\((.*)\)$/s.exec(String(row.type || '').trim());
        if (!call || /^W?STRING$/i.test(call[2]) || call[3].includes('..')) { out.push(row); continue; }
        const standIns = [];
        let known = true;
        const args = splitArguments(call[3]).map((arg) => {
            const named = /^([A-Za-z_]\w*)\s*:=\s*(.*)$/s.exec(arg);
            const value = (named ? named[2] : arg).trim();
            if (/^(?:THIS\^?|NULL|0)$/i.test(value) || safeDefault(value)) return arg;
            const type = named ? initInputType(call[2], named[1], records).replace(/^REFERENCE\s+TO\s+/i, '') : '';
            if (!type) { known = false; return arg; }
            const name = `${row.name}_${named[1]}_stub`;
            standIns.push({ name, type, default: '' });
            return `${named[1]} := ${name}`;
        });
        if (known) out.push(...standIns, standIns.length ? { ...row, type: `${call[1]}(${args.join(', ')})` } : row);
    }
    return out;
}

/** A block's own constants with a plain value that a type of its variables or members names (an array bound). */
function neededConstants(d) {
    const rows = [d, ...(d.methods || [])].flatMap((o) => [...(o.inputs || []), ...(o.outputs || []), ...(o.in_out || []), { type: o.returns }]);
    const types = [...rows, ...(d.locals || []), ...(d.properties || [])].map((r) => String(r.type || '')).join(' ').toUpperCase();
    const named = new Set(types.match(/[A-Z_]\w*/g) || []);
    return (d.constants || []).filter((r) => named.has(String(r.name).toUpperCase()) && safeDefault(r.default, r.type));
}

/** The modifiers before a block's, method's or property's name. */
const modifiers = (m) => [m.visibility, m.abstract && 'ABSTRACT', m.final && 'FINAL'].filter(Boolean).map((w) => `${w} `).join('');

/** A method's declaration lines (empty body). */
function methodLines(m) {
    return [
        `METHOD ${modifiers(m)}${m.name}${m.returns ? ` : ${m.returns}` : ''}`,
        ...parameterLines(m),
        'END_METHOD'
    ];
}

/** A property's declaration lines (empty accessors). */
function propertyLines(p) {
    const lines = [`PROPERTY ${modifiers(p)}${p.name} : ${p.type}`];
    if (p.get !== false) lines.push(`GET${p.getVisibility ? ` ${p.getVisibility}` : ''}`, 'END_GET');
    if (p.set) lines.push(`SET${p.setVisibility ? ` ${p.setVisibility}` : ''}`, 'END_SET');
    lines.push('END_PROPERTY');
    return lines;
}

/** The ST declaration lines of one entry of the archive's records. */
function recordLines(entry, records) {
    const d = entry.record;
    const name = entry.name;
    if (!IDENT.test(name)) return [];
    if (entry.category === 'type') {
        if (d.kind === 'enum') {
            const base = String(d.base || '').toUpperCase();
            const values = (d.values || []).filter((v) => IDENT.test(v.name))
                .map((v) => (String(v.value || '') !== '' ? `${v.name} := ${integerInType(v.value, base)}` : v.name));
            return ['TYPE ' + name + ' :', '(', ...values.map((v, i) => `    ${v}${i < values.length - 1 ? ',' : ''}`),
                `)${ENUM_BASES.has(base) ? ` ${base}` : ''};`, 'END_TYPE'];
        }
        if (d.kind === 'alias') {
            return String(d.base || '').trim() ? [`TYPE ${name} : ${d.base};`, 'END_TYPE'] : [];
        }
        const word = d.kind === 'union' ? 'UNION' : 'STRUCT';
        const fields = (d.fields || []).filter((f) => IDENT.test(f.name) && String(f.type || '').trim());
        return [
            `TYPE ${name}${d.extends ? ` EXTENDS ${d.extends}` : ''} :`,
            word,
            ...fields.map((f) => {
                const def = safeDefault(f.default, f.type, word === 'STRUCT');
                return `    ${f.name} : ${f.type}${def ? ` := ${def}` : ''};`;
            }),
            `END_${word}`,
            'END_TYPE'
        ];
    }
    const methods = (d.methods || []).filter((m) => IDENT.test(m.name));
    const properties = (d.properties || []).filter((p) => IDENT.test(p.name) && String(p.type || '').trim());
    if (d.kind === 'INTERFACE') {
        return [
            `INTERFACE ${name}${d.extends ? ` EXTENDS ${d.extends}` : ''}`,
            ...methods.flatMap(methodLines),
            ...properties.flatMap(propertyLines),
            'END_INTERFACE'
        ];
    }
    if (d.kind === 'FUNCTION') {
        return [
            `FUNCTION ${name} : ${d.returns || 'BOOL'}`,
            ...parameterLines(d),
            'END_FUNCTION'
        ];
    }
    if (d.kind === 'PROGRAM') {
        return [
            `PROGRAM ${name}`,
            ...parameterLines(d),
            'END_PROGRAM'
        ];
    }
    const ext = d.extends ? ` EXTENDS ${d.extends}` : '';
    const impl = (d.implements || []).length ? ` IMPLEMENTS ${d.implements.join(', ')}` : '';
    return [
        `FUNCTION_BLOCK ${modifiers({ abstract: d.abstract, final: d.final })}${name}${ext}${impl}`,
        ...sectionLines('VAR CONSTANT', neededConstants(d)),
        ...parameterLines(d),
        ...sectionLines('VAR', stubLocals(d.locals, records)),
        ...methods.flatMap(methodLines),
        ...properties.flatMap(propertyLines),
        'END_FUNCTION_BLOCK'
    ];
}

/**
 * The compile-only ST source of a local stub pack from the archive's records.
 * @param {string} library The library title.
 * @param {{entries: Map<string, any>, globals: any[]}} records As `libraryFormat.recordsLibrary` returns.
 * @returns {string}
 */
function stubSource(library, records) {
    const lines = [
        `(* ${library}: local load-only stub declarations for unit tests.`,
        ' * Generated from the installed .library archive; every block is empty and every function returns its',
        ' * type\'s default value. Not made by or affiliated with the library\'s vendor. For tests on a PC only. *)',
        ''
    ];
    const entries = [...records.entries.values()]
        .filter((e) => !e.hidden && !e.internal)
        .sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) lines.push(...recordLines(e, records), '');
    const groups = new Map();
    for (const g of emittedGlobals(records, entries)) {
        const key = `${g.list}\u0000${g.constant ? '1' : '0'}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(g);
    }
    for (const [key, rows] of groups) {
        const [list, constant] = key.split('\u0000');
        lines.push(`(* Global list: ${list} *)`, `VAR_GLOBAL${constant === '1' ? ' CONSTANT' : ''}`);
        for (const g of rows) {
            const def = safeDefault(g.value, g.type);
            lines.push(`    ${g.name} : ${g.type}${def ? ` := ${def}` : ''};`);
        }
        lines.push('END_VAR', '');
    }
    return lines.join('\n');
}

/**
 * The global rows `stubSource` actually emits: valid identifiers with a type, not colliding with an
 * emitted symbol or enum value, and de-duplicated by name.
 * @param {{entries: Map<string, any>, globals: any[]}} records
 * @param {Array<any>} [visibleEntries]
 * @returns {any[]}
 */
function emittedGlobals(records, visibleEntries) {
    const entries = visibleEntries || [...records.entries.values()].filter((e) => !e.hidden && !e.internal);
    const usedNames = new Set();
    for (const e of entries) {
        usedNames.add(String(e.name).toUpperCase());
        if (e.category === 'type' && e.record && e.record.kind === 'enum') {
            for (const v of e.record.values || []) usedNames.add(String(v.name).toUpperCase());
        }
    }
    const seen = new Set();
    const out = [];
    for (const g of records.globals || []) {
        if (!g || !IDENT.test(g.name) || !String(g.type || '').trim()) continue;
        const key = String(g.name).toUpperCase();
        if (seen.has(key) || usedNames.has(key)) continue;
        seen.add(key);
        out.push(g);
    }
    return out;
}

/**
 * One-line description of a locally generated stub, in our own words or the installed metadata's.
 * When the compiled symbols are supplied, the counts describe what the `.stlib` actually declares
 * (so a pruned pack is not over-counted, and a repaired docs file matches a fresh build).
 * @param {string} library
 * @param {string} source
 * @param {{entries: Map<string, any>, globals: any[]}} records
 * @param {Array<{folder: string, kind: string, owner?: string}>} [symbols]
 * @returns {string}
 */
function localDescription(library, source, records, symbols) {
    let info = null;
    if (source) {
        try { info = parseProjectInfo(fs.readFileSync(path.join(path.dirname(String(source)), 'projectinfo'))); } catch { /* no metadata */ }
    }
    const vendor = info && typeof info.description === 'string' ? info.description.replace(/\s+/g, ' ').trim() : '';
    if (vendor) return vendor.length > 300 ? `${vendor.slice(0, 297).trimEnd()}...` : vendor;
    let types = 0;
    let blocks = 0;
    let interfaces = 0;
    let globals = 0;
    if (Array.isArray(symbols)) {
        for (const symbol of symbols) {
            if (!symbol || symbol.owner) continue;
            if (symbol.folder === 'DUT') types++;
            else if (symbol.folder === 'ITF') interfaces++;
            else if (symbol.folder === 'POU') blocks++;
            else if (symbol.folder === 'GVL') globals++;
        }
    } else {
        const visible = [...records.entries.values()].filter((e) => !e.hidden && !e.internal);
        for (const entry of visible) {
            if (entry.category === 'type') types++;
            else if (entry.record && String(entry.record.kind || '').toUpperCase() === 'INTERFACE') interfaces++;
            else blocks++;
        }
        globals = emittedGlobals(records, visible).length;
    }
    const parts = [];
    if (blocks > 0) parts.push(`${blocks} block${blocks === 1 ? '' : 's'}/function${blocks === 1 ? '' : 's'}`);
    if (interfaces > 0) parts.push(`${interfaces} interface${interfaces === 1 ? '' : 's'}`);
    if (types > 0) parts.push(`${types} type${types === 1 ? '' : 's'}`);
    if (globals > 0) parts.push(`${globals} global${globals === 1 ? '' : 's'}`);
    const contents = parts.length > 0 ? parts.join(', ') : 'no public declarations';
    return `Locally generated stub declarations for ${library} from its installed .library archive (${contents}).`;
}

/**
 * The `<Lib>.docs.json` of a local stub pack: the library's one-line description and the symbols the
 * compiled `.stlib` declares, each with the documentation comment the `.library` archive carries for it
 * (what the MCP library tools and the Libraries view's docs layer read).
 * @param {string} library The pack name.
 * @param {any} stlib The parsed `.stlib`.
 * @param {string} source The installed `.library` archive.
 * @param {{entries: Map<string, any>, globals: any[]}} records As `libraryFormat.recordsLibrary` returns with docs.
 * @param {string} [description] A description to use instead of deriving one.
 * @returns {{formatVersion: number, library: string, description: string, notice: string, symbols: Array<Object>}}
 */
function docsForLocalStub(library, stlib, source, records, description) {
    const { stlibSymbols } = require('./stubLibrary');
    const upper = (v) => String(v || '').toUpperCase();
    const summaryOf = (symbol) => {
        const names = [symbol.name];
        if (symbol.name.endsWith('_')) names.push(symbol.name.slice(0, -1));
        if (symbol.owner) {
            const ownerEntry = records.entries.get(upper(symbol.owner));
            const rec = ownerEntry && ownerEntry.record;
            if (!rec) return '';
            for (const name of names) {
                const member = [...(rec.methods || []), ...(rec.properties || [])].find((m) => upper(m.name) === upper(name));
                if (member && member.doc) return String(member.doc).trim();
            }
            return '';
        }
        const entry = names.map((n) => records.entries.get(upper(n))).find(Boolean);
        if (entry) return String((entry.record && entry.record.doc) || '').trim();
        if (symbol.folder === 'GVL') {
            for (const name of names) {
                const row = (records.globals || []).find((g) => upper(g.name) === upper(name));
                if (row) return String(row.doc || row.listDoc || '').trim();
            }
        }
        return '';
    };
    const symbols = stlibSymbols(stlib).map((symbol) => {
        const summary = summaryOf(symbol);
        return { ...symbol, ...(summary ? { summary } : {}) };
    });
    const auto = typeof description === 'string' && description.trim()
        ? description.trim()
        : localDescription(library, source, records, symbols);
    return { formatVersion: 1, library: String(library), description: auto, notice: LOCAL_STUB_NOTICE, symbols };
}

/**
 * Regenerate only the `.docs.json` of an existing local pack from its compiled `.stlib` and source
 * archive, without recompiling. Used to repair old cached docs or a failed docs write.
 * @param {string} packName
 * @param {string} [cacheDir]
 * @returns {boolean} Whether a valid docs file now exists.
 */
function ensureLocalStubDocs(packName, cacheDir = defaultCacheDir()) {
    if (localDocsReady(packName, cacheDir)) return true;
    try {
        const meta = JSON.parse(fs.readFileSync(localMetaFile(packName, cacheDir), 'utf8'));
        const stlib = JSON.parse(fs.readFileSync(localStubFile(packName, cacheDir), 'utf8'));
        const source = String(meta.source || '');
        if (!source) return false;
        const lib = libraryFormat.readLibrary(source);
        const records = libraryFormat.recordsLibrary(lib, { docs: true, derivable: true, access: true });
        const docs = docsForLocalStub(packName, stlib, source, records);
        const file = localDocsFile(packName, cacheDir);
        const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(docs, null, 1) + '\n');
        fs.renameSync(temp, file);
        return localDocsReady(packName, cacheDir);
    } catch {
        return false;
    }
}

/** Find the installed `.library` archive matching a referenced library name, with its title. */
async function findInstalledLibraryInfo(name, options = {}) {
    if (options.libraryFile) return { file: options.libraryFile, title: options.libraryTitle || '' };
    let discovery;
    try {
        discovery = await discoverInstalledLibraries({
            managedLibrariesPath: options.managedLibrariesPath,
            repositoryFolders: options.repositoryFolders
        });
    } catch {
        return { file: '', title: '' };
    }
    const wanted = String(name).toUpperCase();
    for (const lib of discovery.libraries || []) {
        if (!/\.library$/i.test(String(lib.file || ''))) continue;
        for (const value of [lib.title, lib.placeholder, lib.namespace]) {
            if (String(value || '').trim().toUpperCase() === wanted) return { file: lib.file, title: String(lib.title || '').trim() };
        }
    }
    return { file: '', title: '' };
}

/** Find the installed `.library` archive matching a referenced library name. */
async function findInstalledLibrary(name, options = {}) {
    return (await findInstalledLibraryInfo(name, options)).file;
}

/** Run the compiler (a separate process) to compile one ST file into `<outDir>/<name>.stlib`. */
function compileStub(o) {
    return new Promise((resolve) => {
        const args = [
            o.compilerPath, '--compile-lib', o.stSource, '-o', o.outDir,
            '--lib-name', o.name, '--lib-version', '0.1.0',
            '--dialect-file', o.dialectFile,
            '-L', o.compilerLibs,
            ...(o.dependencyDirs || []).flatMap((dir) => ['-L', dir])
        ];
        const child = spawn(o.nodeCommand, args, { windowsHide: true, ...(o.nodeEnv ? { env: { ...process.env, ...o.nodeEnv } } : {}) });
        let out = '';
        let err = '';
        const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } }, 120000);
        child.stdout.on('data', (d) => { out += String(d); });
        child.stderr.on('data', (d) => { err += String(d); });
        child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, message: e.message }); });
        child.on('close', (code) => {
            clearTimeout(timer);
            const detail = (err || out || `compiler exit ${code}`).trim();
            if (code === 0) resolve({ ok: true, message: '', detail: '' });
            else resolve({ ok: false, message: detail.split('\n').slice(0, 6).join(' | '), detail });
        });
    });
}

/** Whether a type text names one of the missing type identifiers (`missingNames`: bare, or as qualified). */
function mentions(text, missing) {
    for (const m of String(text || '').matchAll(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g)) {
        const name = m[0].toUpperCase();
        if (missing.has(name) || name.split('.').some((part) => missing.has(part))) return true;
    }
    return false;
}

/** Whether a parameter of a method or function has a type the compiler could not resolve. */
function lacksParameter(d, missing) {
    return ['inputs', 'outputs', 'in_out'].some((k) => (d[k] || []).some((r) => mentions(r.type, missing)));
}

/** Drop declarations that need a type the compiler could not resolve (never guess a type). */
function pruneRecords(records, missing) {
    let changed = false;
    for (const [key, entry] of [...records.entries]) {
        const d = entry.record;
        if (entry.category === 'type') {
            if (d.kind === 'alias' && mentions(d.base, missing)) { records.entries.delete(key); changed = true; continue; }
            if (d.kind === 'enum' && mentions(d.base, missing)) { d.base = 'INT'; changed = true; }
            if (d.kind === 'struct' || d.kind === 'union') {
                const before = d.fields.length;
                d.fields = d.fields.filter((f) => !mentions(f.type, missing));
                if (d.fields.length !== before) changed = true;
                if (d.extends && mentions(d.extends, missing)) { d.extends = null; changed = true; }
            }
            continue;
        }
        if (d.extends && mentions(d.extends, missing)) { d.extends = null; changed = true; }
        if (Array.isArray(d.implements)) {
            const before = d.implements.length;
            d.implements = d.implements.filter((x) => !mentions(x, missing));
            if (d.implements.length !== before) changed = true;
        }
        if (d.returns && mentions(d.returns, missing)) {
            if (d.kind === 'FUNCTION') { records.entries.delete(key); changed = true; continue; }
            d.returns = '';
            changed = true;
        }
        // A call passes a function's parameters by position: without one of them the rest would shift
        if (d.kind === 'FUNCTION' && lacksParameter(d, missing)) { records.entries.delete(key); changed = true; continue; }
        for (const k of ['inputs', 'outputs', 'in_out', 'locals', 'constants']) {
            const before = (d[k] || []).length;
            d[k] = (d[k] || []).filter((r) => !mentions(r.type, missing));
            if (d[k].length !== before) changed = true;
        }
        for (const m of d.methods || []) {
            if ((m.returns && mentions(m.returns, missing)) || lacksParameter(m, missing)) { m._drop = true; changed = true; }
        }
        if (Array.isArray(d.methods)) {
            const before = d.methods.length;
            d.methods = d.methods.filter((m) => !m._drop);
            if (d.methods.length !== before) changed = true;
        }
        for (const p of d.properties || []) if (mentions(p.type, missing)) { p._drop = true; changed = true; }
        if (Array.isArray(d.properties)) {
            const before = d.properties.length;
            d.properties = d.properties.filter((p) => !p._drop);
            if (d.properties.length !== before) changed = true;
        }
    }
    const before = records.globals.length;
    records.globals = records.globals.filter((g) => !mentions(g.type, missing));
    if (records.globals.length !== before) changed = true;
    return changed;
}

/**
 * Missing type identifiers in a compiler failure, without the types and blocks the stub writes itself: the
 * compiler stops reading at a declaration it cannot parse, and then reports every name declared after it as
 * undefined. A qualified name that ends in one of the stub's own (`Lib.T_Own`) is given as written, so only
 * that spelling is dropped.
 * @param {string} detail
 * @param {{entries: Map<string, any>}} records
 */
function missingNames(detail, records) {
    const own = new Set([...records.entries.values()]
        .filter((e) => !e.hidden && !e.internal && e.record.kind !== 'FUNCTION' && recordLines(e, records).length > 0).map((e) => String(e.name).toUpperCase()));
    const out = new Set();
    for (const m of String(detail || '').matchAll(/(?:Undefined|Unknown|Unresolved) (?:type|symbol|variable|constant|function|function block|interface) '([^']+)'/gi)) {
        const last = m[1].split(/[.:]/).pop().toUpperCase();
        if (last && !own.has(last)) out.add(last);
        else if (last && m[1].includes('.')) out.add(m[1].toUpperCase());
    }
    // A type qualified with a namespace no pack on the path has (`SysLib.SysTypes.T_Handle`)
    for (const m of String(detail || '').matchAll(/No library has the namespace '([^']+)'/gi)) out.add(m[1].toUpperCase());
    return out;
}

/** A pack file's identity, '' when it is not there. */
function fileIdentity(file) {
    try {
        const stat = fs.statSync(file);
        return `${stat.size}:${stat.mtimeMs}`;
    } catch {
        return '';
    }
}

/**
 * The packs of `dirs` a local pack needs, each with its identity. A pack names its dependencies' types as
 * they were when it was compiled, so one made against another version of them does not build with these.
 * @param {string} file The local pack.
 * @param {string[]} dirs
 * @returns {Record<string, string>} Upper-cased library name → identity.
 */
function dependencyIdentities(file, dirs) {
    /** @type {Record<string, string>} */
    const out = {};
    for (const name of localDependencies(file)) {
        for (const dir of dirs) {
            const id = fileIdentity(path.join(dir, `${name}.stlib`));
            if (id) { out[name.toUpperCase()] = id; break; }
        }
    }
    return out;
}

/** Whether a dependency of a local pack is another file in `dirs` than the one it was compiled against. */
function dependenciesChanged(file, meta, dirs) {
    const known = (meta && meta.packs) || {};
    return Object.entries(dependencyIdentities(file, dirs)).some(([name, id]) => known[name] !== id);
}

/** Memoized in-flight generations: one key per (local file, source identity). */
const pending = new Map();

/**
 * Ensure a local stub pack exists for one installed `.library` library and is current for its source.
 * @param {string} name The library title.
 * @param {{cacheDir?: string, libraryFile?: string, managedLibrariesPath?: string,
 *   repositoryFolders?: string[]|string, compilerPath?: string, nodePath?: string, extensionRoot?: string,
 *   dialectFile?: string, dependencyDirs?: string[], now?: number, nodeCommand?: string, nodeEnv?: Object, libraryTitle?: string,
 *   onBuild?: (name: string) => void}} [options] `onBuild` is called with the pack name only when this call
 *   actually builds (not when an installed pack is already current or no archive matches).
 * @returns {Promise<{ok: boolean, file: string, generated: boolean, note: string}>}
 */
async function ensureLocalStub(name, options = {}) {
    const cacheDir = options.cacheDir || defaultCacheDir();
    const info = await findInstalledLibraryInfo(name, options);
    const source = info.file;
    if (!source) return { ok: false, file: '', generated: false, note: `no installed .library archive named ${name}` };
    const packName = info.title || name;
    const dir = localStubDir(packName, cacheDir);
    const file = localStubFile(packName, cacheDir);
    let stat;
    try { stat = fs.statSync(source); } catch { return { ok: false, file: '', generated: false, note: `cannot read ${source}` }; }
    const identity = `${stat.size}:${stat.mtimeMs}`;
    try {
        const meta = JSON.parse(fs.readFileSync(localMetaFile(packName, cacheDir), 'utf8'));
        if (fs.existsSync(file) && meta.source === source && meta.identity === identity
            && meta.notice === LOCAL_STUB_NOTICE && meta.revision === STUB_REVISION
            && !dependenciesChanged(file, meta, options.dependencyDirs || [])) {
            // A docs-only repair never recompiles an already-current pack.
            ensureLocalStubDocs(packName, cacheDir);
            return { ok: true, file, generated: false, note: '' };
        }
    } catch {
        // missing or stale sidecar: generate
    }
    const key = `${file}\u0000${source}\u0000${identity}`;
    if (pending.has(key)) return pending.get(key);
    if (typeof options.onBuild === 'function') {
        try {
            options.onBuild(packName);
        } catch {
            // A progress listener is cosmetic: its failure must never fail the build.
        }
    }
    const work = (async () => {
        let records;
        try {
            const lib = libraryFormat.readLibrary(source);
            records = libraryFormat.recordsLibrary(lib, { docs: true, derivable: true, access: true });
        } catch (e) { return { ok: false, file: '', generated: false, note: `cannot read ${source}: ${e instanceof Error ? e.message : String(e)}` }; }
        const extensionRoot = options.extensionRoot || path.resolve(__dirname, '..', '..');
        const compilerPath = options.compilerPath || path.join(extensionRoot, 'resources', 'compiler', 'compiler.cjs');
        const dialectFile = options.dialectFile || path.join(extensionRoot, 'resources', 'dialects', 'twincat3.json');
        if (!fs.existsSync(compilerPath) || !fs.existsSync(dialectFile)) {
            return { ok: false, file: '', generated: false, note: 'the bundled compiler or dialect is missing' };
        }
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tctk-local-stub-'));
        try {
            const stSource = path.join(temp, 'stub.st');
            let run = { ok: false, message: '', detail: '' };
            const missing = new Set();
            for (let attempt = 0; attempt < 30; attempt++) {
                fs.writeFileSync(stSource, stubSource(packName, records));
                run = await compileStub({
                    compilerPath,
                    compilerLibs: path.join(path.dirname(compilerPath), 'libs'),
                    dialectFile,
                    nodeCommand: options.nodeCommand || options.nodePath || process.execPath,
                    nodeEnv: options.nodeEnv,
                    stSource,
                    outDir: temp,
                    name: packName,
                    dependencyDirs: options.dependencyDirs || []
                });
                if (run.ok) break;
                const names = missingNames(run.detail, records);
                let added = false;
                for (const n of names) if (!missing.has(n)) { missing.add(n); added = true; }
                if (!added || !pruneRecords(records, missing)) break;
            }
            if (!run.ok) return { ok: false, file: '', generated: false, note: `compiler: ${run.message}` };
            const built = path.join(temp, `${packName}.stlib`);
            if (!fs.existsSync(built)) return { ok: false, file: '', generated: false, note: `compiler produced no ${packName}.stlib` };
            fs.mkdirSync(dir, { recursive: true });
            const tempFile = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
            fs.copyFileSync(built, tempFile);
            fs.renameSync(tempFile, file);
            fs.writeFileSync(localMetaFile(packName, cacheDir), JSON.stringify({
                library: packName, source, identity, generatedAt: options.now || Date.now(), notice: LOCAL_STUB_NOTICE,
                revision: STUB_REVISION, packs: dependencyIdentities(file, options.dependencyDirs || [])
            }, null, 2));
            try {
                const stlib = JSON.parse(fs.readFileSync(file, 'utf8'));
                const docs = docsForLocalStub(packName, stlib, source, records);
                const docsFile = localDocsFile(packName, cacheDir);
                const tempDocs = `${docsFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
                fs.writeFileSync(tempDocs, JSON.stringify(docs, null, 1) + '\n');
                fs.renameSync(tempDocs, docsFile);
            } catch {
                // The docs file is an enrichment: a pack without it still works from its .stlib, and
                // ensureLocalStubDocs retries only the docs later without recompiling.
            }
            return { ok: true, file, generated: true, note: '' };
        } finally {
            try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* best effort */ }
        }
    })();
    pending.set(key, work);
    try { return await work; } finally { pending.delete(key); }
}

/**
 * Whether an existing local pack must be made again: its recorded source archive has changed, its file is
 * gone, an older generator made it, or a pack of `dependencyDirs` it needs is not the one it was compiled with.
 * @param {string} name
 * @param {string} [cacheDir]
 * @param {string[]} [dependencyDirs]
 */
function localStubStale(name, cacheDir = defaultCacheDir(), dependencyDirs = []) {
    try {
        const meta = JSON.parse(fs.readFileSync(localMetaFile(name, cacheDir), 'utf8'));
        if (meta.notice !== LOCAL_STUB_NOTICE || meta.revision !== STUB_REVISION) return true;
        if (!fs.existsSync(localStubFile(name, cacheDir))) return true;
        if (dependenciesChanged(localStubFile(name, cacheDir), meta, dependencyDirs)) return true;
        const stat = fs.statSync(meta.source);
        return `${stat.size}:${stat.mtimeMs}` !== meta.identity;
    } catch {
        return false;
    }
}

/** Every local stub pack in the local stubs library: upper-cased name → `{name, dir, file}`. */
function scanLocalStubs(cacheDir = defaultCacheDir()) {
    const root = localStubsDir(cacheDir);
    const out = new Map();
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
        if (!e.isDirectory()) continue;
        const name = e.name;
        const file = path.join(root, name, `${name}.stlib`);
        if (!fs.existsSync(file)) continue;
        out.set(name.toUpperCase(), { name, dir: path.dirname(file), file });
    }
    return out;
}

/** The libraries that are part of the compiler, which a pack compiled with them records as well. */
const COMPILER_LIBRARY = /^(?:iec-|twincat3-(?:standard|memory)$)/i;

/** The non-builtin dependency names a compiled local `.stlib` records. */
function localDependencies(file) {
    try {
        const pack = JSON.parse(fs.readFileSync(file, 'utf8'));
        return (Array.isArray(pack.dependencies) ? pack.dependencies : [])
            .map((d) => String((d && d.name) || '').trim())
            .filter((n) => n && !COMPILER_LIBRARY.test(n));
    } catch {
        return [];
    }
}

module.exports = {
    compileStub, LOCAL_STUB_NOTICE, STUB_REVISION, stubSource, docsForLocalStub, localDescription, ensureLocalStub, ensureLocalStubDocs,
    findInstalledLibrary, findInstalledLibraryInfo, scanLocalStubs, localDependencies,
    localStubsDir, localStubDir, localStubFile, localMetaFile, localDocsFile, localDocsReady, localStubStale, defaultCacheDir
};
