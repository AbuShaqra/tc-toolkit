/**
 * @file core/stubCatalog.js
 * @description The "PLC Libraries" view's definitions for what the machine has no local data for, read from
 * the library's stub pack (R23, src/core/stubPacks.js).
 *
 * A library's types normally come from the project's `.tmc`, the signature dumps and the `.compiled-library`
 * archives under `_Libraries/` (src/lsp/libsymbols.js). A fresh clone has none of those (they are git-ignored
 * and the archives are the vendor's), so its referenced libraries show "No indexed types". A stub pack holds
 * the same declarations, so what is missing comes from there, marked as a stub: a whole library, or the gaps in
 * one the `.tmc` covers only in part (it lists just the types the project uses). Local data always wins: a stub
 * never changes anything that is known. Once XAE has exported a library (*Update Library Definitions*,
 * `entry.exported`), the stub adds only what that export cannot carry: struct fields, enum values, methods and
 * properties of the types it lists. Every added type, field, method and property is marked.
 *
 * The `.stlib` manifest stores every name upper-cased, so the spelling comes from the pack's own ST source,
 * which the pack ships (the first spelling of each identifier wins).
 *
 * vscode-free, so `test/test_stub_packs.js` runs it under plain Node.
 */

'use strict';

const fs = require('fs');
const { agreedVersions } = require('./stubPacks');

const DIRECTION_SCOPE = { input: 'VAR_INPUT', output: 'VAR_OUTPUT', inout: 'VAR_IN_OUT' };

/** The names of the types, blocks and interfaces a manifest declares itself, upper-cased. */
function declaredTypeNames(manifest) {
    const lists = ['types', 'functionBlocks', 'interfaces'].map((k) => (Array.isArray(manifest[k]) ? manifest[k] : []));
    return new Set(lists.flat().map((t) => String((t && t.name) || '').toUpperCase()));
}

/**
 * Upper-cased identifier → its first spelling in the pack's sources. A type two libraries of one compile both
 * have is named `T_X__LIBRARY` by the compiler: it is spelled `T_X`, when the suffix is the pack's own name or
 * a dependency's and the pack has no type of that whole name.
 * @param {any} stlib
 * @returns {(name: string) => string}
 */
function spellingOf(stlib) {
    /** @type {Map<string, string>} */
    const map = new Map();
    for (const file of Array.isArray(stlib.sources) ? stlib.sources : []) {
        const text = String((file && file.source) || '').replace(/\(\*[\s\S]*?\*\)/g, ' ').replace(/\/\/[^\n]*/g, ' ');
        for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
            const key = m[0].toUpperCase();
            if (!map.has(key)) map.set(key, m[0]);
        }
    }
    // The compiler names a subrange of its own; what the user wrote was its base type.
    for (const t of (stlib.manifest && stlib.manifest.types) || []) {
        const key = String(t.name).toUpperCase();
        if (key.startsWith('__INLINE') && t.kind === 'alias' && t.baseType) map.set(key, map.get(String(t.baseType).toUpperCase()) || String(t.baseType));
    }
    const manifest = stlib.manifest || {};
    const declared = declaredTypeNames(manifest);
    const suffixes = [manifest.name, ...(Array.isArray(stlib.dependencies) ? stlib.dependencies : []).map((d) => d && d.name)]
        .filter(Boolean).map((n) => `__${String(n).replace(/\W/g, '_').toUpperCase()}`);
    return (name) => {
        const key = String(name).toUpperCase();
        const suffix = map.has(key) || declared.has(key) ? undefined : suffixes.find((s) => key.length > s.length && key.endsWith(s));
        const plain = suffix ? String(name).slice(0, -suffix.length) : String(name);
        return map.get(plain.toUpperCase()) || plain;
    };
}

const LEVELS = { pointer_to: 'POINTER TO ', reference_to: 'REFERENCE TO ' };

/** The `POINTER TO` / `REFERENCE TO` levels of a manifest row, outermost first. */
function levelsText(chain) {
    return (Array.isArray(chain) ? chain : []).map((level) => LEVELS[level] || '').join('');
}

/** The text of an array row, which the manifest spells with a name of the compiler's own; '' for any other row. */
function arrayText(v, spell) {
    if (!/^__INLINE_ARRAY/i.test(String(v.type || '')) || !v.elementTypeName || !Array.isArray(v.arrayDimensions)) return '';
    const bounds = v.arrayDimensions.map((d) => `${d.start}..${d.end}`).join(', ');
    return `ARRAY [${bounds}] OF ${levelsText(v.elementReferenceChain)}${typeText(v.elementMaxLength ? { type: v.elementTypeName, maxLength: v.elementMaxLength } : v.elementTypeName, spell)}`;
}

/**
 * A type name as written: `STRING(80)` keeps its length, a qualified name each part's spelling.
 * @param {any} t A manifest type (string) or `{type}` record.
 * @param {(name: string) => string} spell
 */
function typeText(t, spell) {
    if (t && typeof t === 'object') {
        const base = typeText(t.type ?? t.baseType ?? '', spell);
        return t.maxLength ? `${base}(${t.maxLength})` : base;
    }
    return String(t || '').split('.').map(spell).join('.');
}

/** @param {any} v @param {(name: string) => string} spell @param {string} [scope] */
function variable(v, spell, scope) {
    const type = arrayText(v, spell) || typeText(v.maxLength ? v : v.type, spell);
    // One level is in `referenceKind` alone; more are listed in `referenceChain`.
    const ref = levelsText(Array.isArray(v.referenceChain) && v.referenceChain.length > 0 ? v.referenceChain : [v.referenceKind]);
    return { name: spell(v.name), type: ref + type, ...(scope ? { scope } : {}) };
}

/**
 * The modifiers a manifest gives a block, a method or a property; an open one has none. `setAccess` and `getAccess`
 * are an accessor's own.
 * @param {any} m
 * @returns {{access?: string, getAccess?: string, setAccess?: string, abstract?: boolean, final?: boolean}}
 */
function modifiersOf(m) {
    const access = (/** @type {any} */ visibility, /** @type {any} */ internal) => (internal === true ? 'INTERNAL' : /^(?:PRIVATE|PROTECTED)$/.test(String(visibility || '')) ? visibility : '');
    const all = { access: access(m.visibility, m.internal), getAccess: access(m.getVisibility, m.getInternal), setAccess: access(m.setVisibility, m.setInternal), abstract: m.isAbstract === true, final: m.isFinal === true };
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v));
}

/** The modifiers as text: `PROTECTED ABSTRACT`, `SET PRIVATE`; '' for an open member. */
function modifierText(m) {
    return [[m.access, m.abstract && 'ABSTRACT', m.final && 'FINAL'].filter(Boolean).join(' '),
        m.getAccess && `GET ${m.getAccess}`, m.setAccess && `SET ${m.setAccess}`].filter(Boolean).join(' · ');
}

/** The modifiers of a view's or registry's member, to copy it with them. */
function copyModifiers(m) {
    return Object.fromEntries(['access', 'getAccess', 'setAccess', 'abstract', 'final'].filter((k) => m[k]).map((k) => [k, m[k]]));
}

/** @param {any} m @param {(name: string) => string} spell */
function method(m, spell) {
    const ret = m.returnType && typeof m.returnType === 'object' ? m.returnType.type : m.returnType;
    return {
        name: spell(m.name),
        params: (m.parameters || []).map((p) => variable(p, spell, DIRECTION_SCOPE[p.direction] || 'VAR_INPUT')),
        ...(ret ? { returnType: typeText(ret, spell) } : {}),
        ...modifiersOf(m)
    };
}

/**
 * The view's type list for one `.stlib`, in the shape `custom/libraries` answers with.
 * @param {any} stlib A parsed `.stlib`.
 * @returns {Array<Object>}
 */
function stlibTypes(stlib) {
    const manifest = (stlib && stlib.manifest) || {};
    const spell = spellingOf(stlib);
    const types = [];
    for (const fb of manifest.functionBlocks || []) {
        types.push({
            name: spell(fb.name),
            kind: 'fb',
            ...modifiersOf({ isAbstract: fb.isAbstract, isFinal: fb.isFinal }),
            members: [
                ...(fb.inputs || []).map((v) => variable(v, spell, 'VAR_INPUT')),
                ...(fb.outputs || []).map((v) => variable(v, spell, 'VAR_OUTPUT')),
                ...(fb.inouts || []).map((v) => variable(v, spell, 'VAR_IN_OUT'))
            ],
            methods: (fb.methods || []).map((m) => method(m, spell)),
            properties: (fb.properties || []).map((p) => ({ name: spell(p.name), ...modifiersOf(p) })),
            ...(typeof fb.extends === 'string' && fb.extends ? { extendsType: spell(fb.extends.split('.').pop()) } : {})
        });
    }
    for (const fn of manifest.functions || []) {
        types.push({
            name: spell(fn.name),
            kind: 'function',
            returnType: typeText(fn.returnType, spell),
            members: (fn.parameters || []).map((p) => variable(p, spell, DIRECTION_SCOPE[p.direction] || 'VAR_INPUT'))
        });
    }
    for (const itf of manifest.interfaces || []) {
        types.push({ name: spell(itf.name), kind: 'interface', members: [], methods: (itf.methods || []).map((m) => method(m, spell)) });
    }
    for (const t of manifest.types || []) {
        if (t.kind === 'enum') {
            types.push({ name: spell(t.name), kind: 'enum', members: (t.members || []).map((v) => ({ name: spell(v.name), type: v.value === undefined ? '' : String(v.value) })) });
        } else if (t.kind === 'struct' || t.kind === 'union') {
            types.push({ name: spell(t.name), kind: 'struct', members: (t.fields || t.members || []).map((f) => variable(f, spell)) });
        } else {
            types.push({ name: spell(t.name), kind: 'opaque', members: [], ...(t.baseType ? { returnType: typeText(t, spell) } : {}) });
        }
    }
    // The compiler's own helper names (`__INLINE_…`), which the local catalog leaves out too.
    return types.filter((t) => !t.name.startsWith('__'));
}

/**
 * One locally known type with its gaps filled from the same type in the stub: an empty list of fields, methods
 * or properties, a missing return type, and the parameters of a method known only by name. What is added is
 * marked `stub: true`.
 * @param {any} local
 * @param {any} stub
 * @param {boolean} exported Whether XAE exported the library: a function's or function block's parameters and
 *   return type are then known, so an empty list is a fact and not a gap.
 * @returns {any} `local` itself when there was nothing to fill; else a copy marked `stub: 'part'`.
 */
function fillType(local, stub, exported) {
    // The same name for another kind of thing is not the same type; an `opaque` or `pou` one is known by name only.
    if (local.kind !== stub.kind && local.kind !== 'opaque' && local.kind !== 'pou') return local;
    const out = { ...local };
    let filled = false;
    const signatureKnown = exported && (local.kind === 'fb' || local.kind === 'function');
    for (const list of signatureKnown ? ['methods', 'properties'] : ['members', 'methods', 'properties']) {
        if ((local[list] || []).length === 0 && (stub[list] || []).length > 0) {
            out[list] = stub[list].map((item) => ({ ...item, stub: true }));
            filled = true;
        }
    }
    // A function's return type, or the type an alias stands for.
    if (!signatureKnown && !local.returnType && stub.returnType) {
        out.returnType = stub.returnType;
        filled = true;
    }
    if (!exported && !local.extendsType && stub.extendsType) {
        out.extendsType = stub.extendsType;
        filled = true;
    }
    if ((local.methods || []).some((m) => !Array.isArray(m.params))) {
        const byName = new Map((stub.methods || []).map((m) => [m.name.toUpperCase(), m]));
        out.methods = local.methods.map((m) => {
            const known = Array.isArray(m.params) ? null : byName.get(String(m.name).toUpperCase());
            if (!known) return m;
            filled = true;
            return { ...m, params: known.params, returnType: m.returnType || known.returnType, stub: true };
        });
    }
    // No other source of the catalog says a member's access.
    for (const list of ['methods', 'properties']) {
        const marked = new Map((stub[list] || []).map((m) => [m.name.toUpperCase(), copyModifiers(m)]));
        if (!(out[list] || []).some((m) => Object.keys(copyModifiers(m)).length === 0 && Object.keys(marked.get(String(m.name).toUpperCase()) || {}).length > 0)) continue;
        out[list] = out[list].map((m) => ({ ...(marked.get(String(m.name).toUpperCase()) || {}), ...m }));
        filled = true;
    }
    if (stub.abstract || stub.final) Object.assign(out, copyModifiers(stub));
    return filled ? { ...out, kind: stub.kind, stub: 'part' } : local;
}

/**
 * A partly known library's types with what its stub adds.
 * @param {Array<any>} local
 * @param {Array<any>} stubs
 * @param {boolean} exported Whether XAE exported the library: its list of types is then complete.
 * @returns {{types: Array<any>, filled: number}} `filled` counts the types added or completed.
 */
function fillTypes(local, stubs, exported) {
    const byName = new Map(stubs.map((t) => [t.name.toUpperCase(), t]));
    let filled = 0;
    const types = local.map((type) => {
        const key = String(type.name).toUpperCase();
        const stub = byName.get(key);
        byName.delete(key);
        const result = stub ? fillType(type, stub, exported) : type;
        if (result !== type) filled++;
        return result;
    });
    for (const stub of exported ? [] : byName.values()) {
        types.push({ ...stub, stub: 'all' });
        filled++;
    }
    return { types, filled };
}

/**
 * Fill each catalog entry from its stub pack: all of it when the machine knows none of its
 * types (`stub.partial` false), else only the gaps. Returns a new array; an entry with nothing to fill, or no
 * pack, comes back as it was.
 * @param {Array<Object>} catalog `custom/libraries` entries ({namespace, title, include, types …}).
 * @param {Map<string, string>} files Upper-cased pack name → `.stlib` path (stubPacksFor's `files`).
 * @param {Map<string, string>} [versions] Upper-cased pack name → the library version it describes (stubPacksFor's
 *   `versions`); `stub.libraryVersion` is '' where it is not known.
 * @returns {Array<Object>}
 */
function withStubTypes(catalog, files, versions = new Map()) {
    /** @type {Map<string, {types: Array<Object>, version: string}|null>} */
    const parsed = new Map();
    const typesFor = (file) => {
        if (!parsed.has(file)) {
            try {
                const stlib = JSON.parse(fs.readFileSync(file, 'utf8'));
                parsed.set(file, { types: stlibTypes(stlib), version: String((stlib.manifest && stlib.manifest.version) || '') });
            } catch {
                parsed.set(file, null);
            }
        }
        return parsed.get(file);
    };
    return catalog.map((entry) => {
        const local = entry.types || [];
        const exported = entry.exported === true;
        for (const name of [entry.title, entry.include, entry.namespace]) {
            const key = String(name || '').trim().toUpperCase();
            const file = files.get(key);
            const pack = file ? typesFor(file) : null;
            if (!pack || pack.types.length === 0) continue;
            // Only for a pack of the library's own name: one found by the placeholder's name or the namespace may
            // be of another library, whose versions say nothing about this one's.
            const ownName = key === String(entry.title || '').trim().toUpperCase();
            const stub = { packVersion: pack.version, libraryVersion: (ownName && versions.get(key)) || '' };
            if (local.length === 0) return { ...entry, types: pack.types, stub: { ...stub, partial: false } };
            const { types, filled } = fillTypes(local, pack.types, exported);
            return filled > 0 ? { ...entry, types, stub: { ...stub, partial: true } } : entry;
        }
        return entry;
    });
}

/**
 * The upper-cased names a catalog's libraries could match a pack by.
 * @param {Array<Object>} catalog
 * @returns {Set<string>}
 */
function catalogLibraryNames(catalog) {
    const names = new Set();
    for (const entry of catalog) {
        for (const name of [entry.title, entry.include, entry.namespace]) {
            const n = String(name || '').trim().toUpperCase();
            if (n) names.add(n);
        }
    }
    return names;
}

/**
 * The version of each library a catalog's projects use, by the library's own name, where they agree.
 * @param {Array<Object>} catalog
 * @returns {Map<string, string>} Upper-cased title → version.
 */
function catalogLibraryVersions(catalog) {
    return agreedVersions(catalog.map((entry) => [entry.title, String(entry.version || '')]));
}

module.exports = { modifierText, copyModifiers, stlibTypes, fillTypes, withStubTypes, catalogLibraryNames, catalogLibraryVersions };
