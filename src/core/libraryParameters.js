'use strict';

/**
 * @file core/libraryParameters.js
 * @description The library parameters a project sets in its `.plcproj` (a constant of a library's parameter list that the
 * project gives another value), and the stub packs of a test run compiled with them. A pack is compiled with the library's
 * own values, so an array that a parameter sizes has the wrong bounds, and a constant the wrong value. A pack holds the
 * Structured Text it was made from: with the project's values in it, it is compiled again, together with each pack that needs
 * it, since the compiler refuses one that was compiled with other declarations.
 */

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { literalFits, plainLiteral, integerText } = require('./stLiterals');
const { runChild } = require('../compileCheck');

/** Compiled sets of packs that are kept. */
const KEPT = 8;
const TIMEOUT_MS = 180000;
/** Compiler runs at the same time. */
const PARALLEL = 3;

/** @typedef {{cacheDir: string, compilerPath: string, dialectFile: string, nodeCommand: string, nodeEnv?: Object, signal?: AbortSignal}} CompileOptions */

/**
 * @typedef {{names: Set<string>, list: string, key: string, value: string}} LibraryParameter Lower-cased but for the value.
 *   `names`: the library's title, placeholder and namespace.
 */

/** `2 * (3 + 2)` as `10`: the value of an expression of whole numbers; any other text as it is. */
function worked(/** @type {string} */ text) {
    if (/^['"]/.test(text) || plainLiteral(text)) return text;
    const tokens = text.match(/(?:[A-Za-z]+#)?(?:(?:16|8|2)#[0-9A-Fa-f_]+|\d[\d_]*)|\bMOD\b|[-+*/()]|\S/gi) || [];
    let i = 0;
    /** @returns {bigint} */
    const factor = () => {
        const t = tokens[i++];
        if (t === '-') return -factor();
        if (t === '(') { const v = sum(); if (tokens[i++] !== ')') throw new Error(); return v; }
        const n = integerText(t);
        if (!n || !/\d/.test(t[0] + (t.split('#')[1] || ''))) throw new Error();
        return BigInt(n);
    };
    const product = () => { let v = factor(); while (/^(?:[*/]|MOD)$/i.test(tokens[i] || '')) { const op = tokens[i++]; const r = factor(); v = op === '*' ? v * r : op === '/' ? v / r : v % r; } return v; };
    /** @returns {bigint} */
    const sum = () => { let v = product(); while (/^[-+]$/.test(tokens[i] || '')) { const op = tokens[i++]; const r = product(); v = op === '+' ? v + r : v - r; } return v; };
    try { const v = sum(); return i === tokens.length ? String(v) : text; } catch { return text; }
}

/**
 * @param {Array<import('../lsp/plcprojRefs').LibraryReferenceBlock>} references
 * @returns {LibraryParameter[]} Without one that two projects of a folder set differently.
 */
function libraryParameters(references) {
    /** @type {Map<string, LibraryParameter|null>} */
    const found = new Map();
    for (const r of references) {
        const names = new Set([r.override, r.resolution, r.include, r.namespace].map((n) => String(n || '').split(',')[0].trim().toLowerCase()).filter(Boolean));
        for (const p of r.parameters || []) {
            const id = [[...names][0], p.list, p.key].join('|').toLowerCase();
            const had = found.get(id);
            if (had === undefined) found.set(id, { names, list: p.list.toLowerCase(), key: p.key.toLowerCase(), value: worked(p.value) });
            else if (had && had.value !== worked(p.value)) found.set(id, null);
        }
    }
    return [...found.values()].flatMap((p) => p || []);
}

/**
 * A pack's Structured Text with these values in its global constants. A constant is found by its list, which a pack names in
 * a comment before it; a value that is no literal of the constant's type is left out.
 * @param {string} source
 * @param {LibraryParameter[]} parameters Of this library.
 * @returns {string} `source` itself when nothing changes.
 */
function withParameters(source, parameters) {
    let list = '';
    let inside = false;
    return source.split('\n').map((line) => {
        const head = /^\(\*\s*Global list:\s*(.*?)\s*\*\)\s*$/.exec(line);
        if (head) list = head[1].toLowerCase();
        if (/^\s*VAR_GLOBAL\b/i.test(line)) inside = /\bCONSTANT\b/i.test(line);
        else if (/^\s*END_VAR\b/i.test(line)) { inside = false; list = ''; }
        const row = inside ? /^(\s*([A-Za-z_]\w*)\s*:\s*([^:=;]+?)\s*)(?::=[^\r]*)?;(\s*)$/.exec(line) : null;
        const p = row && parameters.find((x) => x.list === list && x.key === row[2].toLowerCase());
        if (!row || !p) return line;
        const value = /^'(?:[^'$\r\n]|\$.)*'$/.test(p.value) ? p.value : plainLiteral(p.value);
        return value && literalFits(row[3], value) ? `${row[1].trimEnd()} := ${value};${row[4]}` : line;
    }).join('\n');
}

/**
 * The packs of a test run, those whose library the project sets parameters of compiled with its values, and those that need one.
 * They are compiled as one group, as the published packs are: many need each other. All or none: the compiler refuses a pack
 * beside one that declares something it was compiled with in another way.
 * @param {{dirs: string[], used: string[]}} packs `used`: the library of each folder.
 * @param {LibraryParameter[]} parameters
 * @param {CompileOptions} o
 * @returns {Promise<{dirs: string[], used: string[], notes: string[]}>} The packs as they were, with a note, when it fails.
 */
async function packsWithParameters(packs, parameters, o) {
    const unchanged = { dirs: packs.dirs, used: packs.used, notes: /** @type {string[]} */ ([]) };
    if (parameters.length === 0 || packs.dirs.length === 0) return unchanged;
    const read = (/** @type {string} */ file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
    const loaded = packs.dirs.map((dir, i) => {
        const file = path.join(dir, `${packs.used[i]}.stlib`);
        const stlib = read(file);
        const manifest = (stlib && stlib.manifest) || {};
        const source = ((stlib && stlib.sources) || []).map((/** @type {any} */ s) => String((s && s.source) || '')).join('\n');
        const names = [packs.used[i], manifest.name, manifest.namespace, manifest.stNamespace].map((n) => String(n || '').toLowerCase());
        const own = parameters.filter((p) => names.some((n) => p.names.has(n)));
        const stNamespace = String(manifest.stNamespace || packs.used[i]);
        return {
            name: packs.used[i], dir, file, source, wanted: own.length > 0 ? withParameters(source, own) : source, stNamespace, version: String(manifest.version || '0.1.0'),
            // The virtual libraries (`GLOBAL`) repeat names of others: each is compiled by itself
            alone: stNamespace.toLowerCase() !== packs.used[i].replace(/\W/g, '_').toLowerCase(),
            // A library of which only a constant is used stands in `uses` alone
            needs: new Set([...((stlib && stlib.dependencies) || []).map((/** @type {any} */ d) => (d && d.name) || d), ...((stlib && stlib.uses) || []).map((/** @type {any} */ u) => u && u.library)].map((n) => String(n || '').toUpperCase()))
        };
    });
    const isNeededBy = (/** @type {{needs: Set<string>}} */ p) => (/** @type {{name: string}} */ x) => p.needs.has(x.name.toUpperCase());
    const made = new Set(loaded.filter((p) => p.wanted !== p.source));
    if (made.size === 0) return unchanged;
    for (let before = 0; before !== made.size;) { before = made.size; for (const p of loaded) if ([...made].some(isNeededBy(p))) made.add(p); }
    const others = new Set(loaded.filter((p) => !made.has(p) && [...made].some((m) => isNeededBy(m)(p))));
    for (let before = 0; before !== others.size;) { before = others.size; for (const p of loaded) if (!made.has(p) && [...others].some((x) => isNeededBy(x)(p))) others.add(p); }
    try {
        const identity = (/** @type {string} */ file) => { const st = fs.statSync(file); return `${file}:${st.size}:${st.mtimeMs}`; };
        const key = crypto.createHash('sha256').update([identity(o.compilerPath), identity(o.dialectFile), ...[...made].flatMap((p) => [identity(p.file), p.wanted]), '', ...[...others].map((p) => identity(p.file))].join('\0')).digest('hex').slice(0, 24);
        const home = path.join(o.cacheDir, 'parameters');
        const dir = path.join(home, key);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(home, { recursive: true });
            const temp = fs.mkdtempSync(path.join(home, 'new-'));
            try {
                const failed = [...made].every((p) => p.source) ? await compileGroup([...made], [...others].map((p) => p.dir), temp, o) : { message: 'a pack holds no source' };
                if (failed && failed.stopped) return { ...unchanged, notes: o.signal && o.signal.aborted ? [] : [failedNote(failed.message)] };
                // A failure is kept too: the next run would take as long to get to it
                if (failed) fs.writeFileSync(path.join(temp, FAILED), failed.message);
                await moveInto(temp, dir);
                removeOld(home, dir);
            } finally {
                fs.rmSync(temp, { recursive: true, force: true });
            }
        }
        const failure = path.join(dir, FAILED);
        if (fs.existsSync(failure)) return { ...unchanged, notes: [failedNote(fs.readFileSync(failure, 'utf8'))] };
        const now = new Date();
        fs.utimesSync(dir, now, now);
        return { dirs: loaded.map((p) => (made.has(p) ? path.join(dir, p.name) : p.dir)), used: packs.used, notes: [] };
    } catch (e) {
        return { ...unchanged, notes: [failedNote(e && /** @type {any} */ (e).message ? /** @type {any} */ (e).message : String(e))] };
    }
}

/** The file that says why a set of packs could not be compiled. */
const FAILED = 'failed.txt';
const failedNote = (/** @type {string} */ why) => `Library stubs: the tests ran with the libraries' own parameter values, not the project's (${why}).`;

/**
 * Compiles the packs into `<out>/<Library>/<Library>.stlib`: together, then those that need a run of their own.
 * @param {Array<{name: string, wanted: string, stNamespace: string, version: string, alone: boolean}>} packs
 * @param {string[]} dependencyDirs
 * @param {string} out
 * @param {CompileOptions} o
 * @returns {Promise<{message: string, stopped?: boolean}|null>} What went wrong; `stopped`: not by the packs' own fault.
 */
async function compileGroup(packs, dependencyDirs, out, o) {
    const work = path.join(out, 'work');
    const compile = async (/** @type {typeof packs} */ group, /** @type {string[]} */ dirs) => {
        const folder = path.join(work, group.length > 1 ? 'group' : group[0].name);
        fs.mkdirSync(folder, { recursive: true });
        const libraries = group.map((p) => {
            const file = path.join(folder, `${p.name}.st`);
            fs.writeFileSync(file, p.wanted);
            return { name: p.name, version: p.version, files: [file], ...(p.alone ? { stNamespace: p.stNamespace } : {}) };
        });
        const manifest = path.join(folder, 'libraries.json');
        fs.writeFileSync(manifest, JSON.stringify({ libraries }));
        if (o.signal && o.signal.aborted) return { message: 'cancelled', stopped: true };
        /** @type {() => void} */
        let cancel = () => {};
        const run = await runChild(childProcess.spawn, o.nodeCommand, [o.compilerPath, '--compile-libs', manifest, '-o', folder, '--dialect-file', o.dialectFile,
            ...[path.join(path.dirname(o.compilerPath), 'libs'), ...dirs].flatMap((d) => ['-L', d])], {
            timeoutMs: TIMEOUT_MS, ...(o.nodeEnv ? { env: { ...process.env, ...o.nodeEnv } } : {}),
            onCancel: (stop) => { cancel = stop; if (o.signal) o.signal.addEventListener('abort', cancel, { once: true }); }
        });
        if (o.signal) o.signal.removeEventListener('abort', cancel);
        if (run.outcome !== 'exit') return { message: run.error || run.outcome, stopped: true };
        const output = `${run.stderr}\n${run.stdout}`.split('\n').map((l) => l.trim());
        if (run.code !== 0) return { message: (output.find((l) => /\berror:/i.test(l)) || output.find(Boolean) || `compiler exit ${run.code}`).replace(/^(\[[^\]]+\]) .*?\.st:\d+:\d+: error: /, '$1 ') };
        for (const p of group) {
            fs.mkdirSync(path.join(out, p.name));
            fs.renameSync(path.join(folder, `${p.name}.stlib`), path.join(out, p.name, `${p.name}.stlib`));
        }
        return null;
    };
    const together = packs.filter((p) => !p.alone);
    let failed = together.length > 0 ? await compile(together, dependencyDirs) : null;
    const dirs = [...dependencyDirs, ...together.map((p) => path.join(out, p.name))];
    const queue = packs.filter((p) => p.alone);
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
        for (let p = queue.shift(); p && !failed; p = queue.shift()) failed = (await compile([p], dirs)) || failed;
    }));
    if (!failed) fs.rmSync(work, { recursive: true, force: true });
    return failed;
}

/** Gives a finished folder its name. Another run may have made the same one; a virus scanner may hold a new file for a moment. */
async function moveInto(/** @type {string} */ temp, /** @type {string} */ dir) {
    for (let left = 5; ; left--) {
        try { fs.renameSync(temp, dir); return; } catch (e) {
            if (fs.existsSync(dir)) return;
            if (left === 0) throw e;
            await new Promise((resolve) => { setTimeout(resolve, 100); });
        }
    }
}

/** Keeps the newest sets, and `current`. */
function removeOld(/** @type {string} */ home, /** @type {string} */ current) {
    try {
        const all = fs.readdirSync(home).map((n) => path.join(home, n)).filter((d) => d !== current).map((dir) => ({ dir, at: fs.statSync(dir).mtimeMs }));
        // A `new-` folder is another run's, or was left by one that was killed
        const old = all.filter((x) => (path.basename(x.dir).startsWith('new-') ? Date.now() - x.at > 24 * 3600 * 1000 : true));
        const sets = old.filter((x) => !path.basename(x.dir).startsWith('new-')).sort((a, b) => b.at - a.at);
        for (const { dir } of [...old.filter((x) => !sets.includes(x)), ...sets.slice(KEPT - 1)]) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        // Another run may be using or removing one: they are only a cache
    }
}

module.exports = { libraryParameters, withParameters, packsWithParameters };
