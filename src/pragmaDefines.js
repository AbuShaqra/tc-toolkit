/**
 * @file pragmaDefines.js
 * @description Finds `{IF hasvalue(NAME, …)}` tests of compiler defines that no define source
 * provides, so Compile Project can say that once instead of printing a cascade of undeclared
 * variables from the branch TwinCAT compiled. VS Code-free.
 *
 * The compiler's conditional-pragma pass keeps one define map for the whole ST file (the check unit):
 * `{define}` / `{undefine}` apply top-down to the rest of the file, only inside branches whose
 * condition is active, a local define overrides a project/per-object value, and bare defines have
 * value ''. This scanner mirrors that: it skips ST comments and string literals, evaluates `defined` /
 * `hasvalue` / `project_defined` with `NOT` / `AND` / `OR` (unknown operators, such as
 * `defined(variable: x)`, leave the branch uncertain and suppress no hint), applies local defines
 * only from active branches, and ignores tests in inactive branches. `defined(...)` alone is
 * deliberately not flagged: an absent `defined(X)` is a common, valid false switch; `hasvalue(X, 'v')`
 * is the form that selects a value branch and leaves a cascade when X was meant to be configured.
 */

'use strict';

const { blankComments } = require('./stComments');

/**
 * @typedef {Object} PragmaSpan A `{...}` pragma found in source text.
 * @property {string} body Text between the braces.
 * @property {number} line 1-based line of the opening `{`.
 * @property {number} column 1-based column of the opening `{`.
 */

/**
 * @typedef {Object} MissingDefine A hasvalue test of a define that is not defined.
 * @property {string} name The tested define name, as written.
 * @property {number} line 1-based unit line of the pragma.
 * @property {number} column 1-based unit column of the pragma.
 * @property {string} componentId The component the pragma sits in.
 * @property {'decl'|'impl'} pane The pane the pragma sits in.
 */

/**
 * @typedef {Object} MissingDefineAnalysis What the pragma scan found in one check unit.
 * @property {MissingDefine[]} missing One entry per undefined name tested with hasvalue, in source order.
 * @property {Array<{startLine: number, endLine: number, names: string[]}>} spans Unit line ranges of the
 *   conditional groups that contain such a test, with the missing names tested by that group.
 * @property {Map<string, Set<string>>} declaredOwners Lower-case variable name -> the missing names
 *   whose skipped declaration branch declared it (for replacing a declaration-pane cascade).
 */

/**
 * Scans Structured Text for pragma spans, ignoring comments and string literals. A pragma may span
 * lines up to its closing `}` (the compiler accepts that); an unclosed one is ignored.
 * @param {string} text
 * @returns {PragmaSpan[]}
 */
function scanPragmas(text) {
    const source = String(text || '');
    /** @type {PragmaSpan[]} */
    const out = [];
    let i = 0;
    let line = 1;
    let column = 1;
    const n = source.length;
    const advance = (/** @type {number} */ count) => {
        for (let k = 0; k < count && i < n; k++) {
            if (source[i] === '\n') { line++; column = 1; } else column++;
            i++;
        }
    };
    while (i < n) {
        const ch = source[i];
        if (ch === '/' && source[i + 1] === '/') {
            while (i < n && source[i] !== '\n') advance(1);
            continue;
        }
        if (ch === '(' && source[i + 1] === '*') {
            advance(2);
            let depth = 1;
            while (i < n && depth > 0) {
                if (source[i] === '(' && source[i + 1] === '*') { depth++; advance(2); }
                else if (source[i] === '*' && source[i + 1] === ')') { depth--; advance(2); }
                else advance(1);
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            const quote = ch;
            advance(1);
            while (i < n) {
                if (source[i] === '$' && i + 1 < n) { advance(2); continue; }
                if (source[i] === quote) {
                    if (source[i + 1] === quote) { advance(2); continue; }
                    advance(1);
                    break;
                }
                advance(1);
            }
            continue;
        }
        if (ch === '{') {
            const start = { line, column };
            advance(1);
            let body = '';
            let closed = false;
            while (i < n) {
                if (source[i] === '}') { closed = true; break; }
                body += source[i];
                advance(1);
            }
            if (closed) {
                out.push({ body, line: start.line, column: start.column });
                advance(1);
            }
            continue;
        }
        advance(1);
    }
    return out;
}

/**
 * Variable names declared on the lines of the given spans. Comments and pragmas are blanked with
 * stComments.blankComments (offsets/lines preserved); a declaration is `name[, name] [AT %…] :
 * TYPE;`, and an assignment's `:=` is not a declaration.
 * @param {{stText?: string, lines?: string[]}} unit
 * @param {Array<{startLine: number, endLine: number}>} spans
 * @returns {Set<string>} Lower-case names.
 */
function declaredNamesInSpans(unit, spans) {
    const names = new Set();
    const text = typeof unit.stText === 'string' ? unit.stText : (Array.isArray(unit.lines) ? unit.lines.join('\n') : '');
    const lines = blankComments(text, { pragmas: true }).split('\n');
    for (const span of spans) {
        for (let n = span.startLine; n <= span.endLine; n++) {
            const line = String(lines[n - 1] || '').trim();
            if (!line || /^(?:VAR|VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_GLOBAL|VAR_TEMP|VAR_STAT|VAR_INST|END_VAR|PROGRAM|FUNCTION_BLOCK|FUNCTION|METHOD|PROPERTY|TYPE|STRUCT|UNION|END_TYPE)\b/i.test(line)) continue;
            const colon = line.indexOf(':');
            if (colon <= 0 || line[colon + 1] === '=') continue;
            for (const part of line.slice(0, colon).split(',')) {
                const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s+AT\b[\s\S]*)?$/.exec(part.trim());
                if (m) names.add(m[1].toLowerCase());
            }
        }
    }
    return names;
}

/** Splits function arguments on top-level commas (outside quotes and nested parentheses). */
function splitArgs(text) {
    const parts = [];
    let current = '';
    let quote = '';
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            current += ch;
            if (ch === '$' && i + 1 < text.length) { current += text[++i]; continue; }
            if (ch === quote) {
                if (text[i + 1] === quote) { current += text[++i]; continue; }
                quote = '';
            }
            continue;
        }
        if (ch === "'" || ch === '"') { quote = ch; current += ch; continue; }
        if (ch === '(') { depth++; current += ch; continue; }
        if (ch === ')') { if (depth > 0) depth--; current += ch; continue; }
        if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
        current += ch;
    }
    parts.push(current);
    return parts;
}

/** The contents of a single- or double-quoted ST literal, or null when not a quoted literal. */
function quotedValue(text) {
    const s = text.trim();
    if (s.length < 2 || (s[0] !== "'" && s[0] !== '"') || s[s.length - 1] !== s[0]) return null;
    return s.slice(1, -1).replace(/\$\$/g, '$').split(s[0] + s[0]).join(s[0]);
}

const triNot = (/** @type {boolean|null} */ v) => (v === null ? null : !v);
const triAnd = (/** @type {boolean|null} */ a, /** @type {boolean|null} */ b) =>
    (a === false || b === false ? false : (a === true && b === true ? true : null));
const triOr = (/** @type {boolean|null} */ a, /** @type {boolean|null} */ b) =>
    (a === true || b === true ? true : (a === false && b === false ? false : null));

/**
 * Evaluates one conditional pragma expression with three-valued logic (true / false / null =
 * uncertain). Undefined `hasvalue` names are collected in `missing` (deduplicated); `certain` is
 * false when any operator is unknown/undecidable or the expression does not parse.
 * @param {string} text The condition after `IF` / `ELSIF`.
 * @param {{known: Map<string, string>, project: Map<string, string>, local: Map<string, string>,
 *   maybe: Set<string>}} state
 * @returns {{result: boolean|null, missing: string[], certain: boolean}}
 */
function evaluateConditionDetailed(text, state) {
    const source = String(text || '');
    /** @type {string[]} */
    const missingNames = [];
    let uncertain = false;
    let pos = 0;
    const skip = () => { while (pos < source.length && /\s/.test(source[pos])) pos++; };
    const peekWord = () => {
        skip();
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(pos));
        return m ? m[0] : null;
    };
    const atWord = (/** @type {string} */ word) => {
        const p = peekWord();
        return !!p && p.toLowerCase() === word;
    };
    const takeWord = () => {
        const p = peekWord();
        if (!p) return null;
        pos += p.length;
        return p;
    };
    const readParens = () => {
        skip();
        if (source[pos] !== '(') return null;
        pos++;
        let depth = 1;
        let out = '';
        while (pos < source.length) {
            const ch = source[pos++];
            if (ch === "'" || ch === '"') {
                const quote = ch;
                out += ch;
                while (pos < source.length) {
                    const d = source[pos++];
                    out += d;
                    if (d === '$' && pos < source.length) { out += source[pos++]; continue; }
                    if (d === quote) {
                        if (source[pos] === quote) { out += source[pos++]; continue; }
                        break;
                    }
                }
                continue;
            }
            if (ch === '(') depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0) return out;
            }
            out += ch;
        }
        return null;
    };
    const definedTri = (/** @type {string} */ name) => {
        if (state.known.has(name) || state.local.has(name)) return true;
        if (state.maybe.has(name)) { uncertain = true; return null; }
        return false;
    };
    const evalOperator = (/** @type {string} */ lower, /** @type {string} */ args) => {
        if (lower === 'defined') {
            const name = args.trim();
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { uncertain = true; return null; } // defined(variable: x), defined(pou: …) …
            return definedTri(name);
        }
        if (lower === 'project_defined') {
            const name = args.trim();
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { uncertain = true; return null; }
            return state.project.has(name);
        }
        if (lower === 'hasvalue') {
            const parts = splitArgs(args);
            const name = parts[0].trim();
            const expected = parts.length === 2 ? quotedValue(parts[1]) : null;
            if (parts.length !== 2 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || expected === null) { uncertain = true; return null; }
            if (state.maybe.has(name)) { uncertain = true; return null; }
            if (state.local.has(name)) return state.local.get(name) === expected;
            if (state.known.has(name)) return state.known.get(name) === expected;
            if (!missingNames.includes(name)) missingNames.push(name);
            return false;
        }
        uncertain = true;
        return null;
    };
    /** @returns {boolean|null} */
    const primary = () => {
        skip();
        if (source[pos] === '(') {
            pos++;
            const v = orExpr();
            skip();
            if (source[pos] === ')') pos++;
            else throw new Error('unclosed (');
            return v;
        }
        const word = takeWord();
        if (word === null) { uncertain = true; pos++; return null; }
        const lower = word.toLowerCase();
        skip();
        if (source[pos] === '(') {
            const args = readParens();
            if (args === null) { uncertain = true; return null; }
            return evalOperator(lower, args);
        }
        if (lower === 'true') return true;
        if (lower === 'false') return false;
        uncertain = true;
        return null;
    };
    /** @returns {boolean|null} */
    const unary = () => {
        if (atWord('not')) { takeWord(); return triNot(unary()); }
        return primary();
    };
    /** @returns {boolean|null} */
    const andExpr = () => {
        let left = unary();
        while (atWord('and')) {
            takeWord();
            left = triAnd(left, unary());
        }
        return left;
    };
    /** @returns {boolean|null} */
    function orExpr() {
        let left = andExpr();
        while (atWord('or')) {
            takeWord();
            left = triOr(left, andExpr());
        }
        return left;
    }
    try {
        const result = orExpr();
        skip();
        if (pos !== source.length) return { result: null, missing: missingNames, certain: false };
        return { result, missing: missingNames, certain: !uncertain };
    } catch (e) {
        return { result: null, missing: missingNames, certain: false };
    }
}

/**
 * @param {string} text
 * @param {{known: Map<string, string>, project: Map<string, string>, local: Map<string, string>, maybe: Set<string>}} state
 * @returns {boolean|null}
 */
function evaluateCondition(text, state) {
    return evaluateConditionDetailed(text, state).result;
}

/** Normalises a define name set or Map into a name -> value (bare defines are ''). */
function toDefineMap(defines) {
    if (defines instanceof Map) return defines;
    /** @type {Map<string, string>} */
    const map = new Map();
    for (const entry of defines || []) {
        if (typeof entry === 'string') map.set(entry, '');
        else if (entry && typeof entry === 'object' && typeof entry.name === 'string') map.set(entry.name, typeof entry.value === 'string' ? entry.value : '');
    }
    return map;
}

/**
 * Finds `{IF hasvalue(NAME, …)}` / `{ELSIF hasvalue(NAME, …)}` tests of names that are not in the
 * effective defines and not locally `{define}`d before the pragma in an active branch; also returns
 * the line spans and declared variable owners of the groups that contain them.
 * @param {{stText?: string, lines?: string[], origins?: Array<{componentId: string, pane: string}>}} unit
 * @param {Map<string, string>|Set<string>|string[]} defineNames Effective project + per-object defines.
 * @param {Map<string, string>|Set<string>|string[]} [projectDefineNames] Project-only defines for
 *   `project_defined()`; defaults to `defineNames`.
 * @returns {MissingDefineAnalysis}
 */
function analyzeUnit(unit, defineNames, projectDefineNames) {
    const empty = { missing: [], spans: [], declaredOwners: new Map() };
    if (!unit || typeof unit.stText !== 'string' || !/\bhasvalue\b/i.test(unit.stText)) return empty;
    const known = toDefineMap(defineNames);
    const project = projectDefineNames === undefined || projectDefineNames === null ? known : toDefineMap(projectDefineNames);
    /** @type {Map<string, string>} */
    const local = new Map();
    /** @type {Set<string>} */
    const maybe = new Set();
    /** @type {Map<string, MissingDefine>} */
    const missing = new Map();
    /**
     * @typedef {{startLine: number, parentActive: 'yes'|'no'|'maybe', branchActive: 'yes'|'no'|'maybe',
     *   priorMaybe: boolean, taken: boolean, names: Set<string>, hasDecl: boolean}} Frame
     * @type {Frame[]}
     */
    const stack = [];
    /** @type {Array<{startLine: number, endLine: number, names: string[], decl: boolean}>} */
    const spans = [];
    const combine = (/** @type {'yes'|'no'|'maybe'} */ a, /** @type {'yes'|'no'|'maybe'} */ b) =>
        (a === 'no' || b === 'no' ? 'no' : (a === 'maybe' || b === 'maybe' ? 'maybe' : 'yes'));
    const currentActivity = () => {
        let act = /** @type {'yes'|'no'|'maybe'} */ ('yes');
        for (const frame of stack) act = combine(act, frame.branchActive);
        return act;
    };
    const lastLine = Array.isArray(unit.origins) && unit.origins.length > 0 ? unit.origins.length
        : (Array.isArray(unit.lines) && unit.lines.length > 0 ? unit.lines.length : 1);
    const closeFrame = (/** @type {Frame} */ frame, /** @type {number} */ endLine) => {
        if (frame.names.size > 0) spans.push({ startLine: frame.startLine, endLine, names: [...frame.names], decl: frame.hasDecl });
    };
    for (const pragma of scanPragmas(unit.stText)) {
        const origin = Array.isArray(unit.origins) ? unit.origins[pragma.line - 1] : null;
        const head = /^\s*([A-Za-z_][A-Za-z0-9_]*)\b/.exec(pragma.body);
        if (!head) continue;
        const kind = head[1].toLowerCase();
        const activity = currentActivity();
        if (kind === 'define' || kind === 'undefine') {
            if (activity === 'no') continue;
            const def = /^\s*(?:define|undefine)\s+([A-Za-z_][A-Za-z0-9_]*)\b([\s\S]*)$/i.exec(pragma.body);
            if (!def) continue;
            const name = def[1];
            if (kind === 'define') {
                const parsedValue = quotedValue(def[2]);
                const value = parsedValue === null ? '' : parsedValue;
                if (activity === 'yes') {
                    local.set(name, value);
                    maybe.delete(name);
                } else if (local.has(name)) {
                    if (local.get(name) !== value) maybe.add(name);
                    else maybe.delete(name);
                } else {
                    maybe.add(name);
                }
            } else if (activity === 'yes') {
                local.delete(name);
                maybe.delete(name);
            } else if (local.has(name)) {
                local.delete(name);
                maybe.add(name);
            }
            continue;
        }
        if (kind !== 'if' && kind !== 'elsif' && kind !== 'else' && kind !== 'end_if') continue;
        const condText = /^\s*(?:if|elsif)\b([\s\S]*)$/i.exec(pragma.body);
        const condition = condText ? condText[1] : '';
        if (kind === 'end_if') {
            const frame = stack.pop();
            if (frame) closeFrame(frame, pragma.line);
            continue;
        }
        if (kind === 'else') {
            const frame = stack[stack.length - 1];
            if (!frame) continue;
            frame.branchActive = frame.parentActive === 'no' || frame.taken ? 'no'
                : (frame.parentActive === 'maybe' || frame.priorMaybe ? 'maybe' : 'yes');
            continue;
        }
        /** @type {Frame} */
        let frame;
        if (kind === 'if') {
            frame = {
                startLine: pragma.line, parentActive: activity, branchActive: 'no',
                priorMaybe: false, taken: false, names: new Set(), hasDecl: false
            };
            stack.push(frame);
        } else {
            const top = stack[stack.length - 1];
            if (!top) continue;
            frame = top;
        }
        if (frame.parentActive === 'no' || frame.taken) { frame.branchActive = 'no'; continue; }
        const collect = frame.parentActive === 'yes' && !frame.taken && !frame.priorMaybe;
        const evaluated = evaluateConditionDetailed(condition, { known, project, local, maybe });
        const result = evaluated.result;
        if (collect && evaluated.certain && result !== null) {
            for (const name of evaluated.missing) {
                frame.names.add(name);
                if (origin && origin.pane === 'decl') frame.hasDecl = true;
                if (!missing.has(name)) {
                    missing.set(name, {
                        name, line: pragma.line, column: pragma.column,
                        componentId: origin ? origin.componentId : 'root',
                        pane: origin && origin.pane === 'impl' ? 'impl' : 'decl'
                    });
                }
            }
        }
        if (result === false) {
            frame.branchActive = 'no';
        } else if (result === true) {
            frame.branchActive = frame.parentActive === 'maybe' || frame.priorMaybe ? 'maybe' : 'yes';
            frame.taken = true;
        } else {
            frame.branchActive = 'maybe';
            frame.priorMaybe = true;
        }
    }
    while (stack.length > 0) closeFrame(/** @type {Frame} */ (stack.pop()), lastLine);
    /** @type {Map<string, Set<string>>} */
    const declaredOwners = new Map();
    for (const span of spans) {
        if (!span.decl) continue;
        for (const varName of declaredNamesInSpans(unit, [span])) {
            if (!declaredOwners.has(varName)) declaredOwners.set(varName, new Set());
            const owners = /** @type {Set<string>} */ (declaredOwners.get(varName));
            for (const name of span.names) owners.add(name);
        }
    }
    return {
        missing: [...missing.values()],
        spans: spans.map(s => ({ startLine: s.startLine, endLine: s.endLine, names: s.names })),
        declaredOwners
    };
}

/**
 * @param {{stText?: string, lines?: string[], origins?: Array<{componentId: string, pane: string}>}} unit
 * @param {Map<string, string|null>|Set<string>|string[]} defineNames
 * @param {Map<string, string|null>|Set<string>|string[]} [projectDefineNames]
 * @returns {MissingDefine[]}
 */
function missingHasvalueTests(unit, defineNames, projectDefineNames) {
    return analyzeUnit(unit, defineNames, projectDefineNames).missing;
}

/** Parses one `NAME` / `NAME=value` define spec into its name and value (bare defines are ''). */
function parseDefineSpec(spec) {
    const text = String(spec || '');
    const eq = text.indexOf('=');
    if (eq < 0) return { name: text, value: '' };
    return { name: text.slice(0, eq), value: text.slice(eq + 1) };
}

/**
 * Splits compiler define arguments into the project-wide names/values and the per-unit ones.
 * `--pragma-define NAME[=VALUE]` is project-wide; `--file-define <unit>=NAME[=VALUE]` applies to
 * that check unit only (the format src/compilerDefines.js emits).
 * @param {string[]|undefined} defineArgs
 * @returns {{project: Map<string, string>, byUnit: Map<string, Map<string, string>>}}
 */
function defineArgsByUnit(defineArgs) {
    /** @type {Map<string, string>} */
    const project = new Map();
    /** @type {Map<string, Map<string, string>>} */
    const byUnit = new Map();
    const args = defineArgs || [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--pragma-define') {
            const spec = args[++i];
            if (!spec) continue;
            const parsed = parseDefineSpec(spec);
            if (parsed.name) project.set(parsed.name, parsed.value);
        } else if (arg === '--file-define') {
            const value = args[++i];
            if (!value) continue;
            const eq = value.indexOf('=');
            if (eq <= 0) continue;
            const unit = value.slice(0, eq);
            const parsed = parseDefineSpec(value.slice(eq + 1));
            if (!parsed.name) continue;
            if (!byUnit.has(unit)) byUnit.set(unit, new Map());
            /** @type {Map<string, string>} */ (byUnit.get(unit)).set(parsed.name, parsed.value);
        }
    }
    return { project, byUnit };
}

/**
 * The effective define names and values for one check input: project-wide plus its own per-object
 * names (a per-object value overrides a project value of the same name).
 * @param {{project: Map<string, string>, byUnit: Map<string, Map<string, string>>}} args From defineArgsByUnit.
 * @param {string} unitName
 * @returns {Map<string, string>}
 */
function effectiveDefineValues(args, unitName) {
    const values = new Map(args.project);
    for (const [name, value] of args.byUnit.get(unitName) || []) values.set(name, value);
    return values;
}

/**
 * @param {{project: Map<string, string>, byUnit: Map<string, Map<string, string>>}} args
 * @param {string} unitName
 * @returns {Set<string>}
 */
function effectiveDefineNames(args, unitName) {
    return new Set(effectiveDefineValues(args, unitName).keys());
}

module.exports = {
    scanPragmas, analyzeUnit, missingHasvalueTests, defineArgsByUnit,
    effectiveDefineValues, effectiveDefineNames, evaluateCondition, evaluateConditionDetailed
};
