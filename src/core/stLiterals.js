/**
 * @file core/stLiterals.js
 * @description The plain literals a generated library declaration may carry as an initial value, in the forms the
 * bundled compiler reads (each checked against it): numbers, based numbers, TRUE/FALSE, typed literals
 * (`INT#5`, `BYTE#16#FF`), durations and dates. Anything else (a constant's name, an expression, a structured
 * value) needs the library's own code and is not one.
 *
 * vscode-free; shared by core/localStubs.js, core/libraryArchiveSignatures.js and libraryDecls.js.
 */

'use strict';

const DECIMAL = '\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';
const BASED = '(?:16#[0-9A-Fa-f][0-9A-Fa-f_]*|8#[0-7][0-7_]*|2#[01][01_]*)';
const DATE = '\\d{4}-\\d{1,2}-\\d{1,2}';
const CLOCK = '\\d{1,2}:\\d{1,2}(?::\\d{1,2}(?:\\.\\d+)?)?';

/**
 * Each kind's pattern. A duration needs a unit (`T#0` is refused) and carries no sign (a TIME has none). A `T#` one
 * holds whole milliseconds, whatever it initialises: up to three decimals of a second or more are whole ones.
 */
const KINDS = /** @type {Array<[string, RegExp]>} */ ([
    ['bool', /^(?:TRUE|FALSE)$/i],
    ['number', new RegExp(`^[+-]?(?:${DECIMAL}|${BASED})$`)],
    ['number', new RegExp(`^(?:BYTE|WORD|DWORD|LWORD|BOOL)#(?:${BASED}|\\d[\\d_]*)$`, 'i')],
    ['number', new RegExp(`^(?:U?SINT|U?INT|U?DINT|U?LINT|L?REAL)#(?:${BASED}|[+-]?${DECIMAL})$`, 'i')],
    ['bool', /^BOOL#(?:TRUE|FALSE)$/i],
    ['TIME', /^(?:TIME|T)#(?:\d+ms|\d+(?:\.\d{1,3})?[dhms])+$/i],
    ['LTIME', /^(?:LTIME|LT)#(?:\d+(?:\.\d+)?(?:ms|us|ns|d|h|m|s))+$/i],
    ['DATE', new RegExp(`^(?:DATE|D)#${DATE}$`, 'i')],
    ['LDATE', new RegExp(`^(?:LDATE|LD)#${DATE}$`, 'i')],
    ['TOD', new RegExp(`^(?:TIME_OF_DAY|TOD)#${CLOCK}$`, 'i')],
    ['LTOD', new RegExp(`^(?:LTIME_OF_DAY|LTOD)#${CLOCK}$`, 'i')],
    ['DT', new RegExp(`^(?:DATE_AND_TIME|DT)#${DATE}-${CLOCK}$`, 'i')],
    ['LDT', new RegExp(`^(?:LDATE_AND_TIME|LDT)#${DATE}-${CLOCK}$`, 'i')]
]);

/** The date and time types, by every name they have, and the literal kinds each takes without a warning. */
const TIME_TYPES = /** @type {Record<string, string[]>} */ ({
    TIME: ['TIME'], LTIME: ['LTIME', 'TIME'], DATE: ['DATE'], LDATE: ['LDATE'],
    TOD: ['TOD'], TIME_OF_DAY: ['TOD'], LTOD: ['LTOD'], LTIME_OF_DAY: ['LTOD'],
    DT: ['DT'], DATE_AND_TIME: ['DT'], LDT: ['LDT'], LDATE_AND_TIME: ['LDT']
});

/** The types a number or a BOOL literal initialises. BIT, which only a STRUCT member may have, is another one there. */
const NUMBER_TYPES = new Set(['BOOL', 'BYTE', 'WORD', 'DWORD', 'LWORD', 'SINT', 'USINT', 'INT', 'UINT', 'DINT', 'UDINT', 'LINT',
    'ULINT', 'REAL', 'LREAL', 'PVOID', 'XINT', 'UXINT', 'XWORD', '__XINT', '__UXINT', '__XWORD']);

/**
 * The kind of a plain literal: `number`, `bool`, or the date/time type it writes; '' for anything else.
 * @param {string} text
 */
function literalKind(text) {
    const found = KINDS.find(([, pattern]) => pattern.test(text));
    return found ? found[0] : '';
}

/**
 * A plain literal as the compiler reads it, or ''. TwinCAT also writes a REAL as `5.` or `.5`, which the
 * compiler refuses: those get their zero.
 * @param {any} value
 * @returns {string}
 */
function plainLiteral(value) {
    const text = String(value == null ? '' : value).trim()
        .replace(/^([+-]?\d+)\.(?=$|[eE])/, '$1.0').replace(/^([+-]?)\.(?=\d)/, '$10.');
    const kind = literalKind(text);
    return kind === 'bool' ? text.toUpperCase() : (kind ? text : '');
}

/**
 * Whether the compiler takes this literal as the initial value of a variable of this type. A `REFERENCE TO`
 * takes none, a `POINTER TO` only 0, an array none that is a plain literal. A type that is not elementary is
 * not judged here (true): the caller knows what it stands for.
 * @param {string} type As a declaration writes it.
 * @param {string} literal A plain literal, or a string in quotes.
 * @param {boolean} [structMember] The variable is a member of a STRUCT.
 * @returns {boolean}
 */
function literalFits(type, literal, structMember = false) {
    const t = String(type || '').trim().toUpperCase();
    if (/^REFERENCE\s+TO\b/.test(t) || /^ARRAY\b/.test(t)) return false;
    if (/^POINTER\s+TO\b/.test(t)) return /^(?:16#)?0+$/.test(literal);
    const base = t.replace(/\s*[([].*$/, '');
    const kind = /^'/.test(literal) ? 'STRING' : /^"/.test(literal) ? 'WSTRING' : literalKind(literal);
    if (/^W?STRING$/.test(base)) return kind === base;
    if (TIME_TYPES[base]) return TIME_TYPES[base].includes(kind);
    if (base === 'BIT' && !structMember) return false;
    if (NUMBER_TYPES.has(base) || base === 'BIT') return kind === 'number' || kind === 'bool';
    return true;
}

/**
 * An integer literal (`12`, `1_000`, `16#1F`, `INT#5`, signed too) as a decimal, or ''.
 * @param {string} value
 * @returns {string}
 */
function integerText(value) {
    const m = /^(?:[A-Za-z]+#)?([+-]?)(?:(16|8|2)#)?([0-9A-Fa-f_]+)$/.exec(String(value || '').trim());
    const digits = m ? m[3].replace(/_/g, '') : '';
    if (!m || !{ 2: /^[01]+$/, 8: /^[0-7]+$/, 16: /^[0-9A-Fa-f]+$/, 10: /^\d+$/ }[m[2] || 10].test(digits)) return '';
    const n = BigInt(m[2] ? `0${{ 2: 'b', 8: 'o', 16: 'x' }[m[2]]}${digits}` : digits);
    return String(m[1] === '-' ? -n : n);
}

/** The bits of each integer type, and whether it has a sign. */
const INTEGER_TYPES = /** @type {Record<string, [number, boolean]>} */ ({
    SINT: [8, true], INT: [16, true], DINT: [32, true], LINT: [64, true], USINT: [8, false], UINT: [16, false], UDINT: [32, false],
    ULINT: [64, false], BYTE: [8, false], WORD: [16, false], DWORD: [32, false], LWORD: [64, false]
});

/**
 * An enumeration value as its base type holds it: the compiler refuses one outside the type's range (`16#FFFF` of an
 * INT), which a library may have. Any other value or type unchanged.
 * @param {string} value
 * @param {string} type
 * @returns {string}
 */
function integerInType(value, type) {
    const [bits, signed] = INTEGER_TYPES[String(type || '').trim().toUpperCase()] || [0, false];
    const decimal = bits ? integerText(value) : '';
    if (!decimal) return value;
    const fitted = String(signed ? BigInt.asIntN(bits, BigInt(decimal)) : BigInt.asUintN(bits, BigInt(decimal)));
    return fitted === decimal ? value : fitted;
}

module.exports = { integerText, integerInType, plainLiteral, literalFits };
