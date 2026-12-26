/**
 * @file libraryStubs.js
 * @description The lowest layer of a project's library registry: the declarations of its referenced
 * libraries' stub packs (R23, src/core/stubPacks.js), for completion and the syntax check.
 *
 * The `.tmc`, the signature dumps and the archives (libsymbols.js) describe a library only where this machine
 * has them, so without them `Tc2_Drive.` offers nothing and a library type is reported as unknown. The packs
 * fill that. Three rules:
 *
 *  - **Only what the project references, plus the virtual type-system family.** A pack is applied through the
 *    project's own library catalog (its `.plcproj`); the packs a referenced one depends on are not. The
 *    `Tc3_GlobalTypes_*` packs are the exception: a `.plcproj` never references them, so they are applied
 *    straight from the pack list (R33). Their namespace is known to the syntax check and served by member
 *    completion (`GLOBAL.`/`MC.`), but it is not a browsable namespace: `getLibraryNamespaces` and the
 *    Libraries view are unchanged.
 *  - **Real data wins.** The gaps are filled by the same code the Libraries view uses (core/stubCatalog.js),
 *    and the layer is kept apart from the registry's own maps, so the view still tells a stub from the rest.
 *  - **A stub never makes an error.** It may describe another version, so its nodes are library nodes like
 *    every other (`external`, `membersComplete: false`): they make names known and flag nothing.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { copyModifiers } = require('../core/accessModifiers');
const { stlibTypes, fillTypes } = require('../core/stubCatalog');
const { libRegistryFor, ensureLibraryRegistry, getLibraryCatalog } = require('./libsymbols');
const { addKnownLibraryNamespace, globalTypesNamespace } = require('./libraries');

/**
 * The virtual type-system family (`Tc3_GlobalTypes_Global`, `_MC`, …): XAE creates these libraries in
 * every project and a `.plcproj` never references one, so they never reach the project's library catalog.
 */
const VIRTUAL_PACK = /^Tc3_GlobalTypes_/i;

/**
 * @typedef {{types: Array<any>, globals: Array<string>}} PackContent
 * @type {Map<string, {stamp: string, content: PackContent|null}>} Pack path → its content; a pack is shared by
 *   every project that references it and read again only when the file changed.
 */
const packCache = new Map();

/** @param {string} file @returns {PackContent|null} */
function readPack(file) {
    try {
        const stat = fs.statSync(file);
        const stamp = `${stat.size}:${stat.mtimeMs}`;
        const hit = packCache.get(file);
        if (hit && hit.stamp === stamp) return hit.content;
        let content = null;
        try {
            const stlib = JSON.parse(fs.readFileSync(file, 'utf8'));
            content = {
                types: stlibTypes(stlib),
                globals: ((stlib.manifest && stlib.manifest.globals) || []).map((g) => String(g.name || '')).filter(Boolean)
            };
        } catch { /* an unreadable pack adds nothing */ }
        packCache.set(file, { stamp, content });
        return content;
    } catch {
        return null;
    }
}

/** A view type as the registry's LibraryType (an enum's members marked the way the parser marks them). */
function toLibraryType(type, namespace) {
    return {
        name: type.name,
        kind: type.kind,
        namespace,
        returnType: type.returnType || '',
        extendsType: type.extendsType || '',
        members: (type.members || []).map((m) => (type.kind === 'enum'
            ? { name: m.name, type: 'Enum', scope: 'ENUM' }
            : { name: m.name, type: m.type || '', scope: m.scope || '' })),
        methods: (type.methods || []).map((m) => ({ name: m.name, returnType: m.returnType || '', params: m.params || [], ...copyModifiers(m) })),
        properties: (type.properties || []).map((p) => ({ name: p.name, ...copyModifiers(p) }))
    };
}

/**
 * The ST namespace a virtual pack provides, taken from the pack's own file name where it keeps TwinCAT's
 * spelling (`Tc3_GlobalTypes_TcLine` → `TcLine`), else from the upper-cased `files` key. The pack's manifest
 * `namespace`/`stNamespace` is the library name, not the ST namespace. '' when the name is not the family.
 * @param {string} name Upper-cased pack name (`files` key).
 * @param {string} file The pack's `.stlib` path.
 * @returns {string}
 */
function virtualNamespace(name, file) {
    return globalTypesNamespace(path.basename(file).replace(/\.stlib$/i, '')) || globalTypesNamespace(name);
}

/**
 * Rebuilds one project's stub layer.
 * @param {Object} index The project's symbol index.
 * @param {Map<string, string>} files Upper-cased pack name → `.stlib` path. Empty clears the layer.
 * @returns {number} How many types the layer holds.
 */
function applyLibraryStubs(index, files) {
    const reg = ensureLibraryRegistry(index);
    const layer = { types: new Map(), namespaces: new Map(), symbols: new Map(), enumValues: new Set() };
    reg.stubs = layer;
    for (const entry of files.size > 0 ? getLibraryCatalog(index) : []) {
        const file = [entry.title, entry.include, entry.namespace]
            .map((name) => files.get(String(name || '').split(',')[0].trim().toUpperCase())).find(Boolean);
        const pack = file ? readPack(file) : null;
        if (!pack || !entry.namespace) continue;
        const nsKey = entry.namespace.toLowerCase();
        const bucket = layer.namespaces.get(nsKey) || new Map();
        layer.namespaces.set(nsKey, bucket);
        const bases = new Map(pack.types.map((t) => [t.name.toLowerCase(), t.extendsType || '']));
        const known = new Set(entry.types || []);
        for (const type of fillTypes(entry.types || [], pack.types, entry.exported === true).types) {
            const key = type.name.toLowerCase();
            const base = type.extendsType || bases.get(key) || ''; // an export does not say what a block extends
            if (!type.stub && base === (type.extendsType || '') && known.has(type)) continue; // nothing new, no modifier either
            const record = toLibraryType({ ...type, extendsType: base }, entry.namespace);
            if (!bucket.has(key)) bucket.set(key, record);
            // Unqualified, a name something local describes stays that: only the record filled just now, which
            // came from this namespace, a bare name nobody could attribute, or one known from a contents list gives way.
            const real = reg.typeSystemTypes.get(key);
            const own = !real || String(real.namespace || '').toLowerCase() === nsKey || (!real.namespace && real.kind === 'opaque') || real.contents === true;
            if (own && !layer.types.has(key)) layer.types.set(key, record);
        }
        // Every name the pack declares is known to the syntax check, also one the local export left out.
        for (const type of pack.types) {
            layer.symbols.set(type.name.toLowerCase(), type.name);
            if (type.kind === 'enum') for (const v of type.members || []) layer.enumValues.add(v.name.toLowerCase());
        }
        for (const name of pack.globals) layer.symbols.set(name.toLowerCase(), name);
    }
    // The virtual type-system packs are never in the catalog (a `.plcproj` does not reference them), so they
    // are applied straight from `files`. Their namespace joins the known (type-system) registry and is served
    // by member completion, but never the browsable catalog. Real data wins exactly as in the catalog loop.
    for (const [name, file] of files) {
        if (!VIRTUAL_PACK.test(name)) continue;
        const namespace = virtualNamespace(name, file);
        if (!namespace) continue;
        const pack = readPack(file);
        if (!pack) continue;
        addKnownLibraryNamespace(namespace, index);
        const nsKey = namespace.toLowerCase();
        const bucket = layer.namespaces.get(nsKey) || new Map();
        layer.namespaces.set(nsKey, bucket);
        for (const type of pack.types) {
            const key = type.name.toLowerCase();
            const record = toLibraryType(type, namespace);
            const real = reg.typeSystemTypes.get(key);
            const own = !real || String(real.namespace || '').toLowerCase() === nsKey || (!real.namespace && real.kind === 'opaque') || real.contents === true;
            // The same guard for both maps: a name a real type already owns stays that type's, also in a
            // qualified lookup (`GLOBAL.ST_X`), which reads the bucket before the bare map.
            if (own && !bucket.has(key)) bucket.set(key, record);
            if (own && !layer.types.has(key)) layer.types.set(key, record);
        }
        // Every name the pack declares is known to the syntax check, as for a referenced library.
        for (const type of pack.types) {
            layer.symbols.set(type.name.toLowerCase(), type.name);
            if (type.kind === 'enum') for (const v of type.members || []) layer.enumValues.add(v.name.toLowerCase());
        }
        for (const global of pack.globals) layer.symbols.set(global.toLowerCase(), global);
    }
    // A library node a document registered earlier was built from the old layer; the next sync makes it anew.
    for (const key of Object.keys(index)) if (index[key] && index[key].external) delete index[key];
    return layer.types.size;
}

/**
 * The types of the project's referenced libraries that a program can name, each once per namespace.
 * @param {Object} [index]
 * @returns {Array<{name: string, kind: string, namespace: string}>}
 */
function referencedLibraryTypes(index) {
    const reg = libRegistryFor(index);
    const out = [];
    const namespaces = new Set([...reg.typeSystemNamespaces.keys(), ...(reg.stubs ? reg.stubs.namespaces.keys() : [])]);
    for (const nsKey of namespaces) {
        const namespace = reg.namespaceNames.get(nsKey);
        if (!namespace) continue; // not a library this project references
        const seen = new Set();
        const stubs = (reg.stubs && reg.stubs.namespaces.get(nsKey)) || new Map();
        // The stub layer's record first: for a type known by name only it carries the kind.
        for (const type of [...stubs.values(), ...(reg.typeSystemNamespaces.get(nsKey) || [])]) {
            const key = type.name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ name: type.name, kind: type.kind, namespace });
        }
    }
    return out;
}

module.exports = { applyLibraryStubs, referencedLibraryTypes };
