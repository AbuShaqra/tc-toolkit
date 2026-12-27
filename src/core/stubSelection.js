/**
 * @file core/stubSelection.js
 * @description Which of a project's stub packs a test run needs. The compiler writes every pack on `-L` into the C++
 * of the run, used or not, and g++ then compiles it: a project that references three libraries has some forty packs
 * (its references, TwinCAT's virtual `Tc3_GlobalTypes_*` libraries and what those need), which takes over a minute.
 * Most projects name types of a few of them.
 *
 * The choice is by name, not by meaning: a pack is taken when it declares a word the sources or tests use. It may
 * take a pack too many. When it takes one too few the run stops before the tests, and `runProjectTests` repeats it
 * with every pack.
 *
 * A name that several packs declare can mean another one than with every pack: the compiler takes the first pack's,
 * which may be a pack that only a virtual library needs and the project could not name in XAE. What is left is the
 * declaration of a library the project references, or of one that library needs.
 */

'use strict';

const fs = require('fs');
const { blankComments } = require('../stComments');

const VIRTUAL_PACK = /^TC3_GLOBALTYPES_/;

/**
 * @typedef {Object} PackNames
 * @property {string} name Upper-cased library name.
 * @property {string[]} namespaces Upper-cased names that qualify its declarations.
 * @property {Set<string>} declared Its types, blocks, functions, interfaces and globals, upper-cased.
 * @property {Set<string>} members Its enumeration values, upper-cased.
 * @property {string[]} needs The libraries it uses, upper-cased.
 */

/** Pack files read before, by `(path, size, mtime)`. @type {Map<string, {size: number, mtimeMs: number, pack: PackNames}>} */
const cache = new Map();

/**
 * The names one pack declares and the libraries it needs. A pack lists every library of its own compile, for a local
 * pack all that were there; its chunks record the ones it uses.
 * @param {string} name
 * @param {string} file
 * @returns {PackNames|undefined} Undefined when the file cannot be read.
 */
function packNames(name, file) {
    try {
        const { size, mtimeMs } = fs.statSync(file);
        const known = cache.get(file);
        if (known && known.size === size && known.mtimeMs === mtimeMs) return known.pack;
        const stlib = JSON.parse(fs.readFileSync(file, 'utf8'));
        const { manifest } = stlib;
        const upper = (/** @type {any} */ value) => String(value ?? '').toUpperCase();
        const rows = (/** @type {any} */ value) => (Array.isArray(value) ? value : []).filter(Boolean);
        const declared = new Set();
        for (const kind of ['types', 'functionBlocks', 'functions', 'interfaces', 'globals']) {
            for (const row of rows(manifest[kind])) {
                declared.add(upper(row.name));
                declared.add(upper(row.name).replace(/__[A-Z0-9_]+$/, '')); // `T_X__LIBRARY`: the compiler's name for a `T_X` two libraries have
            }
        }
        declared.delete('');
        const members = new Set(rows(manifest.types).filter((t) => t.kind === 'enum').flatMap((t) => rows(t.members).map((m) => upper(m.name))));
        const listed = rows(stlib.dependencies).map((d) => upper(d.name));
        const used = new Set(rows(stlib.chunks).flatMap((c) => rows(c.deps).map((d) => upper(d.library))));
        const pack = {
            name, namespaces: [name, upper(manifest.stNamespace)], declared, members,
            needs: rows(stlib.chunks).length > 0 ? listed.filter((n) => used.has(n)) : listed
        };
        cache.set(file, { size, mtimeMs, pack });
        return pack;
    } catch {
        return undefined;
    }
}

/**
 * The words of ST sources, upper-cased, outside comments and pragmas. Words in strings count: a pack too many costs
 * time only, while a string read wrongly could hide code.
 * @param {string[]} texts
 * @returns {{names: Set<string>, bare: Set<string>, qualified: Set<string>}} `bare`: the words not behind a dot;
 *   `qualified`: `A.X` for each word `X` behind an `A.`, and for the first word of a longer chain.
 */
function usedWords(texts) {
    const [names, bare, qualified] = [new Set(), new Set(), new Set()];
    for (const text of texts) {
        for (const [chain] of blankComments(text, { pragmas: true }).matchAll(/[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*/g)) {
            const parts = chain.toUpperCase().split('.').map((part) => part.trim());
            bare.add(parts[0]);
            parts.forEach((part, i) => {
                names.add(part);
                if (i > 0) qualified.add(`${parts[i - 1]}.${part}`).add(`${parts[0]}.${part}`);
            });
        }
    }
    return { names, bare, qualified };
}

/**
 * The packs a test run needs of those the project has. The referenced libraries and what they need come first; a virtual
 * library, which every project has, is taken only for a name none of them declares or one written with its namespace.
 * @param {Map<string, string>} files Upper-cased pack name → its `.stlib`, as `stubPacksFor` returns them.
 * @param {Set<string>} referenced Upper-cased names of the libraries the project references.
 * @param {string[]} texts The sources and tests of the run.
 * @returns {string[]} Upper-cased pack names, in the order of `files`.
 */
function neededPacks(files, referenced, texts) {
    const { names, bare, qualified } = usedWords(texts);
    /** @type {Map<string, PackNames>} */
    const packs = new Map();
    /** @type {Set<string>} */
    const needed = new Set();
    for (const [name, file] of files) {
        const pack = packNames(name, file);
        if (pack) packs.set(name, pack);
        else needed.add(name); // the compiler says what is wrong with it
    }
    const addWithNeeds = (/** @type {string} */ first, /** @type {Set<string>} */ into) => {
        const queue = [first];
        for (let name = queue.pop(); name; name = queue.pop()) {
            const pack = packs.get(name);
            if (!pack || into.has(name)) continue;
            into.add(name);
            queue.push(...pack.needs);
        }
    };
    const some = (/** @type {Set<string>} */ words, /** @type {Set<string>} */ of) => [...of].some((word) => words.has(word));
    /** @type {Set<string>} */
    const visible = new Set();
    for (const name of packs.keys()) if (referenced.has(name)) addWithNeeds(name, visible);
    const inReach = [...visible].map((name) => /** @type {PackNames} */ (packs.get(name)));
    for (const pack of inReach) {
        if (some(names, pack.declared) || some(bare, pack.members)) addWithNeeds(pack.name, needed);
    }
    for (const pack of packs.values()) {
        if (!VIRTUAL_PACK.test(pack.name) || needed.has(pack.name)) continue;
        const wanted = [...pack.declared].some((word) => names.has(word)
            && (!inReach.some((p) => p.declared.has(word)) || pack.namespaces.some((n) => qualified.has(`${n}.${word}`))));
        if (wanted) addWithNeeds(pack.name, needed);
    }
    return [...files.keys()].filter((name) => needed.has(name));
}

module.exports = { neededPacks, usedWords };
