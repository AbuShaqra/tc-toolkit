/**
 * @file compilerDefines.js
 * @description A PLC project's compiler defines (the "Compiler defines" field of the project's
 * Compile settings, read by `{IF defined(X)}` / `{IF hasvalue(X, 'v')}` pragmas), read from its
 * `.plcproj`, and the compiler arguments that pass them to *Compile Project*. VS Code-free.
 *
 * Where TwinCAT keeps them: a `<CompilerDefines>` element in a `<PropertyGroup>` of the `.plcproj`
 * (an MSBuild file), holding a comma-separated list whose entries are `NAME` or `NAME := 'value'`:
 *
 *     <PropertyGroup>
 *       …
 *       <CompilerDefines>SIM, MODE := 'fast'</CompilerDefines>
 *     </PropertyGroup>
 *
 * An empty field is `<CompilerDefines />` or an element holding only whitespace. A `<CompilerDefines>`
 * inside an `<ItemGroup>` item (`<Compile Include="…">`) is a per-object define: it applies inside that
 * object only, on top of the project defines. Those are returned per item (`objects`) and passed with
 * `--file-define <unit>=NAME[=VALUE]` for the check unit built from that object (`fileDefineArgs`); an
 * item that matches no unit (an object the check does not compile) gets a note. Several
 * `<CompilerDefines>` in property groups follow MSBuild: the last wins, and `$(CompilerDefines)` in it
 * stands for the value before; in an item, `%(CompilerDefines)` stands for the item's value before.
 *
 * A `Condition` on the property group, the item group, the item or the element is evaluated for one
 * build configuration, `CHECK_CONFIGURATION` (Debug, TwinCAT RT (x64)), by `evaluateCondition`: true
 * applies it in document
 * order, false skips it silently (a Release-only group is normal), and a condition it cannot read or
 * decide (`Exists(...)`, a property function, `<`) leaves the group or element out, with a note, and
 * makes every property it sets unreadable, so later conditions on them are not guessed.
 *
 * Define names are case-sensitive and kept exactly as written. Every define is passed as a pragma
 * define (`--pragma-define`, `--file-define`): the compiler never turns one into a global constant, so a
 * numeric value is passed exactly and a `VAR_GLOBAL CONSTANT` of the same name still compiles.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeProjectPath } = require('./lsp/projectMap');

/** A define name, as the compiler accepts it (`--pragma-define` refuses anything else). */
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The build configuration a `Condition` is evaluated for: `$(Configuration)` and `$(Platform)`.
 * One place, so a later setting can change it.
 */
const CHECK_CONFIGURATION = Object.freeze({ configuration: 'Debug', platform: 'TwinCAT RT (x64)' });

/** XML attribute text: quoted values may hold `>`. */
const ATTRS = `((?:[^>"']|"[^"]*"|'[^']*')*?)`;

/**
 * @typedef {Object} CompilerDefine
 * @property {string} name As written (case kept).
 * @property {string|null} value The text between the quotes of `NAME := 'value'`; null for a bare `NAME`.
 */

/**
 * @typedef {Object} DefineList
 * @property {CompilerDefine[]} defines In list order; a name given twice keeps its last entry, at its last place.
 * @property {string[]} problems One line per entry that was skipped, or per part of the file not read.
 */

/**
 * @typedef {Object} ObjectDefines The per-object defines of one `.plcproj` item.
 * @property {string} include The item's `Include`, as written (XML-decoded; TwinCAT writes backslashes).
 * @property {string} list The define list as read (for notes).
 * @property {CompilerDefine[]} defines
 */

/** @param {string} text */
function decodeXml(text) {
    return text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (all, e) => {
        if (e === 'lt') return '<';
        if (e === 'gt') return '>';
        if (e === 'amp') return '&';
        if (e === 'quot') return '"';
        if (e === 'apos') return "'";
        const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : all;
    });
}

/**
 * Splits a define list on the commas outside single quotes.
 * @param {string} text
 * @returns {{parts: string[], unterminated: boolean}}
 */
function splitList(text) {
    const parts = [];
    let current = '';
    let quoted = false;
    for (const ch of text) {
        if (ch === "'") quoted = !quoted;
        if (ch === ',' && !quoted) { parts.push(current); current = ''; continue; }
        current += ch;
    }
    parts.push(current);
    return { parts, unterminated: quoted };
}

/**
 * Parses the text of a "Compiler defines" field.
 * @param {string} text The comma-separated list (already XML-decoded).
 * @returns {DefineList}
 */
function parseDefineList(text) {
    /** @type {Map<string, CompilerDefine>} */
    const byName = new Map();
    /** @type {string[]} */
    const problems = [];
    const { parts, unterminated } = splitList(String(text || ''));
    if (unterminated) {
        problems.push(`compiler defines "${String(text).trim()}": a quote is not closed; the list was not used`);
        return { defines: [], problems };
    }
    for (const raw of parts) {
        const entry = raw.trim();
        if (!entry) continue;
        const valued = /^([^\s:=']+)\s*:=\s*'([^']*)'$/.exec(entry);
        const name = valued ? valued[1] : entry;
        if (!NAME_RE.test(name) || (!valued && /[:=']/.test(entry))) {
            problems.push(`compiler define "${entry}" skipped: expected NAME or NAME := 'value' with NAME a plain identifier`);
            continue;
        }
        byName.delete(name);
        byName.set(name, { name, value: valued ? valued[2] : null });
    }
    return { defines: [...byName.values()], problems };
}

/**
 * Properties MSBuild or Visual Studio set outside the file (reserved `MSBuild*`, solution and project
 * paths): never '' in a real build, so a reference to one that the file does not set is not readable.
 * @param {string} lower A property name, lower case.
 */
const setOutsideFile = (lower) => /^(msbuild|solution|vs|visualstudio|devenv)/.test(lower) ||
    /^(project(dir|name|path|filename|ext|extensionspath)|configurationname|platformname|outdir|targetdir|targetname|targetpath|targetext|intdir)$/.test(lower);

/**
 * Expands `$(Name)` property references (MSBuild names are case-insensitive; an undefined one is '',
 * except one MSBuild sets outside the file, which is not readable).
 * @param {string} text
 * @param {Map<string, string|null>} props Keyed by lower-case name; null = set to something not readable.
 * @returns {string|null} null when the text uses a property whose value is not readable, or anything
 * else MSBuild would expand (`$([...])`, `@(...)`, `%(...)`, `$(X.Y())`).
 */
function expandProps(text, props) {
    const ref = /\$\(\s*([A-Za-z_][\w-]*)\s*\)/g;
    if (/[$@%]\(/.test(text.replace(ref, ''))) return null;
    let unreadable = false;
    const out = text.replace(ref, (all, name) => {
        const lower = name.toLowerCase();
        const v = props.get(lower);
        if (v === null || (v === undefined && setOutsideFile(lower))) unreadable = true;
        return v || '';
    });
    return unreadable ? null : out;
}

/** Thrown inside evaluateCondition for text it cannot read; never escapes it. */
class ConditionSyntax extends Error {}

/**
 * Evaluates an MSBuild `Condition` for the given properties. Reads the forms `.plcproj` files use:
 * `'$(Configuration)|$(Platform)' == 'Debug|TwinCAT RT (x64)'`, `'$(Configuration)' != 'Release'`,
 * `==` / `!=` compared case-insensitively (numerically when both sides are numbers), `And` / `Or` / `!`
 * and parentheses, bare `true` / `false`, an empty condition (true). `Exists(...)` and any other function are undecided; with
 * `And` / `Or` a decided side can still settle the result (`false And Exists(x)` is false). Never throws.
 * @param {string} condition The attribute's text, XML-decoded.
 * @param {Map<string, string|null>} props Property values keyed by lower-case name (Configuration, Platform, …); null = unreadable.
 * @returns {boolean|null} null: not readable or not decidable.
 */
function evaluateCondition(condition, props) {
    try {
        const tokens = tokenizeCondition(String(condition));
        let pos = 0;
        const peek = () => tokens[pos];
        const isWord = (t, w) => !!t && t.type === 'word' && t.text.toLowerCase() === w;
        /** @returns {boolean|null} */
        const orExpr = () => {
            let left = andExpr();
            while (isWord(peek(), 'or')) {
                pos++;
                const right = andExpr();
                left = left === true || right === true ? true : (left === false && right === false ? false : null);
            }
            return left;
        };
        const andExpr = () => {
            let left = unary();
            while (isWord(peek(), 'and')) {
                pos++;
                const right = unary();
                left = left === false || right === false ? false : (left === true && right === true ? true : null);
            }
            return left;
        };
        /** @returns {boolean|null} */
        const unary = () => {
            if (peek() && peek().type === '!') {
                pos++;
                const v = unary();
                return v === null ? null : !v;
            }
            return primary();
        };
        /** @returns {{kind: 'value', text: string}|{kind: 'unknown'}} */
        const operand = () => {
            const t = tokens[pos++];
            if (!t) throw new ConditionSyntax('expected a value');
            if (t.type === 'string' || t.type === 'prop') {
                const text = expandProps(t.text, props);
                if (text === null) throw new ConditionSyntax('unsupported expansion');
                return { kind: 'value', text };
            }
            if (t.type === 'word' && !['and', 'or'].includes(t.text.toLowerCase())) {
                if (peek() && peek().type === '(') {
                    // Exists(...), HasTrailingSlash(...): the check cannot decide them.
                    let depth = 0;
                    do {
                        const u = tokens[pos++];
                        if (!u) throw new ConditionSyntax('unclosed function call');
                        if (u.type === '(') depth++;
                        else if (u.type === ')') depth--;
                    } while (depth > 0);
                    return { kind: 'unknown' };
                }
                return { kind: 'value', text: t.text };
            }
            throw new ConditionSyntax(`unexpected ${t.type}`);
        };
        /** @returns {boolean|null} */
        const primary = () => {
            if (peek() && peek().type === '(') {
                pos++;
                const v = orExpr();
                if (!peek() || peek().type !== ')') throw new ConditionSyntax('expected )');
                pos++;
                return v;
            }
            const left = operand();
            const op = peek();
            if (op && (op.type === '==' || op.type === '!=')) {
                pos++;
                const right = operand();
                if (left.kind === 'unknown' || right.kind === 'unknown') return null;
                const same = sameValue(left.text, right.text);
                return op.type === '==' ? same : !same;
            }
            if (op && op.type === 'relational') throw new ConditionSyntax('relational operators are not read');
            if (left.kind === 'unknown') return null;
            const b = asBoolean(left.text);
            if (b === null) throw new ConditionSyntax('not a boolean');
            return b;
        };
        if (tokens.length === 0) return true; // MSBuild: an empty Condition is true
        const result = orExpr();
        if (pos !== tokens.length) return null;
        return result;
    } catch {
        return null; // ConditionSyntax, or anything unforeseen: not decided
    }
}

/** MSBuild's `==`: numbers by value, then booleans (`on` == `true`), anything else case-insensitively. */
function sameValue(a, b) {
    const num = (/** @type {string} */ x) => {
        const m = /^\s*(-?)(\d+(?:\.\d+)?|0x[0-9a-f]+)\s*$/i.exec(x);
        return m ? (m[1] ? -1 : 1) * Number(m[2]) : NaN;
    };
    const na = num(a), nb = num(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
    const ba = asBoolean(a), bb = asBoolean(b);
    if (ba !== null && bb !== null) return ba === bb;
    return a.toLowerCase() === b.toLowerCase();
}

/**
 * MSBuild's boolean spellings: `true` / `on` / `yes` and their `!`-negations, `false` / `off` / `no`.
 * @param {string} text
 * @returns {boolean|null} null: not a boolean.
 */
function asBoolean(text) {
    const b = text.trim().toLowerCase();
    if (['true', 'on', 'yes', '!false', '!off', '!no'].includes(b)) return true;
    if (['false', 'off', 'no', '!true', '!on', '!yes'].includes(b)) return false;
    return null;
}

/**
 * @param {string} text
 * @returns {{type: string, text: string}[]}
 */
function tokenizeCondition(text) {
    /** @type {{type: string, text: string}[]} */
    const tokens = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (/\s/.test(ch)) { i++; continue; }
        if (ch === "'") {
            const close = text.indexOf("'", i + 1);
            if (close < 0) throw new ConditionSyntax('unclosed quote');
            tokens.push({ type: 'string', text: text.slice(i + 1, close) });
            i = close + 1;
            continue;
        }
        const two = text.slice(i, i + 2);
        if (two === '==' || two === '!=') { tokens.push({ type: two, text: two }); i += 2; continue; }
        if (two === '<=' || two === '>=') { tokens.push({ type: 'relational', text: two }); i += 2; continue; }
        if (ch === '<' || ch === '>') { tokens.push({ type: 'relational', text: ch }); i++; continue; }
        if (ch === '!' || ch === '(' || ch === ')' || ch === ',') { tokens.push({ type: ch, text: ch }); i++; continue; }
        if (ch === '$' && text[i + 1] === '(') {
            const close = text.indexOf(')', i);
            if (close < 0) throw new ConditionSyntax('unclosed $(');
            tokens.push({ type: 'prop', text: text.slice(i, close + 1) });
            i = close + 1;
            continue;
        }
        const word = /^[A-Za-z0-9_.\-:\\/]+/.exec(text.slice(i));
        if (!word) throw new ConditionSyntax(`unexpected "${ch}"`);
        tokens.push({ type: 'word', text: word[0] });
        i += word[0].length;
    }
    return tokens;
}

/**
 * The `Condition` attribute's value; attributes are read whole, so `Condition=` inside another one's value is not it.
 * @param {string} attrs
 */
function conditionOf(attrs) {
    const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = attrRe.exec(attrs)) !== null) {
        if (m[1] === 'Condition') return decodeXml(m[2] !== undefined ? m[2] : m[3]);
    }
    return null;
}

/**
 * Reads the per-object defines: `<CompilerDefines>` metadata of the items in `<ItemGroup>`s. MSBuild
 * evaluates items after every property, so their conditions see the final property values (`props`).
 * @param {string} text The `.plcproj` text, comments removed.
 * @param {Map<string, string|null>} props
 * @param {{configuration: string, platform: string}} config
 * @param {string[]} problems Notes are appended here.
 * @returns {ObjectDefines[]}
 */
function readObjectDefines(text, props, config, problems) {
    /** @type {ObjectDefines[]} */
    const objects = [];
    const groupRe = new RegExp(`<ItemGroup\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)(?:<\\/ItemGroup\\s*>|$))`, 'g');
    const itemRe = new RegExp(`<([A-Za-z_][\\w.-]*)\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/\\1\\s*>)`, 'g');
    const metaRe = new RegExp(`<CompilerDefines\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/CompilerDefines\\s*>)`, 'g');
    let group;
    while ((group = groupRe.exec(text)) !== null) {
        if (group[2] === undefined) continue;
        const groupCond = conditionOf(group[1]);
        const groupOn = groupCond === null ? true : evaluateCondition(groupCond, props);
        if (groupOn === false) continue;
        itemRe.lastIndex = 0;
        let item;
        while ((item = itemRe.exec(group[2])) !== null) {
            if (item[3] === undefined || !/<CompilerDefines\b/.test(item[3])) continue;
            const include = attributeOf(item[2], 'Include');
            if (include === null) continue;
            /** @type {(why: string) => void} */
            const undecided = (why) => problems.push(`per-object compiler defines on ${include} were not passed: ${why}`);
            if (groupOn === null) {
                undecided(`its item group's Condition="${groupCond}" cannot be evaluated for ${configLabel(config)}`);
                continue;
            }
            const itemCond = conditionOf(item[2]);
            const itemOn = itemCond === null ? true : evaluateCondition(itemCond, props);
            if (itemOn === false) continue;
            if (itemOn === null) {
                undecided(`its Condition="${itemCond}" cannot be evaluated for ${configLabel(config)}`);
                continue;
            }
            /** @type {string|null} */
            let value = '';
            metaRe.lastIndex = 0;
            let meta;
            while ((meta = metaRe.exec(item[3])) !== null && value !== null) {
                const metaCond = conditionOf(meta[1]);
                const metaOn = metaCond === null ? true : evaluateCondition(metaCond, props);
                if (metaOn === false) continue;
                if (metaOn === null) {
                    undecided(`its <CompilerDefines Condition="${metaCond}"> cannot be evaluated for ${configLabel(config)}`);
                    value = null;
                    break;
                }
                // %(CompilerDefines) is the item's value before; $(Prop) expands like a property's.
                const own = decodeXml(meta[2] || '').replace(/%\(\s*CompilerDefines\s*\)/gi, () => value || '');
                const expanded = expandProps(own, props);
                if (expanded === null) {
                    undecided(`<CompilerDefines>${own.trim()}</CompilerDefines> uses a value that cannot be read`);
                    value = null;
                    break;
                }
                value = expanded;
            }
            if (value === null || !value.trim()) continue;
            const parsed = parseDefineList(value);
            for (const p of parsed.problems) problems.push(`per-object compiler defines on ${include}: ${p}`);
            if (parsed.defines.length > 0) objects.push({ include, list: value.trim(), defines: parsed.defines });
        }
    }
    return objects;
}

/**
 * One attribute's value, XML-decoded, or null.
 * @param {string} attrs
 * @param {string} name
 */
function attributeOf(attrs, name) {
    const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = attrRe.exec(attrs)) !== null) {
        if (m[1] === name) return decodeXml(m[2] !== undefined ? m[2] : m[3]);
    }
    return null;
}

/** @param {CompilerDefine} d `NAME` or `NAME=VALUE`, as `--pragma-define` and `--file-define` take it. */
const defineSpec = (d) => (d.value === null ? d.name : `${d.name}=${d.value}`);

/** @param {{configuration: string, platform: string}} config */
const configLabel = (config) => `${config.configuration}|${config.platform}`;

/**
 * Reads the project's compiler defines from a `.plcproj` text, for one build configuration.
 * @param {string} xml
 * @param {{configuration: string, platform: string}} [config] Default: CHECK_CONFIGURATION.
 * @returns {DefineList & {objects: ObjectDefines[]}} `objects`: the per-object defines, one entry per
 *   item whose list is not empty after its conditions.
 */
function readCompilerDefines(xml, config = CHECK_CONFIGURATION) {
    const text = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
    /** @type {string[]} */
    const problems = [];
    /** @type {string|null} */
    let value = null;
    /** @type {Map<string, string|null>} Properties set so far (null: set to something not readable). */
    const props = new Map();
    const fixed = new Map([['configuration', config.configuration], ['platform', config.platform]]);
    const allProps = () => new Map([...props, ...fixed]);
    /** A property an undecided group or element may or may not set: later conditions on it are undecided too. */
    const unknown = (/** @type {string} */ name) => { if (!fixed.has(name.toLowerCase())) props.set(name.toLowerCase(), null); };
    const elemPattern = `<([A-Za-z_][\\w.-]*)\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/\\1\\s*>)`;
    // A self-closing group is its own alternative, so it never takes the next group's body.
    const groupRe = new RegExp(`<PropertyGroup\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)(?:<\\/PropertyGroup\\s*>|$))`, 'g');
    let group;
    while ((group = groupRe.exec(text)) !== null) {
        if (group[2] === undefined) continue;
        const body = group[2];
        const groupCond = conditionOf(group[1]);
        if (groupCond !== null) {
            const v = evaluateCondition(groupCond, allProps());
            if (v === false) continue;
            if (v === null) {
                if (/<CompilerDefines\b/.test(body)) {
                    problems.push(`a <CompilerDefines> in a property group whose Condition="${groupCond}" cannot be evaluated for ` +
                        `${configLabel(config)} was not used`);
                }
                const names = new RegExp(elemPattern, 'g');
                let e;
                while ((e = names.exec(body)) !== null) unknown(e[1]);
                continue;
            }
        }
        const elemRe = new RegExp(elemPattern, 'g');
        let elem;
        while ((elem = elemRe.exec(body)) !== null) {
            const name = elem[1];
            const elemCond = conditionOf(elem[2]);
            if (elemCond !== null) {
                const v = evaluateCondition(elemCond, allProps());
                if (v === false) continue;
                if (v === null) {
                    if (name === 'CompilerDefines') {
                        problems.push(`a <CompilerDefines Condition="${elemCond}"> that cannot be evaluated for ${configLabel(config)} was not used`);
                    }
                    unknown(name);
                    continue;
                }
            }
            const own = decodeXml(elem[3] || '');
            if (name === 'CompilerDefines') {
                // $(CompilerDefines) is the value before; any other $(Prop) expands like MSBuild's.
                const expanded = expandProps(own, new Map([...allProps(), ['compilerdefines', value || '']]));
                if (expanded === null) {
                    problems.push(`<CompilerDefines>${own.trim()}</CompilerDefines> uses a property whose value cannot be read; it was not used`);
                    unknown(name);
                    continue;
                }
                value = expanded;
                props.set('compilerdefines', value);
            } else if (!fixed.has(name.toLowerCase())) {
                props.set(name.toLowerCase(), expandProps(own, allProps()));
            }
        }
    }
    const objects = readObjectDefines(text, allProps(), config, problems);
    if (value === null) return { defines: [], problems, objects };
    const parsed = parseDefineList(value);
    return { defines: parsed.defines, problems: [...problems, ...parsed.problems], objects };
}

/**
 * The compiler arguments for the project defines: `NAME` → `--pragma-define NAME`, `NAME := 'v'` →
 * `--pragma-define NAME=v`. A pragma define is never a global constant, so every value is passed exactly.
 * @param {CompilerDefine[]} defines
 * @returns {{args: string[], notes: string[]}}
 */
function defineArgs(defines) {
    /** @type {string[]} */
    const args = [];
    for (const d of defines || []) args.push('--pragma-define', defineSpec(d));
    return { args, notes: [] };
}

/**
 * The compiler arguments for the per-object defines: `--file-define <unit>=NAME[=VALUE]` for the check
 * unit built from each item's object. An item's `Include` is resolved against the `.plcproj`'s directory
 * and compared as the project map compares object paths (normalizeProjectPath). An item that matches
 * no unit (an object the check does not compile, or a missing file) gets a note.
 * @param {ObjectDefines[]} objects From readCompilerDefines / projectDefineArgs.
 * @param {Array<{filePath: string, name: string}>} inputs The check inputs (`name` is the unit's file).
 * @param {string} plcprojPath
 * @returns {{args: string[], notes: string[]}}
 */
function fileDefineArgs(objects, inputs, plcprojPath) {
    /** @type {string[]} */
    const args = [];
    /** @type {string[]} */
    const notes = [];
    if (!objects || objects.length === 0 || !plcprojPath) return { args, notes };
    const byPath = new Map((inputs || []).map(i => [normalizeProjectPath(i.filePath), i]));
    const dir = path.dirname(plcprojPath);
    for (const o of objects) {
        const input = byPath.get(normalizeProjectPath(path.resolve(dir, o.include.replace(/\\/g, path.sep))));
        if (!input) {
            notes.push(`per-object compiler defines on ${o.include} (${o.list}) were not passed: ` +
                'the check compiles no Structured Text unit from that object');
            continue;
        }
        for (const d of o.defines) args.push('--file-define', `${input.name}=${defineSpec(d)}`);
    }
    return { args, notes };
}

/** The text of one XML element's body: a CDATA wrapper is unwrapped literally, else entities are decoded. */
function xmlElementText(raw) {
    const trimmed = String(raw || '').trim();
    const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(trimmed);
    return cdata ? cdata[1] : decodeXml(trimmed);
}

/** Every text of the named elements (case-insensitive tag, XML entities decoded). */
function xmlElementTexts(body, tag) {
    const out = [];
    const re = new RegExp(`<${tag}\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/${tag}\\s*>)`, 'gi');
    let m;
    while ((m = re.exec(body)) !== null) out.push(xmlElementText(m[2] || ''));
    return out;
}

/** The text of the first named element, and whether the element is present at all (even when empty). */
function xmlElement(body, tag) {
    const re = new RegExp(`<${tag}\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/${tag}\\s*>)`, 'i');
    const m = re.exec(body);
    return m ? { present: true, text: xmlElementText(m[2] || '') } : { present: false, text: '' };
}

/**
 * Reads a `.xti`'s PLC project compiler defines (the System Manager `Project` attributes and its
 * variant-specific `ProjectVariant`/`Variant`/`Defines` values).
 *
 * TwinCAT writes the active project defines as `CompilerDefines` on `<Project>`; when variant
 * management is enabled (`<ProjectVariant PvUseDefine="true">`), each `<Variant>` lists the variant
 * names sharing a value and its `<Defines>`, and the active variant is `TcProjectVariant` on
 * `<TcSmItem>`. A matching active variant's `<Defines>` is authoritative (missing means empty), not
 * combined with the default `CompilerDefines` saved for another variant. When `EnableImplicitDefines`
 * is true, TwinCAT also defines the active variant's name and the names of the groups it belongs to.
 * @param {string} xml The `.xti` text.
 * @param {Map<string, string[]>|null} [groups] Variant name -> its group names (from the `.tsproj`).
 * @param {string} [label] File name used in notes.
 * @returns {{defines: CompilerDefine[], explicit: CompilerDefine[], implicit: CompilerDefine[], problems: string[]}}
 */
function readXtiDefines(xml, groups = null, label = 'XTI') {
    const text = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
    const rootRe = new RegExp(`<TcSmItem\\b${ATTRS}(?:\\/>|>)`, 'i');
    const root = rootRe.exec(text);
    if (!root || !/<Project\b/i.test(text)) return { defines: [], explicit: [], implicit: [], problems: [] };
    const active = (attributeOf(root[1], 'TcProjectVariant') || '').trim();
    const projectRe = new RegExp(`<Project\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/Project\\s*>)`, 'i');
    const project = projectRe.exec(text);
    if (!project) return { defines: [], explicit: [], implicit: [], problems: [] };
    const projectAttrs = project[1];
    /** @type {string[]} */
    const problems = [];
    let body = project[2] || '';
    // An Instance has its own ProjectVariant (links, parameters); only the project-level one is defines.
    body = body.replace(new RegExp(`<Instance\\b${ATTRS}(?:\\/>|>[\\s\\S]*?<\\/Instance\\s*>)`, 'gi'), '');
    const pvRe = new RegExp(`<ProjectVariant\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/ProjectVariant\\s*>)`, 'gi');
    /** @type {{pvUseDefine: boolean, variants: Array<{names: string[], defines: string}>}[]} */
    const blocks = [];
    let pv;
    while ((pv = pvRe.exec(body)) !== null) {
        if (pv[2] === undefined) continue;
        const useDefine = (attributeOf(pv[1], 'PvUseDefine') || '').trim().toLowerCase() === 'true';
        const variantRe = new RegExp(`<Variant\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/Variant\\s*>)`, 'gi');
        const variants = [];
        let v;
        while ((v = variantRe.exec(pv[2])) !== null) {
            if (v[2] === undefined) continue;
            const names = xmlElementTexts(v[2], 'Name').map(n => n.trim()).filter(Boolean);
            const def = xmlElement(v[2], 'Defines');
            if (names.length > 0) variants.push({ names, defines: def.present ? def.text : '' });
        }
        if (variants.length > 0) blocks.push({ pvUseDefine: useDefine, variants });
    }
    /** @type {{names: string[], defines: string}|null} */
    let chosen = null;
    if (active) {
        const find = (/** @type {{variants: Array<{names: string[], defines: string}>}} */ block, /** @type {(a: string, b: string) => boolean} */ same) => {
            for (const v of block.variants) if (v.names.some(n => same(n, active))) return v;
            return null;
        };
        for (const block of blocks) {
            if (!block.pvUseDefine) continue;
            chosen = find(block, (a, b) => a === b);
            if (chosen) break;
        }
        if (!chosen) {
            for (const block of blocks) {
                if (!block.pvUseDefine) continue;
                chosen = find(block, (a, b) => a.toLowerCase() === b.toLowerCase());
                if (chosen) break;
            }
        }
    }
    const value = chosen ? chosen.defines : (attributeOf(projectAttrs, 'CompilerDefines') || '');
    const parsed = parseDefineList(value);
    for (const p of parsed.problems) problems.push(`${label}: ${p}`);
    const explicit = parsed.defines.slice();
    /** @type {Map<string, CompilerDefine>} */
    const byName = new Map(explicit.map(d => [d.name, d]));
    /** @type {CompilerDefine[]} */
    const implicit = [];
    const addImplicit = (/** @type {string} */ name) => {
        if (!name || byName.has(name)) return;
        if (!NAME_RE.test(name)) {
            problems.push(`${label}: implicit compiler define "${name}" skipped: expected NAME with NAME a plain identifier`);
            return;
        }
        const d = { name, value: null };
        byName.set(name, d);
        implicit.push(d);
    };
    const implicitOn = (attributeOf(projectAttrs, 'EnableImplicitDefines') || '').trim().toLowerCase() === 'true';
    if (implicitOn && active) {
        addImplicit(active);
        /** @type {string[]} */
        let activeGroups = (groups && groups.get(active)) || [];
        if (activeGroups.length === 0 && groups) {
            for (const [name, list] of groups) {
                if (name.toLowerCase() === active.toLowerCase()) activeGroups = activeGroups.concat(list);
            }
        }
        for (const group of activeGroups) addImplicit(group);
    }
    return { defines: [...byName.values()], explicit, implicit, problems };
}

/**
 * Reads the variant groups of a `.tsproj` (`<Variants><Group><Name>…</Name><Member>…</Member></Group>`):
 * active variant name -> the groups it belongs to, for implicit compiler defines.
 * @param {string} xml
 * @returns {Map<string, string[]>}
 */
function readVariantGroups(xml) {
    const map = new Map();
    const text = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
    const variantsRe = new RegExp(`<Variants\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/Variants\\s*>)`, 'gi');
    let block;
    while ((block = variantsRe.exec(text)) !== null) {
        if (block[2] === undefined) continue;
        const groupRe = new RegExp(`<Group\\b${ATTRS}(?:\\/>|>([\\s\\S]*?)<\\/Group\\s*>)`, 'gi');
        let group;
        while ((group = groupRe.exec(block[2])) !== null) {
            if (group[2] === undefined) continue;
            const names = xmlElementTexts(group[2], 'Name').map(n => n.trim()).filter(Boolean);
            if (names.length === 0) continue;
            for (const member of xmlElementTexts(group[2], 'Member').map(n => n.trim()).filter(Boolean)) {
                if (!map.has(member)) map.set(member, []);
                const list = map.get(member);
                if (!list.includes(names[0])) list.push(names[0]);
            }
        }
    }
    return map;
}

/** Applies later define lists on top of earlier ones: the same name keeps the later value at its place. */
function mergeDefines(...lists) {
    /** @type {Map<string, CompilerDefine>} */
    const byName = new Map();
    for (const list of lists) {
        for (const d of list || []) {
            byName.delete(d.name);
            byName.set(d.name, d);
        }
    }
    return [...byName.values()];
}

/**
 * Finds the `.xti` files belonging to a `.plcproj` under the solution's `_Config/PLC` folders
 * (starting in the project's own folder and walking up to the filesystem root), matching
 * `<Project PrjFilePath=…>` when present and the project's file stem otherwise.
 * @param {string} plcprojPath
 * @param {(p: string) => string} read
 * @param {{listDir?: (dir: string) => string[]}} deps
 * @returns {{documents: Array<{path: string, xml: string}>, problems: string[]}}
 */
function findProjectXtis(plcprojPath, read, deps = {}) {
    const listDir = deps.listDir || ((dir) => fs.readdirSync(dir));
    const target = normalizeProjectPath(plcprojPath);
    const stem = path.basename(plcprojPath, path.extname(plcprojPath));
    const stemLower = stem.toLowerCase();
    /** @type {Array<{path: string, xml: string}>} */
    const documents = [];
    /** @type {string[]} */
    const problems = [];
    const seen = new Set();
    const consider = (/** @type {string} */ filePath, /** @type {boolean} */ fromListing) => {
        const key = normalizeProjectPath(filePath);
        if (seen.has(key)) return false;
        seen.add(key);
        const base = path.basename(filePath);
        const stemMatches = path.basename(filePath, path.extname(filePath)).toLowerCase() === stemLower;
        let text;
        try { text = read(filePath); } catch (err) {
            const code = err && /** @type {any} */ (err).code;
            // A listed XTI of another project cannot be attributed to this one unread; note only
            // the matching file (or the deterministic guess), and never a missing guess path.
            if (!(err && (code === 'ENOENT' || code === 'ENOTDIR')) && (stemMatches || !fromListing)) {
                const why = err && /** @type {any} */ (err).message ? /** @type {any} */ (err).message : String(err);
                problems.push(`compiler defines in ${base} not read: ${why}`);
            }
            return false;
        }
        if (typeof text !== 'string' || !/<TcSmItem\b/i.test(text)) return false;
        const projectRe = new RegExp(`<Project\\b${ATTRS}`, 'i');
        const project = projectRe.exec(text);
        if (!project) return false;
        const prj = attributeOf(project[1], 'PrjFilePath');
        if (prj) {
            const resolved = path.resolve(path.dirname(filePath), prj.replace(/\\/g, path.sep));
            if (normalizeProjectPath(resolved) !== target) return false;
        } else if (!stemMatches) {
            return false;
        }
        documents.push({ path: filePath, xml: text });
        return true;
    };
    let dir = path.dirname(plcprojPath);
    while (dir) {
        const xtiDir = path.join(dir, '_Config', 'PLC');
        const before = documents.length;
        /** @type {string[]|null} */
        let names;
        try { names = listDir(xtiDir); } catch (e) { names = null; }
        if (names) {
            for (const name of names.filter(n => /\.xti$/i.test(n)).sort()) {
                consider(path.join(xtiDir, name), true);
            }
        } else {
            consider(path.join(xtiDir, `${stem}.xti`), false);
        }
        if (documents.length > before) break;
        const parent = path.dirname(dir);
        if (!parent || parent === dir) break;
        dir = parent;
    }
    return { documents, problems };
}

/**
 * The variant groups in the `.tsproj` beside a project's `_Config` folder.
 * @param {string} xtiPath
 * @param {(p: string) => string} read
 * @param {{listDir?: (dir: string) => string[]}} deps
 * @returns {Map<string, string[]>}
 */
function findVariantGroups(xtiPath, read, deps = {}) {
    const listDir = deps.listDir || ((dir) => fs.readdirSync(dir));
    const root = path.resolve(path.dirname(xtiPath), '..', '..');
    /** @type {string[]} */
    let names;
    try { names = listDir(root); } catch (e) { names = []; }
    const groups = new Map();
    for (const name of names.filter(n => /\.tsproj$/i.test(n)).sort()) {
        let text;
        try { text = read(path.join(root, name)); } catch (e) { continue; }
        for (const [variant, list] of readVariantGroups(text)) {
            if (!groups.has(variant)) groups.set(variant, []);
            const target = groups.get(variant);
            for (const group of list) if (!target.includes(group)) target.push(group);
        }
    }
    return groups;
}

/**
 * Reads the compiler defines from a project's `.xti` in the solution's `_Config/PLC` folder (when
 * one exists for the `.plcproj`).
 * @param {string} plcprojPath
 * @param {(p: string) => string} read
 * @param {{listDir?: (dir: string) => string[]}} deps
 * @returns {{explicit: CompilerDefine[], implicit: CompilerDefine[], notes: string[]}}
 */
function projectXtiDefines(plcprojPath, read, deps = {}) {
    const found = findProjectXtis(plcprojPath, read, deps);
    /** @type {CompilerDefine[]} */
    const explicit = [];
    /** @type {CompilerDefine[]} */
    const implicit = [];
    const notes = [...found.problems];
    for (const doc of found.documents) {
        const groups = findVariantGroups(doc.path, read, deps);
        const parsed = readXtiDefines(doc.xml, groups, path.basename(doc.path));
        for (const d of parsed.explicit) explicit.push(d);
        for (const d of parsed.implicit) implicit.push(d);
        for (const p of parsed.problems) notes.push(p);
    }
    return { explicit: mergeDefines(explicit), implicit: mergeDefines(implicit), notes };
}

/**
 * The compiler arguments for one PLC project's defines, with every note to show. Never throws: an
 * unreadable `.plcproj` gives no defines and a note. Defines come from the `.plcproj` (project and
 * per-object) and, when the solution has one, the PLC project's `_Config/PLC/*.xti` (the active
 * `CompilerDefines`, the active variant's `<Defines>`, and implicit variant/group defines). Later
 * sources win over earlier ones for the same name, except implicit variant/group names: those are
 * bare defines appended only when no explicit source (`.plcproj` or XTI) already defines the name.
 * @param {string|undefined|null} plcprojPath
 * @param {(p: string) => string} [read] Reads a file as text (default: fs, UTF-8).
 * @param {{configuration: string, platform: string}} [config] The configuration a `Condition` is evaluated for.
 * @param {{listDir?: (dir: string) => string[]}} [deps] Directory listing injection, for tests.
 * @returns {{defines: CompilerDefine[], objects: ObjectDefines[], args: string[], notes: string[]}} `args`
 *   pass the project defines; `objects` are the per-object defines, for fileDefineArgs.
 */
function projectDefineArgs(plcprojPath, read = (p) => fs.readFileSync(p, 'utf8'), config = CHECK_CONFIGURATION, deps = {}) {
    if (!plcprojPath) return { defines: [], objects: [], args: [], notes: [] };
    let xml;
    try {
        xml = read(plcprojPath);
    } catch (err) {
        const why = err && /** @type {any} */ (err).message ? /** @type {any} */ (err).message : String(err);
        return { defines: [], objects: [], args: [], notes: [`compiler defines not read: ${why}`] };
    }
    const list = readCompilerDefines(xml, config);
    const xti = projectXtiDefines(plcprojPath, read, deps);
    const merged = mergeDefines(list.defines, xti.explicit);
    const have = new Set(merged.map(d => d.name));
    const defines = [...merged, ...xti.implicit.filter(d => !have.has(d.name))];
    const mapped = defineArgs(defines);
    return { defines, objects: list.objects, args: mapped.args, notes: [...list.problems, ...xti.notes, ...mapped.notes] };
}

module.exports = {
    readCompilerDefines, parseDefineList, defineArgs, fileDefineArgs, projectDefineArgs,
    evaluateCondition, CHECK_CONFIGURATION, readXtiDefines, readVariantGroups
};
