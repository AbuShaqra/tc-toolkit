/**
 * @file completion/libraryKinds.js
 * @description How a library's types are shown in a completion list, shared by the two places that offer them:
 * after the namespace (memberAccess.js) and without it (sources.js). Its own file because those two modules
 * already depend on each other through features/core.js.
 */

'use strict';

const { modifierText } = require('../../core/accessModifiers');

/** LSP CompletionItemKind per `.tmc` type kind (Class / Struct / Enum / Interface). */
const LIB_KIND_ITEM = {
    fb: { kind: 7, label: 'Function Block' },
    struct: { kind: 22, label: 'Struct' },
    enum: { kind: 13, label: 'Enum' },
    interface: { kind: 8, label: 'Interface' },
    function: { kind: 3, label: 'Function' },
    // What a library's contents list cannot tell apart (lsp/browserCache.js).
    pou: { kind: 7, label: 'Function or Function Block' },
    dut: { kind: 22, label: 'Data Type' },
    gvl: { kind: 9, label: 'Global Variable List' }
};

/** Names a library keeps for itself by its own convention (`mc_internal_…`, `FW_…`, `_…`): ranked last. */
const LIB_INTERNAL_NAME = /^(?:_|FW_)|internal/i;

/**
 * What an archive's string table holds besides the library's own names: the keys of its project information and
 * the words of its declarations. Left out after the namespace, where no contents list says what the library declares.
 */
const ARCHIVE_NOISE = new Set(['author', 'company', 'copyright', 'defaultnamespace', 'description', 'docformat', 'islibrary', 'librarycategories',
    'librarycategoryids', 'placeholder', 'project', 'released', 'title', 'version', 'var', 'var_input', 'var_output', 'var_in_out', 'var_global',
    'var_temp', 'var_stat', 'var_inst', 'constant', 'persistent', 'retain', 'end_var', 'end_struct', 'end_type', 'end_union', 'struct', 'type', 'union',
    'function', 'function_block', 'method', 'property', 'interface', 'program', 'extends', 'implements', 'abstract', 'final', 'public', 'private',
    'protected', 'internal', 'array', 'of', 'pointer', 'reference', 'to']);

/**
 * Whether a project may name a library's method or property. One of which no source says the access is offered.
 * @param {any} m
 * @param {boolean} derived In a block that extends the member's own.
 */
function projectMayUse(m, derived) {
    const open = (/** @type {string|undefined} */ access) => access !== 'PRIVATE' && access !== 'INTERNAL' && (access !== 'PROTECTED' || derived);
    return open(m.access) && (open(m.getAccess) || open(m.setAccess));
}

/** What a completion's detail adds for a member's modifiers. @param {any} m */
function modifierNote(m) {
    const text = modifierText(m);
    return text ? ` · ${text}` : '';
}

module.exports = {
    projectMayUse,
    modifierNote, LIB_KIND_ITEM, LIB_INTERNAL_NAME, ARCHIVE_NOISE };
