/**
 * @file libraryDecls.js
 * @description Library declarations for Compile Project (roadmap R3.4): the external compiler knows
 * only the IEC standard functions and function blocks, so every call into a TwinCAT vendor library
 * (and every library type) would be "undeclared" on correct code. This module, at check time:
 *
 *   1. reads what the user's OWN machine already holds about the project's libraries — the same
 *      sources the language server reads (src/lsp/libsymbols.js, libraries.js, parseCache.js):
 *        - the `library-signatures.xml` dump that "Update Library Definitions" writes (function
 *          signatures, function-block inputs/outputs and — from `.library` archives — a block's
 *          FB_init inputs, global lists and their constants);
 *        - the declarations in the installed `.library` archives of the referenced libraries, read directly
 *          (core/libraryArchiveDecls.js); for such a library they take the place of the other sources;
 *        - the project's `.tmc` (structs, enums, aliases, function blocks with their methods and
 *          properties, global lists with numeric initial values — for the library types the project uses);
 *        - the symbol NAMES in the `.compiled-library` / `.library` archives;
 *        - the `.plcproj` library references and namespaces;
 *   2. writes INTERFACE-ONLY declarations of the library symbols the project references (and the
 *      library types those need) as extra compiler inputs: FUNCTION / FUNCTION_BLOCK headers with
 *      their parameter blocks, methods and properties with no body, TYPE declarations, and
 *      VAR_GLOBAL lists. Nothing else: no body is copied from a library, and no comment or
 *      documentation text — none of it is even read;
 *   3. strips a library namespace qualifier (`Tc2_Standard.TON`, `LibNs.F_X(…)`) from the check
 *      unit, replacing it with spaces so every column stays where it was;
 *   4. builds the filter that drops an error ONLY when it says a symbol is undeclared AND that
 *      symbol is a known library name that the project itself does not declare.
 *
 * Local-only (Beckhoff licence §4(3), user decision 2026-11-10): the declarations are strings in
 * memory, handed to compileCheck.runCheck, which writes them into its per-run temporary directory
 * and deletes that directory when the run ends. This module writes no file and keeps nothing.
 * (R13, user decision 2026-11-12: the optional C++ generation compiles with the same declarations,
 * so the library blocks appear in the generated C++ as declarations with empty bodies, named as such.)
 *
 * Conservative by construction: a declaration whose types cannot all be resolved is not written
 * (its uses stay undeclared and the filter takes them), never written with a guessed type; a name
 * the compiler already provides (TON, R_TRIG, CONCAT, LIMIT …) or the project declares is never
 * redeclared — the user's own wins.
 *
 * vscode-free, so test/test_library_decls.js and test/test_compile_real.js drive it under plain Node.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const libsymbols = require('./lsp/libsymbols');
const { indexLibraryNamespaces, getLibraryNamespaces, VIRTUAL_NAMESPACES, globalTypesNamespace } = require('./lsp/libraries');
const { readOnlyParse, signatureLibrariesFor } = require('./lsp/parseCache');
const { defaultCacheDir, packFolder, projectVersions, agreedVersions, versionsInUse, indexForVersions, stubLibraryVersion, stubVersionRelation } = require('./core/stubPacks');
const { scanLocalStubs } = require('./core/localStubs');
const { projectArchiveDeclarations } = require('./core/libraryArchiveDecls');
const { packRecords, packDeclarations } = require('./core/stubPackDecls');
const { plainLiteral, literalFits, integerInType, integerText } = require('./core/stLiterals');
const { collectPlcProjFiles, readLibraryReferences } = require('./lsp/plcprojRefs');
const { libraryParameters } = require('./core/libraryParameters');
const { blockCommentEnd } = require('./stComments');
const { parseEventClasses, systemProjectsOf, eventDeclarations } = require('./projectEvents');

/** An IEC identifier. */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The compiler's keywords that TwinCAT libraries may use as a name: a declaration with one does not parse. */
const REFUSED_NAMES = new Set(('ABSTRACT ARRAY AT BY CASE CONSTANT DO ELSE EXIT EXTENDS FALSE FINAL FOR FUNCTION FUNCTION_BLOCK IF IMPLEMENTS OF PERSISTENT POINTER '
    + 'PRIVATE PROTECTED PUBLIC REF_TO REPEAT RETAIN RETURN STRUCT SUPER THEN THIS TO TRUE UNTIL VAR VAR_INPUT WHILE').split(' '));
/** TwinCAT's `__SYSTEM.IQueryInterface`, whose members the compiler does not know. No source describes it. */
const QUERY_INTERFACE = /** @type {any} */ ({ kind: 'interface', name: 'IQueryInterface', origin: 'archive', methods: ['TcAddRef', 'TcRelease', 'TcQueryInterface'].map(name => ({ name, returnType: '', params: [] })) });
/** Whether a declaration can have this name. */
const writable = (/** @type {string} */ name) => IDENT.test(name) && !REFUSED_NAMES.has(name.toUpperCase());

/**
 * Elementary types the bundled compiler accepts under the twincat3 profile (probed one by one).
 * ANY is not among them: a library declaration that needs it is not written. HRESULT is one of SYSTEM_TYPES.
 */
const ELEMENTARY = new Set([
    'BOOL', 'BYTE', 'WORD', 'DWORD', 'LWORD', 'SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT',
    'ULINT', 'REAL', 'LREAL', 'STRING', 'WSTRING', 'TIME', 'DATE', 'TOD', 'TIME_OF_DAY', 'DT',
    'DATE_AND_TIME', 'LTIME', 'LDATE', 'LTOD', 'LTIME_OF_DAY', 'LDT', 'LDATE_AND_TIME', 'CHAR', 'WCHAR', 'BIT',
    'PVOID', 'XINT', 'UXINT', 'XWORD', '__XINT', '__UXINT', '__XWORD'
]);

/** TwinCAT's own types that every project can use, which the compiler does not know and a library source may not describe. */
const SYSTEM_TYPES = [['OTCID', 'UDINT'], ['HRESULT', 'DINT']];

/** How many declaration files one run may pass before declarations are grouped (command length). */
const MAX_DECLARATION_FILES = 300;

/** Integer types an enumeration may name as its base. */
const ENUM_BASES = new Set(['SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT', 'ULINT', 'BYTE', 'WORD', 'DWORD', 'LWORD']);

/**
 * The IEC standard function blocks and functions, used only when the bundled libraries cannot be
 * read (their manifests are the real list — see compilerProvidedNames).
 */
const IEC_FALLBACK = [
    'TON', 'TOF', 'TP', 'R_TRIG', 'F_TRIG', 'CTU', 'CTD', 'CTUD', 'SR', 'RS', 'SEMA',
    'ABS', 'SQRT', 'LN', 'LOG', 'EXP', 'EXPT', 'SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN', 'ATAN2',
    'ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'MOVE', 'SEL', 'MAX', 'MIN', 'LIMIT', 'MUX', 'SHL', 'SHR', 'ROL',
    'ROR', 'AND', 'OR', 'XOR', 'NOT', 'GT', 'GE', 'EQ', 'LE', 'LT', 'NE', 'LEN', 'LEFT', 'RIGHT', 'MID',
    'CONCAT', 'INSERT', 'DELETE', 'REPLACE', 'FIND', 'TRUNC', 'ROUND', 'ADR', 'SIZEOF', 'MEMCPY',
    'LOWER_BOUND', 'UPPER_BOUND'
];

/** The integer types a subrange `T (a..b)` can be of. */
const SUBRANGE_BASES = new Set(['BYTE', 'WORD', 'DWORD', 'LWORD', 'SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT', 'ULINT']);

/** @type {Set<string>} */
const EMPTY_NAMES = new Set();

/**
 * The memory functions of the compiler's library `twincat3-memory` (feature `memory_builtins`), which is part of the
 * compiler and so has no manifest to read: name → its inputs.
 * @type {Array<[string, Array<[string, string]>]>}
 */
const MEMORY_FUNCTIONS = [
    ['MEMCPY', [['destAddr', '__XWORD'], ['srcAddr', '__XWORD'], ['n', 'UDINT']]],
    ['MEMMOVE', [['destAddr', '__XWORD'], ['srcAddr', '__XWORD'], ['n', 'UDINT']]],
    ['MEMSET', [['destAddr', '__XWORD'], ['fillByte', 'USINT'], ['n', 'UDINT']]],
    ['MEMCMP', [['pBuf1', '__XWORD'], ['pBuf2', '__XWORD'], ['n', 'UDINT']]]
];

/** The function blocks of IEC_FALLBACK: the fallback names that are types. */
const IEC_FALLBACK_FBS = ['TON', 'TOF', 'TP', 'R_TRIG', 'F_TRIG', 'CTU', 'CTD', 'CTUD', 'SR', 'RS', 'SEMA'];

/** @typedef {{inputs: Array<{name: string, type: string}>}} CompilerFunction What a FUNCTION of the compiler takes. */

/**
 * Reads the manifests of the libraries next to the compiler (`<compiler dir>/libs/*.stlib`), then of those the
 * dialect profile loads (`libs/dialects/*.stlib`), whose functions take the place of the bundled ones of the same name.
 * @param {string} compilerPath The compiler's command-line file.
 * @returns {{names: Set<string>, types: Set<string>, functions: Map<string, CompilerFunction>, found: boolean}}
 *   Upper-cased: every name, the names that are types (`types` and `functionBlocks` entries; never a
 *   FUNCTION or a global), and what each FUNCTION takes.
 */
function readCompilerManifests(compilerPath) {
    const names = new Set();
    const types = new Set();
    /** @type {Map<string, CompilerFunction>} */
    const functions = new Map();
    let found = false;
    const libDir = path.join(path.dirname(String(compilerPath || '')), 'libs');
    const files = [libDir, path.join(libDir, 'dialects')].flatMap((dir) => {
        try { return fs.readdirSync(dir).filter(f => /\.stlib$/i.test(f)).map(f => path.join(dir, f)); } catch (e) { return []; }
    });
    for (const file of files) {
        try {
            const manifest = JSON.parse(fs.readFileSync(file, 'utf8')).manifest || {};
            for (const list of ['functions', 'functionBlocks', 'types', 'globals']) {
                for (const item of Array.isArray(manifest[list]) ? manifest[list] : []) {
                    if (!item || typeof item.name !== 'string') continue;
                    const upper = item.name.toUpperCase();
                    names.add(upper);
                    if (list === 'functionBlocks' || list === 'types') types.add(upper);
                    if (list === 'functions') {
                        functions.set(upper, { inputs: (Array.isArray(item.parameters) ? item.parameters : [])
                            .filter((/** @type {any} */ p) => p && p.direction !== 'output')
                            .map((/** @type {any} */ p) => ({ name: String(p.name || ''), type: String(p.type || '') })) });
                    }
                    found = true;
                }
            }
        } catch (e) { /* an unreadable manifest adds nothing; the fallback still applies */ }
    }
    if (found) {
        for (const [name, inputs] of MEMORY_FUNCTIONS) {
            names.add(name);
            functions.set(name, { inputs: inputs.map(([input, type]) => ({ name: input, type })) });
        }
    }
    return { names, types, functions, found };
}

/**
 * The names the compiler provides itself: the function blocks, functions, types and globals of the
 * libraries next to it (readCompilerManifests), plus the elementary types.
 * A library declaration of one of these is never written (Tc2_Standard duplicates TON, R_TRIG …).
 * @param {string} compilerPath The compiler's command-line file.
 * @returns {Set<string>} Upper-cased names.
 */
function compilerProvidedNames(compilerPath) {
    const read = readCompilerManifests(compilerPath);
    const names = new Set([...ELEMENTARY, ...read.names]);
    if (!read.found) for (const n of IEC_FALLBACK) names.add(n);
    return names;
}

/**
 * The names the compiler provides that a declaration may use as a TYPE: the elementary types and
 * the manifests' types and function blocks. A FUNCTION is not a type even when it is named like one
 * (the standard library's `LTIME()` clock), so it never makes a library type resolve.
 * @param {string} compilerPath The compiler's command-line file.
 * @returns {Set<string>} Upper-cased names.
 */
function compilerProvidedTypeNames(compilerPath) {
    const read = readCompilerManifests(compilerPath);
    const types = new Set([...ELEMENTARY, ...read.types]);
    if (!read.found) for (const n of IEC_FALLBACK_FBS) types.add(n);
    return types;
}

/**
 * True for the type-conversion names the compiler resolves on its own: `INT_TO_REAL`, `TO_DINT`,
 * `TRUNC_INT`, `DINT_TRUNC`… — never redeclared.
 * @param {string} upper Upper-cased name.
 * @returns {boolean}
 */
function isConversionName(upper) {
    const m = /^(?:([A-Z_]+?)_)?(TO|TRUNC)_([A-Z_]+)$/.exec(upper);
    if (!m) return false;
    const elementary = (/** @type {string} */ t) => ELEMENTARY.has(t) || t === 'ANY' || /^ANY_/.test(t) || t === 'LTIME' || t === 'LDT' || t === 'LDATE' || t === 'LTOD';
    return elementary(m[3]) && (!m[1] || elementary(m[1]));
}

// ── Type text ──────────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} TypeRef A library member's type, ready to write.
 * @property {string} text The type as written in the declaration of a variable, a field or a parameter
 *   (qualifiers stripped).
 * @property {string} base The same with each subrange as its base type: the compiler reads a subrange
 *   neither as an array's element nor as a result.
 * @property {string|null} result As a function's or method's result; null when the compiler reads it there in no form.
 * @property {string|null} property The same as a property's type.
 * @property {string[]} deps Lower-cased non-elementary type names it needs.
 */

/**
 * Reads a type the way a declaration may write it, or refuses it. Accepted: an identifier (a
 * namespace qualifier is stripped), `STRING`/`WSTRING` with an optional length,
 * `ARRAY [l..u, …] OF T` with integer bounds or `*`, `POINTER TO T`, `REFERENCE TO T`, an integer
 * subrange `T (a..b)`. A bound or
 * length is an integer literal, or a library integer CONSTANT whose value the sources give
 * (`constants`), written as that value. Anything else — a bound that names any other constant or an
 * expression, a qualifier that is not a library namespace, a nesting the compiler cannot parse (a
 * pointer to a pointer to an array) — is null, and the declaration that needs it is not written.
 * @param {string} raw
 * @param {Set<string>} namespaces Lower-cased library namespaces.
 * @param {Map<string, string>} [constants] Lower-cased library integer constant → its value.
 * @returns {TypeRef|null}
 */
function readType(raw, namespaces, constants) {
    const read = readNestedType(raw, namespaces, constants);
    if (!read) return null;
    const { text, base, deps } = read;
    return { text, base, deps, result: /^(?:POINTER|REFERENCE) TO ARRAY\b/.test(base) ? null : base,
        property: /^(?:POINTER TO )?ARRAY\b/.test(base) ? null : base };
}

/**
 * readType without the positions: also what a pointer, a reference or an array is of.
 * @param {string} raw
 * @param {Set<string>} namespaces
 * @param {Map<string, string>} [constants]
 * @returns {{text: string, base: string, deps: string[]}|null}
 */
function readNestedType(raw, namespaces, constants) {
    // `INT (INT#1..10)`: a bound with its type written before it is that number
    const t = String(raw || '').trim().replace(/\s+/g, ' ').replace(/(?<=[([,.] ?)(?:[SUDL]|US|UD|UL)?INT#(?=[+-]?\d)/gi, '');
    if (!t) return null;
    /** An integer literal, or a known library constant's value; null otherwise. */
    const bound = (/** @type {string} */ b) => {
        const v = b.trim();
        if (/^[+-]?\d+$/.test(v)) return v;
        if (!constants || constants.size === 0) return null;
        const parts = v.split('.').map(p => p.trim());
        if (!parts.every(p => IDENT.test(p))) return null;
        // `Ns.cMax` and `GVL.cMax` name the same constant as `cMax` (a list name is the only other head allowed).
        const name = parts[parts.length - 1].toLowerCase();
        const heads = parts.slice(0, -1);
        if (heads.length > 2 || !heads.every((h, i) => namespaces.has(h.toLowerCase()) || (i === heads.length - 1 && constants.has(`${h.toLowerCase()}.${name}`)))) return null;
        // A list-qualified bound is that list's constant; a plain one, the constant every list gives the same value
        const list = heads.length > 0 ? constants.get(`${heads[heads.length - 1].toLowerCase()}.${name}`) : undefined;
        return list || constants.get(name) || null;
    };
    let m = /^(POINTER|REFERENCE) TO (.+)$/i.exec(t);
    if (m) {
        const inner = readNestedType(m[2], namespaces, constants);
        if (!inner || /^(?:REFERENCE TO |POINTER TO ARRAY\b)/.test(inner.base)) return null;
        // Of a subrange, its base type: the compiler takes no variable of that type for the subrange's own
        const text = `${m[1].toUpperCase()} TO ${inner.base}`;
        return { text, base: text, deps: inner.deps };
    }
    m = /^ARRAY ?\[([^\]]+)\] ?OF (.+)$/i.exec(t);
    if (m) {
        /** @type {string[]} */
        const dims = [];
        for (const d of m[1].split(',').map(x => x.trim())) {
            if (d === '*') { dims.push(d); continue; }
            const range = /^(.+?) ?\.\. ?(.+)$/.exec(d);
            const lo = range ? bound(range[1]) : null;
            const hi = range ? bound(range[2]) : null;
            if (lo === null || hi === null) return null;
            dims.push(`${lo}..${hi}`);
        }
        const inner = readNestedType(m[2], namespaces, constants);
        if (!inner || /^(?:POINTER TO ARRAY|REFERENCE TO (?:ARRAY|POINTER))\b/.test(inner.base)) return null;
        const text = `ARRAY [${dims.join(', ')}] OF ${inner.base}`;
        return { text, base: text, deps: inner.deps };
    }
    m = /^([A-Za-z]+) ?\( ?([+-]?\d+|16#[0-9A-F_]+) ?\.\. ?([+-]?\d+|16#[0-9A-F_]+) ?\)$/i.exec(t);
    if (m) {
        const base = m[1].toUpperCase();
        return SUBRANGE_BASES.has(base) ? { text: `${base} (${m[2]}..${m[3]})`, base, deps: [] } : null;
    }
    // A subrange whose bounds name library constants of known value
    m = /^([A-Za-z]+) ?\( ?([^()]+?) ?\.\. ?([^()]+?) ?\)$/.exec(t);
    if (m && SUBRANGE_BASES.has(m[1].toUpperCase())) {
        const base = m[1].toUpperCase();
        const lo = bound(m[2]);
        const hi = bound(m[3]);
        return lo === null || hi === null ? null : { text: `${base} (${lo}..${hi})`, base, deps: [] };
    }
    m = /^(STRING|WSTRING) ?(?:[([] ?([^)\]]+?) ?[)\]])?$/i.exec(t);
    if (m) {
        if (!m[2]) return { text: m[1].toUpperCase(), base: m[1].toUpperCase(), deps: [] };
        const length = bound(m[2]);
        const text = `${m[1].toUpperCase()}(${length})`;
        return length !== null && /^\d+$/.test(length) ? { text, base: text, deps: [] } : null;
    }
    const name = stripNamespaces(t, namespaces);
    if (!name || !IDENT.test(name)) return null;
    const upper = name.toUpperCase();
    if (ELEMENTARY.has(upper)) return { text: upper, base: upper, deps: [] };
    return { text: name, base: name, deps: [name.toLowerCase()] };
}

/**
 * `Ns.Name` → `Name` when every head is a library namespace; a plain name unchanged; anything
 * else null.
 * @param {string} text
 * @param {Set<string>} namespaces Lower-cased.
 * @returns {string|null}
 */
function stripNamespaces(text, namespaces) {
    const parts = text.split('.').map(p => p.trim());
    if (!parts.every(p => IDENT.test(p))) return null;
    while (parts.length > 1 && namespaces.has(parts[0].toLowerCase())) parts.shift();
    return parts.length === 1 ? parts[0] : null;
}

// ── The .tmc ───────────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} RawMember
 * @property {string} name
 * @property {string} type The type as the source spells it.
 * @property {string} [scope] `VAR_INPUT` / `VAR_OUTPUT` / `VAR_IN_OUT`, or '' for a plain member.
 * @property {string} [value] A plain literal initial value (core/stLiterals.js), or '': a string's text is
 *   library content, not interface.
 * @property {boolean} [optional] An input a call may leave out: it has a default. False when it is known to
 *   have none, undefined when the source does not say.
 * @property {boolean} [constant] Also of a `VAR_IN_OUT CONSTANT` parameter.
 * @property {boolean} [anyConstant] An in-out parameter of which the source does not say whether it is CONSTANT.
 * @property {boolean} [fromPack] A list variable of which only a stub pack says that the list has it, or that it is a constant.
 * @property {boolean} [unclear] A list variable that two stub packs give differently: not declared.
 */

/**
 * @typedef {Object} RawDecl One library symbol the sources describe, before it is resolved.
 * @property {'fb'|'function'|'interface'|'struct'|'enum'|'alias'|'gvl'} kind `interface`: from an archive, or a `.tmc` type whose base is `PVOID`.
 * @property {string} name
 * @property {boolean} [exact] From a pack of the version the project uses.
 * @property {boolean} [unclear] A type that two referenced libraries' packs give differently: not declared.
 * @property {string} [called] A global list's name in its library, when it is declared under another.
 * @property {boolean} [yields] A global list that leaves a name to another list that has it too (markListAccess).
 * @property {string[]} [namespaces] Of the other libraries a shared list has variables of.
 * @property {boolean} [shared] A global list with the variables of like-named lists of several libraries.
 * @property {boolean} [qualifiedOnly] An enumeration whose values, or a global list whose variables, are
 *   written with its name only.
 * @property {string} origin `tmc`, `sig`, `archive` (an installed `.library`), `pack` (a downloaded stub pack), `system` (SYSTEM_TYPES), or `tsproj` for the Event Logger's generated globals.
 * @property {boolean} topLevel May be declared because the project references it (a `.tmc` type,
 *   or a dump symbol of a library the project's `.plcproj` references). False for a dump symbol of
 *   another library: it is declared only when a declaration that IS declared needs it.
 * @property {RawMember[]} [io] Function block / function parameters.
 * @property {RawMember[]} [locals] A function block's own variables (`VAR`, from an archive also `VAR CONSTANT`): a
 *   derived block of the project may use them.
 * @property {boolean} [ioComplete] The parameter list is known to be complete (the dump's is; a
 *   `.tmc`'s may not be — a call naming a parameter it lacks is then filtered like a missing member).
 * @property {boolean} [abstract] An ABSTRACT function block.
 * @property {boolean} [final] A FINAL function block.
 * @property {boolean} [packed] The stub pack of its own library completed it.
 * @property {Array<{name: string, returnType: string, params: RawMember[], visibility?: string, abstract?: boolean, final?: boolean, fromPack?: boolean}>} [methods]
 *   `visibility` is absent where no source says it.
 * @property {Array<{name: string, type: string, get: boolean, set: boolean, visibility?: string, getVisibility?: string, setVisibility?: string, abstract?: boolean, final?: boolean, fromPack?: boolean}>} [properties]
 * @property {string[]} [actions]
 * @property {string} [extendsType]
 * @property {string[]} [implementsTypes] The interfaces a block implements, or an interface extends; one that is
 *   not declared is left out.
 * @property {boolean} [union] A struct that is a UNION.
 * @property {string} [returnType]
 * @property {RawMember[]} [members] Struct fields / global-list variables.
 * @property {Array<{name: string, value: string}>} [values] Enumeration values.
 * @property {string} [baseType] Alias target / enumeration base.
 * @property {string} [namespace] The library namespace the source attributes it to ('' unknown).
 * @property {string} [library] The library title the signatures dump files it under ('' unknown).
 */

const TMC_ANY_SUBITEM = /<SubItem>\s*<Name([^>]*)>([^<]+)<\/Name>\s*<Type([^>]*)>([^<]*)<\/Type>((?:\s*<ArrayInfo\b[^>]*>[\s\S]*?<\/ArrayInfo>)*)([\s\S]*?)<\/SubItem>/g;
const TMC_ENUM_PAIR = /<EnumInfo>\s*<Text>\s*(?:<!\[CDATA\[)?([^<\]]*)(?:\]\]>)?\s*<\/Text>\s*<Enum>([^<]*)<\/Enum>/g;
const TMC_BASE_TYPE = /<BaseType([^>]*)>([^<]*)<\/BaseType>((?:\s*<ArrayInfo\b[^>]*>[\s\S]*?<\/ArrayInfo>)*)/;
const TMC_ACTION = /<Action>\s*<Name[^>]*>([^<]+)<\/Name>/g;

/** `name` without `prefix`, when what is left is a name. */
function withoutPrefix(name, prefix) {
    const rest = prefix && name.toUpperCase().startsWith(prefix.toUpperCase()) ? name.slice(prefix.length) : '';
    return IDENT.test(rest) ? rest : name;
}

/**
 * Reads the `<DataType>`s of one `.tmc` into declarations. Every top-level type name is returned,
 * namespaced or not (roadmap R30): a type-system-only type has no `.TcDUT`, so skipping it is a
 * false positive waiting to happen. A declaration is built for a type that carries structure; an
 * unnamespaced one is a candidate like any other, and the project's own `userNames` (see
 * buildDeclarations) is what stops it from redeclaring a type the sources own — a stale `.tmc` never
 * overrides the sources. A type whose base is `PVOID` is an interface, and so is one that extends it; one an older
 * `.tmc` marks `TcPlcInterfaceType` is skipped. `<Comment>` is never read.
 *
 * An **unnamespaced** block contributes only its top-level type name: its members are the project's
 * own (or a type-system-only type's), not library symbols, so adding a struct field like `nValue` to
 * `knownNames` would make the filter silently drop a genuine `Undeclared variable 'nValue'`. A
 * namespaced (library-owned) block keeps every member, method, action and enumeration-value name.
 * @param {string} xml
 * @returns {{decls: RawDecl[], names: string[], namespaces: string[]}} `names`: every top-level type
 *   name plus the library-owned names (members, methods, properties, actions, enumeration values);
 *   `namespaces`: every `Namespace="…"` attribute in the file, for the known-namespace sets.
 */
/**
 * An in-out's type from a `.tmc`: the file writes the in-out itself as a reference, also beside the bounds of an array,
 * where it reads as a reference in each element.
 */
const tmcInOutType = (/** @type {string} */ type) => type.replace(/^((?:REFERENCE TO )?ARRAY \[[^\]]*\] OF )REFERENCE TO /i, '$1');

function parseTmcDeclarations(xml) {
    /** @type {RawDecl[]} */
    const decls = [];
    /** @type {string[]} */
    const names = [];
    /** @type {string[]} */
    const namespaces = [];
    const text = String(xml || '');
    // A `Namespace` attribute names a namespace the type system proves exists (R30 B). Comments are
    // cut first so documentation text can never contribute one.
    const noComments = text.replace(/<Comment>[\s\S]*?<\/Comment>/g, '').replace(/<!--[\s\S]*?-->/g, '');
    for (const m of noComments.matchAll(/\bNamespace\s*=\s*"([^"]+)"/g)) {
        const value = m[1].trim();
        if (value) namespaces.push(value);
    }
    const blocks = text.match(/<DataType>[\s\S]*?<\/DataType>/g) || [];
    for (const rawBlock of blocks) {
        // Documentation text never enters the model: comments are cut before anything is read.
        const block = rawBlock.replace(/<Comment>[\s\S]*?<\/Comment>/g, '').replace(/<!--[\s\S]*?-->/g, '');
        const head = /<Name([^>]*)>([^<]+)<\/Name>/.exec(block);
        if (!head) continue;
        const name = head[2].trim();
        if (!IDENT.test(name)) continue;
        const nsAttr = /\bNamespace\s*=\s*"([^"]+)"/.exec(head[1]);
        const namespace = nsAttr ? nsAttr[1].trim() : '';
        // A library-owned block (a Namespace attribute, or a TcBaseType system base type) contributes
        // its members to the filter's names; an unnamespaced project-own type contributes only its
        // top-level name (R30 review).
        const libraryOwned = !!nsAttr || /\bTcBaseType\s*=\s*"true"/i.test(head[1]);
        names.push(name);
        const props = new Set([...block.matchAll(/<Property>\s*<Name>([^<]+)<\/Name>/g)].map(m => m[1].trim()));
        if (props.has('TcPlcInterfaceType') || props.has('TcComInterface')) continue;

        const parsed = libsymbols.parseTmcDataType(block);
        if (!parsed) continue;
        if (libraryOwned) {
            for (const member of parsed.members || []) names.push(member.name);
            for (const method of parsed.methods || []) names.push(method.name.replace(/^__(get|set)/i, ''));
        }

        /** @type {RawMember[]} */
        const statics = [];
        /** @type {RawMember[]} */
        const plain = [];
        TMC_ANY_SUBITEM.lastIndex = 0;
        let sub;
        while ((sub = TMC_ANY_SUBITEM.exec(block)) !== null) {
            const memberName = sub[2].trim();
            if (!IDENT.test(memberName)) continue;
            const type = libsymbols.tmcMemberType(sub[3], sub[4], sub[5]);
            const valueMatch = /^\s*(?:<BitSize>\d+<\/BitSize>\s*)?(?:<BitOffs>\d+<\/BitOffs>\s*)?<Default>\s*<(Value|Bool)>([^<]*)<\/\1>\s*<\/Default>/.exec(sub[6] || '');
            const member = { name: memberName, type, value: valueMatch ? plainLiteral(valueMatch[2]) : '' };
            if (/\bStatic\s*=\s*"true"/i.test(sub[1])) { statics.push(member); if (libraryOwned) names.push(memberName); } else plain.push(member);
        }
        // `RemovableEnumPrefix`: the C++ prefix of the values, which Structured Text does not write
        const prefix = (/\bRemovableEnumPrefix\s*=\s*"([^"]*)"/.exec(head[1]) || [])[1] || '';
        const enumValues = [...block.matchAll(TMC_ENUM_PAIR)].map(m => ({ name: withoutPrefix(m[1].trim(), prefix), value: plainLiteral(m[2]) })).filter(v => IDENT.test(v.name));
        if (libraryOwned) for (const v of enumValues) names.push(v.name);
        const actions = [...block.matchAll(TMC_ACTION)].map(m => m[1].trim()).filter(a => IDENT.test(a));
        if (libraryOwned) for (const a of actions) names.push(a);
        // The base, with or without a Namespace attribute (parseTmcDataType reads only the bare tag).
        const ext = /<ExtendsType[^>]*>([^<]+)<\/ExtendsType>/.exec(block);
        const extendsType = ext ? ext[1].trim() : (parsed.extendsType || '');
        const hasSubItems = /<SubItem>/.test(block);
        const base = hasSubItems ? null : TMC_BASE_TYPE.exec(block);
        const baseType = base ? libsymbols.tmcMemberType(base[1], base[2], base[3]) : '';

        const isFb = props.has('PouType') || parsed.kind === 'fb' || actions.length > 0 || /<Implements>/.test(block);
        if (statics.length > 0) {
            // A global variable list (a PROGRAM has the same shape but carries methods or a PouType).
            if (plain.length === 0 && !isFb) decls.push({ kind: 'gvl', name, origin: 'tmc', topLevel: true, namespace, members: statics,
                qualifiedOnly: props.has('qualified_only') || props.has('plcAttribute_qualified_only') });
        } else if (enumValues.length > 0) {
            decls.push({ kind: 'enum', name, origin: 'tmc', topLevel: true, namespace, values: enumValues, baseType, qualifiedOnly: props.has('plcAttribute_qualified_only') });
        } else if (isFb) {
            /** @type {Array<{name: string, returnType: string, params: RawMember[]}>} */
            const methods = [];
            /** @type {Map<string, {name: string, type: string, get: boolean, set: boolean}>} */
            const properties = new Map();
            for (const method of parsed.methods || []) {
                const accessor = /^__(get|set)(.+)$/i.exec(method.name);
                if (accessor) {
                    const propName = accessor[2];
                    if (!IDENT.test(propName)) continue;
                    const key = propName.toLowerCase();
                    const prop = properties.get(key) || { name: propName, type: '', get: false, set: false };
                    if (accessor[1].toLowerCase() === 'get') { prop.get = true; prop.type = prop.type || method.returnType || ''; } else {
                        prop.set = true;
                        const p = (method.params || [])[0];
                        prop.type = prop.type || (p ? p.type : '');
                    }
                    properties.set(key, prop);
                } else if (!method.name.startsWith('__')) {
                    methods.push({ name: method.name, returnType: method.returnType || '', params: (method.params || []).map(p => (p.scope === 'VAR_IN_OUT'
                        // The file writes an in-out as a reference, and does not say whether it is a CONSTANT one
                        ? { name: p.name, type: tmcInOutType(p.type).replace(/^REFERENCE TO /i, ''), scope: p.scope, anyConstant: true } : { name: p.name, type: p.type, scope: p.scope })) });
                }
            }
            const values = new Map(plain.map(m => [m.name.toLowerCase(), m.value]));
            decls.push({
                kind: 'fb', name, origin: 'tmc', topLevel: true, namespace, ioComplete: false,
                io: (parsed.members || []).filter(m => m.scope).map(m => ({ name: m.name, type: m.scope === 'VAR_IN_OUT' ? tmcInOutType(m.type) : m.type, scope: m.scope,
                    value: m.scope === 'VAR_INPUT' ? values.get(m.name.toLowerCase()) || '' : '', ...(m.scope === 'VAR_IN_OUT' ? { anyConstant: true } : {}) })),
                locals: (parsed.members || []).filter(m => !m.scope).map(m => ({ name: m.name, type: m.type, scope: '' })),
                methods, properties: [...properties.values()], actions, extendsType,
                implementsTypes: [...block.matchAll(/<Implements[^>]*>([^<]+)<\/Implements>/g)].map(m => m[1].trim())
            });
        } else if (plain.length > 0) {
            decls.push({ kind: 'struct', name, origin: 'tmc', topLevel: true, namespace, members: plain, extendsType });
        } else if (baseType) {
            decls.push({ kind: 'alias', name, origin: 'tmc', topLevel: true, namespace, baseType });
        }
    }
    // Only an interface extends PVOID, and only an interface extends an interface
    const interfaces = new Set(['pvoid']);
    for (let found = true; found;) {
        found = false;
        for (const d of decls) {
            const base = String(d.extendsType || '').split('.').pop().toLowerCase();
            if (d.kind !== 'fb' || !interfaces.has(base)) continue;
            Object.assign(d, { kind: 'interface', extendsType: '', implementsTypes: base === 'pvoid' ? [] : [d.extendsType] });
            interfaces.add(d.name.toLowerCase());
            found = true;
        }
    }
    return { decls, names, namespaces };
}

// ── Type-system knowledge (R30 B) ──────────────────────────────────────────────────────────────

/**
 * A `Namespace` value's head: the only part a user can type before the `.` of a qualified name.
 * @param {string} value
 * @returns {string} '' for a value that is not identifier-shaped.
 */
function namespaceHead(value) {
    const head = String(value || '').trim().split('.')[0].trim();
    return IDENT.test(head) ? head : '';
}

/** Stub-pack knowledge cache: pack file → its `(size, mtime)` identity and the names/namespaces read. */
const stubKnowledgeCache = new Map();
/** How many packs one gather may read: the project's referenced libraries, not the whole cache. */
const MAX_STUB_PACKS = 200;
/** A pack over this size is not parsed for names: a `.stlib` this large is not one library's interface. */
const MAX_STUB_PACK_BYTES = 32 * 1024 * 1024;

/** Whether the packs of a release say which in-outs are CONSTANT: from 0.11.0 on. */
const saysConstant = (/** @type {any} */ index) => { const [major, minor] = String((index && index.packVersion) || '').split('.').map(Number); return major > 0 || minor >= 11; };

/**
 * What the cached stub packs of a project's referenced libraries say, WITHOUT any network access
 * (roadmap R30 B3). Only a pack already downloaded by a test run or the Libraries view is read;
 * a check never fetches one. A pack may lack members, and may be of another version (applyPackDeclarations
 * says where it goes before the other sources), so no error is reported for what one does not have.
 * @param {Map<string, {library: string, namespace: string}>} referenced Upper-cased library name (Include head, title
 *   or namespace) → the library as the project references it.
 * @param {string} [cacheDir]
 * @param {Map<string, string>} [versions] Upper-cased library title → the version the project uses: an older one with a
 *   pack of its own is read from that, once it is downloaded.
 * @returns {{names: Set<string>, namespaces: Set<string>, titles: string[], packs: number, parsed: number,
 *   found: Array<{library: string, namespace: string, referenced: boolean, exact?: boolean, saysConstant?: boolean, records: any}>}}
 *   Names lower-cased; the namespace values as written (their heads are added by the caller).
 *   `found`: the downloaded packs, and those they depend on (`referenced` false; their names are not in `names`).
 *   `exact`: the pack is of the version the project uses. `saysConstant`: it says which in-outs are CONSTANT.
 *   `packs`: how many cached packs were used; `parsed`: how many had to be read this call (the
 *   others came from the `(path, size, mtime)` cache).
 */
function cachedStubKnowledge(referenced, cacheDir = defaultCacheDir(), versions = new Map()) {
    /** @type {Set<string>} */
    const names = new Set();
    /** @type {Set<string>} */
    const namespaces = new Set();
    /** @type {string[]} */
    const titles = [];
    let packs = 0;
    let parsed = 0;
    /** @type {Array<{library: string, namespace: string, referenced: boolean, exact?: boolean, saysConstant?: boolean, records: any}>} */
    const found = [];
    if (!referenced || referenced.size === 0) return { names, namespaces, titles, packs, parsed, found };
    let index;
    try {
        const cachedIndex = JSON.parse(fs.readFileSync(path.join(cacheDir, 'index.json'), 'utf8'));
        index = cachedIndex && cachedIndex.index;
    } catch (e) {
        // No cached pack index: local stub packs are still read below.
    }
    const indexed = index && index.libraries && typeof index.libraries === 'object' ? index.libraries : null;
    const forProject = indexed ? indexForVersions(index, referenced.keys(), versions) : index;
    const byUpper = new Map(Object.keys(indexed || {}).map(n => [n.toUpperCase(), n]));
    let read = 0;
    /** A pack file's content, or null. */
    const contentOf = (/** @type {string} */ file) => {
        let stat;
        try { stat = fs.statSync(file); } catch (e) { return null; }
        if (!stat.isFile() || stat.size > MAX_STUB_PACK_BYTES) return null;
        const identity = `${stat.size}:${stat.mtimeMs}`;
        let packed = stubKnowledgeCache.get(file);
        if (!packed || packed.identity !== identity) {
            packed = { identity, content: readStubPack(file) };
            stubKnowledgeCache.set(file, packed);
            parsed++;
        }
        return packed.content;
    };
    /** @type {Map<string, any>} */
    const entries = new Map();
    const downloaded = (/** @type {string} */ name) => {
        // The newest one stands in until the pack of the project's version is downloaded
        for (const from of forProject === index ? [index] : [forProject, index]) {
            let content = null;
            try { content = contentOf(path.join(packFolder(from, name, cacheDir), `${name}.stlib`)); } catch (e) { /* a name that is no folder */ }
            if (content) { entries.set(name, from.libraries[name]); return content; }
        }
        return null;
    };
    /** @type {string[]} */
    const needed = [];
    /** @type {Set<string>} */
    const seen = new Set();
    const dependenciesOf = (/** @type {string} */ name) => {
        const entry = entries.get(name);
        const list = entry && entry.dependencies;
        return (Array.isArray(list) ? list : []).flatMap(n => byUpper.get(String(n).toUpperCase()) || []);
    };
    for (const [ref, as] of referenced) {
        if (read >= MAX_STUB_PACKS) break;
        const name = byUpper.get(String(ref).toUpperCase());
        const content = name && !seen.has(name) ? downloaded(name) : null;
        if (!name || !content) continue;
        seen.add(name);
        read++;
        titles.push(name);
        for (const n of content.names) names.add(n.toLowerCase());
        for (const n of content.namespaces) namespaces.add(n);
        const exact = stubVersionRelation(versions.get(name.toUpperCase()) || '', stubLibraryVersion(entries.get(name))) === 'same';
        found.push({ ...as, referenced: true, exact, saysConstant: saysConstant(index), records: content.records() });
        needed.push(...dependenciesOf(name));
    }
    // What a referenced library's declarations need of the libraries it is built on
    for (let name = needed.shift(); name && found.length < MAX_STUB_PACKS; name = needed.shift()) {
        const content = seen.has(name) ? null : downloaded(name);
        seen.add(name);
        if (!content) continue;
        found.push({ library: name, namespace: content.namespaces[0] || '', referenced: false, records: content.records() });
        needed.push(...dependenciesOf(name));
    }
    // Local stub packs generated from installed .library archives (the local stubs library). The archive itself is
    // declared from (core/libraryArchiveDecls.js), so only their names are used.
    for (const [upper, local] of scanLocalStubs(cacheDir)) {
        if (!referenced.has(upper) || titles.includes(local.name) || read >= MAX_STUB_PACKS) continue;
        const content = contentOf(local.file);
        if (!content) continue;
        read++;
        titles.push(local.name);
        for (const n of content.names) names.add(n.toLowerCase());
        for (const n of content.namespaces) namespaces.add(n);
    }
    packs = read;
    return { names, namespaces, titles, packs, parsed, found };
}

/**
 * The names, namespaces and declarations of one cached `.stlib`. The pack's manifest upper-cases every name; the
 * comparison is case-insensitive throughout, so no spelling is needed.
 * @param {string} file
 * @returns {{names: string[], namespaces: string[], records: () => any}|null} null when the file is unreadable. `records`: see
 *   packRecords; read on the first call, shared, not to be changed.
 */
function readStubPack(file) {
    /** @type {string[]} */
    const names = [];
    /** @type {string[]} */
    const namespaces = [];
    let stlib;
    try { stlib = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
    const manifest = (stlib && stlib.manifest) || {};
    for (const key of ['namespace', 'stNamespace']) {
        const value = String(manifest[key] || '').trim();
        if (value) namespaces.push(value);
    }
    for (const fn of Array.isArray(manifest.functions) ? manifest.functions : []) if (fn && fn.name) names.push(String(fn.name));
    for (const t of Array.isArray(manifest.types) ? manifest.types : []) {
        if (!t || !t.name) continue;
        names.push(String(t.name));
        // An enumeration's values are nameable without their type prefix.
        if (t.kind === 'enum') for (const v of Array.isArray(t.members) ? t.members : []) if (v && v.name) names.push(String(v.name));
    }
    for (const g of Array.isArray(manifest.globals) ? manifest.globals : []) if (g && g.name) names.push(String(g.name));
    for (const list of ['functionBlocks', 'interfaces']) {
        for (const item of Array.isArray(manifest[list]) ? manifest[list] : []) {
            if (!item || !item.name) continue;
            names.push(String(item.name));
            for (const m of Array.isArray(item.methods) ? item.methods : []) if (m && m.name) names.push(String(m.name));
            for (const p of Array.isArray(item.properties) ? item.properties : []) if (p && p.name) names.push(String(p.name));
        }
    }
    const text = (Array.isArray(stlib.sources) ? stlib.sources : []).map((/** @type {any} */ s) => String((s && s.source) || '')).join('\n');
    const listName = `${String(manifest.name || 'Pack').replace(/\W/g, '_')}_Globals`;
    /** @type {any} */
    let records = null;
    return { names, namespaces, records: () => records || (records = packRecords(text, listName)) };
}

// ── Gathering ──────────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} LibraryKnowledge What the user's machine holds about one project's libraries.
 * @property {Map<string, RawDecl>} decls Lower-cased name → the merged declaration.
 * @property {Map<string, RawDecl[]>} [callables] Lower-cased name → the FUNCTION or FUNCTION_BLOCK of that
 *   name of each library the project references, as the dump gives it. Several are not merged.
 * @property {Set<string>} knownNames Lower-cased library names (archives, dump, `.tmc`, namespaces).
 * @property {Set<string>} namespaces Lower-cased library namespaces of the project's `.plcproj`.
 * @property {Set<string>} virtualNamespaces Lower-cased namespaces TwinCAT always provides without a
 *   `.plcproj` reference (`GLOBAL`, from src/lsp/libraries.js). Deliberately separate from
 *   `namespaces`: that set being non-empty drives the "Update Library Definitions" hint, and `GLOBAL`
 *   has nothing to export.
 * @property {boolean} hasSignatures A `library-signatures.xml` dump was found.
 * @property {boolean} evidenceComplete A complete namespace list exists on this machine (a signature
 *   dump or a fully-read installed store; a `.tmc` is deliberately NOT one — see the gather comment).
 *   Only then can an unknown namespace head be proved wrong (roadmap R30 C); without it the name is
 *   Information, never an error.
 * @property {Set<string>} [parametersOf] The lower-cased names and namespaces of the libraries of which the project sets a parameter that may size an array.
 * @property {(name: string) => string} libraryOf The library a name belongs to, as the `.plcproj`
 *   references it (`Tc2_Standard`), else the dump's library title or the namespace; '' when unknown.
 * @property {(name: string) => string} spellingOf The library's own spelling of a name.
 * @property {{archives: number, archiveNames: number, signatureFiles: number, tmcFiles: number,
 *   stubPacks: number, stubReads: number, ms: number}} stats `stubPacks`: cached stub packs used;
 *   `stubReads`: those parsed this call (the rest came from the `(path, size, mtime)` cache).
 */

/**
 * Reads every local source of library knowledge for one PLC project. Reads only; writes nothing.
 * A fresh symbol index is used so the language server's registries are not touched; the archive
 * and dump parses are shared through the existing content-guarded caches.
 * @param {{projectDir: string, roots?: string[], installedLibraries?: {namespaces?: string[], titles?: string[],
 *   unknown?: boolean, partial?: boolean, libraries?: any[]}|null, readArchiveRecords?: (file: string) => any, stubCacheDir?: string}} o `roots`: the workspace folders — the dump is
 *   written at a workspace root, above the project directory (see server.js indexLibraries).
 *   `installedLibraries`: the installed stores' namespace/title list, pre-gathered by the async
 *   caller (R25 discovery; roadmap R30 B4); null/undefined skips it.
 * @returns {LibraryKnowledge}
 */
function gatherLibraryKnowledge(o) {
    const started = Date.now();
    const projectDir = o.projectDir;
    /** @type {any} */
    const index = {};
    /** @type {string[]} The archive paths indexLibrarySymbols already walked; reused below for titles. */
    const archiveFiles = [];
    const archiveStats = libsymbols.indexLibrarySymbols(projectDir, index, archiveFiles);
    indexLibraryNamespaces(projectDir, index);
    const namespaces = new Set(getLibraryNamespaces(index).map(n => n.toLowerCase()));
    for (const n of libsymbols.getLibraryNamespaceNames(index)) namespaces.add(n.toLowerCase());
    const virtualNamespaces = new Set([...VIRTUAL_NAMESPACES].map(n => n.toLowerCase()));

    /** Records a library title's virtual namespace (`Tc3_GlobalTypes_MC` → `MC`). */
    const addTitleNamespace = (/** @type {string} */ title) => {
        const ns = globalTypesNamespace(title);
        if (ns) virtualNamespaces.add(ns.toLowerCase());
    };
    // Every title the machine can name the family by: the `.plcproj`'s own references (and their
    // resolved titles), the installed stores' list, and later the dump, the archives and stub packs.
    for (const entry of libsymbols.getLibraryCatalog(index)) {
        addTitleNamespace(entry.title);
        addTitleNamespace(String(entry.include || '').split(',')[0]);
        addTitleNamespace(entry.namespace);
    }
    const installed = o.installedLibraries;
    for (const ns of (installed && installed.namespaces) || []) {
        const head = namespaceHead(ns);
        if (head) virtualNamespaces.add(head.toLowerCase());
    }
    for (const title of (installed && installed.titles) || []) addTitleNamespace(title);

    const knownNames = new Set(namespaces);
    for (const n of libsymbols.getLibrarySymbols(index)) if (IDENT.test(n)) knownNames.add(n.toLowerCase());
    const archiveNames = knownNames.size - namespaces.size;

    /** @type {Map<string, RawDecl>} */
    const decls = new Map();

    // The .tmc first: where it describes a symbol, it is the richer source.
    /** @type {string[]} */
    const tmcFiles = [];
    libsymbols.collectTmcFiles(projectDir, tmcFiles);
    for (const file of tmcFiles) {
        const model = readOnlyParse('tmc-declarations', file, parseTmcDeclarations);
        if (!model) continue;
        for (const n of model.names) knownNames.add(n.toLowerCase());
        // Every namespace the type system names is a head TwinCAT resolves (R30 B1), even when the
        // `.plcproj` references no library by it (`MC`, a type-system-only namespace).
        for (const ns of model.namespaces || []) {
            const head = namespaceHead(ns);
            if (head) virtualNamespaces.add(head.toLowerCase());
        }
        for (const d of model.decls) {
            const key = d.name.toLowerCase();
            // A private copy: the cached model is shared and frozen, and the merge below edits.
            if (!decls.has(key)) decls.set(key, JSON.parse(JSON.stringify(d)));
        }
    }

    // The Event Logger's generated globals: known names even when no event class is found.
    for (const n of ['tc_events', 'tc_event_classes']) knownNames.add(n);
    const eventClasses = [...systemProjectsOf(projectDir), ...tmcFiles]
        .flatMap((file) => readOnlyParse('event-classes', file, parseEventClasses) || []);
    for (const d of eventDeclarations(eventClasses)) {
        const key = d.name.toLowerCase();
        if (!decls.has(key)) decls.set(key, d);
    }

    /** @type {Map<string, FbInitEntry[]>} lower-cased function block → what each dump library says of its FB_init */
    const fbInits = new Map();
    /** @type {Map<string, string>} lower-cased block of the .tmc → its library's namespace, before the dump is merged */
    const tmcNamespaces = new Map();
    for (const [key, d] of decls) if (d.kind === 'fb') tmcNamespaces.set(key, d.namespace || '');

    /** @type {Map<string, RawDecl[]>} */
    const callables = new Map();
    /** @type {DumpFacts} */
    const facts = { aliases: new Map(), values: new Map(), referencedLists: new Set() };

    /** @type {string[]} */
    const sigFiles = [];
    const seen = new Set();
    for (const dir of [projectDir, ...(o.roots || [])]) {
        /** @type {string[]} */
        const found = [];
        if (dir) libsymbols.collectSignatureFiles(dir, found);
        for (const f of found) {
            const k = path.resolve(f).toLowerCase();
            if (!seen.has(k)) { seen.add(k); sigFiles.push(f); }
        }
    }
    for (const file of sigFiles) {
        const parsed = signatureLibrariesFor(file);
        if (!parsed) continue;
        for (const lib of parsed.libraries) {
            addTitleNamespace(lib.name);
            mergeSignatureLibrary(lib, decls, knownNames, libsymbols.namespaceForLibraryTitle(lib.name, index), fbInits, callables, facts);
        }
    }
    /** @type {Map<string, string>} lower-cased namespace → the version its reference pins */
    const pinnedVersions = new Map();
    for (const entry of libsymbols.getLibraryCatalog(index)) {
        if (/^\d+(?:\.\d+)*$/.test(entry.version || '')) pinnedVersions.set(String(entry.namespace || '').toLowerCase(), entry.version);
    }
    applyDumpFacts(decls, facts);
    for (const [key, entries] of fbInits) {
        const d = decls.get(key);
        const init = d && d.kind === 'fb' ? knownFbInit(entries, tmcNamespaces.get(key), pinnedVersions) : null;
        if (d && init) d.methods = [...(d.methods || []).filter(m => !isFbInit(m)), { name: 'FB_init', returnType: 'BOOL', params: init }];
    }
    applyArchiveDeclarations(projectArchiveDeclarations(projectDir, (o.installedLibraries && o.installedLibraries.libraries) || [], o.readArchiveRecords), decls, knownNames, callables);

    // The vendored archives' titles: a `Tc3_GlobalTypes_MC.compiled-library` under `_Libraries`
    // names its namespace even when the `.plcproj` never references it. The walk is the one
    // indexLibrarySymbols already made (filesOut), not a second one.
    for (const file of archiveFiles) {
        addTitleNamespace(path.basename(file).replace(/\.(?:compiled-library-ge33|compiled-library|library)$/i, ''));
        addTitleNamespace(path.basename(path.dirname(path.dirname(file))));
    }

    // The cached stub packs of the referenced libraries (R30 B3), never downloaded here. Their names make a
    // library symbol known, so the filter can drop its message; their declarations fill what no source above has.
    /** @type {Map<string, {library: string, namespace: string}>} */
    const referenced = new Map();
    for (const entry of libsymbols.getLibraryCatalog(index)) {
        for (const name of [entry.title, String(entry.include || '').split(',')[0], entry.namespace]) {
            const trimmed = String(name || '').trim();
            if (trimmed && !referenced.has(trimmed.toUpperCase())) referenced.set(trimmed.toUpperCase(), { library: entry.title, namespace: entry.namespace });
        }
    }
    // XAE may write a reference without its namespace, which the catalog leaves out
    /** @type {string[]} */
    const plcprojs = [];
    if (projectDir) collectPlcProjFiles(projectDir, plcprojs);
    for (const b of plcprojs.flatMap(file => readLibraryReferences(file) || [])) {
        const title = (b.resolution || b.include).split(',')[0].trim();
        if (title && !b.namespace && !referenced.has(title.toUpperCase())) referenced.set(title.toUpperCase(), { library: title, namespace: '' });
    }
    const versions = versionsInUse(agreedVersions(plcprojs.flatMap(file => projectVersions(file))), (installed && installed.libraries) || []);
    const stubs = cachedStubKnowledge(referenced, o.stubCacheDir, versions);
    applyPackDeclarations(stubs.found, decls, knownNames, callables);
    markListAccess(decls, projectDir);
    const parametersOf = applyLibraryParameters(decls, libraryParameters(plcprojs.flatMap(file => readLibraryReferences(file) || [])));
    for (const n of stubs.names) knownNames.add(n);
    for (const ns of stubs.namespaces) {
        const head = namespaceHead(ns);
        if (head) virtualNamespaces.add(head.toLowerCase());
    }
    for (const title of stubs.titles) addTitleNamespace(title);

    // A complete namespace list on this machine is what lets C prove an unknown head wrong. Only a
    // signature dump or a fully-read installed store is complete evidence: the `.tmc` is a build-time
    // export of the types the project used then, so a type added after the last XAE build would
    // otherwise become a false error (amended 2026-12-15 after the R30 review).
    const installedComplete = !!installed && !installed.unknown && !installed.partial &&
        ((installed.namespaces || []).length > 0 || (installed.titles || []).length > 0);
    const evidenceComplete = sigFiles.length > 0 || installedComplete;

    return {
        decls, callables, knownNames, namespaces, virtualNamespaces, hasSignatures: sigFiles.length > 0, evidenceComplete, parametersOf,
        ...libraryAttribution(index, decls),
        stats: { archives: archiveStats.archives, archiveNames, signatureFiles: sigFiles.length, tmcFiles: tmcFiles.length,
            stubPacks: stubs.packs, stubReads: stubs.parsed, ms: Date.now() - started }
    };
}

/**
 * Which library each library name belongs to, named as the project's `.plcproj` references it (the
 * Include's title: `Tc2_Standard`), for what Compile Project tells the user about library code the
 * generated C++ does not cover. Sources: the declaration's own namespace (`.tmc`) or dump library,
 * then the archives filed under a namespace, then a namespace named directly.
 * @param {any} index The fresh symbol index gatherLibraryKnowledge filled.
 * @param {Map<string, RawDecl>} decls
 * @returns {{libraryOf: (name: string) => string, spellingOf: (name: string) => string}} `libraryOf`:
 *   '' when the name cannot be attributed; `spellingOf`: the library's own spelling of a name (the
 *   compiler upper-cased names up to fork release N, and spells them as the source does since), else
 *   the name as given.
 */
function libraryAttribution(index, decls) {
    /** @type {Map<string, string>} lower-cased namespace → the .plcproj's library name */
    const referenceName = new Map();
    for (const entry of libsymbols.getLibraryCatalog(index)) {
        const ns = String(entry.namespace || '').toLowerCase();
        const name = String(entry.include || '').split(',')[0].trim() || entry.title || entry.namespace;
        if (ns && name && !referenceName.has(ns)) referenceName.set(ns, name);
    }
    /** @type {Map<string, string>} lower-cased symbol → namespace */
    const archiveNs = new Map();
    /** @type {Map<string, string>} lower-cased symbol → the library's spelling */
    const spelled = new Map();
    for (const ns of libsymbols.getLibraryNamespaceNames(index)) {
        spelled.set(ns.toLowerCase(), ns);
        for (const n of libsymbols.getNamespaceSymbols(ns, index)) {
            const key = n.toLowerCase();
            if (!archiveNs.has(key)) { archiveNs.set(key, ns); spelled.set(key, n); }
        }
    }
    for (const [key, d] of decls) spelled.set(key, d.name);
    const ofNamespace = (/** @type {string} */ ns) => (ns ? (referenceName.get(ns.toLowerCase()) || ns) : '');
    const spellingOf = (/** @type {string} */ name) => spelled.get(String(name || '').toLowerCase()) || String(name || '');
    /** @type {(name: string) => string} */
    const libraryOf = (name) => {
        const key = String(name || '').toLowerCase();
        if (!key) return '';
        const d = decls.get(key);
        if (d && d.namespace) return ofNamespace(d.namespace);
        if (d && d.library) return d.library;
        if (archiveNs.has(key)) return ofNamespace(/** @type {string} */ (archiveNs.get(key)));
        if (referenceName.has(key)) return /** @type {string} */ (referenceName.get(key));
        return '';
    };
    return { libraryOf, spellingOf };
}

/**
 * Two referenced libraries have a block of one name, and the namespace is not written for the check, so a use may mean
 * either: only the modifiers both have count, of the block and of all it inherits.
 * @param {Array<{key: string, others: Map<string, RawDecl>}>} twins The block's key, and the other library's declarations.
 * @param {Map<string, RawDecl>} decls
 */
function keepAgreedModifiers(twins, decls) {
    const chain = (/** @type {string} */ key, /** @type {(k: string) => RawDecl|undefined} */ of) => {
        /** @type {RawDecl[]} */
        const out = [];
        for (let d = of(key); d && d.kind === 'fb' && !out.includes(d);) {
            out.push(d);
            d = of(String(d.extendsType || '').split('.').pop().toLowerCase());
        }
        return out;
    };
    const closed = (/** @type {string|undefined} */ access) => /^(?:PRIVATE|INTERNAL)$/.test(access || '');
    const agreed = (/** @type {any} */ mine, /** @type {any} */ its) => {
        const out = { ...mine };
        for (const k of ['visibility', 'getVisibility', 'setVisibility', 'abstract', 'final']) {
            if (out[k] && !(its && (its[k] === out[k] || (closed(its[k]) && closed(out[k]))))) delete out[k];
        }
        return out;
    };
    for (const { key, others } of twins) {
        const other = chain(key, k => others.get(k) || decls.get(k));
        const first = (/** @type {'methods'|'properties'} */ list, /** @type {string} */ name) => {
            for (const d of other) for (const m of /** @type {any[]} */ (d[list] || [])) if (m.name.toLowerCase() === name) return m;
            return undefined;
        };
        for (const d of chain(key, k => decls.get(k))) {
            const out = { ...d };
            for (const list of /** @type {const} */ (['methods', 'properties'])) if (d[list]) out[list] = (/** @type {any[]} */ (d[list])).map(m => agreed(m, first(list, m.name.toLowerCase())));
            if (d.name.toLowerCase() === key) Object.assign(out, { abstract: !!d.abstract && !!other[0].abstract, final: !!d.final && !!other[0].final });
            decls.set(d.name.toLowerCase(), out);
        }
    }
}

/**
 * Puts the declarations of the libraries installed as `.library` archives in place of what the `.tmc` and the
 * dump say of the same symbols: the archive is the library's own source, of the version the project resolves. The
 * `.tmc` may be of an older version, but gives a block's actions, which the archive's reading does not. A symbol
 * that another referenced library or the project's `.tmc` itself declares stays that one's.
 * @param {ReturnType<typeof projectArchiveDeclarations>} libraries
 * @param {Map<string, RawDecl>} decls
 * @param {Set<string>} knownNames
 * @param {Map<string, RawDecl[]>} callables
 */
function applyArchiveDeclarations(libraries, decls, knownNames, callables) {
    const same = (/** @type {string|undefined} */ a, /** @type {string} */ b) => !!a && a.toLowerCase() === b.toLowerCase();
    /** @type {Array<{key: string, others: Map<string, RawDecl>}>} */
    const twins = [];
    for (const lib of libraries) {
        const own = (/** @type {RawDecl} */ d) => same(d.library, lib.library) || same(d.namespace, lib.namespace);
        for (const n of lib.names) knownNames.add(n.toLowerCase());
        for (const d of lib.decls) {
            const key = d.name.toLowerCase();
            if ((d.kind === 'fb' || d.kind === 'function') && d.topLevel) callables.set(key, [...(callables.get(key) || []).filter(c => !own(c)), d]);
            const had = decls.get(key);
            if (had && had.kind === 'gvl' && d.kind === 'gvl' && (had.shared || !own(had))) { mergeLists(had, d, true); continue; }
            if (had && !own(had) && (had.namespace || had.origin !== 'sig')) {
                if (had.kind === 'fb' && d.kind === 'fb' && d.topLevel) twins.push({ key, others: new Map(lib.decls.map(x => [x.name.toLowerCase(), x])) });
                continue;
            }
            if (had && d.kind === 'fb') d.actions = [...new Set([...(d.actions || []), ...(had.actions || [])])];
            // The .tmc has a constant's effective value: of an expression, or as the project sets a library parameter
            if (had && had.kind === 'gvl' && d.kind === 'gvl') {
                const before = new Map((had.members || []).map(m => [m.name.toLowerCase(), m]));
                for (const m of d.members || []) {
                    const prior = before.get(m.name.toLowerCase());
                    if (prior && prior.value && (!m.value || had.origin === 'tmc')) m.value = prior.value;
                }
                mergeLists(d, had, false);
            }
            decls.set(key, d);
        }
    }
    keepAgreedModifiers(twins, decls);
}

/**
 * Joins a type two referenced libraries have under one name, of which the project's code may mean either: an enumeration
 * takes the values of both; when a value, a field or the type itself differs, it is `unclear` and not declared.
 * @param {RawDecl} into
 * @param {RawDecl} from
 */
function joinTypes(into, from) {
    const plain = (/** @type {any} */ x) => String(x || '').replace(/\s+/g, '').toLowerCase();
    if (into.kind !== from.kind || plain(into.baseType) !== plain(from.baseType) || plain(into.extendsType) !== plain(from.extendsType)) { into.unclear = true; return; }
    const kept = new Map((into.values || []).map(v => [v.name.toLowerCase(), v]));
    for (const v of from.values || []) {
        const had = kept.get(v.name.toLowerCase());
        if (had ? plain(had.value) !== plain(v.value) : !v.value) into.unclear = true;
        else if (!had) into.values = [...(into.values || []), v];
    }
    const fields = new Map((into.members || []).map(m => [m.name.toLowerCase(), m]));
    for (const m of from.members || []) {
        const had = fields.get(m.name.toLowerCase());
        if (had && plain(had.type) !== plain(m.type)) into.unclear = true;
    }
}

/** A name for a library list whose own is taken: as long as `Syn.GVL`, which stripQualifiers writes as it in the project's code. */
const ownListName = (/** @type {RawDecl} */ d) => `${String(d.namespace || d.library || 'Library').replace(/\W/g, '_')}_${d.name}`;

/**
 * The knowledge with the library lists that have the name of something in the project (`Global_Variables`, `GVL`)
 * under a name of their own: a plain use of a variable the project does not have means the library's.
 * @param {LibraryKnowledge} knowledge
 * @param {Set<string>} userNames
 * @returns {LibraryKnowledge}
 */
function withOwnListNames(knowledge, userNames) {
    /** @type {Map<string, string>} */
    const renamed = new Map();
    const decls = new Map();
    for (const [key, d] of knowledge.decls) {
        const name = d.kind === 'gvl' && userNames.has(key) ? ownListName(d) : d.name;
        const own = name.toLowerCase();
        if (name === d.name || userNames.has(own) || knowledge.decls.has(own)) { decls.set(key, d); continue; }
        renamed.set(own, d.name);
        decls.set(own, { ...d, name, called: d.name });
    }
    if (renamed.size === 0) return knowledge;
    return { ...knowledge, decls, ...(knowledge.libraryOf ? { libraryOf: (/** @type {string} */ n) => knowledge.libraryOf(renamed.get(String(n).toLowerCase()) || n) } : {}) };
}

/**
 * The type to use of two that another source and a pack of the same version give. A pack writes the library parameters in
 * an array's bounds and a string's length as their default numbers, and no subrange: where only that differs the other
 * source's stays, which has them as the project sets them.
 * @param {string|undefined} other
 * @param {string|undefined} pack
 */
function exactType(other, pack) {
    if (!pack || !other) return pack || other || '';
    const shape = (/** @type {string} */ type) => {
        let text = type.toLowerCase().replace(/\[[^\]]*\]/g, bounds => `[${bounds.replace(/[^,]/g, '')}]`);
        for (let before = ''; before !== text;) { before = text; text = text.replace(/\([^()]*\)/g, ''); }
        return text.replace(/\b(w?string)\s*\[\]/g, '$1').replace(/\b\w+\s*\.\s*(?=[a-z_])/g, '').replace(/\s+/g, '');
    };
    // An array's bounds count for more than the length its strings lack
    return shape(other) === shape(pack) && (other.includes('(') || !pack.includes('(') || other.includes('[')) ? other : pack;
}

/**
 * The parameters of a block, a function or a method of which a pack of the same version has a list too. A pack may leave
 * one out, so the other source's list and order stay when the pack has nothing it lacks. When it has, the other source is
 * of an older build and the pack's list counts; but where each has one the other lacks, which is right is not known, and
 * the pack's further ones follow the other source's as inputs a call may leave out.
 * @param {RawMember[]|undefined} other
 * @param {RawMember[]|undefined} pack
 * @returns {{rows: RawMember[], fromPack: boolean, mixed: boolean}} `fromPack`: the list is the pack's; `mixed`: each
 *   source has one the other lacks.
 */
function exactParams(other, pack) {
    const by = (/** @type {RawMember[]|undefined} */ rows) => new Map((rows || []).map(r => [r.name.toLowerCase(), r]));
    const before = by(other);
    // A pack writes a name that is a keyword with a `_` behind it
    const own = (pack || []).map(r => { const as = before.has(r.name.toLowerCase()) ? null : before.get(r.name.toLowerCase().replace(/_$/, '')); return as ? { ...r, name: as.name } : r; });
    const now = by(own);
    const made = (/** @type {RawMember|undefined} */ old, /** @type {RawMember|undefined} */ row) => {
        if (!old || !row) return /** @type {RawMember} */ (old || row);
        // Only a default that the pack writes says something of whether a call may leave the input out
        const { optional, ...rest } = { ...old, ...row, type: exactType(row.scope === 'VAR_IN_OUT' ? old.type.replace(/^\s*REFERENCE\s+TO\s+/i, '') : old.type, row.type), value: row.value || old.value || '' };
        const known = old.optional !== undefined ? old.optional : (row.optional === true ? true : undefined);
        return known === undefined ? rest : { ...rest, optional: known };
    };
    const newer = [...now.keys()].some(name => !before.has(name));
    const mixed = newer && [...before.keys()].some(name => !now.has(name));
    const kept = (other || []).map(r => made(r, now.get(r.name.toLowerCase())));
    const rows = mixed ? [...kept, ...own.filter(r => !before.has(r.name.toLowerCase())).map(r => ({ ...r, optional: true }))]
        : newer ? own.map(r => made(before.get(r.name.toLowerCase()), r)) : kept;
    return { rows, fromPack: newer, mixed };
}

/**
 * Puts what a pack of the very version the project uses says of a symbol in place of what the `.tmc` or the dump says:
 * the `.tmc` may be of an older build, and the dump writes no fields, methods, properties or base types. A pack may lack
 * something, so what only they have stays (exactType, exactParams), and what only the pack has is marked `fromPack`.
 * @param {RawDecl} had Changed. Of the pack's own library, and of its kind.
 * @param {RawDecl} d The pack's.
 */
function takeExact(had, d) {
    /** The pack's rows, each with what the other source knows of it, and then those only the other source has. */
    const joined = (/** @type {any[]|undefined} */ old, /** @type {any[]|undefined} */ rows, /** @type {(row: any, before: any) => any} */ made) => {
        const before = new Map((old || []).map(r => [r.name.toLowerCase(), r]));
        const names = new Set((rows || []).map(r => r.name.toLowerCase()));
        return [...(rows || []).map(r => { const o = before.get(r.name.toLowerCase()); return o ? made(r, o) : { ...r, fromPack: true }; }),
            ...(old || []).filter(r => !names.has(r.name.toLowerCase()))];
    };
    if (d.kind === 'fb' || d.kind === 'function') {
        const { rows, fromPack, mixed } = exactParams(had.io, d.io);
        had.io = rows;
        if (fromPack && had.kind === 'fb') had.ioComplete = false;
        // The list is a guess then: the declaration has the doubt of one that only a pack gives
        if (mixed) had.origin = 'pack';
    }
    if (d.kind === 'function') had.returnType = exactType(had.returnType, d.returnType);
    if (d.kind === 'fb' || d.kind === 'interface') {
        had.methods = joined(had.methods, d.methods, (m, old) => {
            const { rows, fromPack } = exactParams(old.params, m.params);
            return { ...old, ...m, returnType: exactType(old.returnType, m.returnType), params: rows, ...(fromPack || old.fromPack ? { fromPack: true } : {}) };
        });
        had.properties = joined(had.properties, d.properties, (p, old) => ({ ...old, ...p, type: exactType(old.type, p.type), get: !!(p.get || old.get), set: !!(p.set || old.set) }));
        had.implementsTypes = [...new Map([...(had.implementsTypes || []), ...(d.implementsTypes || [])].map(n => [n.toLowerCase(), n])).values()];
        Object.assign(had, { packed: true }, d.abstract ? { abstract: true } : {}, d.final ? { final: true } : {});
    }
    if (d.kind === 'struct') Object.assign(had, { members: joined(had.members, d.members, (m, old) => ({ ...m, type: exactType(old.type, m.type) })) }, d.union ? { union: true } : {});
    if (d.kind === 'enum') Object.assign(had, { values: joined(had.values, d.values, (v, old) => ({ ...v, value: v.value || old.value || '' })) }, d.qualifiedOnly ? { qualifiedOnly: true } : {});
    if (d.kind === 'enum' || d.kind === 'alias') had.baseType = exactType(had.baseType, d.baseType);
    if (d.extendsType) had.extendsType = d.extendsType;
    // The .tmc has a constant's effective value: as the project sets a library parameter
    if (d.kind === 'gvl') {
        had.members = joined(had.members, d.members, (m, old) => ({ ...m, type: exactType(old.type, m.type), constant: !!(m.constant || old.constant),
            value: (had.origin === 'tmc' && old.value) || m.value || old.value || '', ...(old.fromPack || (m.constant && !old.constant) ? { fromPack: true } : {}) }));
    }
}

/**
 * Adds what only the downloaded stub packs give: a symbol no other source declares, and of one that another source
 * describes in part (not an archive, which is complete) the methods, properties, list variables and constant values
 * it lacks. A pack may be of another version of the library, so it replaces nothing, unless it is `exact`ly of the version
 * the project uses (takeExact). A library the project
 * does not reference is one a referenced one needs: its symbols are declared for others only, except a name that
 * another source knows.
 * @param {Array<{library: string, namespace: string, referenced: boolean, exact?: boolean, saysConstant?: boolean, records: any}>} packs
 * @param {Map<string, RawDecl>} decls
 * @param {Set<string>} knownNames Before the packs' own names are added.
 * @param {Map<string, RawDecl[]>} callables
 */
function applyPackDeclarations(packs, decls, knownNames, callables) {
    const same = (/** @type {string|undefined} */ a, /** @type {string|undefined} */ b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
    const fromArchive = [...decls.values()].filter(d => d.origin === 'archive');
    /** @type {Map<string, boolean>} what no source but the packs has → whether a referenced library's pack gave it */
    const packOnly = new Map();
    /** @type {Map<string, Set<string>>} `list.constant` → each type and value the packs give it */
    const given = new Map();
    /** @type {Set<string>} the `list.constant` a pack of the list's own library gives */
    const ownGiven = new Set();
    /** @type {Array<{key: string, others: Map<string, RawDecl>}>} */
    const twins = [];
    // A name in the project's code means a referenced library's
    for (const pack of [...packs].sort((a, b) => Number(b.referenced) - Number(a.referenced))) {
        if (fromArchive.some(d => same(d.library, pack.library))) continue;
        const all = packDeclarations(pack.records, pack);
        if (pack.exact) {
            for (const d of all) {
                d.exact = true;
                if (!pack.saysConstant) continue;
                const said = (/** @type {RawMember[]|undefined} */ rows) => (rows || []).map(r => (r.anyConstant ? { ...r, anyConstant: false } : r));
                Object.assign(d, { io: said(d.io) }, d.methods ? { methods: d.methods.map(m => ({ ...m, params: said(m.params) })) } : {});
            }
        }
        const others = new Map(all.map(d => [d.name.toLowerCase(), d]));
        for (const d of all) {
            // The pack does not know the fields: it says no more than the name does
            if (d.kind === 'struct' && !d.extendsType && (d.members || []).length === 0) continue;
            // A list may be named like a type of another library
            if (d.kind === 'gvl' && decls.has(d.name.toLowerCase()) && /** @type {RawDecl} */ (decls.get(d.name.toLowerCase())).kind !== 'gvl') Object.assign(d, { called: d.name, name: ownListName(d) });
            const key = d.name.toLowerCase();
            const known = [d.name, ...(d.kind === 'gvl' ? (d.members || []).map(m => m.name) : [])].some(n => knownNames.has(n.toLowerCase()));
            d.topLevel = pack.referenced || known;
            const had = decls.get(key);
            if (!had || packOnly.has(key)) {
                if (!had) packOnly.set(key, pack.referenced);
                if ((d.kind === 'fb' || d.kind === 'function') && d.topLevel) callables.set(key, [...(callables.get(key) || []), d]);
            }
            if (!had) { decls.set(key, d); continue; }
            if (d.kind === 'gvl') {
                for (const m of d.members || []) if (m.constant) given.set(`${key}.${m.name.toLowerCase()}`, (given.get(`${key}.${m.name.toLowerCase()}`) || new Set()).add(JSON.stringify([m.type.toLowerCase(), m.value || ''])));
            }
            const own = same(had.library, pack.library) || same(had.namespace, pack.namespace);
            if (packOnly.has(key) && packOnly.get(key) === pack.referenced && !/^(?:fb|function|gvl)$/.test(d.kind)) joinTypes(had, d);
            if (had.kind === 'fb' && d.kind === 'fb' && !own && pack.referenced) twins.push({ key, others });
            if (had.kind !== d.kind || had.origin === 'archive') continue;
            if (pack.exact && own && !had.shared && !packOnly.has(key)) {
                takeExact(had, d);
                const meant = callables.get(key);
                if (meant && (had.kind === 'fb' || had.kind === 'function')) callables.set(key, meant.map(c => (same(c.library, had.library) || same(c.namespace, had.namespace) ? { ...c, returnType: had.returnType, io: (had.io || []).map(p => ({ ...p })) } : c)));
                if (d.topLevel) had.topLevel = true;
                continue;
            }
            if (d.kind === 'gvl') {
                const members = new Map((had.members || []).map(m => [m.name.toLowerCase(), m]));
                const differs = (/** @type {RawMember} */ a, /** @type {RawMember} */ b) => a.type.toLowerCase() !== b.type.toLowerCase() || !!a.constant !== !!b.constant || (a.value || '') !== (b.value || '');
                /** @type {RawMember[]} */
                const lacking = [];
                for (const m of d.members || []) {
                    const of = members.get(m.name.toLowerCase());
                    if (!of) lacking.push({ ...m, fromPack: true });
                    else if (packOnly.has(key) && differs(of, m)) of.unclear = true;
                    if (own && m.constant) ownGiven.add(`${key}.${m.name.toLowerCase()}`);
                }
                mergeLists(had, { ...d, members: lacking }, !own);
                if (d.topLevel) had.topLevel = true;
            } else if (d.kind === 'fb' && own) {
                const names = new Set([had.io, had.locals, had.methods, had.properties].flatMap(l => (l || []).map((/** @type {{name: string}} */ m) => m.name.toLowerCase())));
                const lacking = (/** @type {Array<any>|undefined} */ list) => (list || []).filter(m => !names.has(m.name.toLowerCase())).map(m => ({ ...m, fromPack: true }));
                had.methods = [...(had.methods || []), ...lacking(d.methods)];
                had.properties = [...(had.properties || []), ...lacking(d.properties)];
                Object.assign(had, { packed: true }, d.abstract ? { abstract: true } : {}, d.final ? { final: true } : {});
            }
        }
    }
    keepAgreedModifiers(twins, decls);
    // The other sources put the lists of one name (`Global_Variables`) of several libraries together, under one
    // library's name: there a constant takes the value all packs that have it agree on
    for (const [key, all] of given) {
        const dot = key.indexOf('.');
        const had = decls.get(key.slice(0, dot));
        const m = had && had.kind === 'gvl' && had.origin !== 'archive' ? (had.members || []).find(x => x.name.toLowerCase() === key.slice(dot + 1)) : undefined;
        // Only the list's own library says of a variable that it is a constant
        if (!m || m.value || all.size !== 1 || !(m.constant || ownGiven.has(key))) continue;
        const [type, value] = JSON.parse([...all][0]);
        if (value && type === m.type.toLowerCase()) Object.assign(m, m.constant ? { value } : { constant: true, value, fromPack: true });
    }
}

/**
 * Gives the library constants that the project sets as library parameters the project's value, where that is a literal: every other source may have
 * the library's own, and the `.tmc` that of the last build.
 * @param {Map<string, RawDecl>} decls
 * @param {ReturnType<typeof libraryParameters>} parameters
 * @returns {Set<string>} The libraries with a parameter among them that may size an array: see LibraryKnowledge.parametersOf.
 */
function applyLibraryParameters(decls, parameters) {
    const found = new Set();
    for (const p of parameters) {
        if (/^['"]/.test(p.value)) continue;
        const value = plainLiteral(p.value);
        // TRUE or 2.5 sizes no array; an expression with a name in it may
        if (!value || integerText(value)) for (const n of p.names) found.add(n);
        if (!value) continue;
        for (const d of decls.values()) {
            if (d.kind !== 'gvl' || (d.called || d.name).toLowerCase() !== p.list) continue;
            if (!d.shared && ![d.library, d.namespace].some(n => p.names.has(String(n || '').toLowerCase()))) continue;
            for (const m of d.members || []) if (m.constant && m.name.toLowerCase() === p.key) m.value = value;
        }
    }
    return found;
}

/** Whether a method is the block's FB_init, whose inputs a declaration `fb : FB_X(nSize := 8)` passes. */
const isFbInit = (/** @type {{name: string}} */ m) => /^FB_init$/i.test(m.name);

/**
 * @typedef {Object} FbInitEntry One dump library's entry of a function block.
 * @property {string} library The library's title.
 * @property {string} version
 * @property {string} distributor
 * @property {string} namespace The namespace the project references the library under; '' when it does not.
 * @property {RawMember[]|null} params The FB_init's inputs; null when the entry gives none, which means unknown.
 */

/**
 * What the dump libraries say of an alias's base type and of a global constant's value. Any library of the dump
 * may give one, also one the project does not reference or another version, so nothing is used that two entries
 * give differently.
 * @typedef {object} DumpFacts
 * @property {Map<string, {name: string, baseType: string, bases: Set<string>, referenced: boolean, library: string, namespace: string}>} aliases
 *   Lower-cased type or interface name → its base type as first written, and every base type given (lower-cased,
 *   no spaces); '' for an entry of the name without one.
 * @property {Map<string, Set<string>>} values Lower-cased `list.constant` → every value given; '' for an entry without one.
 * @property {Set<string>} referencedLists The `list.constant` keys a library the project references has.
 */

/**
 * Adds what the dump alone gives, where every entry agrees: an alias no other source declares, and the value of
 * a constant that has none yet (the `.tmc`'s stays), when a library the project references has that constant.
 * An entry without a base type or without a value counts as a different one.
 * @param {Map<string, RawDecl>} decls
 * @param {DumpFacts} facts
 */
function applyDumpFacts(decls, facts) {
    for (const [key, a] of facts.aliases) {
        if (decls.has(key) || a.bases.size !== 1 || a.bases.has('')) continue;
        decls.set(key, { kind: 'alias', name: a.name, origin: 'sig', topLevel: a.referenced, baseType: a.baseType, library: a.library, namespace: a.namespace });
    }
    for (const d of decls.values()) {
        if (d.kind !== 'gvl') continue;
        for (const m of d.members || []) {
            const key = `${d.name.toLowerCase()}.${m.name.toLowerCase()}`;
            const given = facts.values.get(key);
            if (!m.value && m.constant && given && given.size === 1 && !given.has('') && facts.referencedLists.has(key)) m.value = [...given][0];
        }
    }
}

/**
 * Library lists whose variables TwinCAT gives to user code only with the list's name, although no source read
 * here says so (measured in XAE 3.1.4026.22). Lower-cased library title → lower-cased list names.
 */
const QUALIFIED_ONLY_LISTS = new Map([['visuelemmeter', new Set(['commonconstants'])]]);

/**
 * Marks the library lists a plain name does not reach first (`yields`): one of a library whose `.plcproj`
 * reference is a system library's, and one of QUALIFIED_ONLY_LISTS. A list the `.tmc` marks `qualified_only` is
 * not marked: its qualified uses are the usual ones and stay checked. See shadowedListMembers for what the mark decides.
 * @param {Map<string, RawDecl>} decls
 * @param {string} projectDir
 */
function markListAccess(decls, projectDir) {
    const system = new Set();
    /** @type {string[]} */
    const plcprojs = [];
    if (projectDir) collectPlcProjFiles(projectDir, plcprojs);
    for (const file of plcprojs) {
        for (const b of readLibraryReferences(file) || []) if (b.system && b.namespace) system.add(b.namespace.toLowerCase());
    }
    for (const d of decls.values()) {
        if (d.kind !== 'gvl') continue;
        // The dump names the library by its title, the `.tmc` by its namespace: for these libraries they are the same
        const lists = QUALIFIED_ONLY_LISTS.get(String(d.library || '').toLowerCase()) || QUALIFIED_ONLY_LISTS.get(String(d.namespace || '').toLowerCase());
        if ((d.namespace && system.has(d.namespace.toLowerCase())) || (lists && lists.has(d.name.toLowerCase()))) d.yields = true;
    }
}

/**
 * The variables a library list does not declare, because another list declares the name and is the one a
 * plain use means: of the lists that share a name, exactly one does not yield (markListAccess). The compiler knows neither distinction and would call the name ambiguous. Any other sharing is
 * left as it is.
 * @param {RawDecl[]} lists The global lists to be written.
 * @returns {Map<string, Set<string>>} Lower-cased list → the lower-cased variables it leaves out.
 */
function shadowedListMembers(lists) {
    /** @type {Map<string, RawDecl[]>} */
    const owners = new Map();
    for (const d of lists) for (const m of d.members || []) owners.set(m.name.toLowerCase(), [...(owners.get(m.name.toLowerCase()) || []), d]);
    /** @type {Map<string, Set<string>>} */
    const hidden = new Map();
    for (const [name, all] of owners) {
        if (all.length < 2 || all.filter(d => !d.yields).length !== 1) continue;
        for (const d of all) {
            if (!d.yields) continue;
            const key = d.name.toLowerCase();
            hidden.set(key, (hidden.get(key) || new Set()).add(name));
        }
    }
    return hidden;
}

/**
 * The FB_init inputs of a block, or null while they are not known for certain. Only entries of the library
 * the project references for the block count, never a like-named block of another one: a `.tmc` block's
 * library is the one of its namespace, any other block must have entries of a single, referenced library. Of
 * several versions the pinned one decides; without a pin all must give the same inputs.
 * @param {FbInitEntry[]} entries
 * @param {string|undefined} tmcNamespace The namespace the `.tmc` gives the block; undefined when it has no such block.
 * @param {Map<string, string>} pinnedVersions
 * @returns {RawMember[]|null}
 */
function knownFbInit(entries, tmcNamespace, pinnedVersions) {
    const same = (/** @type {string} */ a, /** @type {string} */ b) => a.toLowerCase() === b.toLowerCase();
    let own = tmcNamespace === undefined ? entries : entries.filter(e => same(e.namespace, tmcNamespace));
    if (own.length === 0 || !own[0].namespace || !own.every(e => same(e.namespace, own[0].namespace) && same(e.library, own[0].library))) return null;
    const pinned = pinnedVersions.get(own[0].namespace.toLowerCase());
    if (pinned) own = own.filter(e => e.version === pinned);
    const given = own.filter(e => e.params);
    // Of one version, an entry without FB_init (TwinCAT's own export) says nothing; another version may have none
    const oneVersion = own.every(e => e.version !== '' && e.version === own[0].version && same(e.distributor, own[0].distributor));
    if (given.length === 0 || (!oneVersion && given.length < own.length)) return null;
    const inputsOf = (/** @type {FbInitEntry} */ e) => (e.params || []).map(p => `${p.name}:${p.type}`.toLowerCase()).sort().join('|');
    return given.every(e => inputsOf(e) === inputsOf(given[0])) ? given[0].params : null;
}

/**
 * Adds a like-named list's variables to a list. With `ofOther` it is another library's (`GVL` is a common name): the list
 * is then `shared` when it gains variables, and has no qualified_only mark, which is not known to hold for all of them.
 * @param {RawDecl} into
 * @param {RawDecl} from
 * @param {boolean} ofOther
 */
function mergeLists(into, from, ofOther) {
    if (ofOther && (from.namespace || from.library)) into.namespaces = [...(into.namespaces || []), String(from.namespace || from.library)];
    const byName = new Map((into.members || []).map(m => [m.name.toLowerCase(), m]));
    for (const m of from.members || []) {
        const had = byName.get(m.name.toLowerCase());
        if (had) { had.constant = had.constant || m.constant; continue; }
        (into.members || (into.members = [])).push(m);
        if (ofOther) Object.assign(into, { shared: true, qualifiedOnly: false });
    }
}

/**
 * Merges one library of the dump. The dump's parameter lists are authoritative (complete), so they
 * replace a `.tmc` function block's inputs/outputs; the `.tmc` keeps its methods, properties,
 * actions and base. A global list merges both: the dump says which variables are constants, the
 * `.tmc` gives initial values. A block's FB_init is only collected (see knownFbInit), and so is every
 * function and block of a referenced library: of one name in several, none may be the one a call means
 * (see ambiguousNames). One of a library the project does not reference gives way to a referenced one, and
 * neither replaces nor completes one of the `.tmc` or of another library.
 * @param {any} lib One library of parseLibrarySignaturesXml.
 * @param {Map<string, RawDecl>} decls
 * @param {Set<string>} knownNames
 * @param {string} namespace The namespace the project's `.plcproj` references this library under;
 *   '' when it does not reference it.
 * @param {Map<string, FbInitEntry[]>} fbInits Filled: what this library says of each block's FB_init.
 * @param {Map<string, RawDecl[]>} callables Filled: see LibraryKnowledge.
 * @param {DumpFacts} facts Filled: the alias base types and constant values this library gives.
 */
function mergeSignatureLibrary(lib, decls, knownNames, namespace, fbInits, callables, facts) {
    const referenced = namespace !== '';
    const add = (/** @type {RawDecl} */ d) => {
        knownNames.add(d.name.toLowerCase());
        d.library = String(lib.name || '');
        d.namespace = namespace;
        const key = d.name.toLowerCase();
        const existing = decls.get(key);
        const callable = d.kind === 'fb' || d.kind === 'function';
        if (callable && referenced) callables.set(key, [...(callables.get(key) || []), { ...d, io: (d.io || []).map(p => ({ ...p })) }]);
        const same = !!existing && existing.origin === 'sig' && String(existing.library).toLowerCase() === String(d.library).toLowerCase();
        if (!existing || (callable && referenced && existing.origin === 'sig' && !same && !existing.namespace)) { decls.set(key, d); return; }
        if (callable && !referenced && !same) return;
        const sameName = (/** @type {string|undefined} */ n) => !!n && [namespace, d.library].some(x => String(x || '').toLowerCase() === n.toLowerCase());
        const ofOther = !sameName(existing.namespace) && !sameName(existing.library);
        if (!existing.library) existing.library = d.library;
        if (!existing.namespace) existing.namespace = namespace;
        if (referenced && existing.origin === 'sig') existing.topLevel = true;
        if (callable && existing.kind === d.kind) {
            // Two entries of one library may know different things of an input's default
            const had = new Map((existing.io || []).map(p => [p.name.toLowerCase(), p]));
            for (const p of d.io || []) {
                const other = had.get(p.name.toLowerCase());
                if (!other) continue;
                if (existing.origin === 'sig' && p.optional !== other.optional) p.optional = p.optional || other.optional ? true : undefined;
                p.value = p.value || other.value || '';
                other.optional = p.optional;
                other.value = p.value;
            }
        }
        if (existing.kind === 'fb' && d.kind === 'fb') { existing.io = d.io; existing.ioComplete = true; }
        if (existing.kind === 'gvl' && d.kind === 'gvl') {
            mergeLists(existing, d, ofOther);
        }
    };
    const copyVars = (/** @type {any[]} */ rows, /** @type {string} */ scope) => (rows || []).map(r => ({ name: r.name, type: r.type, scope,
        // Nor does the dump say whether an in-out is a CONSTANT one
        ...(scope === 'VAR_IN_OUT' ? { anyConstant: true } : {}),
        ...(scope === 'VAR_INPUT' ? { value: plainLiteral(r.default), optional: r.default !== undefined ? true : (lib.defaultsKnown ? false : undefined) } : {}) }));
    for (const fb of lib.functionBlocks || []) {
        add({ kind: 'fb', name: fb.name, origin: 'sig', topLevel: referenced, ioComplete: true,
            io: [...copyVars(fb.inputs, 'VAR_INPUT'), ...copyVars(fb.outputs, 'VAR_OUTPUT'), ...copyVars(fb.inouts, 'VAR_IN_OUT')],
            methods: [], properties: [], actions: [], extendsType: '' });
        const key = fb.name.toLowerCase();
        if (!fbInits.has(key)) fbInits.set(key, []);
        /** @type {FbInitEntry[]} */ (fbInits.get(key)).push({ library: String(lib.name || ''), version: String(lib.version || ''),
            distributor: String(lib.distributor || ''), namespace, params: fb.fbInit ? copyVars(fb.fbInit, 'VAR_INPUT') : null });
    }
    for (const fn of lib.functions || []) {
        // The return value is the like-named output; any other output is a VAR_OUTPUT.
        const outputs = parseOutputsOf(fn);
        add({ kind: 'function', name: fn.name, origin: 'sig', topLevel: referenced, returnType: outputs.returnType,
            io: [...copyVars(fn.inputs, 'VAR_INPUT'), ...outputs.others, ...copyVars(fn.inouts, 'VAR_IN_OUT')] });
    }
    for (const t of lib.types || []) knownNames.add(String(t).toLowerCase());
    // What a dump written from an archive says more is only collected: see applyDumpFacts
    const based = new Map((lib.aliases || []).map((/** @type {any} */ a) => [a.name.toLowerCase(), a.baseType]));
    for (const name of [...(lib.types || []), ...(lib.interfaces || [])]) {
        const key = String(name).toLowerCase();
        const baseType = String(based.get(key) || '');
        const entry = facts.aliases.get(key) || { name, baseType, bases: new Set(), referenced: false, library: '', namespace: '' };
        // A type or interface of the name without a base type is another type, or one that is not known
        entry.bases.add(baseType.toLowerCase().replace(/\s+/g, ''));
        if (!entry.baseType) entry.baseType = baseType;
        if (referenced && !entry.referenced) Object.assign(entry, { referenced: true, library: String(lib.name || ''), namespace });
        facts.aliases.set(key, entry);
    }
    for (const t of lib.interfaces || []) knownNames.add(String(t).toLowerCase());
    for (const g of lib.globals || []) {
        const constants = g.constants || [];
        for (const c of constants) knownNames.add(c.name.toLowerCase());
        const selfTyped = constants.length > 0 && constants.every((/** @type {any} */ c) => String(c.type).toLowerCase() === g.name.toLowerCase());
        if (selfTyped) {
            add({ kind: 'enum', name: g.name, origin: 'sig', topLevel: referenced, values: constants.map((/** @type {any} */ c) => ({ name: c.name, value: '' })), baseType: '' });
        } else {
            add({ kind: 'gvl', name: g.name, origin: 'sig', topLevel: referenced,
                members: constants.map((/** @type {any} */ c) => ({ name: c.name, type: c.type, value: '', constant: true })) });
            for (const c of constants) {
                const key = `${g.name.toLowerCase()}.${c.name.toLowerCase()}`;
                facts.values.set(key, (facts.values.get(key) || new Set()).add(plainLiteral(c.value) || ''));
                if (referenced) facts.referencedLists.add(key);
            }
        }
    }
}

/**
 * A dump function's return type and its further outputs: the return value is the output named like
 * the function (else the first, as parseLibrarySignaturesXml reads it); any other is a VAR_OUTPUT.
 * @param {any} fn
 * @returns {{returnType: string, others: RawMember[]}}
 */
function parseOutputsOf(fn) {
    const outputs = Array.isArray(fn.outputs) ? fn.outputs : [];
    if (outputs.length === 0) return { returnType: fn.returnType || '', others: [] };
    const own = outputs.find((/** @type {any} */ o) => String(o.name).toLowerCase() === String(fn.name).toLowerCase()) || outputs[0];
    return {
        returnType: own.type || '',
        others: outputs.filter((/** @type {any} */ o) => o !== own).map((/** @type {any} */ o) => ({ name: o.name, type: o.type, scope: 'VAR_OUTPUT' }))
    };
}

/**
 * The functions and function blocks that two or more referenced libraries declare with different
 * signatures: a plain name may mean either, and a qualifier does not reach the compiler, so none is
 * declared. Several versions of one library are one library.
 * @param {Map<string, RawDecl[]>|undefined} callables
 * @returns {Set<string>} Lower-cased.
 */
function ambiguousNames(callables) {
    const signature = (/** @type {RawDecl} */ d) => {
        const type = (/** @type {string|undefined} */ t) => {
            const text = String(t || '').toLowerCase().replace(/\s+/g, '');
            return d.namespace ? text.split(`${d.namespace.toLowerCase()}.`).join('') : text;
        };
        return [d.kind, type(d.returnType), ...(d.io || []).map(p => `${p.scope}:${p.name.toLowerCase()}:${type(p.type)}`)].join('|');
    };
    const names = new Set();
    for (const [key, all] of callables || []) {
        if (all.length < 2) continue;
        /** @type {Map<string, string>} one signature per library: of several versions, that of the one add() keeps */
        const byLibrary = new Map();
        for (const d of all) {
            const library = String(d.library).toLowerCase();
            if (d.kind === 'fb' || !byLibrary.has(library)) byLibrary.set(library, signature(d));
        }
        if (new Set(byLibrary.values()).size > 1) names.add(key);
    }
    return names;
}

// ── The project's own names ────────────────────────────────────────────────────────────────────

/**
 * The names the project itself declares at the top level: its POUs, interfaces, types, global
 * variable lists and global variables. A library declaration of one of them is never written, and
 * a diagnostic about one is never filtered.
 * @param {Array<{unit: {stText: string, rootName: string, rootType: string, globalListName: string|null}}>} inputs
 * @returns {Set<string>} Lower-cased.
 */
function collectUserNames(inputs) {
    const names = new Set();
    for (const input of inputs || []) {
        const unit = input.unit;
        if (unit.rootName) names.add(unit.rootName.toLowerCase());
        if (unit.globalListName) names.add(unit.globalListName.toLowerCase());
        const code = blankCommentsAndStrings(unit.stText);
        for (const m of code.matchAll(/\b(?:FUNCTION_BLOCK|FUNCTION|PROGRAM|INTERFACE)\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL)\s+)*([A-Za-z_]\w*)/gi)) names.add(m[1].toLowerCase());
        for (const m of code.matchAll(/\bTYPE\s+([A-Za-z_]\w*)/gi)) names.add(m[1].toLowerCase());
        if (unit.rootType === 'GVL') {
            for (const m of code.matchAll(/(?:^|;|\bVAR_GLOBAL\b(?:\s+(?:CONSTANT|RETAIN|PERSISTENT))*)\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?:AT\s+%\S+\s*)?:(?!=)/gi)) {
                for (const n of m[1].split(',')) names.add(n.trim().toLowerCase());
            }
        }
    }
    return names;
}

/**
 * The enumeration values of the project that a plain name reaches: not those of a `qualified_only` enumeration.
 * @param {Array<{unit: {stText: string}}>} inputs
 * @returns {Set<string>} Lower-cased.
 */
function collectUserValues(inputs) {
    const out = new Set();
    for (const { unit } of inputs || []) {
        const raw = String(unit.stText || '');
        const code = blankCommentsAndStrings(raw);
        for (const m of code.matchAll(/\bTYPE\s+[A-Za-z_]\w*\s*:\s*\(/gi)) {
            const before = raw.slice(code.toUpperCase().lastIndexOf('END_TYPE', m.index) + 1, m.index).replace(/\/\/[^\n]*|\(\*[\s\S]*?\*\)|\/\*[\s\S]*?\*\//g, ' ');
            if (/\{\s*attribute\s+'qualified_only'\s*\}/i.test(before)) continue;
            let depth = 1;
            let start = m.index + m[0].length;
            for (let i = start; i < code.length && depth > 0; i++) {
                if (code[i] === '(') depth++;
                else if (code[i] === ')') depth--;
                if (depth === 0 || (depth === 1 && code[i] === ',')) {
                    const name = /^\s*(?:\{[^}]*\}\s*)*([A-Za-z_]\w*)/.exec(code.slice(start, i));
                    if (name) out.add(name[1].toLowerCase());
                    start = i + 1;
                }
            }
        }
    }
    return out;
}

/**
 * The names the project's code uses: `plain` ones, and `qualified` ones as `head.name`. The values an enumeration's own
 * declaration lists are no uses.
 * @typedef {{plain: Set<string>, qualified: Set<string>}} NameUses Lower-cased.
 * @param {string[]} texts
 * @returns {NameUses}
 */
function collectNameUses(texts) {
    const uses = { plain: new Set(), qualified: new Set() };
    for (const text of texts) {
        const code = blankCommentsAndStrings(text).replace(/\bTYPE\s+[A-Za-z_]\w*\s*:\s*\([\s\S]*?\bEND_TYPE\b/gi, ' ');
        for (const m of code.matchAll(/(?<![\w.])[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*|(?<=\.\.)[A-Za-z_]\w*/g)) {
            const parts = m[0].toLowerCase().split('.').map(p => p.trim());
            uses.plain.add(parts[0]);
            for (let i = 1; i < parts.length; i++) uses.qualified.add(`${parts[i - 1]}.${parts[i]}`);
        }
    }
    return uses;
}

/**
 * How a library enumeration or global list is declared when a plain name of the project's code means one of the
 * project's own enumeration values: without its value or variable of that name, or, when the code uses that one with
 * the type's or list's name, with the values or variables under that name only.
 * @param {string} owner
 * @param {string[]} names Its values or variables.
 * @param {Set<string>|undefined} userValues The project's own values.
 * @param {NameUses|undefined} uses
 * @param {'always'|'last'|'never'} [leaveOut] Whether a name may go: always; only when another one is used plainly
 *   (an enumeration keeps its values where it can); or never, as the next value of an enumeration would change.
 * @returns {{qualified: boolean, out: Set<string>}} `out`: the names to leave out, lower-cased.
 */
function besideUserValues(owner, names, userValues, uses, leaveOut = 'always') {
    const own = new Set(names.map(n => n.toLowerCase()).filter(n => userValues && userValues.has(n) && uses && uses.plain.has(n)));
    if (own.size === 0 || !uses) return { qualified: false, out: new Set() };
    const others = names.some(n => !own.has(n.toLowerCase()) && uses.plain.has(n.toLowerCase()));
    const needed = [...own].some(n => uses.qualified.has(`${owner.toLowerCase()}.${n}`));
    return needed || leaveOut === 'never' || (leaveOut === 'last' && !others) ? { qualified: true, out: new Set() } : { qualified: false, out: own };
}

/**
 * What the project's own blocks declare: each block's methods and properties, and the in-out parameters of all blocks,
 * methods and functions.
 * @param {Array<{unit: {stText: string}}>} inputs
 * @returns {{members: Map<string, Set<string>>, inOuts: Set<string>, inOutsOf: Map<string, Set<string>>}} `inOutsOf`: those of each block, function and method, by its name. Lower-cased.
 */
function collectUserMembers(inputs) {
    const members = new Map();
    const inOuts = new Set();
    /** @type {Map<string, Set<string>>} */
    const inOutsOf = new Map();
    for (const { unit } of inputs || []) {
        const code = blankCommentsAndStrings(unit.stText);
        for (const m of code.matchAll(/\bVAR_IN_OUT\b([\s\S]*?)\bEND_VAR\b/gi)) for (const n of declaredNamesIn(`VAR ${m[1]}`)) inOuts.add(n);
        const callables = [...code.matchAll(/(?<!\w)(?:FUNCTION_BLOCK|FUNCTION|METHOD|PROGRAM)\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL|OVERRIDE)\s+)*([A-Za-z_]\w*)/gi)];
        callables.forEach((m, i) => {
            const key = m[1].toLowerCase();
            const names = inOutsOf.get(key) || new Set();
            for (const x of code.slice(m.index, (callables[i + 1] || {}).index).matchAll(/\bVAR_IN_OUT\b([\s\S]*?)\bEND_VAR\b/gi)) for (const n of declaredNamesIn(`VAR ${x[1]}`)) names.add(n);
            inOutsOf.set(key, names);
        });
        const heads = [...code.matchAll(/\bFUNCTION_BLOCK\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL)\s+)*([A-Za-z_]\w*)/gi)];
        heads.forEach((m, i) => members.set(m[1].toLowerCase(), new Set([...code.slice(m.index, (heads[i + 1] || {}).index)
            .matchAll(/\b(?:METHOD|PROPERTY)\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL|OVERRIDE)\s+)*([A-Za-z_]\w*)/gi)].map(x => x[1].toLowerCase()))));
    }
    return { members, inOuts, inOutsOf };
}

/**
 * The function blocks the project itself declares, each with its base ('' for none), without a qualifier,
 * and whether it declares an FB_init of its own.
 * @param {Array<{unit: {stText: string}}>} inputs
 * @returns {Map<string, {base: string, ownInit: boolean}>} Lower-cased.
 */
function collectUserBlocks(inputs) {
    const blocks = new Map();
    for (const input of inputs || []) {
        const code = blankCommentsAndStrings(input.unit.stText);
        const heads = [...code.matchAll(/\bFUNCTION_BLOCK\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL)\s+)*([A-Za-z_]\w*)(?:\s+EXTENDS\s+([A-Za-z_][\w.]*))?/gi)];
        heads.forEach((m, i) => blocks.set(m[1].toLowerCase(), {
            base: String(m[2] || '').split('.').pop().toLowerCase(),
            ownInit: /\bMETHOD\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL)\s+)*FB_init\b/i.test(code.slice(m.index, (heads[i + 1] || {}).index))
        }));
    }
    return blocks;
}

/**
 * The interfaces the project itself declares, each with its bases without qualifiers.
 * @param {Array<{unit: {stText: string}}>} inputs
 * @returns {Map<string, string[]>} Lower-cased.
 */
function collectUserInterfaces(inputs) {
    const interfaces = new Map();
    for (const input of inputs || []) {
        const code = blankCommentsAndStrings(input.unit.stText);
        for (const m of code.matchAll(/\bINTERFACE\s+(?:(?:PUBLIC|INTERNAL)\s+)*([A-Za-z_]\w*)(?:\s+EXTENDS\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*))?/gi)) {
            interfaces.set(m[1].toLowerCase(), String(m[2] || '').split(',').map(b => b.trim().split('.').pop().toLowerCase()).filter(Boolean));
        }
    }
    return interfaces;
}

/**
 * What is known of the FB_init a declaration of block `owner` passes arguments to, when it is a library's:
 * the block's own, or the first library base's of a project block. A derived block's FB_init repeats its
 * base's inputs in TwinCAT, so a known one is complete, and a project block's own is the one that counts.
 * @param {string} owner
 * @param {{decls: Map<string, RawDecl>, knownNames: Set<string>, userNames: Set<string>, userBlocks: ReturnType<typeof collectUserBlocks>,
 *   ambiguous: Set<string>}} o `ambiguous`: see ambiguousNames; which block's FB_init such a name means is unknown.
 * @returns {{owner: string, inputs: Set<string>|null}|null} The library block and its FB_init's inputs
 *   (lower-cased; null when nothing here gives its FB_init), or null when the FB_init is
 *   the project's own or no library block is involved.
 */
function libraryFbInit(owner, o) {
    let key = String(owner || '').toLowerCase();
    let ofProject = false;
    const seen = new Set();
    for (let block = o.userBlocks.get(key); block; block = o.userBlocks.get(key)) {
        if (block.ownInit || !block.base || seen.has(key)) return null;
        seen.add(key);
        ofProject = true;
        key = block.base;
    }
    if (o.userNames.has(key)) return null;
    let d = o.decls.get(key);
    // The base of a project block that nothing here knows is as unknown as its FB_init
    if (!ofProject && !d && !o.knownNames.has(key)) return null;
    const name = d ? d.name : key;
    if (!d || o.ambiguous.has(key) || !(d.methods || []).some(isFbInit)) return { owner: name, inputs: null };
    const inputs = new Set();
    for (let guard = 0; d && guard < 32; guard++) {
        for (const m of (d.methods || []).filter(isFbInit)) for (const p of m.params) inputs.add(p.name.toLowerCase());
        d = d.extendsType ? o.decls.get(String(d.extendsType).split('.').pop().toLowerCase()) : undefined;
    }
    return { owner: name, inputs };
}

/**
 * The key that identifies one check input's file in a per-file map: the resolved, lower-cased path
 * (a file may reach a check through a differently cased spelling). '' when the input carries none.
 * @param {string} filePath
 * @returns {string}
 */
function inputFileKey(filePath) {
    const p = String(filePath || '').trim();
    if (!p) return '';
    try { return path.resolve(p).toLowerCase(); } catch (e) { return p.toLowerCase(); }
}

/**
 * Replaces comments, pragmas and string literals with spaces (newlines kept), so a scan over the
 * result sees code only and every offset still matches the original.
 * @param {string} text
 * @returns {string}
 */
function blankCommentsAndStrings(text) {
    const s = String(text || '');
    let out = '';
    let i = 0;
    const blank = (/** @type {string} */ part) => part.replace(/[^\r\n]/g, ' ');
    while (i < s.length) {
        const two = s.slice(i, i + 2);
        let end = -1;
        if (two === '(*') end = blockCommentEnd(s, i);   // nests: (* (* *) *)
        else if (two === '/*') { end = s.indexOf('*/', i + 2); end = end < 0 ? s.length : end + 2; }
        else if (two === '//') { end = s.indexOf('\n', i); end = end < 0 ? s.length : end; }
        else if (s[i] === '{') { end = s.indexOf('}', i + 1); end = end < 0 ? s.length : end + 1; }
        else if (s[i] === '\'' || s[i] === '"') {
            const q = s[i];
            let j = i + 1;
            while (j < s.length && s[j] !== q && s[j] !== '\n') j += s[j] === '$' ? 2 : 1;
            end = Math.min(j + 1, s.length);
        }
        if (end > i) { out += blank(s.slice(i, end)); i = end; } else { out += s[i]; i++; }
    }
    return out;
}

// ── Qualifiers ─────────────────────────────────────────────────────────────────────────────────

/**
 * The names a unit declares itself, at the head of a declaration list (`global : ST_SynPos;`,
 * `a, b : INT;`, `x AT %IX0.0 : BOOL;`). A name here is a local variable, never a namespace head.
 * The block keywords are case-insensitive, as the compiler's lexer is.
 *
 * Deliberately conservative, and unit-wide: a name found declared ANYWHERE in the unit disables
 * stripping of that head for the WHOLE unit — including a CASE/GOTO label or a TYPE/STRUCT head
 * this over-matches. Leaving a real qualifier in place costs a filtered false positive (the filter's
 * `bareLibraryName` split catches a known tail); stripping a declared variable's head would corrupt
 * the check unit. A qualified name whose tail is unknown locally still false-positives (R30).
 * @param {string} code The unit's text with comments and strings blanked.
 * @returns {Set<string>} Lower-cased.
 */
function declaredNamesIn(code) {
    const names = new Set();
    const re = /(?:\bVAR(?:_INPUT|_OUTPUT|_IN_OUT|_GLOBAL|_TEMP|_STAT|_INST|_EXTERNAL|_CONFIG)?\b|^|[;\r\n])\s*(?:(?:CONSTANT|RETAIN|PERSISTENT)\s+)*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?:AT\s+%\S+\s*)?:(?!=)/gim;
    let m;
    while ((m = re.exec(code)) !== null) {
        for (const n of m[1].split(',')) names.add(n.trim().toLowerCase());
    }
    return names;
}

/**
 * Blanks every library namespace qualifier in a unit's text: `Tc2_Standard.TON` → `             TON`.
 * The compiler cannot parse a qualified type and would read `Ns.F()` as a member of an undeclared
 * variable. The qualifier is replaced by as many spaces, so every column the compiler reports is
 * still the column in the pane. A head that the project itself declares (a user name), that the
 * unit itself declares as a variable (`global.fX := 1.0;` with a local `global`), or that follows
 * a `.` (a member, not a qualifier), is left alone; so are comments and strings.
 * @param {string} text
 * @param {Set<string>} namespaces Lower-cased .plcproj namespaces.
 * @param {Set<string>} userNames Lower-cased.
 * @param {Set<string>} [virtualNamespaces] Lower-cased virtual namespaces (`GLOBAL`), treated like
 *   `namespaces` but never reported as a library the project references.
 * @param {Map<string, Set<string>|null>} [renamedLists] Library lists declared under a name of their own, by it: `Syn.GVL` is
 *   written as `Syn_GVL`; or, for a list that has the variables of several libraries, blanked before one of these variables.
 * @returns {{text: string, count: number, uses: Array<{namespace: string, name: string}>}} `uses`: each
 *   qualifier stripped, with the name it qualified (as written).
 */
function stripQualifiers(text, namespaces, userNames, virtualNamespaces, renamedLists = new Map()) {
    /** @type {Array<{namespace: string, name: string}>} */
    const uses = [];
    const registry = namespaces || new Set();
    const virtual = virtualNamespaces || new Set();
    if (registry.size === 0 && virtual.size === 0) return { text, count: 0, uses };
    const code = blankCommentsAndStrings(text);
    const declared = declaredNamesIn(code);
    const chars = text.split('');
    let count = 0;
    const re = /[A-Za-z_]\w*/g;
    let m;
    while ((m = re.exec(code)) !== null) {
        const lower = m[0].toLowerCase();
        if ((!registry.has(lower) && !virtual.has(lower)) || userNames.has(lower) || declared.has(lower)) continue;
        let k = m.index - 1;
        while (k >= 0 && (code[k] === ' ' || code[k] === '\t')) k--;
        // A single `.` is a member access; the second dot of a range (`0..GLOBAL.cMax`) is not, so
        // the head there is a qualifier and is stripped.
        if (k >= 0 && code[k] === '.' && code[k - 1] !== '.') continue;
        let j = m.index + m[0].length;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
        if (code[j] !== '.' || code[j + 1] === '.') continue;
        let after = j + 1;
        while (after < code.length && (code[after] === ' ' || code[after] === '\t')) after++;
        if (!/[A-Za-z_]/.test(code[after] || '')) continue;
        const name = (/^[A-Za-z_]\w*/.exec(code.slice(after)) || [''])[0];
        for (let p = m.index; p < after; p++) if (code[p] !== '\n') chars[p] = ' ';
        const plain = renamedLists.get(`${lower}_${name.toLowerCase()}`);
        if (plain === null) [...`${m[0]}_`].forEach((c, i) => { chars[after - m[0].length - 1 + i] = c; });
        const variable = plain ? /^\w+\s*\.\s*(?=(\w+))/.exec(code.slice(after, after + 400)) : null;
        if (plain && variable && plain.has(variable[1].toLowerCase()) && !declared.has(variable[1].toLowerCase())) for (let p = after; p < after + variable[0].length; p++) if (!/\s/.test(code[p])) chars[p] = ' ';
        count++;
        uses.push({ namespace: m[0], name });
    }
    return { text: chars.join(''), count, uses };
}

// ── Selection and writing ──────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} ExtraFile A generated compiler input.
 * @property {string} name File name inside the run's temporary directory.
 * @property {string} text
 * @property {string|null} globalListName The global list it declares, else null.
 */

/**
 * @typedef {Object} DeclarationSet
 * @property {ExtraFile[]} files One file per declaration (a declaration the compiler cannot parse
 *   costs only itself) — global lists first; past MAX_DECLARATION_FILES the others are grouped.
 * @property {Set<string>} declared Lower-cased names written.
 * @property {Set<string>} owners Lower-cased function blocks and structs written (their member
 *   lists may be partial — see the filter).
 * @property {Set<string>} globalLists Lower-cased global lists written.
 * @property {Set<string>} partialIo Lower-cased function blocks written with a parameter list that
 *   may be incomplete (from the `.tmc` alone).
 * @property {{skippedCompiler: number, skippedUser: number, ambiguous: number, unresolved: number}} counts
 */

/**
 * The library integer constants whose value the sources give, for array bounds and string lengths
 * in library declarations: a global-list variable the dump marks CONSTANT with an integer initial
 * value from the `.tmc`, or from a dump written from an archive (applyDumpFacts). A name the project declares itself, or that two lists give different
 * values, is left out. Keys: `name` and `list.name`, lower-cased.
 * @param {LibraryKnowledge} knowledge
 * @param {Set<string>} userNames
 * @returns {Map<string, string>}
 */
function libraryConstants(knowledge, userNames) {
    /** @type {Map<string, string>} */
    const out = new Map();
    const conflicting = new Set();
    for (const d of knowledge.decls.values()) {
        if (d.kind !== 'gvl') continue;
        for (const m of d.members || []) {
            const key = m.name.toLowerCase();
            const value = m.constant && !m.unclear ? integerText(m.value || '') : '';
            if (!value || userNames.has(key) || !IDENT.test(m.name)) continue;
            out.set(`${(d.called || d.name).toLowerCase()}.${key}`, value); // the library's own types use its name there
            if (out.has(key) && out.get(key) !== value) conflicting.add(key);
            out.set(key, value);
        }
    }
    for (const key of conflicting) out.delete(key);
    return out;
}

/**
 * Chooses and writes the declarations for one check: the library symbols the units reference
 * (by name, or a global list / enumeration through one of its members), plus — transitively — the
 * library types those need. A declaration with a type that resolves to nothing declared is
 * dropped, repeatedly, until what is left is closed. An optional part (a method, a property, a
 * struct field, a global variable) with such a type is dropped on its own.
 * TwinCAT's own types (SYSTEM_TYPES) are written when a unit or a declaration names them, also when no source has them.
 * @param {LibraryKnowledge} knowledge
 * @param {{texts: string[], userNames: Set<string>, compilerNames: Set<string>, compilerTypes?: Set<string>, ambiguous?: Set<string>, userValues?: Set<string>, uses?: NameUses}} o
 *   `compilerTypes`: the compiler's names a type may resolve to (compilerProvidedTypeNames); without
 *   it, `compilerNames` serves. `ambiguous`: names not to declare (see ambiguousNames).
 * @returns {DeclarationSet}
 */
function buildDeclarations(knowledge, o) {
    // A library declaration's own type may be spelled with a virtual qualifier (`GLOBAL.X`), so the
    // type reader must know the virtual set as well as the `.plcproj`'s.
    const ns = new Set([...(knowledge.namespaces || []), ...(knowledge.virtualNamespaces || [])]);
    const constants = libraryConstants(knowledge, o.userNames);
    const rt = (/** @type {string} */ t) => readType(t, ns, constants);
    const referenced = new Set();
    for (const text of o.texts) for (const m of String(text).matchAll(/[A-Za-z_]\w*/g)) referenced.add(m[0].toLowerCase());
    const counts = { skippedCompiler: 0, skippedUser: 0, ambiguous: 0, unresolved: 0 };
    const isCompiler = (/** @type {string} */ key) => o.compilerNames.has(key.toUpperCase()) || isConversionName(key.toUpperCase());
    const conflicts = (/** @type {string} */ key) => {
        if (o.userNames.has(key)) return 'user';
        if (isCompiler(key)) return 'compiler';
        if ((o.ambiguous && o.ambiguous.has(key)) || (knowledge.decls.get(key) || { unclear: false }).unclear) return 'ambiguous';
        return '';
    };

    /** Required type dependencies of a declaration (all must resolve), or null if one is unreadable. */
    const requiredDeps = (/** @type {RawDecl} */ d) => {
        /** @type {string[]} */
        const deps = [];
        const need = (/** @type {string} */ t, result = false) => { const r = rt(t); if (!r || (result && r.result === null)) return false; deps.push(...r.deps); return true; };
        if (d.kind === 'fb' || d.kind === 'function') {
            for (const p of d.io || []) if (!need(p.type) || !writable(p.name)) return null;
        }
        if (d.kind === 'function' && !need(d.returnType || '', true)) return null;
        if (d.kind === 'alias' && !need(d.baseType || '')) return null;
        if ((d.kind === 'fb' || d.kind === 'struct') && d.extendsType) {
            const base = stripNamespaces(d.extendsType, ns);
            if (!base) return null;
            deps.push(base.toLowerCase());
        }
        return deps;
    };
    /** Optional dependencies: each part needs its own. */
    const optionalDeps = (/** @type {RawDecl} */ d) => {
        /** @type {string[]} */
        const deps = [];
        const add = (/** @type {string} */ t) => { const r = rt(t); if (r) deps.push(...r.deps); };
        for (const m of d.members || []) add(m.type);
        for (const m of d.methods || []) { if (m.returnType) add(m.returnType); for (const p of m.params) add(p.type); }
        for (const p of d.properties || []) add(p.type);
        // Only an archive's own variables: a `.tmc` lists the instances inside them too
        if (d.origin === 'archive') for (const m of d.locals || []) add(m.type);
        for (const i of d.implementsTypes || []) add(i);
        return deps;
    };

    // Roots: what the units reference.
    const included = new Set();
    for (const [key, d] of knowledge.decls) {
        if (!d.topLevel) continue;
        let hit = referenced.has(key);
        if (!hit && d.kind === 'gvl') hit = (d.members || []).some(m => referenced.has(m.name.toLowerCase()));
        if (!hit && d.kind === 'enum') hit = (d.values || []).some(v => referenced.has(v.name.toLowerCase()));
        if (!hit) continue;
        const c = conflicts(key);
        if (c === 'user') { counts.skippedUser++; continue; }
        if (c === 'compiler') { counts.skippedCompiler++; continue; }
        if (c === 'ambiguous') { counts.ambiguous++; continue; }
        included.add(key);
    }
    const compilerTypes = o.compilerTypes || o.compilerNames;
    /** @type {Map<string, RawDecl>} */
    const system = new Map();
    for (const [name, baseType] of SYSTEM_TYPES) {
        const key = name.toLowerCase();
        if (o.userNames.has(key) || compilerTypes.has(name)) continue;
        if (!knowledge.decls.has(key)) system.set(key, { kind: 'alias', name, origin: 'system', topLevel: false, baseType });
        if (referenced.has(key) && !conflicts(key)) included.add(key);
    }
    const declOf = (/** @type {string} */ key) => knowledge.decls.get(key) || system.get(key);
    // Closure over the types they need.
    const queue = [...included];
    while (queue.length > 0) {
        const d = declOf(/** @type {string} */ (queue.pop()));
        if (!d) continue;
        for (const dep of [...(requiredDeps(d) || []), ...optionalDeps(d)]) {
            if (included.has(dep) || !declOf(dep) || conflicts(dep)) continue;
            included.add(dep);
            queue.push(dep);
        }
    }
    // Prune what cannot be resolved, until nothing changes.
    const resolves = (/** @type {string} */ dep) => compilerTypes.has(dep.toUpperCase()) || isConversionName(dep.toUpperCase()) || included.has(dep);
    const typeOk = (/** @type {string} */ t, /** @type {'text'|'base'|'result'|'property'} */ at = 'text') => { const r = rt(t); return !!r && r[at] !== null && r.deps.every(resolves); };
    let changed = true;
    while (changed) {
        changed = false;
        for (const key of [...included]) {
            const d = /** @type {RawDecl} */ (declOf(key));
            const deps = requiredDeps(d);
            // As renderDeclaration: a structure with no member it can write is not written, so nothing may need it
            const empty = (d.kind === 'struct' && !(d.members || []).some(m => writable(m.name) && typeOk(m.type))) ||
                (d.kind === 'enum' && (d.values || []).length === 0);
            if (!deps || empty || !deps.every(resolves)) {
                included.delete(key);
                counts.unresolved++;
                changed = true;
            }
        }
    }

    const typeText = (/** @type {string} */ t, /** @type {'text'|'base'|'result'|'property'} */ at = 'text') => String(/** @type {TypeRef} */ (rt(t))[at]);
    /** A variable's initial value when the compiler takes it for the type, else ''. A named type counts as what it stands for. */
    const initialValue = (/** @type {RawMember} */ m, /** @type {boolean} */ structMember) => {
        let r = m.value ? rt(m.type) : null;
        for (let guard = 0; r && guard < 8; guard++) {
            if (r.deps.length === 0 || !IDENT.test(r.text)) return literalFits(r.text, String(m.value), structMember) ? String(m.value) : '';
            const d = included.has(r.deps[0]) ? declOf(r.deps[0]) : undefined;
            if (d && d.kind === 'enum') return /^[+-]?\d+$/.test(String(m.value)) ? String(m.value) : '';
            r = d && d.kind === 'alias' ? rt(d.baseType || '') : null;
        }
        return '';
    };
    /** @type {ExtraFile[]} */
    const files = [];
    const owners = new Set();
    const globalLists = new Set();
    const partialIo = new Set();
    /** @type {string[]} */
    const texts = [];
    const shadowed = shadowedListMembers([...included].map(key => /** @type {RawDecl} */ (declOf(key))).filter(d => d && d.kind === 'gvl'));
    /** The library interfaces a block or interface of the project has, with their bases. */
    const implemented = new Set();
    const asked = o.texts.flatMap(text => [...blankCommentsAndStrings(String(text)).matchAll(/\b(?:IMPLEMENTS|EXTENDS)\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gi)].flatMap(m => m[1].split(',')));
    while (asked.length > 0) {
        const key = String(/** @type {string} */ (asked.pop()).trim().split('.').pop()).toLowerCase();
        const d = implemented.has(key) ? undefined : declOf(key);
        implemented.add(key);
        if (d) asked.push(...(d.implementsTypes || []), ...(d.extendsType ? [d.extendsType] : []));
    }
    for (const key of [...included].sort()) {
        const d = /** @type {RawDecl} */ (declOf(key));
        const text = renderDeclaration(d, { typeOk, typeText, initialValue, ns, decls: knowledge.decls, included, userNames: o.userNames, userValues: o.userValues, uses: o.uses, shadowed: shadowed.get(key), implemented });
        if (!text) { included.delete(key); counts.unresolved++; continue; }
        if (d.kind === 'gvl') files.push({ name: `lib-${files.length + 1}.st`, text, globalListName: d.name });
        else texts.push(text);
        if (d.kind === 'fb' || d.kind === 'struct' || d.kind === 'interface') owners.add(key);
        if (d.kind === 'fb' && !d.ioComplete) partialIo.add(key);
        if (d.kind === 'gvl') globalLists.add(key);
    }
    // One file per declaration, so one the compiler cannot parse costs only itself — up to
    // MAX_DECLARATION_FILES; beyond that they are grouped, to keep the command line short (Windows).
    const perFile = Math.max(1, Math.ceil(texts.length / MAX_DECLARATION_FILES));
    for (let i = 0; i < texts.length; i += perFile) {
        files.push({ name: `lib-${files.length + 1}.st`, text: texts.slice(i, i + perFile).join('\n'), globalListName: null });
    }
    return { files, declared: included, owners, globalLists, partialIo, counts };
}

/**
 * Writes one declaration as Structured Text — interface only.
 * @param {RawDecl} d
 * @param {{typeOk: (t: string, at?: 'text'|'base'|'result'|'property') => boolean, typeText: (t: string, at?: 'text'|'base'|'result'|'property') => string,
 *   initialValue: (m: RawMember, structMember: boolean) => string, ns: Set<string>, decls: Map<string, RawDecl>,
 *   included: Set<string>, userNames?: Set<string>, userValues?: Set<string>, uses?: NameUses, shadowed?: Set<string>, implemented?: Set<string>}} c `userNames`: a global the project declares
 *   itself is left out of a library list (a plain use would otherwise be ambiguous). `userValues`: the project's own
 *   enumeration values, which a plain name means before a library's. `implemented`: the library interfaces
 *   a project block has; a method with an in-out that may be CONSTANT is left out there. `shadowed`: the list's
 *   variables another list declares in its place (shadowedListMembers).
 * @returns {string} '' when nothing writable is left.
 */
function renderDeclaration(d, c) {
    const row = (/** @type {RawMember} */ r) => {
        const value = c.initialValue(r, d.kind === 'struct');
        // The caller's variable is passed itself: one of a subrange's base type is not of the subrange
        return `\t${r.name} : ${c.typeText(r.type, r.scope === 'VAR_IN_OUT' ? 'base' : 'text')}${value ? ` := ${value}` : ''};`;
    };
    const vars = (/** @type {string} */ keyword, /** @type {RawMember[]} */ rows) => (rows.length === 0 ? [] : [keyword, ...rows.map(row), 'END_VAR']);
    /** Parameters in their order (positional arguments go by it), a block for each run of one kind. An in-out that may be a CONSTANT one is written so: it takes a variable too. */
    const parameters = (/** @type {RawMember[]} */ rows) => {
        const kindOf = (/** @type {RawMember} */ r) => (r.scope === 'VAR_IN_OUT' && (r.constant || r.anyConstant) ? 'VAR_IN_OUT CONSTANT' : String(r.scope));
        const all = rows.filter(r => /^VAR_(?:INPUT|OUTPUT|IN_OUT)$/.test(String(r.scope)) && writable(r.name));
        const out = [];
        for (let i = 0, end; i < all.length; i = end) {
            for (end = i; end < all.length && kindOf(all[end]) === kindOf(all[i]);) end++;
            out.push(...vars(kindOf(all[i]), all.slice(i, end)));
        }
        return out;
    };
    const lines = [];
    /** The known ones of the interfaces a block implements or an interface extends, without qualifiers. */
    const interfaces = () => [...new Set((d.implementsTypes || []).map(i => String(stripNamespaces(i, c.ns) || '')).filter(i => {
        const known = c.decls.get(i.toLowerCase());
        return !!known && known.kind === 'interface' && c.included.has(i.toLowerCase());
    }))].join(', ');
    /** The interfaces a block implements (`from`: with those of these blocks), with their bases. */
    const allInterfaces = (/** @type {RawDecl[]} */ from = [d]) => {
        const all = new Set();
        for (const queue = [...from]; queue.length > 0;) for (const i of /** @type {RawDecl} */ (queue.pop()).implementsTypes || []) {
            const known = c.decls.get(String(stripNamespaces(i, c.ns) || '').toLowerCase());
            if (known && known.kind === 'interface' && !all.has(known)) { all.add(known); queue.push(known); }
        }
        return /** @type {RawDecl[]} */ ([...all]);
    };
    /**
     * The words before a member's name. The compiler takes these files for the project's own, so an INTERNAL member is
     * written PRIVATE, or open where an interface asks for it (`asked`): the compiler would refuse the block.
     */
    const marks = (/** @type {any} */ m, asked = false) => {
        const access = m.visibility === 'INTERNAL' ? (asked ? '' : 'PRIVATE') : m.visibility;
        // A PRIVATE member cannot be ABSTRACT: no other block could provide it
        return [access, m.abstract && access !== 'PRIVATE' && 'ABSTRACT', m.final && 'FINAL'].filter(Boolean).map(w => `${w} `).join('');
    };
    /** The methods and properties of `of` whose types resolve, except the names in `taken`, which it adds to. */
    const memberLines = (/** @type {Set<string>} */ taken, of = d, asked = new Set()) => {
        const out = [];
        const accessor = (/** @type {string} */ word, /** @type {string|undefined} */ own, /** @type {boolean} */ open) => {
            const access = marks({ visibility: own }, open).trim();
            out.push(access ? `${word} ${access}` : word, `END_${word}`);
        };
        // A subrange is written as its base type in some places. In an interface that would refuse a block that
        // implements it as it is, so such a member is left out there.
        const changed = (/** @type {string[]} */ ...types) => of.kind === 'interface' && types.some(t => /\([^()]*\.\./.test(t));
        for (const m of of.methods || []) {
            const key = m.name.toLowerCase();
            if (!writable(m.name) || taken.has(key) || changed(m.returnType || '', ...m.params.map(p => p.type))) continue;
            if (of.kind === 'interface' && c.implemented && c.implemented.has(of.name.toLowerCase()) && m.params.some(p => p.anyConstant)) continue;
            // FB_init is written with the inputs whose types resolve: its arguments are named, so one left
            // out shifts nothing, and the filter drops the error on it (libraryFbInit).
            const params = isFbInit(m) ? m.params.filter(p => c.typeOk(p.type)) : m.params;
            if ((m.returnType && !c.typeOk(m.returnType, 'result')) || !params.every(p => writable(p.name) && c.typeOk(p.type))) continue;
            taken.add(key);
            out.push(`METHOD ${marks(m, asked.has(key))}${m.name}${m.returnType ? ` : ${c.typeText(m.returnType, 'result')}` : ''}`,
                ...parameters(params), 'END_METHOD');
        }
        for (const p of of.properties || []) {
            const key = p.name.toLowerCase();
            if (!writable(p.name) || taken.has(key) || !p.type || changed(p.type) || !c.typeOk(p.type, 'property')) continue;
            taken.add(key);
            // Nobody outside can provide an accessor that is closed to it
            const closed = [p.getVisibility, p.setVisibility].some(v => /^(?:PRIVATE|INTERNAL)$/.test(v || ''));
            out.push(`PROPERTY ${marks(closed ? { ...p, abstract: false } : p, asked.has(key))}${p.name} : ${c.typeText(p.type, 'property')}`);
            if (p.get) accessor('GET', p.getVisibility, asked.has(key));
            if (p.set) accessor('SET', p.setVisibility, asked.has(key));
            out.push('END_PROPERTY');
        }
        return out;
    };
    if (d.kind === 'function') {
        // A pointer to another type is an error for a plain in-out only, and C++ cannot pass one to a constant PVOID. A pack may be of another version: it stays
        const io = (d.io || []).map(r => (d.origin !== 'pack' && /^(?:POINTER TO |PVOID$)/i.test(r.type) ? { ...r, anyConstant: false } : r));
        lines.push(`FUNCTION ${d.name} : ${c.typeText(d.returnType || '', 'result')}`,
            ...parameters(io), 'END_FUNCTION');
    } else if (d.kind === 'fb') {
        const base = d.extendsType ? stripNamespaces(d.extendsType, c.ns) : '';
        // Members an ancestor already declares are not declared again, except FB_init: each block has its own.
        const inherited = new Set();
        /** @type {Set<string>} */
        const nearer = new Set();
        /** @param {any} m @param {any[]} own Whether the block declares again what a base gives: one closed to it, or left ABSTRACT, or made FINAL. */
        const again = (m, own) => {
            const mine = own.find(x => x.name.toLowerCase() === m.name.toLowerCase());
            return /^(?:PRIVATE|INTERNAL)$/.test(m.visibility || '') || (!!mine && (!!m.abstract || (!!mine.final && !m.final)));
        };
        const inherit = (/** @type {any[]} */ list, /** @type {any[]} */ own) => {
            for (const m of list) {
                const key = m.name.toLowerCase();
                if (nearer.has(key)) continue;
                nearer.add(key);
                if (!again(m, own)) inherited.add(key);
            }
        };
        const chain = [d];
        let cursor = base ? base.toLowerCase() : '';
        for (let guard = 0; cursor && guard < 32; guard++) {
            const parent = c.decls.get(cursor);
            if (!parent || !c.included.has(cursor)) break;
            chain.push(parent);
            for (const m of parent.io || []) inherited.add(m.name.toLowerCase());
            for (const m of parent.locals || []) inherited.add(m.name.toLowerCase());
            inherit((parent.methods || []).filter(m => !isFbInit(m)), d.methods || []);
            inherit(parent.properties || [], d.properties || []);
            cursor = parent.extendsType ? String(stripNamespaces(parent.extendsType, c.ns) || '').toLowerCase() : '';
        }
        // A derived block of the project may write to an in-out, so one that may be CONSTANT is not written so
        const io = (d.io || []).filter(m => !inherited.has(m.name.toLowerCase())).map(m => ({ ...m, anyConstant: false }));
        const implemented = interfaces();
        lines.push(`FUNCTION_BLOCK ${marks({ abstract: d.abstract, final: d.final })}${d.name}${base ? ` EXTENDS ${base}` : ''}${implemented ? ` IMPLEMENTS ${implemented}` : ''}`,
            ...parameters(io));
        const taken = new Set(io.map(m => m.name.toLowerCase()));
        // The block's own variables, so a derived block of the project can use them. One whose type
        // does not resolve is left out (a use of it stays undeclared and is filtered).
        const locals = (d.locals || []).filter(m => writable(m.name) && !inherited.has(m.name.toLowerCase())
            && !taken.has(m.name.toLowerCase()) && c.typeOk(m.type));
        for (const m of locals) taken.add(m.name.toLowerCase());
        // A block has every member of its interfaces: an accessor or a member its own entry leaves out is taken from
        // there, since the compiler refuses a block that lacks one.
        const required = implemented ? allInterfaces() : [];
        const asked = new Set(allInterfaces(chain).flatMap(i => [...(i.methods || []), ...(i.properties || [])]).map(m => m.name.toLowerCase()));
        const properties = (d.properties || []).map(p => {
            const same = required.flatMap(i => i.properties || []).filter(q => q.name.toLowerCase() === p.name.toLowerCase());
            return { ...p, get: p.get || same.some(q => q.get), set: p.set || same.some(q => q.set) };
        });
        lines.push(...vars('VAR CONSTANT', locals.filter(m => m.constant)), ...vars('VAR', locals.filter(m => !m.constant)), ...memberLines(taken, { ...d, properties }, asked));
        // What no pack or archive describes may have more members than its entry: it provides the ABSTRACT ones of its bases
        if (d.origin !== 'archive' && d.origin !== 'pack' && !d.packed && !d.abstract) {
            const left = (/** @type {'methods'|'properties'} */ list) => {
                /** @type {Map<string, any>} the nearest base's */
                const nearest = new Map();
                for (const m of chain.slice(1).flatMap(x => /** @type {any[]} */ (x[list] || []))) if (!nearest.has(m.name.toLowerCase())) nearest.set(m.name.toLowerCase(), m);
                return [...nearest.values()].filter(m => m.abstract).map(m => ({ ...m, abstract: false }));
            };
            lines.push(...memberLines(taken, { ...d, methods: left('methods'), properties: left('properties') }, asked));
        }
        for (const name of inherited) taken.add(name);
        for (const i of required) lines.push(...memberLines(taken, i));
        for (const a of d.actions || []) {
            const key = a.toLowerCase();
            if (!writable(a) || taken.has(key)) continue;
            taken.add(key);
            lines.push(`ACTION ${a}`, 'END_ACTION');
        }
        lines.push('END_FUNCTION_BLOCK');
    } else if (d.kind === 'interface') {
        const bases = interfaces();
        lines.push(`INTERFACE ${d.name}${bases ? ` EXTENDS ${bases}` : ''}`, ...memberLines(new Set()), 'END_INTERFACE');
    } else if (d.kind === 'struct') {
        const base = d.extendsType ? stripNamespaces(d.extendsType, c.ns) : '';
        const members = (d.members || []).filter(m => writable(m.name) && c.typeOk(m.type));
        if (members.length === 0) return '';
        const word = d.union ? 'UNION' : 'STRUCT';
        lines.push(`TYPE ${d.name}${base ? ` EXTENDS ${base}` : ''} :`, word,
            ...members.map(m => row(d.union ? { ...m, value: '' } : m)), `END_${word}`, 'END_TYPE');
    } else if (d.kind === 'enum') {
        const base = String(d.baseType || '').trim().toUpperCase();
        const beside = d.qualifiedOnly ? null : besideUserValues(d.name, (d.values || []).map(v => v.name), c.userValues, c.uses, (d.values || []).every(v => /^[+-]?\d+$/.test(v.value || '')) ? 'last' : 'never');
        const values = (d.values || []).filter(v => writable(v.name) && !(beside && beside.out.has(v.name.toLowerCase()))).map(v => (v.value && /^[+-]?\d+$/.test(v.value) ? `${v.name} := ${integerInType(v.value, base)}` : v.name));
        if (values.length === 0) return '';
        if (!beside || beside.qualified) lines.push("{attribute 'qualified_only'}");
        lines.push(`TYPE ${d.name} :`, `(${values.join(', ')})${ENUM_BASES.has(base) ? ` ${base}` : ''};`, 'END_TYPE');
    } else if (d.kind === 'alias') {
        lines.push(`TYPE ${d.name} : ${c.typeText(d.baseType || '')};`, 'END_TYPE');
    } else if (d.kind === 'gvl') {
        const beside = d.qualifiedOnly ? null : besideUserValues(d.called || d.name, (d.members || []).map(m => m.name), c.userValues, c.uses);
        const qualified = !beside || beside.qualified;
        const members = (d.members || []).filter(m => writable(m.name) && c.typeOk(m.type) && !(c.userNames && c.userNames.has(m.name.toLowerCase()))
            && !(c.shadowed && c.shadowed.has(m.name.toLowerCase())) && !m.unclear && !(beside && beside.out.has(m.name.toLowerCase())));
        if (members.length === 0) return '';
        // The mark belongs to one VAR_GLOBAL block, so each block of a qualified-only list has it
        const block = (/** @type {string} */ keyword, /** @type {RawMember[]} */ rows) => (rows.length > 0 && qualified ? ["{attribute 'qualified_only'}"] : []).concat(vars(keyword, rows));
        lines.push(...block('VAR_GLOBAL CONSTANT', members.filter(m => m.constant)), ...block('VAR_GLOBAL', members.filter(m => !m.constant)));
    }
    return lines.join('\n') + '\n';
}

// ── The filter ─────────────────────────────────────────────────────────────────────────────────

/** @typedef {{file?: string|null, filePath?: string, line?: number, column?: number}} At Where a diagnostic is. */

/**
 * What a compiler message says about a name, when it is one of the "this symbol is not declared"
 * messages: an undeclared variable or function, an undefined type, a constant that is not one, a
 * missing member of a library type this run declared partially, an internal variable of a library
 * function block read from outside (the `.tmc` lists them; whether TwinCAT allows the access is not
 * decided here), a missing global of a library list, a name several lists declare (`owners`), init
 * arguments for a block with no FB_init or no such input of it (`input`).
 * @param {string} message
 * @returns {{kind: 'undeclared'|'undefined-type'|'member'|'internal'|'io'|'global'|'init'|'lists'|'implements'|'implementer'|'cascade', name: string, owner?: string, input?: string, owners?: string[]}|null}
 */
function classifyMessage(message) {
    const s = String(message || '');
    let m = /^Undeclared (?:variable|function) '([^']+)'/.exec(s);
    if (m) return { kind: 'undeclared', name: m[1] };
    m = /^Undefined type '([^']+)'/.exec(s);
    if (m) return { kind: 'undefined-type', name: m[1] };
    m = /^The bounds of an ARRAY must be integer constants: '([^']+)' is not a constant/.exec(s);
    if (m) return { kind: 'undeclared', name: m[1] };
    m = /^'([^']+)' is not a variable of global variable list '([^']+)'/.exec(s);
    if (m) return { kind: 'global', name: m[1], owner: m[2] };
    m = /^'([^']+)' is an internal variable of FUNCTION_BLOCK '([^']+)'/.exec(s);
    if (m) return { kind: 'internal', name: m[1], owner: m[2] };
    m = /'([^']+)' has no (?:member|method) '([^']+)'/.exec(s);
    if (m) return { kind: 'member', name: m[2], owner: m[1] };
    m = /^FUNCTION_BLOCK '[^']+' implements '(?<itf>[^']+)' but (?:does not provide (?:method|property) |its property )'(?<member>[^']+)'(?!(?:: the one it inherits)? is (?:PRIVATE|PROTECTED|INTERNAL)\b)/.exec(s)
        || /^Method '(?<member>[^']+)' of FUNCTION_BLOCK '[^']+' does not match interface '(?<itf>[^']+)'/.exec(s)
        || /^Property '(?<member>[^']+)' of FUNCTION_BLOCK '[^']+' has type .+, but '(?<itf>[^']+)' declares it /.exec(s);
    if (m && m.groups) return { kind: 'implements', name: m.groups.member, owner: m.groups.itf };
    m = /: ([A-Za-z_]\w*) does not (?:implement|extend) ([A-Za-z_]\w*)$/.exec(s);
    if (m) return { kind: 'implementer', name: m[2], owner: m[1] };
    m = /^([A-Za-z_]\w*) has no input or output named ([A-Za-z_]\w*)$/.exec(s);
    if (m) return { kind: 'io', name: m[2], owner: m[1] };
    m = /^'([^']+)' has no FB_init (?:method to take init arguments|input '([^']+)')$/.exec(s);
    if (m) return { kind: 'init', name: 'FB_init', owner: m[1], ...(m[2] ? { input: m[2] } : {}) };
    m = /^'([^']+)' is declared in lists ([\w. ]+); qualify it as /.exec(s);
    if (m) return { kind: 'lists', name: m[1], owners: m[2].split(' and ') };
    m = /\bgot ([A-Za-z_]\w*)$/.exec(s) || /^Init arguments need a FUNCTION_BLOCK instance, but '[^']*' is of type '([^']+)'$/.exec(s);
    if (m) return { kind: 'cascade', name: m[1] };
    return null;
}

/**
 * @typedef {Object} CallMessage What a compiler message says is wrong with a FUNCTION's call.
 * @property {'count'|'surplus'|'parameter'|'absent'|'type'|'missing'} kind The number of arguments; a parameter it
 *   does not have; one the call leaves out (`absent` for the compiler's own functions, `missing` for declared
 *   ones); an argument's type. `surplus`: more arguments than `expected`; the message does not say how many.
 * @property {string} name The function.
 * @property {number} [expected]
 * @property {number} [got]
 * @property {string} [type] The type expected (`ANY_REAL`, `INT`).
 * @property {string[]} [inputs] The parameters named.
 */

/**
 * Reads a message about a FUNCTION's call; null for any other.
 * @param {string} message
 * @returns {CallMessage|null}
 */
function classifyCall(message) {
    const s = String(message || '');
    let m = /^'([A-Za-z_]\w*)' requires (?:at least )?(\d+) argument(?:s|\(s\))?, got (\d+)$/.exec(s);
    if (m) return { kind: 'count', name: m[1], expected: Number(m[2]), got: Number(m[3]) };
    m = /^Too many arguments: '([A-Za-z_]\w*)' has (\d+) parameters?$/.exec(s);
    if (m) return { kind: 'surplus', name: m[1], expected: Number(m[2]) };
    m = /^Function '([A-Za-z_]\w*)' has no parameter named '([A-Za-z_]\w*)'/.exec(s);
    if (m) return { kind: 'parameter', name: m[1], inputs: [m[2]] };
    m = /^Function '([A-Za-z_]\w*)' is missing parameter '([A-Za-z_]\w*)'$/.exec(s);
    if (m) return { kind: 'absent', name: m[1], inputs: [m[2]] };
    m = /^Argument '([A-Za-z_]\w*)' of '([A-Za-z_]\w*)' expects ([A-Za-z_]\w*)\b.*, got /.exec(s);
    if (m) return { kind: 'type', name: m[2], inputs: [m[1]], type: m[3] };
    m = /^'([A-Za-z_]\w*)' is missing required inputs?: ([A-Za-z_]\w*(?:, [A-Za-z_]\w*)*)/.exec(s);
    if (m) return { kind: 'missing', name: m[1], inputs: m[2].split(', ') };
    return null;
}

/** The elementary types behind a generic type of the compiler's functions (`ANY` and any other name: not here). */
const ANY_TYPES = /** @type {Record<string, string[]>} */ ({
    ANY_STRING: ['STRING', 'WSTRING'], ANY_REAL: ['REAL', 'LREAL'],
    ANY_INT: ['SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT', 'ULINT'], ANY_BIT: ['BOOL', 'BYTE', 'WORD', 'DWORD', 'LWORD']
});
ANY_TYPES.ANY_NUM = [...ANY_TYPES.ANY_INT, ...ANY_TYPES.ANY_REAL];

/**
 * Whether a library parameter's type is one the compiler's parameter takes too, so that its error holds for both.
 * @param {string} libraryType
 * @param {string} compilerType As the message names it (`ANY_REAL`, `INT`).
 * @returns {boolean}
 */
function sameTypeClass(libraryType, compilerType) {
    const own = String(libraryType || '').trim().toUpperCase().replace(/\s*[([].*$/, '');
    const expected = compilerType.toUpperCase();
    if (expected === 'ANY_ELEMENTARY') return ELEMENTARY.has(own);
    return own === expected || (ANY_TYPES[expected] || []).includes(own);
}

/**
 * @typedef {Object} WrittenCall The arguments of a call, as its line writes them.
 * @property {string[]} names Lower-cased, of a call with named arguments; empty for one without.
 * @property {number} count
 */

/**
 * The call a message is about, read from the source; null when there is any doubt about it. It is read only
 * from one line that has no comment, string or pragma, where the function's name occurs once, whose closing
 * parenthesis is on that line with no parenthesis or bracket between, and whose arguments are all named or
 * all not; and only when the message's position is that of the call, or of the parameter it names.
 * @param {string} text The unit the compiler checked.
 * @param {{line?: number, column?: number}} at 1-based.
 * @param {CallMessage} call
 * @returns {WrittenCall|null}
 */
function writtenCall(text, at, call) {
    const line = blankCommentsAndStrings(text).split('\n')[Number(at.line) - 1];
    if (line === undefined || line !== text.split('\n')[Number(at.line) - 1]) return null;
    if ((line.match(new RegExp(`\\b${call.name}\\b`, 'gi')) || []).length !== 1) return null;
    const m = new RegExp(`(?<![.\\w])${call.name}\\s*\\(([^()[\\]]*)\\)`, 'i').exec(line);
    if (!m) return null;
    const from = Number(at.column) - 1;
    const end = m.index + m[0].length;
    if (call.kind === 'parameter' || call.kind === 'type') {
        if (from <= m.index || from >= end) return null;
        if (call.kind === 'parameter' && !new RegExp(`^${(call.inputs || [''])[0]}\\b`, 'i').test(line.slice(from))) return null;
    } else if (from !== m.index) return null;
    if (!m[1].trim()) return { names: [], count: 0 };
    const parts = m[1].split(',').map(p => p.trim());
    const names = parts.flatMap((p) => { const n = /^([A-Za-z_]\w*)\s*(?::=|=>)\s*[^\s:=][^:=]*$/.exec(p); return n ? [n[1].toLowerCase()] : []; });
    if (names.length !== parts.length && (names.length > 0 || parts.some(p => !p || /[:=]/.test(p)))) return null;
    return { names, count: parts.length };
}

/** Another access than the overridden member's: an error, or a warning where TwinCAT gives one. */
const OVERRIDE_ACCESS = /^(Method|Property|[GS]ET of property) '[^']+' of FUNCTION_BLOCK '[^']+' is .+, the one of '([^']+)' it overrides is \w+: give both the same access specifier/;

/** Words before a parenthesis that call nothing. */
const NOT_CALLED = new Set('AND AND_THEN OR OR_ELSE XOR NOT MOD IF ELSIF WHILE UNTIL CASE OF TO BY RETURN DO THEN ELSE'.split(' '));

/** Where a line and column are in a text; -1 without them or past its end. */
function offsetOf(/** @type {string} */ code, /** @type {At} */ at) {
    let i = 0;
    for (let n = Number(at.line) - 1; n > 0; n--) { i = code.indexOf('\n', i) + 1; if (i === 0) return -1; }
    return Number.isInteger(at.line) && Number.isInteger(at.column) ? i + Number(at.column) - 1 : -1;
}

/** The parts of a unit that have variables of their own; what follows a method belongs to the block again. */
const SCOPE = /(?<![\w.])(?:(FUNCTION_BLOCK|FUNCTION|PROGRAM)|METHOD|PROPERTY|ACTION|END_(?:METHOD|PROPERTY|ACTION))(?!\w)/gi;

/**
 * The texts to look for a name's declaration in, the nearest first: the method around a place, its block, the unit.
 * @param {string} code Without comments and strings.
 * @param {number} i
 */
function scopesAround(code, i) {
    const heads = [...code.matchAll(SCOPE)];
    const inner = heads.reduce((found, m, k) => (m.index <= i ? k : found), -1);
    let outer = inner;
    while (outer >= 0 && !heads[outer][1]) outer--;
    return [...[inner, outer].filter(k => k >= 0).map(k => code.slice(heads[k].index, (heads[k + 1] || {}).index)), code];
}

/**
 * What stands before the innermost open bracket around a place in Structured Text without comments and strings: the name
 * called or indexed, and the name before its dot (`base`: '' for none, null when it is no plain name).
 * @param {string} code
 * @param {{line?: number, column?: number}} at
 * @param {'('|'['} bracket The other kind and a parenthesis that calls nothing are passed over.
 * @returns {{name: string, base: string|null}|null}
 */
function bracketAround(code, at, bracket) {
    const i = offsetOf(code, at);
    if (i < 0) return null;
    /** The start of the bracket that closes at `k`. */
    const back = (/** @type {number} */ k) => {
        for (let depth = 0; k >= 0; k--) {
            if (code[k] === ')' || code[k] === ']') depth++;
            else if ((code[k] === '(' || code[k] === '[') && --depth === 0) return k;
        }
        return -1;
    };
    const blank = (/** @type {number} */ k) => { while (k >= 0 && /\s/.test(code[k])) k--; return k; };
    for (let k = i - 1; k >= 0 && code[k] !== ';'; k--) {
        if (code[k] === ')' || code[k] === ']') { k = back(k); continue; }
        if (code[k] !== '(' && code[k] !== '[') continue;
        const open = code[k];
        let end = blank(k - 1);
        // `a[1][8]`, `p^[8]`, `f[1](x)`
        while (code[end] === '^' || code[end] === ']') end = blank((code[end] === '^' ? end : back(end)) - 1);
        const name = (/[A-Za-z_]\w*$/.exec(code.slice(Math.max(0, end - 200), end + 1)) || [''])[0];
        if (open !== bracket || !name || NOT_CALLED.has(name.toUpperCase())) { if (open === '[' && bracket === '[') return null; continue; }
        const dot = blank(end - name.length);
        if (code[dot] !== '.') return { name, base: '' };
        let before = blank(dot - 1);
        while (code[before] === '^' || code[before] === ']') before = blank((code[before] === '^' ? before : back(before)) - 1);
        return { name, base: (/[A-Za-z_]\w*$/.exec(code.slice(Math.max(0, before - 200), before + 1)) || [null])[0] };
    }
    return null;
}

/**
 * Whether a library function's signature rules a call out: it leaves out an input known to have no default, it
 * names a parameter the function does not have, or it has more arguments than the function has parameters.
 * @param {WrittenCall} written
 * @param {RawDecl} d
 * @returns {boolean}
 */
function forbidsCall(written, d) {
    const io = d.io || [];
    const required = io.filter(p => p.scope === 'VAR_INPUT' && p.optional === false);
    if (written.count > io.length) return true;
    if (written.names.length === 0) return written.count < required.length;
    return written.names.some(n => !io.some(p => p.name.toLowerCase() === n)) || required.some(p => !written.names.includes(p.name.toLowerCase()));
}

/**
 * Whether a call the compiler refuses may be right for a library: the compiler checked it against a
 * function of its own with the same name (`ROUND(x, 2)` of a library with `ROUND(fIn, nDigits)`), or against
 * a declaration that could not say which inputs have a default. A mistake that the library's signature does
 * not allow either is one in every case: what the message says of the call, and the call itself when it
 * could be read. Whatever neither settles counts as allowed.
 * @param {CallMessage} call
 * @param {RawDecl[]} variants The functions of that name of the libraries the project references.
 * @param {CompilerFunction|null} compiler The compiler's own function; null when the call was checked
 *   against the library's declaration.
 * @param {WrittenCall|null} written See writtenCall.
 * @returns {boolean|'paired'} `paired`: only beside another error of that function that is dropped.
 */
function libraryAllowsCall(call, variants, compiler, written) {
    /** @type {Array<boolean|'paired'>} */
    const verdicts = variants.filter(d => d.kind === 'function').map((d) => {
        const io = d.io || [];
        const inputs = io.filter(p => p.scope === 'VAR_INPUT');
        const find = (/** @type {string} */ name) => io.find(p => p.name.toLowerCase() === name.toLowerCase());
        const [first] = call.inputs || [''];
        if (!compiler) return call.kind === 'missing' && (call.inputs || []).every((n) => { const p = find(n); return !!p && p.optional !== false; });
        if (written && forbidsCall(written, d)) return false;
        const sameCount = inputs.length === compiler.inputs.length;
        // An input whose default is not known may have one
        const leftOut = (/** @type {string} */ name) => {
            const p = find(name);
            if (p) return p.optional !== false;
            return sameCount ? 'paired' : true;
        };
        if (call.kind === 'surplus') return io.length > Number(call.expected);
        if (call.kind === 'count') {
            const got = Number(call.got);
            return got <= io.length && got >= inputs.filter(p => p.optional === false).length;
        }
        if (call.kind === 'parameter') return !!find(first);
        if (call.kind === 'type') {
            const index = compiler.inputs.findIndex(p => p.name.toUpperCase() === first.toUpperCase());
            const p = find(first) || inputs[index];
            return !!p && !sameTypeClass(p.type, String(call.type));
        }
        const all = (call.inputs || []).map(leftOut);
        return all.includes(false) ? false : (all.includes('paired') ? 'paired' : true);
    });
    return verdicts.includes(true) ? true : verdicts.includes('paired') ? 'paired' : false;
}

/**
 * The bare library symbol behind a qualified name the stripper missed: `Ns.Name` → `Name` when `Ns`
 * is a .plcproj or virtual namespace and `Name` is a library name the project does not declare; the
 * name unchanged otherwise. The unit-wide declaration guard (declaredNamesIn) can leave a genuine
 * `GLOBAL.X` in place next to a local `global`, and an unusual position can escape the stripper;
 * the filter and the run's summary use this so such a name is still not flagged and is named as the
 * library symbol it is.
 * @param {string} name A classifyMessage name.
 * @param {{knownNames: Set<string>, userNames: Set<string>, namespaces?: Set<string>}} o Lower-cased
 *   sets; `namespaces` holds both the `.plcproj` and the virtual namespaces.
 * @returns {string}
 */
function bareLibraryName(name, o) {
    const parts = String(name || '').split('.');
    if (parts.length !== 2 || !parts.every(p => IDENT.test(p))) return name;
    const head = parts[0].toLowerCase();
    // A head the project itself declares is a variable, never a library namespace (R30's recheck nit,
    // symmetric with the stripper's declared-name guard).
    if (!o.namespaces || !o.namespaces.has(head) || o.userNames.has(head)) return name;
    const tail = parts[1];
    const key = tail.toLowerCase();
    return o.knownNames.has(key) && !o.userNames.has(key) ? tail : name;
}

/**
 * @typedef {Object} LibraryFilter
 * @property {(diagnostics: Array<{severity: string, message: string}>) => Set<any>} select
 *   The diagnostics of one run to drop (all of them are looked at together: a cascade is dropped
 *   only when the error it follows from was).
 */

/** How the project writes a library list's name: with the library's where the list has another name in the check. */
const writtenListName = (/** @type {RawDecl} */ d) => (d.called && d.namespace ? `${d.namespace}.${d.called}` : d.name);

/**
 * The variables that only a qualified-only library list of this run declares, by lower-cased name, each with its
 * list and its own spelling. Left out, because written bare it may be the other one: a name that is also a library
 * declaration of its own, a variable of a list without the mark or of two marked lists, and a name a library block
 * or structure has as a parameter, variable, member, method, property or action (a block that extends it reads it bare).
 * @param {LibraryKnowledge} knowledge
 * @param {Set<string>} globalLists Lower-cased names of the lists this run declares.
 * @returns {Map<string, {list: string, name: string}>}
 */
function qualifiedOnlyVariables(knowledge, globalLists) {
    /** @type {Map<string, {list: string, name: string}|null>} null: not only a marked list's */
    const found = new Map();
    for (const d of knowledge.decls.values()) {
        if (d.kind !== 'gvl') {
            const rows = [d.io, d.locals, d.members, d.methods, d.properties].map(l => (l || []).map(x => x.name)).flat();
            for (const n of [...rows, ...(d.actions || [])]) found.set(String(n).toLowerCase(), null);
            continue;
        }
        const marked = !!d.qualifiedOnly && globalLists.has(d.name.toLowerCase());
        for (const m of d.members || []) {
            const key = m.name.toLowerCase();
            found.set(key, marked && !found.has(key) && !knowledge.decls.has(key) ? { list: writtenListName(d), name: m.name } : null);
        }
    }
    /** @type {Map<string, {list: string, name: string}>} */
    const out = new Map();
    for (const [key, v] of found) if (v) out.set(key, v);
    return out;
}

/**
 * The filter: an ERROR is dropped only when it says a symbol is not declared AND that symbol is a
 * known library name the project does not declare itself. A missing member, or an internal variable
 * read from outside, is dropped only on a library type this run declared (the `.tmc` and dump member
 * lists can be partial) and only when the member's name is a known library name; a missing call parameter only on a function block whose
 * parameter list came from the `.tmc` alone; init arguments only when the FB_init they go to is a
 * library block's that nothing here gives, or has the input but no type for it could be declared; a
 * "got X" cascade (or init arguments of type X) only when X's own "undefined type" error was dropped; a
 * name that several global lists declare only when every one is a library list this run declared; an error on
 * a call only when the library's own signature may allow the call (`callVerdict`); an undeclared variable also when it
 * is, in that file, a variable of a library block that a block of the project extends and that is not declared.
 * A variable of a qualified-only library list written without the list's name stays: it is an error in TwinCAT too.
 * Everything else — every warning, every user symbol, every unknown name — stays.
 * @param {{knownNames: Set<string>, userNames: Set<string>, owners: Set<string>, globalLists: Set<string>, qualifiedOnly?: Map<string, {list: string, name: string}>,
 *   partialIo?: Set<string>, namespaces?: Set<string>, fbInitOf?: (owner: string) => ReturnType<typeof libraryFbInit>,
 *   lacksMember?: (owner: string, name: string) => boolean, fromPack?: (owner: string) => boolean, packDoubt?: (message: string, at: At) => boolean, leftOut?: (list: string, name: string) => boolean, openAncestry?: (name: string) => boolean, olderInterface?: (name: string, member: string) => boolean, callVerdict?: (call: CallMessage, at: {file?: string|null, line?: number, column?: number}) => boolean|'paired', inherited?: (file: string, name: string) => boolean}} o
 *   Lower-cased sets. `namespaces`: the .plcproj and virtual namespaces, so a qualified name the
 *   stripper missed is dropped when its tail is a known library name (see bareLibraryName).
 *   `fbInitOf`: see libraryFbInit; without it no message on init arguments is dropped.
 *   `qualifiedOnly`: see qualifiedOnlyVariables.
 *   `olderInterface`: whether an interface has the member from the `.tmc`'s, which may be older than the installed library: its members
 *   are then not asked of a project block.
 *   `lacksMember`: whether the type may have the member although its declaration, or its library base's, lacks it.
 *   `fromPack`: whether a stub pack declares it, which may lack any member or parameter.
 *   `packDoubt`: whether an error, or a warning on a member's access, rests on something no source surely says.
 *   `leftOut`: whether a library list has the variable, which its declaration leaves out.
 *   `openAncestry`: whether the type may implement or extend an interface that its declaration does not name.
 * @returns {LibraryFilter}
 */
function createLibraryFilter(o) {
    const library = (/** @type {string} */ name) => {
        const key = String(name || '').toLowerCase();
        return !!key && o.knownNames.has(key) && !o.userNames.has(key);
    };
    return {
        select(diagnostics) {
            const dropped = new Set();
            const droppedTypes = new Set();
            const later = [];
            /** @type {Set<string>} the functions, per file, that a call error was dropped for */
            const droppedCalls = new Set();
            /** @type {Array<{d: any, key: string}>} */
            const paired = [];
            for (const d of diagnostics || []) {
                if (d && d.severity === 'warning' && OVERRIDE_ACCESS.test(d.message) && o.packDoubt && o.packDoubt(d.message, /** @type {At} */ (d))) dropped.add(d);
                if (!d || d.severity !== 'error') continue;
                const call = o.callVerdict ? classifyCall(d.message) : null;
                const verdict = call && o.callVerdict ? o.callVerdict(call, /** @type {any} */ (d)) : false;
                if (call && verdict) {
                    const key = `${/** @type {any} */ (d).file || ''}|${call.name.toLowerCase()}`;
                    if (verdict === 'paired') paired.push({ d, key });
                    else { dropped.add(d); droppedCalls.add(key); }
                    continue;
                }
                if (o.packDoubt && o.packDoubt(d.message, /** @type {At} */ (d))) { dropped.add(d); continue; }
                const c = classifyMessage(d.message);
                if (!c) continue;
                if (c.kind === 'cascade') { later.push({ d, c }); continue; }
                let drop = false;
                if (c.kind === 'undeclared' || c.kind === 'undefined-type') {
                    const bare = bareLibraryName(c.name, o);
                    const isInherited = !!o.inherited && o.inherited(String(/** @type {any} */ (d).file || ''), c.name);
                    const needsList = /^Undeclared variable '/.test(d.message) && bare === c.name && !isInherited && !!o.qualifiedOnly && o.qualifiedOnly.has(c.name.toLowerCase());
                    drop = !needsList && (bare !== c.name || library(c.name) || isInherited);
                    if (drop && c.kind === 'undefined-type') droppedTypes.add(bare.toLowerCase());
                }
                else if (c.kind === 'implements') drop = !!o.olderInterface && o.olderInterface(String(c.owner), c.name);
                else if (c.kind === 'implementer') drop = !!o.openAncestry && !o.userNames.has(c.name.toLowerCase()) && o.openAncestry(String(c.owner));
                else if (c.kind === 'member' || c.kind === 'internal') {
                    drop = (o.owners.has(String(c.owner).toLowerCase()) && (c.kind === 'internal' || library(c.name))) || (!!o.lacksMember && o.lacksMember(String(c.owner), c.name));
                }
                else if (c.kind === 'io') drop = (!!o.partialIo && o.partialIo.has(String(c.owner).toLowerCase()) && library(c.name)) || (!!o.fromPack && o.fromPack(String(c.owner)));
                else if (c.kind === 'init') {
                    const init = o.fbInitOf ? o.fbInitOf(String(c.owner)) : null;
                    drop = !!init && (!init.inputs || !c.input || init.inputs.has(c.input.toLowerCase()));
                }
                else if (c.kind === 'lists') drop = (c.owners || []).every(l => o.globalLists.has(l.toLowerCase()));
                else if (c.kind === 'global') drop = o.globalLists.has(String(c.owner).toLowerCase()) && (library(c.name) || (!!o.fromPack && o.fromPack(String(c.owner))) || (!!o.leftOut && o.leftOut(String(c.owner), c.name)));
                if (drop) dropped.add(d);
            }
            for (const { d, key } of paired) if (droppedCalls.has(key)) dropped.add(d);
            for (const { d, c } of later) if (droppedTypes.has(bareLibraryName(c.name, o).toLowerCase())) dropped.add(d);
            return dropped;
        }
    };
}

/**
 * One dropped error's library symbol, named and attributed: a member through its owner. A member the
 * compiler reports with no owner (a derived block reading an inherited variable: "Undeclared
 * variable 'NVAR'") and that is not a library symbol itself is looked up in the library function
 * blocks (parameters, variables, methods, properties, actions) and global lists, the declared ones
 * first; it is named through an owner only when exactly one owner has it.
 * @param {LibraryKnowledge} knowledge
 * @param {{kind: string, name: string, owner?: string}} c classifyMessage's reading.
 * @param {{libraryOf: (n: string) => string, spellingOf: (n: string) => string, declared: Set<string>}} o
 * @returns {{name: string, library: string}}
 */
function attributeUse(knowledge, c, o) {
    const key = c.name.toLowerCase();
    /** The owner's own spelling of one of its members, or ''. */
    const memberOf = (/** @type {RawDecl|undefined} */ d) => {
        if (!d) return '';
        const lists = [d.io, d.locals, d.members, d.methods, d.properties].map(l => (l || []).map(x => x.name));
        for (const n of [...lists.flat(), ...(d.actions || []), ...(d.values || []).map(v => v.name)]) if (n.toLowerCase() === key) return n;
        return '';
    };
    if (c.owner) {
        const owner = knowledge.decls.get(c.owner.toLowerCase());
        const ownerName = owner ? owner.name : o.spellingOf(c.owner);
        return { name: `${ownerName}.${memberOf(owner) || o.spellingOf(c.name)}`, library: o.libraryOf(ownerName) || o.libraryOf(c.name) };
    }
    if (knowledge.decls.has(key)) return { name: o.spellingOf(c.name), library: o.libraryOf(c.name) };
    const owners = [...knowledge.decls.values()].filter(d => (d.kind === 'fb' || d.kind === 'gvl') && memberOf(d));
    const declaredOwners = owners.filter(d => o.declared.has(d.name.toLowerCase()));
    const pick = declaredOwners.length === 1 ? declaredOwners[0] : (declaredOwners.length === 0 && owners.length === 1 ? owners[0] : null);
    if (pick) return { name: `${pick.name}.${memberOf(pick)}`, library: o.libraryOf(pick.name) };
    // Several owners: no owner is named, but their common library is.
    const libraries = new Set(owners.map(d => o.libraryOf(d.name)));
    const common = libraries.size === 1 ? /** @type {string} */ ([...libraries][0]) : '';
    return { name: o.spellingOf(c.name), library: o.libraryOf(c.name) || common };
}

// ── The one entry point ────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} LibraryCheck What one Compile Project run needs about libraries.
 * @property {any[]} inputs The check inputs, with library qualifiers blanked (new unit objects;
 *   the given ones are not changed).
 * @property {ExtraFile[]} extraFiles The declarations, for runCheck's temporary directory.
 * @property {LibraryFilter} filter
 * @property {boolean} hasSignatures
 * @property {boolean} referencesLibraries The project's `.plcproj` references at least one library.
 * @property {Array<{name: string, kind: RawDecl['kind'], library: string}>} declaredSymbols What the
 *   declarations hold, with the library each belongs to (sorted by name).
 * @property {Array<{name: string, library: string}>} compilerSubstitutes Library-qualified names the
 *   compiler provides itself (`Tc2_Standard.TON`): its own implementation stands in for the library's.
 * @property {(name: string) => string} libraryOf See LibraryKnowledge.
 * @property {(name: string) => string} spellingOf See LibraryKnowledge.
 * @property {(diagnostics: Array<{severity: string, message: string, filePath?: string}>) => Array<{severity: string, message: string, filePath?: string}>} reclassify
 *   Roadmap R30 D: a kept error that names a qualified library/type-system name this machine cannot
 *   verify becomes severity `information` with a remedy in its message — unless strict mode is on, or
 *   an unknown namespace head is proved wrong with complete evidence (R30 C). Mutates the given
 *   diagnostics and returns them; an information entry is counted as neither error nor warning.
 * @property {(diagnostics: Array<{severity: string, message: string}>) => Array<{name: string, library: string}>} undeclaredUses
 *   The library symbols behind the errors the filter drops of these (cascades left out), in the library's
 *   own spelling, with their library. A member is named through its owner (`FB_X.nVar`), and
 *   attributed through it: a member reported without an owner (a derived block using an inherited
 *   variable) is looked up among the library function blocks and lists.
 * @property {{declared: number, skippedCompiler: number, skippedUser: number, unresolved: number,
 *   ambiguous: number, qualifiers: number, knownNames: number, gatherMs: number, ms: number}} stats
 */

/**
 * What a map by input name holds for the file a diagnostic names: the compiler echoes the path it was given,
 * so a `./` or a directory before the name is accepted.
 * @template T
 * @param {Map<string, T>} byName
 * @param {string} file
 * @returns {T|undefined}
 */
function ofFile(byName, file) {
    return byName.get(file) || byName.get(path.basename(String(file || '').replace(/\\/g, '/')));
}

/**
 * Prepares the library side of one check. Reads the local sources, writes nothing.
 * @param {{projectDir: string, roots?: string[], inputs: any[], compilerPath: string, knowledge?: LibraryKnowledge,
 *   installedLibraries?: {namespaces?: string[], titles?: string[], unknown?: boolean, partial?: boolean, libraries?: any[]}|null, readArchiveRecords?: (file: string) => any,
 *   strictLibraryTypes?: boolean, stubCacheDir?: string}} o `knowledge` replaces the gathering (tests); `installedLibraries`
 *   is the pre-gathered installed-store list (R30 B4); `strictLibraryTypes` keeps an unverified name
 *   an error (R30 D).
 * @returns {LibraryCheck}
 */
function prepareLibraryCheck(o) {
    const started = Date.now();
    const gathered = o.knowledge || gatherLibraryKnowledge({ projectDir: o.projectDir, roots: o.roots, installedLibraries: o.installedLibraries, readArchiveRecords: o.readArchiveRecords, stubCacheDir: o.stubCacheDir });
    const userNames = collectUserNames(o.inputs);
    const knowledge = withOwnListNames(gathered, userNames);
    /** @type {Map<string, Set<string>|null>} */
    const renamedLists = new Map();
    for (const [key, d] of knowledge.decls) {
        if (d.kind !== 'gvl' || !d.called) continue;
        const plain = new Set(d.qualifiedOnly ? [] : (d.members || []).map(m => m.name.toLowerCase()).filter(n => !userNames.has(n)));
        for (const n of d.namespaces || []) renamedLists.set(`${n}_${d.called}`.toLowerCase(), plain);
        renamedLists.set(key, null);
    }
    let qualifiers = 0;
    /** @type {Array<{namespace: string, name: string}>} */
    const qualified = [];
    const inputs = (o.inputs || []).map((input) => {
        const stripped = stripQualifiers(input.unit.stText, knowledge.namespaces, userNames, knowledge.virtualNamespaces, renamedLists);
        if (stripped.count === 0) return input;
        qualifiers += stripped.count;
        qualified.push(...stripped.uses);
        const lines = stripped.text.split('\n');
        return { ...input, unit: { ...input.unit, stText: stripped.text, lines } };
    });
    const compilerNames = compilerProvidedNames(o.compilerPath);
    const ambiguous = ambiguousNames(knowledge.callables);
    const userValues = collectUserValues(inputs);
    const set = buildDeclarations(knowledge, {
        texts: inputs.map(i => i.unit.stText), userNames, userValues, uses: collectNameUses(inputs.map(i => i.unit.stText)), compilerNames, ambiguous, compilerTypes: compilerProvidedTypeNames(o.compilerPath)
    });
    const libraryOf = knowledge.libraryOf || (() => '');
    const spellingOf = knowledge.spellingOf || ((/** @type {string} */ n) => n);
    // A system type no library declares is in `declared` but not in `decls`
    const declaredSymbols = [...set.declared].flatMap(key => knowledge.decls.get(key) || [])
        .map(d => ({ name: d.name, kind: d.kind, library: libraryOf(d.name) }))
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    /** @type {Map<string, {name: string, library: string}>} */
    const substitutes = new Map();
    for (const q of qualified) {
        const upper = q.name.toUpperCase();
        if (!q.name || userNames.has(q.name.toLowerCase()) || set.declared.has(q.name.toLowerCase())) continue;
        if (!compilerNames.has(upper) && !isConversionName(upper)) continue;
        if (!substitutes.has(upper)) substitutes.set(upper, { name: q.name, library: libraryOf(q.namespace) });
    }
    const userBlocks = collectUserBlocks(inputs);
    const userInterfaces = collectUserInterfaces(inputs);
    const fbInitOf = (/** @type {string} */ owner) => libraryFbInit(owner, { decls: knowledge.decls, knownNames: knowledge.knownNames, userNames, userBlocks, ambiguous });
    const compilerFunctions = readCompilerManifests(o.compilerPath).functions;
    const unitTexts = new Map(inputs.map(i => [i.name, i.unit.stText]));
    /** Whether an error on a call may be the library function's of that name (see libraryAllowsCall). */
    const callVerdict = (/** @type {CallMessage} */ call, /** @type {{file?: string|null, line?: number, column?: number}} */ at) => {
        const key = call.name.toLowerCase();
        if (userNames.has(key)) return false;
        const variants = (knowledge.callables || new Map()).get(key) || [];
        if (set.declared.has(key)) {
            const d = knowledge.decls.get(key);
            // A pack may be of another version, with other parameters
            return (!!d && d.origin === 'pack') || libraryAllowsCall(call, variants.length > 0 || !d ? variants : [d], null, null);
        }
        const compiler = compilerFunctions.get(key.toUpperCase()) || (isConversionName(key.toUpperCase()) ? { inputs: [{ name: 'IN', type: 'ANY' }] } : null);
        if (!compiler || variants.length === 0) return false;
        const text = ofFile(unitTexts, String(at.file || ''));
        return libraryAllowsCall(call, variants, compiler, text === undefined ? null : writtenCall(text, at, call));
    };
    /** A library block or structure and its bases, as far as they are known. */
    const libraryChain = (/** @type {string} */ name) => {
        const chain = new Set();
        for (let d = knowledge.decls.get(name.toLowerCase()); d && !chain.has(d);) {
            chain.add(d);
            d = knowledge.decls.get(String(d.extendsType || '').split('.').pop().toLowerCase());
        }
        return /** @type {RawDecl[]} */ ([...chain]);
    };
    /** The first type of a project block's bases that the project does not declare as a block; the name itself for another type. */
    const libraryBase = (/** @type {string} */ name) => {
        let key = name.toLowerCase();
        for (let guard = 0; guard < 32 && userBlocks.has(key); guard++) key = /** @type {{base: string}} */ (userBlocks.get(key)).base;
        return userNames.has(key) ? '' : key;
    };
    /** @type {Map<string, Set<string>>} the compiler's file name → what its blocks inherit from library blocks two libraries declare */
    const inheritedNames = new Map();
    for (const input of inputs) {
        const names = new Set();
        for (const block of collectUserBlocks([input]).values()) {
            let base = block.base;
            for (let guard = 0; guard < 32 && userBlocks.has(base); guard++) base = /** @type {{base: string}} */ (userBlocks.get(base)).base;
            if (userNames.has(base) || compilerNames.has(base.toUpperCase())) continue;
            // An archive's block: its own variables, also those no declaration can have
            for (const d of libraryChain(base)) if (d.origin === 'archive') for (const m of d.locals || []) names.add(m.name.toLowerCase());
            if (!ambiguous.has(base)) continue;
            const d = knowledge.decls.get(base);
            const lists = [...((knowledge.callables || new Map()).get(base) || []).map((/** @type {RawDecl} */ x) => x.io), ...(d ? [d.locals, d.properties] : [])];
            for (const m of lists.flatMap(l => l || [])) names.add(m.name.toLowerCase());
        }
        if (names.size > 0) inheritedNames.set(input.name, names);
    }
    const inherited = (/** @type {string} */ file, /** @type {string} */ name) => (ofFile(inheritedNames, file) || EMPTY_NAMES).has(name.toLowerCase());
    const filterNamespaces = new Set([...(knowledge.namespaces || []), ...(knowledge.virtualNamespaces || [])]);
    const interfaceKey = (/** @type {string} */ i) => (/^__SYSTEM\.IQueryInterface$/i.test(i) ? 'iqueryinterface' : String(stripNamespaces(i, filterNamespaces) || '').toLowerCase());
    const hasMember = (/** @type {RawDecl} */ d, /** @type {string} */ name) => [d.io, d.locals, d.members, d.methods, d.properties]
        .some(l => (l || []).some((/** @type {{name: string}} */ m) => m.name.toLowerCase() === name.toLowerCase()));
    /** The library interfaces an interface of the project or of a library is or extends; `open` when a base is not declared. */
    const libraryInterfaces = (/** @type {string} */ name) => {
        const found = new Set();
        const seen = new Set();
        let open = false;
        for (const queue = [name.toLowerCase()]; queue.length > 0;) {
            const key = /** @type {string} */ (queue.pop());
            if (seen.has(key)) continue;
            seen.add(key);
            if (userInterfaces.has(key)) { queue.push(.../** @type {string[]} */ (userInterfaces.get(key))); continue; }
            if (key === 'iqueryinterface') { found.add(QUERY_INTERFACE); continue; }
            const d = userNames.has(key) || !set.declared.has(key) ? undefined : knowledge.decls.get(key);
            if (!d || d.kind !== 'interface') { open = true; continue; }
            found.add(d);
            for (const i of d.implementsTypes || []) queue.push(interfaceKey(i));
        }
        return { found: /** @type {RawDecl[]} */ ([...found]), open };
    };
    /** Whether an interface that a library type implements or extends is not declared, or has a base that is not. */
    const openInterface = (/** @type {RawDecl} */ d) => (d.implementsTypes || []).some(i => libraryInterfaces(interfaceKey(i)).open);
    /** Whether a type, a global list, or a library type it extends or implements is declared from a stub pack, which may leave out any member. */
    const fromPack = (/** @type {string} */ owner) => {
        const key = owner.toLowerCase();
        const all = userInterfaces.has(key) ? libraryInterfaces(owner).found : libraryChain(libraryBase(owner) || '');
        return all.some(d => d.origin === 'pack');
    };
    /**
     * Whether a type may have a member its declaration lacks: a library block or base that no archive gives (the `.tmc`
     * and the dump may leave members out), an archive's that has the member but could not have it declared, or an
     * interface with an undeclared base.
     */
    const lacksMember = (/** @type {string} */ owner, /** @type {string} */ name) => {
        if (fromPack(owner)) return true;
        const known = knowledge.knownNames.has(name.toLowerCase()) && !userNames.has(name.toLowerCase());
        if (userInterfaces.has(owner.toLowerCase()) || (knowledge.decls.get(owner.toLowerCase()) || { kind: '' }).kind === 'interface') {
            const { found, open } = libraryInterfaces(owner);
            return open || found.some(d => (d.origin !== 'archive' && known) || hasMember(d, name));
        }
        const base = libraryBase(owner);
        const chain = libraryChain(base);
        if (chain.length === 0) return known && !!base && knowledge.knownNames.has(base);
        const last = String(chain[chain.length - 1].extendsType || '');
        return chain.some(d => (d.origin !== 'archive' && known)
            || hasMember(d, name))
            || (!!last && known);
    };
    /** Whether a type may implement or extend an interface its declaration does not name: only an archive names all. */
    const openAncestry = (/** @type {string} */ name) => {
        const base = libraryBase(name);
        const chain = libraryChain(base);
        if (chain.length === 0) return !!base && knowledge.knownNames.has(base);
        return !!chain[chain.length - 1].extendsType || chain.some(d => d.origin !== 'archive' || openInterface(d));
    };
    const olderInterface = (/** @type {string} */ name, /** @type {string} */ member) => libraryInterfaces(name).found.some(d => d.origin !== 'archive' && hasMember(d, member));
    const declaredDecls = [...set.declared].flatMap(key => (userNames.has(key) ? [] : knowledge.decls.get(key) || []));
    const own = collectUserMembers(inputs);
    /** Whether a project block, or one of its project bases, declares the method or property. */
    const ownMember = (/** @type {string} */ owner, /** @type {string} */ name) => {
        let key = owner.toLowerCase();
        for (let guard = 0; guard < 32 && userBlocks.has(key); guard++) {
            if ((own.members.get(key) || EMPTY_NAMES).has(name.toLowerCase())) return true;
            key = /** @type {{base: string}} */ (userBlocks.get(key)).base;
        }
        return false;
    };
    /** @type {Map<string, Set<string>>} the compiler's file name → the names its unit declares */
    const declaredByFile = new Map(inputs.map(i => [i.name, declaredNamesIn(blankCommentsAndStrings(i.unit.stText))]));
    const blankedTexts = new Map(inputs.map(i => [i.name, blankCommentsAndStrings(i.unit.stText)]));
    const codeOf = (/** @type {string} */ file) => ofFile(blankedTexts, file) || '';
    /** What declares a name, with its type's name without qualifier and array bounds. */
    const declarationOf = (/** @type {string} */ name) => new RegExp(`(?<![.\\w])${name}\\s*(?:,\\s*\\w+\\s*)*(?:AT\\s*%[\\w.*]+\\s*)?:(?!=)\\s*(?:(?:ARRAY\\s*\\[[^\\]]*\\]\\s*OF|POINTER\\s+TO|REFERENCE\\s+TO)\\s+)*([A-Za-z_][\\w.]*)`, 'gi');
    const typeNames = (/** @type {string} */ name, /** @type {string} */ code) => [...code.matchAll(declarationOf(name))].map(m => String(m[1].split('.').pop()).toLowerCase());
    /** The type a name has at a place: of the declaration nearest to it, in the file, else in the project; '' for none, lower-cased. */
    const typeOf = (/** @type {string} */ name, /** @type {string} */ file, /** @type {At} */ at) => {
        if (!IDENT.test(name)) return '';
        const code = codeOf(file);
        for (const text of scopesAround(code, offsetOf(code, at))) { const [type] = typeNames(name, text); if (type) return type; }
        for (const text of blankedTexts.values()) { const [type] = typeNames(name, text); if (type) return type; }
        return '';
    };
    /** Whether a method called at a place is one of the project's; so where the code does not say whose it is. */
    const isOwnMethod = (/** @type {{name: string, base: string|null}} */ call, /** @type {At} */ at, /** @type {string} */ file) => {
        const name = call.name.toLowerCase();
        if (call.base === '' || /^(?:THIS|SUPER)$/i.test(String(call.base))) {
            const blocks = [...codeOf(file).matchAll(/(?<!\w)FUNCTION_BLOCK\s+(?:(?:PUBLIC|INTERNAL|ABSTRACT|FINAL)\s+)*([A-Za-z_]\w*)/gi)].map(m => m[1]);
            return (call.base === '' && userNames.has(name)) || !blocks.some(b => libraryBase(b))
                || blocks.map(b => (/^SUPER$/i.test(String(call.base)) ? (userBlocks.get(b.toLowerCase()) || { base: '' }).base : b)).some(b => ownMember(b, name));
        }
        if (![...own.members.values()].some(names => names.has(name))) return false;
        const owner = call.base ? typeOf(call.base, file, at) : '';
        return !owner || ownMember(owner, name);
    };
    /** Whether the call around a place is one of the project's own callables that has the in-out, as far as the code says; so without a place. */
    const isOwnCall = (/** @type {At} */ at, /** @type {string} */ file, /** @type {string} */ inOut) => {
        const call = bracketAround(codeOf(file), at, '(');
        if (!call) return true;
        const has = (/** @type {string} */ key) => (own.inOutsOf.get(key) || EMPTY_NAMES).has(inOut);
        const name = call.name.toLowerCase();
        if (call.base === '' && userNames.has(name) && has(name)) return true;
        const owner = call.base ? typeOf(call.base, file, at) : '';
        if (has(name) && (owner ? ownMember(owner, name) : call.base !== '' && [...own.members.values()].some(m => m.has(name)) && !declaredDecls.some(d => (d.methods || []).some(m => m.name.toLowerCase() === name)))) return true;
        let key = typeOf(name, file, at);
        for (let guard = 0; guard < 32 && userBlocks.has(key); guard++) {
            if (has(key)) return true;
            key = /** @type {{base: string}} */ (userBlocks.get(key)).base;
        }
        return false;
    };
    const parametersOf = knowledge.parametersOf || EMPTY_NAMES;
    /**
     * Whether an index may be right because the array is a library's whose size a library parameter gives: a pack and the
     * `.tmc` write such a bound as a number, the library's own or the last build's. Only where the project sets one.
     */
    const setByParameter = (/** @type {At} */ at, /** @type {string} */ file) => {
        if (parametersOf.size === 0) return false;
        const array = bracketAround(codeOf(file), at, '[');
        if (!array) return false;
        /** An array type whose bounds are numbers, also through a library's alias. */
        const numbered = (/** @type {string} */ type, guard = 0) => {
            const m = /^(?:REFERENCE\s+TO\s+)?ARRAY\s*\[([^\]]*)\]/i.exec(type.trim());
            if (m) return !/[A-Za-z_]/.test(m[1]);
            const d = guard < 8 ? knowledge.decls.get(String(type.trim().split('.').pop()).toLowerCase()) : undefined;
            return !!d && d.kind === 'alias' && numbered(d.baseType || '', guard + 1);
        };
        const sized = (/** @type {RawDecl} */ d) => d.origin !== 'archive' && [d.library, d.namespace].some(n => parametersOf.has(String(n || '').toLowerCase()));
        const inLibrary = () => declaredDecls.some(d => sized(d) && [d.io, d.locals, d.members, d.properties].some(l => (l || []).some((/** @type {any} */ x) => x.name.toLowerCase() === array.name.toLowerCase() && numbered(x.type))));
        const named = array.base === '' || /^THIS$/i.test(String(array.base));
        const sizedAlias = (/** @type {string} */ type) => { const d = userNames.has(type) ? undefined : knowledge.decls.get(type); return !!d && d.kind === 'alias' && sized(d) && numbered(d.name); };
        if (named && (ofFile(declaredByFile, file) || EMPTY_NAMES).has(array.name.toLowerCase())) return sizedAlias(typeOf(array.name, file, at));
        const owner = !named && array.base ? typeOf(array.base, file, at) : '';
        // A structure or a block of the project that is not built on a library's
        if (owner && (userNames.has(owner) || userBlocks.has(owner)) && !libraryBase(owner)) return [...blankedTexts.values()].some(code => typeNames(array.name, code).some(sizedAlias));
        return inLibrary();
    };
    const leftOut = (/** @type {string} */ list, /** @type {string} */ name) => {
        const d = knowledge.decls.get(list.toLowerCase());
        return !!d && d.kind === 'gvl' && !!d.called && (d.members || []).some(m => m.name.toLowerCase() === name.toLowerCase());
    };
    /**
     * Whether an error rests on something only a stub pack says: a pack may be of another version of the library, with
     * other values, parameters and accessors. Or on an in-out, written plain, of which no source says whether it is CONSTANT,
     * or on the access of a library member that no source gives.
     */
    const packDoubt = (/** @type {string} */ message, /** @type {At} */ at) => {
        const file = String(at.filePath || at.file || '');
        const s = String(message || '');
        const is = (/** @type {{name: string}} */ x, /** @type {string} */ name) => x.name.toLowerCase() === name.toLowerCase();
        let m = /^'[^']+' is not a value of enumeration ([A-Za-z_]\w*)/.exec(s) || /^Cannot access members of type '([^']+)' directly/.exec(s);
        if (m) {
            if (fromPack(m[1])) return true;
            // A `.tmc` or a dump may be older than the library: a value another source names is one
            const d = userNames.has(m[1].toLowerCase()) ? undefined : knowledge.decls.get(m[1].toLowerCase());
            const value = (/^'([^']+)' is not a value/.exec(s) || ['', ''])[1].toLowerCase();
            return !!value && !!d && d.kind === 'enum' && d.origin !== 'archive' && knowledge.knownNames.has(value) && !userNames.has(value) && !(d.values || []).some(v => is(v, value));
        }
        m = /^(?:Method|Property) '([^']+)' of (?:INTERFACE )?'([^']+)' (?:takes \d|has no parameter |is read-only|has no (?:SET|GET) accessor)/.exec(s);
        if (m) {
            const [, name, owner] = m;
            if (ownMember(owner, name)) return false;
            return fromPack(owner) || libraryChain(libraryBase(owner) || '').some(d => [...(d.methods || []), ...(d.properties || [])].some(x => x.fromPack && is(x, name)));
        }
        // An archive says every member's access; a pack only what it writes: one made before 0.11.0 writes none
        m = OVERRIDE_ACCESS.exec(s);
        if (m) {
            const base = userNames.has(m[2].toLowerCase()) ? undefined : knowledge.decls.get(m[2].toLowerCase());
            const name = (/'([^']+)'/.exec(s) || ['', ''])[1];
            const member = base && [...(base.methods || []), ...(base.properties || [])].find(x => is(x, name));
            const said = member && /** @type {any} */ (member)[/^GET/.test(m[1]) ? 'getVisibility' : /^SET/.test(m[1]) ? 'setVisibility' : 'visibility'];
            // An INTERNAL one is written with another word than the library's
            return !!base && (said === 'INTERNAL' || (!said && base.origin !== 'archive'));
        }
        // A block may have an accessor of the name of one that its library base keeps to itself
        m = /^[GS]ET of property '[^']+' of FUNCTION_BLOCK '[^']+' cannot override the one of '([^']+)', which is PRIVATE to it/.exec(s);
        if (m) return !userNames.has(m[1].toLowerCase());
        m = /^VAR_IN_OUT '([^']+)' must be bound to a variable, not /.exec(s);
        if (m) {
            const name = m[1].toLowerCase();
            return declaredDecls.some(d => (d.io || []).some(p => p.anyConstant && is(p, name))) && !(own.inOuts.has(name) && isOwnCall(at, file, name));
        }
        // The message names no function: a method of another version of the library may take another type
        if (/^Cannot (?:assign|pass) /.test(s)) {
            const call = bracketAround(codeOf(file), at, '(');
            if (!!call && !isOwnMethod(call, at, file)
                && declaredDecls.some(d => !d.exact && (d.methods || []).some(x => (d.origin === 'pack' || /** @type {any} */ (x).fromPack) && is(x, call.name)))) return true;
        }
        if (/^The index -?\d+ is outside the bounds /.test(s)) return setByParameter(at, file);
        m = /^Cannot assign to CONSTANT variable '([A-Za-z_]\w*)'/.exec(s);
        if (m) return !(ofFile(declaredByFile, file) || EMPTY_NAMES).has(m[1].toLowerCase()) && declaredDecls.some(d => d.kind === 'gvl' && (d.members || []).some(x => x.constant && (d.origin === 'pack' || x.fromPack) && is(x, m[1])));
        m = /^Ambiguous enum member '([^']+)'/.exec(s) || /^'([^']+)' is a variable of .+ and a value of /.exec(s);
        if (m) return !userValues.has(m[1].toLowerCase()) && declaredDecls.some(d => [...(d.kind === 'enum' ? d.values || [] : []), ...(d.kind === 'gvl' ? d.members || [] : [])].some(x => (d.origin === 'pack' || x.fromPack) && is(x, m[1])));
        return false;
    };
    const qualifiedOnly = qualifiedOnlyVariables(knowledge, set.globalLists);
    const filters = { knownNames: knowledge.knownNames, userNames, owners: set.owners, globalLists: set.globalLists, partialIo: set.partialIo, fbInitOf, callVerdict, inherited, qualifiedOnly, lacksMember, fromPack, packDoubt, leftOut, olderInterface, openAncestry,
        namespaces: filterNamespaces };
    const filter = createLibraryFilter(filters);
    // R30 D, the expression half of the no-XAE rule: a head used as `Nonsense.x` / `Nonsense.F(...)`
    // in a unit that is neither a local, a project name, a known library name, nor a known namespace.
    // With no complete evidence the compiler's `Undeclared variable/function '<HEAD>'` is Information.
    // Scoped per unit (its own declared names) AND per file (roadmap R31): a `foo.bar` in one object
    // must not soften a bare `Undeclared variable 'foo'` in another. A diagnostic with no filePath
    // (`general`) cannot be attributed to one, so `expressionHeadsAll` stays the fallback.
    /** @type {Map<string, Set<string>>} Lower-cased input path key → that file's heads. */
    const expressionHeadsByFile = new Map();
    /** @type {Set<string>} Lower-cased union over the run, for diagnostics no file names. */
    const expressionHeadsAll = new Set();
    /** A shared empty set: a diagnostic whose file is not one of the inputs has no heads (R31). */
    const EMPTY_HEADS = new Set();
    for (const input of inputs) {
        const code = blankCommentsAndStrings(input.unit.stText);
        const declared = declaredNamesIn(code);
        /** @type {Set<string>} */
        const heads = new Set();
        const re = /([A-Za-z_]\w*)\s*\.(?!\.)/g;
        let m;
        while ((m = re.exec(code)) !== null) {
            let k = m.index - 1;
            while (k >= 0 && (code[k] === ' ' || code[k] === '\t')) k--;
            if (k >= 0 && code[k] === '.') continue; // a member, not a chain head
            const head = m[1];
            const key = head.toLowerCase();
            if (filters.namespaces.has(key) || userNames.has(key) || declared.has(key) ||
                knowledge.knownNames.has(key) || compilerNames.has(head.toUpperCase())) continue;
            heads.add(key);
        }
        const fileKey = inputFileKey(input.filePath);
        if (fileKey) {
            const merged = expressionHeadsByFile.get(fileKey);
            if (merged) for (const h of heads) merged.add(h);
            else expressionHeadsByFile.set(fileKey, heads);
        }
        for (const h of heads) expressionHeadsAll.add(h);
    }
    // R30 D: an unverified qualified name is Information, not an error. `evidenceComplete` is what
    // lets C prove an unknown head wrong; with no complete list on the machine it is never an error.
    const strictLibraryTypes = o.strictLibraryTypes === true;
    const evidenceComplete = knowledge.evidenceComplete !== undefined
        ? knowledge.evidenceComplete === true
        : knowledge.hasSignatures === true;
    /**
     * Tail → whether its qualifier is a known namespace; only names the project does not own.
     * Run-wide, like the library filter it complements: the same tail in two units names the same
     * library symbol, and the filter's `library()` decision is run-wide too.
     */
    const qualifiedUses = new Map();
    for (const q of qualified) {
        const key = String(q.name || '').toLowerCase();
        if (!key || userNames.has(key) || set.declared.has(key) || qualifiedUses.has(key)) continue;
        qualifiedUses.set(key, filters.namespaces.has(String(q.namespace || '').toLowerCase()));
    }
    const UNVERIFIED_SUFFIX = ' — the name could not be verified here; add the library\'s stub pack or run Update Library Definitions on a machine with TwinCAT.';
    /**
     * R30 D/C: reclassifies the library-related errors of one run. The three-way rule:
     *   - a known head (or no complete evidence on this machine) → `information`;
     *   - an unknown head that complete evidence proves wrong → stays an `error`;
     *   - strict mode → nothing changes.
     * Only a name that was qualified in the source (it appears in `qualifiedUses`, or the message
     * itself spells `Head.Tail`) can be reclassified, so an ordinary undeclared variable or typo is
     * never softened. A bare expression head is matched against its OWN file's qualified uses (R31),
     * so a sibling file's `foo.bar` cannot soften it; a diagnostic with no `filePath` keeps the
     * run-wide union, since it cannot be attributed. Mutates the diagnostics and returns them.
     * @param {Array<{severity: string, message: string, filePath?: string}>} diagnostics
     * @returns {Array<{severity: string, message: string, filePath?: string}>}
     */
    const reclassify = (diagnostics) => {
        /** Lower-cased names this pass softened: a "got X" cascade after one must not stay an error. */
        const softened = new Set();
        const soften = (d, key) => {
            d.severity = 'information';
            if (!d.message.includes('the name could not be verified here')) d.message += UNVERIFIED_SUFFIX;
            softened.add(key);
        };
        for (const d of diagnostics || []) {
            if (!d || d.severity !== 'error') continue;
            const closed = /^(Cannot \w+) PRIVATE (method|property|([GS]ET) of property) '([^']+)' of '([^']+)'/.exec(d.message);
            if (closed && !userNames.has(closed[5].toLowerCase())) {
                // Written PRIVATE for the check (the marks above): the library calls it INTERNAL
                const owner = knowledge.decls.get(closed[5].toLowerCase());
                const member = owner && [...(owner.methods || []), ...(owner.properties || [])].find(x => x.name.toLowerCase() === closed[4].toLowerCase());
                const said = member && (closed[3] ? /** @type {any} */ (member)[closed[3] === 'GET' ? 'getVisibility' : 'setVisibility'] || member.visibility : member.visibility);
                if (said === 'INTERNAL') d.message = `${closed[1]} INTERNAL ${closed[2]} '${closed[4]}' of '${closed[5]}': only its library may use it.`;
                continue;
            }
            const c = classifyMessage(d.message);
            const list = c && c.kind === 'global' && !userNames.has(String(c.owner).toLowerCase()) ? knowledge.decls.get(String(c.owner).toLowerCase()) : undefined;
            if (list && list.called) d.message = d.message.replace(`list '${String(c && c.owner)}'`, `list '${writtenListName(list)}'`);
            if (!c || (c.kind !== 'undeclared' && c.kind !== 'undefined-type')) continue;
            const only = /^Undeclared variable '[^']+'$/.test(d.message) && !userNames.has(c.name.toLowerCase()) ? qualifiedOnly.get(c.name.toLowerCase()) : undefined;
            if (only && !inherited(String(d.filePath || ''), c.name)) {
                d.message = `'${only.name}' is a variable of global variable list '${only.list}', which is qualified_only: write ${only.list}.${only.name}`;
                continue;
            }
            const isQualified = String(c.name || '').includes('.');
            const tail = isQualified ? String(c.name).slice(String(c.name).lastIndexOf('.') + 1) : String(c.name || '');
            const key = tail.toLowerCase();
            if (!key || userNames.has(key) || set.declared.has(key)) continue;
            // A qualified EXPRESSION head (`Nonsense.x`, `Nonsense.F(...)`): the same no-XAE rule,
            // looked up in THIS diagnostic's own file. A diagnostic no file names (`general`) keeps
            // the run-wide union, because it cannot be attributed to a unit; a named file that is not
            // an input has no heads at all — never the union (R31).
            const fileHeads = d.filePath
                ? (expressionHeadsByFile.get(inputFileKey(d.filePath)) || EMPTY_HEADS)
                : expressionHeadsAll;
            if (!isQualified && fileHeads.has(key)) {
                if (evidenceComplete) continue; // proved wrong by a complete list: the error stands
                soften(d, key);
                continue;
            }
            // A bare name is reclassified only when the source itself qualified it (the qualifier was
            // blanked before the compiler saw it); an unqualified typo is never softened.
            const fromUse = !isQualified ? qualifiedUses.get(key) : undefined;
            if (!isQualified && fromUse === undefined) continue;
            const headKnown = isQualified ? filters.namespaces.has(String(c.name).split('.')[0].toLowerCase()) : fromUse === true;
            const tailKnown = knowledge.knownNames.has(key);
            // The filter owns a known tail behind a known head.
            if (headKnown && tailKnown) continue;
            if (!headKnown) {
                // C: complete evidence proves the head wrong, so the error stands. With no complete
                // list (no XAE) absence of evidence is not evidence of absence — never an error,
                // strict or not.
                if (evidenceComplete) continue;
                soften(d, key);
                continue;
            }
            // A known head with an unverified tail: D's note, an error again under strict mode.
            if (strictLibraryTypes) continue;
            soften(d, key);
        }
        // A cascade ("CASE selector … got T_X") after a softened type is the same unverifiable
        // name, not a second error on the user's correct code.
        if (softened.size > 0) {
            for (const d of diagnostics || []) {
                if (!d || d.severity !== 'error') continue;
                const c = classifyMessage(d.message);
                if (c && c.kind === 'cascade' && softened.has(String(c.name || '').toLowerCase())) soften(d, String(c.name).toLowerCase());
            }
        }
        return diagnostics;
    };
    const undeclaredUses = (/** @type {Array<{severity: string, message: string}>} */ diagnostics) => {
        /** @type {Map<string, {name: string, library: string}>} */
        const out = new Map();
        // The filter decides again, over the same errors: one it keeps is not a library symbol's
        for (const d of filter.select(diagnostics)) {
            const call = classifyCall(d.message);
            if (call && callVerdict(call, d)) {
                const name = spellingOf(call.name);
                out.set(name.toLowerCase(), { name, library: libraryOf(name) });
                continue;
            }
            let c = classifyMessage(d.message);
            if (!c || c.kind === 'cascade') continue;
            // The summary names the bare library symbol, as the filter does (a qualifier the stripper missed).
            const bare = bareLibraryName(c.name, filters);
            if (bare !== c.name) c = { ...c, name: bare };
            // The library block whose FB_init is not known, not the project's block that extends it.
            const init = c.kind === 'init' ? fbInitOf(String(c.owner)) : null;
            if (init) c = { ...c, owner: init.owner };
            const use = attributeUse(knowledge, c, { libraryOf, spellingOf, declared: set.declared });
            const key = use.name.toLowerCase();
            if (!out.has(key)) out.set(key, use);
        }
        return [...out.values()];
    };
    return {
        inputs, extraFiles: set.files, filter, reclassify, hasSignatures: knowledge.hasSignatures,
        referencesLibraries: knowledge.namespaces.size > 0,
        declaredSymbols, compilerSubstitutes: [...substitutes.values()], libraryOf, spellingOf, undeclaredUses,
        stats: { declared: set.declared.size, ...set.counts, qualifiers, knownNames: knowledge.knownNames.size,
            gatherMs: knowledge.stats.ms, ms: Date.now() - started }
    };
}

module.exports = {
    applyArchiveDeclarations,
    ELEMENTARY,
    MAX_DECLARATION_FILES,
    readCompilerManifests,
    compilerProvidedNames,
    compilerProvidedTypeNames,
    isConversionName,
    readType,
    parseTmcDeclarations,
    applyPackDeclarations,
    gatherLibraryKnowledge,
    collectUserNames,
    blankCommentsAndStrings,
    declaredNamesIn,
    stripQualifiers,
    buildDeclarations,
    renderDeclaration,
    classifyMessage,
    classifyCall,
    createLibraryFilter,
    prepareLibraryCheck
};
