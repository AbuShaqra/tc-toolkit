'use strict';

/**
 * @file core/libraryArchiveSignatures.js
 * @description Library signatures for Update Library Definitions from installed `.library` archives.
 *
 * A `.library` archive carries the library's ST declarations (core/libraryFormat.js). For libraries
 * installed as such an archive, the declarations needed by the signatures dump are read here instead
 * of asking TwinCAT XAE: functions and function blocks with their inputs, outputs and in/out
 * parameters, interfaces, types and global lists (enumerations as self-typed lists, as the XAE dump
 * writes them). Compiled-library archives (`.compiled-library-ge33`, …) are not read here; the
 * command keeps the XAE generator for those. No vendor comment text is copied into the XML.
 */

const path = require('path');
const { readLibrary, recordsLibrary, compareVersions } = require('./libraryFormat');
const { plainLiteral, literalFits } = require('./stLiterals');
const { discoverInstalledLibraries } = require('./libraryReferences');
const { collectPlcProjFiles, readLibraryReferences } = require('../lsp/plcprojRefs');

/** XML-escape text for the signatures dump. */
const esc = (text) => String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Decode the XML entities a `.plcproj` reference can carry, for matching only. */
const decodeEntities = (text) => String(text == null ? '' : text)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** `Title, 4.8.0.0 (Company)` -> its three fields, as the signature generator's script reads it. */
function splitResolution(text) {
    const m = /^\s*([^,]+?)\s*(?:,\s*([^()]*?)\s*)?(?:\(\s*([^)]*?)\s*\)\s*)?$/.exec(String(text || ''));
    if (!m) return { title: String(text || '').trim(), version: '', company: '' };
    return { title: m[1] || '', version: m[2] || '', company: m[3] || '' };
}

/** `Title,version,Company` -> its three fields (a placeholder's Include has only the title). */
function splitInclude(include) {
    const parts = String(include || '').split(',');
    return {
        title: (parts[0] || '').trim(),
        version: (parts[1] || '').trim(),
        company: parts.slice(2).join(',').trim()
    };
}

/** A version the generator can pin as written, else `*` (resolve the latest installed version). */
const normalizeVersion = (version) => {
    const v = String(version || '').trim();
    return v && v !== '*' && /^\d+(\.\d+)*$/.test(v) ? v : '*';
};

/**
 * The libraries a workspace's `.plcproj` files reference, resolved the same way the signature
 * generator's script resolves them: DefaultResolution wins over the Include attribute, an override
 * decides over the DefaultResolution, and a non-numeric version means `*`.
 * @param {string} workspaceFolder Absolute workspace root.
 * @returns {Array<{title: string, version: string, company: string, include: string, namespace: string, ambiguousOverride?: boolean}>}
 */
function workspaceLibraryReferences(workspaceFolder) {
    const files = [];
    collectPlcProjFiles(workspaceFolder, files);
    files.sort();
    const refs = [];
    const seen = new Set();
    for (const file of files) {
        const blocks = readLibraryReferences(file);
        if (!blocks) continue;
        for (const block of blocks) {
            const include = splitInclude(decodeEntities(block.include));
            const ambiguousOverride = block.override === '';
            const text = block.override && block.override.trim() ? decodeEntities(block.override) : decodeEntities(block.resolution);
            const resolved = text ? splitResolution(text) : { title: '', version: '', company: '' };
            const title = (resolved.title || include.title || '').trim();
            if (!title) continue;
            const version = normalizeVersion(resolved.version || include.version);
            const company = (resolved.company || include.company || '').trim();
            const key = `${title}|${version}|${company}`.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            refs.push({ title, version, company, include: include.title, namespace: String(block.namespace || '').trim(), ...(ambiguousOverride ? { ambiguousOverride: true } : {}) });
        }
    }
    return refs;
}

/**
 * The installed libraries a reference may mean, of any version: those with its title, else those with its placeholder
 * or namespace, which several libraries may share. A reference naming a company never means another company's; a
 * library whose company is unknown (empty) is still tolerated.
 * @param {any} ref
 * @param {any[]} libraries
 * @returns {any[]}
 */
function referencedLibraries(ref, libraries) {
    const lower = (/** @type {any} */ v) => String(v || '').toLowerCase();
    const ofCompany = libraries.filter((m) => !ref.company || !m.company || lower(m.company) === lower(ref.company));
    const titled = ofCompany.filter((m) => m.title && lower(m.title) === lower(ref.title));
    if (titled.length) return titled;
    const wanted = new Set([ref.title, ref.include, ref.namespace].filter(Boolean).map(lower));
    return ofCompany.filter((m) => [m.title, m.placeholder, m.namespace].some((v) => v && wanted.has(lower(v))));
}

/**
 * Matches workspace references to installed `.library` archives and returns the rest as missing
 * (those still need the XAE generator). The name matches the title, placeholder or namespace; an
 * unpinned reference takes the newest installed version, a pinned one an exact version.
 * @param {Array<{title: string, version: string, company: string, include: string, namespace: string, ambiguousOverride?: boolean}>} refs
 * @param {Array<any>} installedLibraries `discoverInstalledLibraries` metadata entries.
 * @returns {{covered: Array<{ref: any, archive: any}>, missing: Array<any>}}
 */
function matchLibraryArchives(refs, installedLibraries) {
    const installed = (installedLibraries || []).filter(Boolean);
    const readable = (/** @type {any} */ m) => !m.opaque && /\.library$/i.test(String(m.file || ''));
    const covered = [];
    const missing = [];
    for (const ref of refs || []) {
        if (ref.ambiguousOverride) { missing.push(ref); continue; }
        let candidates = referencedLibraries(ref, installed).filter(readable);
        if (ref.version && ref.version !== '*') {
            const exact = candidates.filter((m) => String(m.version || '') === ref.version);
            if (!exact.length) { missing.push(ref); continue; }
            candidates = exact;
        }
        if (!candidates.length) { missing.push(ref); continue; }
        candidates.sort((a, b) => compareVersions(b.version, a.version) || String(a.file || '').localeCompare(String(b.file || '')));
        covered.push({ ref, archive: candidates[0] });
    }
    return { covered, missing };
}

/**
 * An input's `<Default>`, an element of TC Toolkit's own: a call may leave the input out. Only a plain literal is
 * copied; any other default (a constant's name, a string, an expression) is the library's own code and leaves an
 * empty element, which says that there is one.
 */
function defaultXml(row) {
    if (!String(row.default || '').trim()) return '';
    const literal = plainLiteral(row.default);
    return literal && literalFits(row.type, literal) ? `<Default>${esc(literal)}</Default>` : '<Default/>';
}

/** One `Inputs`/`Outputs`/`InOuts`/`Constants` section's rows. */
function sectionXml(outer, inner, rows) {
    const list = (rows || []).filter((r) => r && r.name && r.type);
    if (!list.length) return '';
    return `<${outer}>${list.map((r) => `<${inner}><Name>${esc(r.name)}</Name><DataType>${esc(r.type)}</DataType>${defaultXml(r)}</${inner}>`).join('')}</${outer}>`;
}

/** An alias's base type without the initial value the archive's record keeps after it (the library's own code). */
const aliasBase = (record) => String(record.base || '').split(':=')[0].trim();

/**
 * A global constant's `<TcToolkitValue>`, an element of TC Toolkit's own: an array bound, a string length or a
 * subrange bound of a library declaration may name the constant. Only a plain literal of a CONSTANT is copied.
 */
function valueXml(row) {
    if (!row.constant || !String(row.value || '').trim()) return '';
    const literal = plainLiteral(row.value);
    return literal && literalFits(row.type, literal) ? `<TcToolkitValue>${esc(literal)}</TcToolkitValue>` : '';
}

/**
 * A block's `FB_init` inputs, in an element of TC Toolkit's own: TwinCAT's export writes no methods, and a
 * reader that does not know the element skips it. Nothing is written for an `FB_init` that is not inputs only
 * or has an input without a type, so that a reader takes it as unknown.
 */
function initXml(methods) {
    const init = (methods || []).find((m) => /^FB_init$/i.test(m.name));
    if (!init || (init.outputs || []).length || (init.in_out || []).length) return '';
    if (!(init.inputs || []).every((r) => r.name && r.type)) return '';
    return sectionXml('TcToolkitFbInit', 'InitInput', init.inputs);
}

/**
 * The `<Library>` block TwinCAT's signature export would write for one `.library` archive's records.
 * Enumerations are written as self-typed `VarGlobal` lists (what `toRegistryTypes` reads as enums),
 * as the XAE dump does; struct/union/program/interface entries are name-only. An alias also carries its base
 * type (`<TcToolkitBaseType>`) and a global constant its literal value (`valueXml`). A block's `FB_init` that
 * takes init arguments is written too, and which inputs have a default value (`defaultXml`; `<TcToolkitDefaults/>`
 * says the block has that information). TwinCAT's export gives neither.
 * @param {string} library Library title.
 * @param {string} version Library version.
 * @param {string} distributor Distributor/company.
 * @param {{entries: Map<string, any>, globals: any[]}} records As `libraryFormat.recordsLibrary` returns.
 * @returns {string} One `<Library>...</Library>` element (no XML declaration).
 */
function signatureXmlForRecords(library, version, distributor, records) {
    const signatures = [];
    for (const e of (records.entries ? records.entries.values() : [])) {
        if (!e || e.hidden || !e.record || !e.record.name) continue;
        const r = e.record;
        const name = esc(r.name);
        if (r.kind === 'FUNCTION') {
            const outputs = [];
            if (r.returns) outputs.push({ name: r.name, type: r.returns });
            for (const row of r.outputs || []) outputs.push(row);
            signatures.push(`<TypeSignature type="Function"><Name>${name}</Name>`
                + sectionXml('Inputs', 'Input', r.inputs)
                + sectionXml('Outputs', 'Output', outputs)
                + sectionXml('InOuts', 'InOut', r.in_out) + '</TypeSignature>');
        } else if (r.kind === 'FUNCTION_BLOCK') {
            signatures.push(`<TypeSignature type="FunctionBlock"><Name>${name}</Name>`
                + sectionXml('Inputs', 'Input', r.inputs)
                + sectionXml('Outputs', 'Output', r.outputs)
                + sectionXml('InOuts', 'InOut', r.in_out)
                + initXml(r.methods) + '</TypeSignature>');
        } else if (r.kind === 'INTERFACE') {
            signatures.push(`<TypeSignature type="Interface"><Name>${name}</Name></TypeSignature>`);
        } else if (r.kind === 'enum') {
            const values = (r.values || []).filter((v) => v && v.name);
            if (values.length) {
                signatures.push(`<TypeSignature type="VarGlobal"><Name>${name}</Name><Constants>`
                    + values.map((v) => `<Constant><Name>${esc(v.name)}</Name><DataType>${name}</DataType></Constant>`).join('')
                    + '</Constants></TypeSignature>');
            } else {
                signatures.push(`<TypeSignature type="Type"><Name>${name}</Name></TypeSignature>`);
            }
        } else if (r.kind === 'alias' && aliasBase(r)) {
            // A declaration that names the alias (an FB_init input, a pin) needs what it is an alias of.
            signatures.push(`<TypeSignature type="Type"><Name>${name}</Name><TcToolkitBaseType>${esc(aliasBase(r))}</TcToolkitBaseType></TypeSignature>`);
        } else {
            // struct, union and program: the signature dump carries the name only.
            signatures.push(`<TypeSignature type="Type"><Name>${name}</Name></TypeSignature>`);
        }
    }
    const lists = new Map();
    for (const g of records.globals || []) {
        if (!g || !g.name || !g.type || !g.list) continue;
        if (!lists.has(g.list)) lists.set(g.list, []);
        lists.get(g.list).push(g);
    }
    for (const [list, rows] of lists) {
        signatures.push(`<TypeSignature type="VarGlobal"><Name>${esc(list)}</Name><Constants>`
            + rows.map((g) => `<Constant><Name>${esc(g.name)}</Name><DataType>${esc(g.type)}</DataType>${valueXml(g)}</Constant>`).join('')
            + '</Constants></TypeSignature>');
    }
    return `<Library><LibraryName>${esc(library)}</LibraryName><Version>${esc(version)}</Version>`
        + `<Distributor>${esc(distributor)}</Distributor><TcToolkitDefaults/><TypeSignatures>${signatures.join('')}</TypeSignatures></Library>`;
}

/**
 * The `<Library>` signature block for one installed `.library` archive.
 * @param {string} file Absolute path to the `.library` archive.
 * @param {{title?: string, version?: string, company?: string}} [meta] Metadata from discovery.
 * @returns {string}
 */
function signatureXmlFromArchive(file, meta = {}) {
    const lib = readLibrary(file);
    const records = recordsLibrary(lib);
    const title = String(meta.title || path.basename(String(file)).replace(/\.[^.]+$/, '') || '').trim();
    return signatureXmlForRecords(title, meta.version || '', meta.company || '', records);
}

/**
 * Generates signature XML for every referenced library installed as a `.library` archive.
 * @param {string} workspaceFolder Absolute workspace folder.
 * @param {{installedLibraries?: Array<any>, managedLibrariesPath?: string, repositoryFolders?: string[]|string,
 *   platform?: string, env?: Object<string, string|undefined>}} [options]
 * @returns {Promise<{xml: string, covered: Array<any>, missing: Array<any>, references: Array<any>, notes: string[]}>}
 */
async function librarySignaturesFromArchives(workspaceFolder, options = {}) {
    const refs = workspaceLibraryReferences(workspaceFolder);
    const notes = [];
    if (!refs.length) return { xml: '', covered: [], missing: [], references: refs, notes };
    let installed = options.installedLibraries;
    if (!Array.isArray(installed)) {
        try {
            const discovery = await discoverInstalledLibraries(options);
            installed = discovery.libraries || [];
            notes.push(...(discovery.notes || []));
        } catch (e) {
            installed = [];
            notes.push(`Installed libraries could not be listed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    const { covered: matched, missing } = matchLibraryArchives(refs, installed);
    const covered = [];
    const parts = [];
    const seenLibraries = new Set();
    for (const { ref, archive } of matched) {
        const title = String(archive.title || ref.title || '').trim();
        const version = archive.version || (ref.version !== '*' ? ref.version : '');
        const company = archive.company || ref.company || '';
        const key = `${title}|${version}|${company}`.toLowerCase();
        if (seenLibraries.has(key)) continue;
        seenLibraries.add(key);
        try {
            const xml = signatureXmlFromArchive(archive.file, { title, version, company });
            parts.push(xml);
            covered.push({ name: title, version, company, file: archive.file });
        } catch (e) {
            missing.push(ref);
            notes.push(`${title}: cannot read ${archive.file}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    const xml = parts.length
        ? `<?xml version="1.0"?>\n<LibrarySignatures>${parts.join('')}</LibrarySignatures>\n`
        : '';
    return { xml, covered, missing, references: refs, notes };
}

/**
 * Replaces XAE-dumped `<Library>` blocks with the archive-derived ones of the same library name and
 * appends the archive ones XAE did not dump. Used only when the workspace also references libraries
 * that need XAE.
 * @param {string} xaeXml The XAE generator's XML.
 * @param {string} archiveXml Archive-derived `<Library>` blocks.
 * @returns {string}
 */
function mergeSignatureXml(xaeXml, archiveXml) {
    const archive = new Map();
    const blockRe = /<Library>[\s\S]*?<\/Library>/g;
    let m;
    while ((m = blockRe.exec(String(archiveXml || ''))) !== null) {
        const name = (/<LibraryName>([^<]*)/.exec(m[0]) || ['', ''])[1].trim().toLowerCase();
        if (name) archive.set(name, m[0]);
    }
    if (!archive.size) return String(xaeXml || '');
    const used = new Set();
    let merged = String(xaeXml || '').replace(blockRe, (block) => {
        const name = (/<LibraryName>([^<]*)/.exec(block) || ['', ''])[1].trim().toLowerCase();
        if (archive.has(name) && !used.has(name)) {
            used.add(name);
            return archive.get(name);
        }
        return block;
    });
    const extra = [...archive.entries()].filter(([name]) => !used.has(name)).map(([, block]) => block).join('');
    if (extra) {
        if (/<\/LibrarySignatures>\s*$/.test(merged)) merged = merged.replace(/<\/LibrarySignatures>\s*$/, `${extra}</LibrarySignatures>`);
        else if (/<\/Libraries>\s*$/.test(merged)) merged = merged.replace(/<\/Libraries>\s*$/, `${extra}</Libraries>`);
        else merged += extra;
    }
    return merged;
}

module.exports = { referencedLibraries,
    workspaceLibraryReferences,
    matchLibraryArchives,
    signatureXmlForRecords,
    signatureXmlFromArchive,
    librarySignaturesFromArchives,
    mergeSignatureXml
};
