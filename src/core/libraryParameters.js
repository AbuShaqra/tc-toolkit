'use strict';

/**
 * @file core/libraryParameters.js
 * @description The library parameters a project sets in its `.plcproj` (a constant of a library's parameter list that the
 * project gives another value), and the stub packs of a test run compiled with them. A pack is compiled with the library's
 * own values, so an array that a parameter sizes has the wrong bounds, and a constant the wrong value. A pack holds the
 * Structured Text it was made from: with the project's values in it, it is compiled again, once for each set of values, and
 * so is each pack that needs it, since the compiler refuses one that was compiled with other declarations.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { literalFits, plainLiteral } = require('./stLiterals');
const { compileStub } = require('./localStubs');

/** Compiled sets of values kept for each library. */
const KEPT = 8;

/**
 * @typedef {{names: Set<string>, list: string, key: string, value: string}} LibraryParameter Lower-cased but for the value.
 *   `names`: the library's title, placeholder and namespace.
 */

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
            if (had === undefined) found.set(id, { names, list: p.list.toLowerCase(), key: p.key.toLowerCase(), value: p.value });
            else if (had && had.value !== p.value) found.set(id, null);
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
 * @param {{dirs: string[], used: string[]}} packs `used`: the library of each folder, each behind what it needs.
 * @param {LibraryParameter[]} parameters
 * @param {{cacheDir: string, compilerPath: string, dialectFile: string, nodeCommand: string, nodeEnv?: Object}} o
 * @returns {Promise<{dirs: string[], used: string[], notes: string[]}>} A pack that does not compile stays as it was, with a note.
 */
async function packsWithParameters(packs, parameters, o) {
    if (parameters.length === 0) return { ...packs, notes: [] };
    const read = (/** @type {string} */ file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
    const loaded = packs.dirs.map((dir, i) => {
        const stlib = read(path.join(dir, `${packs.used[i]}.stlib`));
        const source = ((stlib && stlib.sources) || []).map((/** @type {any} */ s) => String((s && s.source) || '')).join('\n');
        const names = [packs.used[i], ...['name', 'namespace', 'stNamespace'].map((k) => stlib && stlib.manifest && stlib.manifest[k])].map((n) => String(n || '').toLowerCase());
        const own = parameters.filter((p) => names.some((n) => p.names.has(n)));
        const needs = ((stlib && stlib.dependencies) || []).map((/** @type {any} */ d) => String((d && d.name) || d).toUpperCase());
        return { name: packs.used[i], dir, source, wanted: own.length > 0 ? withParameters(source, own) : source, needs };
    });
    if (loaded.every((p) => p.wanted === p.source)) return { ...packs, notes: [] };
    /** @type {string[]} */
    const notes = [];
    const dirs = [...packs.dirs];
    const changed = new Set();
    const settled = new Set();
    const hash = (/** @type {string[]} */ parts) => crypto.createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 24);
    const identity = (/** @type {string} */ file) => { const s = fs.statSync(file); return `${file}:${s.size}:${s.mtimeMs}`; };
    // In the order of what they need: the packs of older versions stand first in the list
    const order = /** @type {number[]} */ ([]);
    const visit = (/** @type {number} */ i) => {
        if (settled.has(i)) return;
        settled.add(i);
        loaded.forEach((p, k) => { if (loaded[i].needs.includes(p.name.toUpperCase())) visit(k); });
        order.push(i);
    };
    loaded.forEach((_, i) => visit(i));
    for (const i of order) {
        const pack = loaded[i];
        if (!pack.source || (pack.wanted === pack.source && !pack.needs.some((/** @type {string} */ n) => changed.has(n)))) continue;
        const others = loaded.flatMap((p, k) => (k !== i && pack.needs.includes(p.name.toUpperCase()) ? [k] : []));
        const home = path.join(o.cacheDir, 'parameters', pack.name);
        const dir = path.join(home, hash([pack.wanted, identity(o.compilerPath), identity(o.dialectFile), ...others.map((k) => identity(path.join(dirs[k], `${loaded[k].name}.stlib`)))]));
        if (!fs.existsSync(path.join(dir, `${pack.name}.stlib`))) {
            const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tctk-parameters-'));
            try {
                const stSource = path.join(temp, 'pack.st');
                fs.writeFileSync(stSource, pack.wanted);
                const run = await compileStub({ ...o, compilerLibs: path.join(path.dirname(o.compilerPath), 'libs'), stSource, outDir: temp, name: pack.name, dependencyDirs: others.map((k) => dirs[k]) });
                if (!run.ok) {
                    notes.push(`Library stubs: ${pack.name} has its own parameter values, not the project's (${run.message}).`);
                    continue;
                }
                fs.mkdirSync(dir, { recursive: true });
                const file = path.join(dir, `${pack.name}.stlib`);
                const part = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
                fs.copyFileSync(path.join(temp, `${pack.name}.stlib`), part);
                fs.renameSync(part, file);
                removeOld(home, dir);
            } finally {
                fs.rmSync(temp, { recursive: true, force: true });
            }
        }
        dirs[i] = dir;
        changed.add(pack.name.toUpperCase());
    }
    return { dirs, used: packs.used, notes };
}

/** Keeps the newest sets of values of a library, and `current`. */
function removeOld(/** @type {string} */ home, /** @type {string} */ current) {
    try {
        const all = fs.readdirSync(home).map((n) => path.join(home, n)).filter((d) => d !== current).map((dir) => ({ dir, at: fs.statSync(dir).mtimeMs }));
        for (const { dir } of all.sort((a, b) => b.at - a.at).slice(KEPT - 1)) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        // Another run may be using or removing one: they are only a cache
    }
}

module.exports = { libraryParameters, withParameters, packsWithParameters };
