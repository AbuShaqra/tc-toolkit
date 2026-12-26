'use strict';

/**
 * @file core/stubPackDecls.js
 * @description Declarations for Build/Compile Project from the downloaded stub packs.
 *
 * A pack (`.stlib`) holds the Structured Text it was compiled from: declarations only, every body empty. It is
 * read into the record shape of libraryFormat.recordsLibrary, so libraryArchiveDecls.archiveDeclarations writes
 * both. A pack may leave members out and may describe another version of the library than the project uses, so
 * its declarations only fill what no other source gives (libraryDecls.applyPackDeclarations).
 */

const { StDeclarationParser, stPragmaAttrs } = require('./libraryFormat');
const { archiveDeclarations } = require('./libraryArchiveDecls');

/** @typedef {import('../libraryDecls').RawDecl} RawDecl */

const IDENT = /^[A-Za-z_]\w*$/;
/** The comment a pack writes before a global list, with the list's name in the library. */
const ACCESS = /^(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL)$/;
const LIST_NAME = /^\(\*\s*Global list:\s*(.*?)\s*\*\)$/;

/**
 * The records of a pack's source text.
 * @param {string} text
 * @param {string} listName The list for the globals whose own list has no name a declaration can have.
 * @returns {{entries: Map<string, any>, globals: any[], lists: Map<string, any>}}
 */
function packRecords(text, listName) {
    /** @type {Map<string, any>} */
    const entries = new Map();
    /** @type {Map<string, any>} */
    const lists = new Map();
    /** @type {any[]} */
    const globals = [];
    const parser = new StDeclarationParser(text);
    /** @type {any} the block or interface whose members follow */
    let owner = null;
    /** @type {any} the property whose accessors follow */
    let property = null;
    // The packs published so far write VAR_IN_OUT CONSTANT without CONSTANT
    const params = (/** @type {any} */ d) => ({ inputs: d.sections.inputs, outputs: d.sections.outputs, in_out: d.sections.in_out.map((/** @type {any} */ r) => ({ ...r, anyConstant: true })) });
    // and the in-outs last, wherever the library has them: a positional argument would go to the wrong one
    const orderLost = (/** @type {any} */ d) => d.sections.in_out.length > 0 && d.sections.inputs.length + d.sections.outputs.length > 0;
    /** The access, ABSTRACT and FINAL of a declaration; a pack made before 0.11.0 writes none. */
    const marks = (/** @type {any} */ d) => {
        const mods = /** @type {string[]} */ (d.mods || []);
        const visibility = mods.find((m) => ACCESS.test(m));
        return { ...(visibility ? { visibility } : {}), ...(mods.includes('ABSTRACT') ? { abstract: true } : {}), ...(mods.includes('FINAL') ? { final: true } : {}) };
    };
    /** The access an accessor has of its own (`SET PRIVATE`); the parser stands behind GET or SET. */
    const accessorAccess = () => {
        const next = parser.toks[parser.i];
        const own = next && next.type === 'ident' ? next.value.toUpperCase() : '';
        return ACCESS.test(own) ? own : '';
    };
    const add = (/** @type {any} */ record, marked = false) => entries.set(record.name.toUpperCase(), { name: record.name, ...(marked ? { qualified_only: true } : {}), record });
    while (parser.i < parser.toks.length) {
        const start = parser.i;
        const { comments } = parser.collect();
        const token = parser.toks[parser.i];
        if (!token) break;
        const word = token.type === 'ident' ? token.value.toUpperCase() : '';
        if (!/^(?:TYPE|VAR_GLOBAL|METHOD|PROPERTY|FUNCTION|FUNCTION_BLOCK|INTERFACE)$/.test(word)) {
            parser.i++;
            if (word === 'END_FUNCTION_BLOCK' || word === 'END_INTERFACE') owner = null;
            else if (word === 'END_PROPERTY') property = null;
            else if (property && (word === 'GET' || word === 'SET')) {
                const own = accessorAccess();
                Object.assign(property, word === 'GET' ? { get: true, ...(own ? { getVisibility: own } : {}) } : { set: true, ...(own ? { setVisibility: own } : {}) });
            }
            else if (owner && word === 'ACTION') {
                const name = parser.readIdent();
                if (name && owner.actions) owner.actions.push(name.value);
            }
            continue;
        }
        parser.i = start; // with its pragmas
        const d = parser.parseDeclaration();
        if (!d) continue;
        if (d.kind === 'METHOD') {
            if (owner && !orderLost(d)) owner.methods.push({ name: d.name, ...params(d), returns: d.returns, ...marks(d) });
        } else if (d.kind === 'PROPERTY') {
            property = { name: d.name, type: d.type, get: false, set: false, ...marks(d) };
            if (owner) owner.properties.push(property);
        } else if (d.kind === 'GLOBAL') {
            const own = (LIST_NAME.exec(String(comments[comments.length - 1] || '').trim()) || [])[1] || '';
            const list = IDENT.test(own) ? own : listName;
            if (!lists.has(list.toUpperCase())) lists.set(list.toUpperCase(), { name: list, qualified_only: stPragmaAttrs(d.pragmas).has('qualified_only') });
            for (const v of d.vars) globals.push({ name: v.name, type: v.type, value: v.default || '', constant: !!v.constant, list });
        } else if (d.kind === 'TYPE') {
            add({ name: d.name, kind: d.shape, base: d.base, extends: d.extends, fields: d.fields, values: d.values },
                d.shape === 'enum' && stPragmaAttrs(d.pragmas).has('qualified_only'));
        } else {
            const record = { name: d.name, kind: d.kind, extends: d.extends, implements: d.implements, ...params(d), returns: d.returns, methods: [], properties: [], ...marks(d),
                ...(d.kind === 'FUNCTION_BLOCK' ? { locals: d.sections.locals, constants: d.sections.constants, actions: [] } : {}) };
            if (d.kind !== 'FUNCTION' || !orderLost(d)) add(record);
            owner = d.kind === 'FUNCTION' ? null : record;
        }
    }
    return { entries, globals, lists };
}

/**
 * The declarations of one pack; none may be used where another source has the symbol.
 * @param {{entries: Map<string, any>, globals: any[], lists: Map<string, any>}} records
 * @param {{library: string, namespace: string}} o As the project references the library.
 * @returns {RawDecl[]}
 */
function packDeclarations(records, o) {
    return archiveDeclarations(records, o).decls.map((d) => ({ ...d, origin: 'pack', ioComplete: false }));
}

module.exports = { packRecords, packDeclarations };
