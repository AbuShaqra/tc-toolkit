/**
 * @file pragmaDefines.js
 * @description Finds `{IF hasvalue(NAME, …)}` tests of compiler defines that no define source
 * provides, so Compile Project can say that once instead of printing a cascade of undeclared
 * variables from the branch TwinCAT compiled. VS Code-free.
 *
 * The scanner reads the check unit text (assembled by src/checkUnit.js) and skips ST line/block
 * comments and string literals, so a pragma-looking text in a comment is not a test. Local `{define}`
 * and `{undefine}` pragmas count per declaration/implementation segment (the component + pane the
 * line belongs to), as TwinCAT scopes them to that editor. `defined(...)` is deliberately not
 * checked: an absent `defined(X)` is a common, valid false switch; `hasvalue(X, 'v')` is the form
 * that selects a value branch and leaves a cascade when X was meant to be configured.
 */

'use strict';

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
 * Scans Structured Text for pragma spans, ignoring comments and string literals.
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
            while (i < n && source[i] !== '\n') {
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
 * @typedef {Object} MissingDefineAnalysis What the pragma scan found in one check unit.
 * @property {MissingDefine[]} missing One entry per undefined name tested with hasvalue, in source order.
 * @property {Array<{startLine: number, endLine: number}>} spans Unit line ranges of the conditional
 *   groups that contain such a test (for replacing their undeclared-variable cascade).
 * @property {Set<string>} declaredNames Lower-case names declared on lines inside those groups, so a
 *   skipped declaration branch's cascade (errors outside the group's own lines) is recognised when a
 *   test sits in a declaration pane.
 */

/**
 * Variable names declared on lines inside the given unit line spans. A TwinCAT declaration line is
 * `name[, name] [AT %…] : TYPE;`; pragmas and comments are stripped, block headers are ignored.
 * @param {{lines?: string[]}} unit
 * @param {Array<{startLine: number, endLine: number}>} spans
 * @returns {Set<string>} Lower-case names.
 */
function declaredNamesInSpans(unit, spans) {
    const names = new Set();
    const lines = Array.isArray(unit.lines) ? unit.lines : [];
    for (const span of spans) {
        for (let n = span.startLine; n <= span.endLine; n++) {
            let line = String(lines[n - 1] || '');
            line = line.replace(/\{[^}]*\}/g, ' ').replace(/\/\/.*$/, '').trim();
            if (!line || /^(?:VAR|VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_GLOBAL|VAR_TEMP|VAR_STAT|VAR_INST|END_VAR|PROGRAM|FUNCTION_BLOCK|FUNCTION|METHOD|PROPERTY|TYPE|STRUCT|UNION|END_TYPE)\b/i.test(line)) continue;
            const colon = line.indexOf(':');
            if (colon <= 0 || line.slice(0, colon).includes(':=')) continue;
            for (const part of line.slice(0, colon).split(',')) {
                const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s+AT\b[\s\S]*)?$/.exec(part.trim());
                if (m) names.add(m[1].toLowerCase());
            }
        }
    }
    return names;
}

/**
 * Finds `{IF hasvalue(NAME, …)}` / `{ELSIF hasvalue(NAME, …)}` tests of names that are not in
 * `defineNames` and not locally `{define}`d in the same segment before the pragma, and the line spans
 * of the conditional groups that contain them.
 * @param {{stText?: string, lines?: string[], origins?: Array<{componentId: string, pane: string}>}} unit
 * @param {Set<string>|string[]} defineNames Project and per-object defines passed to the compiler.
 * @returns {MissingDefineAnalysis}
 */
function analyzeUnit(unit, defineNames) {
    if (!unit || typeof unit.stText !== 'string' || !/\bhasvalue\b/i.test(unit.stText)) return { missing: [], spans: [], declaredNames: new Set() };
    const known = defineNames instanceof Set ? defineNames : new Set(defineNames || []);
    /** @type {Map<string, Set<string>>} */
    const localBySegment = new Map();
    /** @type {Map<string, MissingDefine>} */
    const missing = new Map();
    /** @type {Array<{startLine: number, endLine: number}>} */
    const spans = [];
    /** @type {Array<{startLine: number, flagged: boolean}>} */
    const stack = [];
    const lastLine = Array.isArray(unit.origins) && unit.origins.length > 0 ? unit.origins.length : 1;
    const closeTo = (/** @type {number} */ endLine) => {
        while (stack.length > 0) {
            const g = /** @type {{startLine: number, flagged: boolean}} */ (stack.pop());
            if (g.flagged) spans.push({ startLine: g.startLine, endLine });
        }
    };
    for (const pragma of scanPragmas(unit.stText)) {
        const origin = Array.isArray(unit.origins) ? unit.origins[pragma.line - 1] : null;
        const segment = origin ? `${origin.componentId}:${origin.pane}` : 'root:decl';
        let local = localBySegment.get(segment);
        if (!local) {
            local = new Set();
            localBySegment.set(segment, local);
        }
        const head = /^\s*([A-Za-z_][A-Za-z0-9_]*)\b/.exec(pragma.body);
        if (!head) continue;
        const kind = head[1].toLowerCase();
        if (kind === 'define' || kind === 'undefine') {
            const def = /^\s*(?:define|undefine)\s+([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(pragma.body);
            if (def) {
                if (kind === 'define') local.add(def[1]);
                else local.delete(def[1]);
            }
            continue;
        }
        if (kind === 'if' || kind === 'elsif' || kind === 'else' || kind === 'end_if') {
            if (kind === 'if') stack.push({ startLine: pragma.line, flagged: false });
            else if (kind === 'end_if' && stack.length > 0) {
                const g = /** @type {{startLine: number, flagged: boolean}} */ (stack.pop());
                if (g.flagged) spans.push({ startLine: g.startLine, endLine: pragma.line });
                continue;
            }
            if (kind === 'if' || kind === 'elsif') {
                const re = /\bhasvalue\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*,/gi;
                let m;
                while ((m = re.exec(pragma.body)) !== null) {
                    const name = m[1];
                    if (known.has(name) || local.has(name)) continue;
                    if (!missing.has(name)) {
                        missing.set(name, {
                            name, line: pragma.line, column: pragma.column,
                            componentId: origin ? origin.componentId : 'root',
                            pane: origin && origin.pane === 'impl' ? 'impl' : 'decl'
                        });
                    }
                    if (stack.length > 0) /** @type {{startLine: number, flagged: boolean}} */ (stack[stack.length - 1]).flagged = true;
                }
            }
        }
    }
    closeTo(lastLine);
    return { missing: [...missing.values()], spans, declaredNames: declaredNamesInSpans(unit, spans) };
}

/**
 * @param {{stText?: string, lines?: string[], origins?: Array<{componentId: string, pane: string}>}} unit
 * @param {Set<string>|string[]} defineNames
 * @returns {MissingDefine[]}
 */
function missingHasvalueTests(unit, defineNames) {
    return analyzeUnit(unit, defineNames).missing;
}

/**
 * Splits compiler define arguments into the project-wide names and the per-unit names.
 * `--pragma-define NAME[=VALUE]` is project-wide; `--file-define <unit>=NAME[=VALUE]` applies to
 * that check unit only (the format src/compilerDefines.js emits).
 * @param {string[]|undefined} defineArgs
 * @returns {{project: Set<string>, byUnit: Map<string, Set<string>>}}
 */
function defineArgsByUnit(defineArgs) {
    /** @type {Set<string>} */
    const project = new Set();
    /** @type {Map<string, Set<string>>} */
    const byUnit = new Map();
    const nameOf = (/** @type {string} */ spec) => {
        const eq = spec.indexOf('=');
        return eq > 0 ? spec.slice(0, eq) : spec;
    };
    const args = defineArgs || [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--pragma-define') {
            const value = args[++i];
            if (value) project.add(nameOf(value));
        } else if (arg === '--file-define') {
            const value = args[++i];
            if (!value) continue;
            const eq = value.indexOf('=');
            if (eq <= 0) continue;
            const unit = value.slice(0, eq);
            const name = nameOf(value.slice(eq + 1));
            if (!name) continue;
            if (!byUnit.has(unit)) byUnit.set(unit, new Set());
            /** @type {Set<string>} */ (byUnit.get(unit)).add(name);
        }
    }
    return { project, byUnit };
}

/**
 * The effective define names for one check input: project-wide plus its own per-object names.
 * @param {{project: Set<string>, byUnit: Map<string, Set<string>>}} args From defineArgsByUnit.
 * @param {string} unitName
 * @returns {Set<string>}
 */
function effectiveDefineNames(args, unitName) {
    const names = new Set(args.project);
    for (const name of args.byUnit.get(unitName) || []) names.add(name);
    return names;
}

module.exports = { scanPragmas, analyzeUnit, missingHasvalueTests, defineArgsByUnit, effectiveDefineNames };
