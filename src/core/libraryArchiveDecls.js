'use strict';

/**
 * @file core/libraryArchiveDecls.js
 * @description Declarations for Build/Compile Project from the installed `.library` archives.
 *
 * A `.library` archive holds the library's ST declarations, so a library installed as one is declared from it
 * (the reading a local stub pack is written from), not from the signatures dump: the dump has the parameters of a
 * block but not its base, interfaces, methods, properties or own variables, which a project block that extends it
 * uses. A compiled library's archive is not read here. Implementation bodies and comments are never read.
 */

const fs = require('fs');
const { readLibrary, recordsLibrary, compareVersions } = require('./libraryFormat');
const { workspaceLibraryReferences, matchLibraryArchives, referencedLibraries } = require('./libraryArchiveSignatures');
const { plainLiteral, integerText } = require('./stLiterals');

/** @typedef {import('../libraryDecls').RawDecl} RawDecl */
/** @typedef {import('../libraryDecls').RawMember} RawMember */

const IDENT = /^[A-Za-z_]\w*$/;

/** @type {Map<string, {identity: string, records: any}>} archive file → its records, for one `size:mtime` */
const recordsCache = new Map();

/**
 * An archive's records with everything a project can use of them, also by extending a block.
 * @param {string} file
 * @returns {any} As libraryFormat.recordsLibrary returns; shared, not to be changed.
 */
function readArchiveRecords(file) {
    const stat = fs.statSync(file);
    const identity = `${stat.size}:${stat.mtimeMs}`;
    const cached = recordsCache.get(file);
    if (cached && cached.identity === identity) return cached.records;
    const records = recordsLibrary(readLibrary(file), { derivable: true, access: true });
    recordsCache.set(file, { identity, records });
    return records;
}

/** `T(Name := 1)`, the type of a variable with init arguments, as `T`; any other type unchanged. */
function withoutInitArguments(type) {
    const text = String(type || '').trim();
    const m = /^([A-Za-z_][\w.]*)\s*\((.*)\)$/s.exec(text);
    return m && !/^W?STRING$/i.test(m[1]) && !/^[^'"]*\.\./.test(m[2]) ? m[1] : text;
}

/** The integer constants a block's types may name (an array bound): its own and its bases', by lower-cased name. */
function blockConstants(record, records) {
    /** @type {Map<string, string>} */
    const values = new Map();
    const seen = new Set();
    for (let d = record; d && !seen.has(d);) {
        seen.add(d);
        for (const c of d.constants || []) {
            const value = integerText(c.default);
            const key = String(c.name).toLowerCase();
            if (value && !values.has(key)) values.set(key, value);
        }
        const base = records.entries.get(String(d.extends || '').split('.').pop().trim().toUpperCase());
        d = base && base.record;
    }
    return values;
}

/**
 * The declarations of one library from its archive's records, and every name they hold. An `INTERNAL` symbol is
 * declared only when another declaration needs it (`topLevel` false).
 * @param {{entries: Map<string, any>, globals: any[], lists?: Map<string, any>}} records
 * @param {{library: string, namespace: string}} o The library's title, and the namespace the project references it under.
 * @returns {{decls: RawDecl[], names: string[]}}
 */
function archiveDeclarations(records, o) {
    /** @type {RawDecl[]} */
    const decls = [];
    /** @type {string[]} */
    const names = [];
    const add = (/** @type {any} */ entry, /** @type {any} */ d) => decls.push({ ...d, origin: 'archive', topLevel: !entry.internal, library: o.library, namespace: o.namespace });
    for (const entry of records.entries.values()) {
        const d = entry && entry.record;
        if (!d || !IDENT.test(String(d.name || ''))) continue;
        names.push(d.name);
        const constants = blockConstants(d, records);
        const typeOf = (/** @type {any} */ type) => {
            const text = withoutInitArguments(type);
            if (constants.size === 0 || !/[[(]/.test(text)) return text;
            // A plain name: not a part of a qualified one, but `..` may stand beside it
            return text.replace(/(?<!\w|(?<!\.)\.)[A-Za-z_]\w*(?!\w|\.(?!\.)|\s*\()/g, (n) => constants.get(n.toLowerCase()) || n);
        };
        const rows = (/** @type {any[]} */ list, /** @type {string} */ scope) => (list || []).filter((r) => r && IDENT.test(r.name) && String(r.type || '').trim()).map((r) => ({
            name: r.name, type: typeOf(r.type), scope, value: scope === 'VAR_INPUT' || !scope ? plainLiteral(r.default) : '',
            ...(scope === 'VAR_INPUT' ? { optional: !!String(r.default || '').trim() } : {}), ...(r.constant ? { constant: true } : {}), ...(r.anyConstant ? { anyConstant: true } : {}), ...(r.at === undefined ? {} : { at: r.at })
        }));
        // In the order the library declares them
        const params = (/** @type {any} */ p) => [...rows(p.inputs, 'VAR_INPUT'), ...rows(p.outputs, 'VAR_OUTPUT'), ...rows(p.in_out, 'VAR_IN_OUT')]
            .map((r, i) => ({ r, at: r.at === undefined ? i : r.at })).sort((a, b) => a.at - b.at).map(({ r: { at, ...r } }) => r);
        const access = (/** @type {any} */ m) => Object.fromEntries(['visibility', 'getVisibility', 'setVisibility', 'abstract', 'final'].filter((k) => m[k]).map((k) => [k, m[k]]));
        const members = () => ({
            methods: (d.methods || []).filter((/** @type {any} */ m) => IDENT.test(m.name)).map((/** @type {any} */ m) => ({ name: m.name, returnType: typeOf(m.returns), params: params(m), ...access(m) })),
            properties: (d.properties || []).filter((/** @type {any} */ p) => IDENT.test(p.name)).map((/** @type {any} */ p) => ({ name: p.name, type: typeOf(p.type), get: p.get !== false, set: !!p.set, ...access(p) }))
        });
        const bases = String(d.extends || '').split(',').map((b) => b.trim()).filter(Boolean);
        if (d.kind === 'FUNCTION_BLOCK') {
            add(entry, { kind: 'fb', name: d.name, ...access({ abstract: d.abstract, final: d.final }), ioComplete: true, io: params(d), ...members(), actions: (d.actions || []).slice(), extendsType: bases[0] || '', implementsTypes: d.implements || [],
                locals: [...rows((d.constants || []).map((/** @type {any} */ c) => ({ ...c, constant: true })), ''), ...rows(d.locals, '')] });
        } else if (d.kind === 'FUNCTION') {
            add(entry, { kind: 'function', name: d.name, io: params(d), returnType: String(d.returns || '') });
        } else if (d.kind === 'INTERFACE') {
            add(entry, { kind: 'interface', name: d.name, ...members(), implementsTypes: bases });
        } else if (d.kind === 'struct' || d.kind === 'union') {
            add(entry, { kind: 'struct', name: d.name, union: d.kind === 'union', members: rows(d.fields, ''), extendsType: bases[0] || '' });
        } else if (d.kind === 'enum') {
            const values = (d.values || []).filter((/** @type {any} */ v) => IDENT.test(v.name)).map((/** @type {any} */ v) => ({ name: v.name, value: integerText(v.value) }));
            // An expression's value is not known, nor are those counted on from it: another source may have them
            if (values.every((/** @type {any} */ v) => v.value)) add(entry, { kind: 'enum', name: d.name, baseType: String(d.base || ''), qualifiedOnly: !!entry.qualified_only, values });
            else names.push(...values.map((/** @type {any} */ v) => v.name));
        } else if (d.kind === 'alias') {
            add(entry, { kind: 'alias', name: d.name, baseType: String(d.base || '').split(':=')[0].trim() });
        }
    }
    /** @type {Map<string, any[]>} */
    const lists = new Map();
    for (const g of records.globals || []) {
        if (!g || !IDENT.test(String(g.name || '')) || !IDENT.test(String(g.list || '')) || !String(g.type || '').trim()) continue;
        lists.set(g.list, [...(lists.get(g.list) || []), g]);
    }
    for (const [name, all] of lists) {
        const list = (records.lists && records.lists.get(name.toUpperCase())) || {};
        names.push(name);
        add(list, { kind: 'gvl', name, qualifiedOnly: !!list.qualified_only,
            members: all.map((g) => ({ name: g.name, type: withoutInitArguments(g.type), value: plainLiteral(g.value), constant: !!g.constant })) });
    }
    // Not a block's own variables: outside the blocks that extend it they are no library names
    for (const d of decls) {
        names.push(...(d.actions || []));
        for (const l of [d.io, d.members, d.methods, d.properties, d.values]) for (const x of l || []) names.push(x.name);
    }
    return { decls, names };
}

/**
 * The declarations of every library the project references that is installed as a `.library` archive. An
 * archive that cannot be read is left out, so the other sources serve for its library; so is one older than an
 * installed compiled version, when the reference takes the newest.
 * @param {string} projectDir
 * @param {Array<any>} libraries The installed store's entries, of every format (libraryReferences.installedLibraryKnowledge).
 * @param {(file: string) => any} [read] Default readArchiveRecords.
 * @returns {Array<{library: string, namespace: string, decls: RawDecl[], names: string[]}>}
 */
function projectArchiveDeclarations(projectDir, libraries, read = readArchiveRecords) {
    if (!projectDir || !Array.isArray(libraries) || libraries.length === 0) return [];
    const out = [];
    for (const { ref, archive } of matchLibraryArchives(workspaceLibraryReferences(projectDir), libraries).covered) {
        const pinned = ref.version && ref.version !== '*';
        if (!pinned && referencedLibraries(ref, libraries).some((m) => compareVersions(m.version, archive.version) > 0)) continue;
        const library = ref.title;
        const namespace = ref.namespace || archive.namespace || '';
        try { out.push({ library, namespace, ...archiveDeclarations(read(archive.file), { library, namespace }) }); } catch (e) { /* the dump and the .tmc serve */ }
    }
    return out;
}

module.exports = { archiveDeclarations, projectArchiveDeclarations, readArchiveRecords };
