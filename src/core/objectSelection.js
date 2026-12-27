/**
 * @file core/objectSelection.js
 * @description Which of a project's objects a test run needs. The run stops when any object it compiles has an error,
 * so with the whole project one broken object stops the tests of all others, and a large project starts slowly.
 *
 * The choice is by name, as for the stub packs (core/stubSelection.js): the objects the tests name, by their own name or
 * by that of a global variable or an enumeration value, and what those name in turn. It may take an object too many. When
 * it takes one too few the run stops before the tests, and `runProjectTests` repeats it with every object.
 *
 * An object nothing names can still matter: a global instance's `FB_init` runs when the program starts. Where such code
 * touches what the tests use, the object that holds the instance is taken too, or a result would change silently.
 */

'use strict';

const { blankComments } = require('../stComments');
const { usedWords } = require('./stubSelection');

/** @typedef {{rootName: string, rootType: string, stText: string}} Unit As core/testRunner.js exports an object. */

/**
 * The names by which code can use an object without naming the object itself: a list's variables, an enumeration's values.
 * @param {Unit} unit
 * @returns {string[]} Upper-cased. None of a list that needs its own name in front.
 */
function plainNames(unit) {
    if (unit.rootType !== 'GVL' && unit.rootType !== 'DUT') return [];
    if (/\{\s*attribute\s+'qualified_only'/i.test(blankComments(unit.stText))) return [];
    const code = blankComments(unit.stText, { pragmas: true, strings: true });
    if (unit.rootType === 'GVL') return [...code.matchAll(/\b([A-Za-z_]\w*)\s*(?:AT\s*%[\w.*]+\s*)?(?=[,:])/gi)].map((m) => m[1].toUpperCase());
    const values = /^\s*TYPE\b[^:]*:\s*\(([\s\S]*)\)/i.exec(code);
    return values ? (values[1].match(/[A-Za-z_]\w*/g) || []).map((name) => name.toUpperCase()) : [];
}

/** Whether a variable list, without its comments, holds constants only: nothing can write to it. */
function onlyConstants(/** @type {string} */ code) {
    const heads = code.match(/\bVAR_GLOBAL\b[^\r\n]*/gi) || [];
    return heads.length > 0 && heads.every((head) => /^VAR_GLOBAL\s+(?:\w+\s+)*CONSTANT\b/i.test(head));
}

const VARS = /\bVAR(_INPUT|_OUTPUT|_IN_OUT|_INST|_STAT|_TEMP)?\b([\s\S]*?)\bEND_VAR\b/gi;

/**
 * What a block runs when an instance is made: `FB_init` and the methods marked `call_after_…`, with the block's own
 * methods, properties and actions they name.
 * @param {string[]} texts The block's text, then those of its base blocks.
 * @returns {{body: string, called: string}|undefined} `body`: that code. `called`: what it calls (`a.b(`) and the
 *   declarations of the variables it calls or reaches into; one it only stores, as `_ipLog := ipLog;`, runs nothing.
 *   Undefined when nothing runs. A base block's start-up code is not in it: that block has its own.
 */
function startCode(texts) {
    const parts = texts.map((text) => [...blankComments(text).matchAll(/^(?:[ \t]*\{[^}\r\n]*\}\s*)*[ \t]*(METHOD|PROPERTY|ACTION)\b[\s\S]*?^[ \t]*END_\1\b/gim)].map((m) => ({
        text: m[0],
        name: (/^[ \t]*(?:METHOD|PROPERTY|ACTION)\s+(?:(?:PUBLIC|PRIVATE|PROTECTED|INTERNAL|ABSTRACT|FINAL|OVERRIDE)\s+)*([A-Za-z_]\w*)/im.exec(m[0]) || ['', ''])[1].toUpperCase()
    })));
    const lines = texts.flatMap((text) => [...blankComments(text, { pragmas: true, strings: true }).matchAll(VARS)].flatMap((m) => m[2].split(';')));
    const first = parts[0].filter((part) => part.name === 'FB_INIT' || /\{\s*attribute\s+'call_after_/i.test(part.text));
    // On the block itself or in a form not known here: all of it
    if (first.length === 0 && /\bFB_init\b|'call_after_/i.test(blankComments(texts[0]))) return { body: texts[0], called: texts[0] };
    // `n : INT := F_Next();`
    const values = lines.filter((line) => /:=\s*[A-Za-z_]\w*\s*\(/.test(line));
    if (first.length === 0 && values.length === 0) return undefined;
    const taken = new Set(first);
    const called = new Set(values);
    for (const part of taken) {
        const text = blankComments(part.text, { pragmas: true, strings: true });
        const body = text.replace(VARS, ' ');
        const { names } = usedWords([body]);
        for (const other of parts.flat()) if (names.has(other.name)) taken.add(other);
        for (const [chain] of body.matchAll(/[A-Za-z_]\w*(?:\s*(?:\^|\[[^\]]*\]|\.\s*[A-Za-z_]\w*))*\s*\(/g)) called.add(chain);
        const reached = new Set([...body.matchAll(/\b([A-Za-z_]\w*)(?:\s*(?:\^|\[[^\]]*\]))*\s*[.(]/g)].map((m) => m[1].toUpperCase()));
        for (const [, kind, vars] of text.matchAll(VARS)) {
            // An instance of its own starts too
            for (const line of vars.split(';')) if (!/^_(INPUT|OUTPUT|IN_OUT)$/i.test(kind || '') || declares(line, reached)) called.add(line);
        }
        for (const line of lines) if (declares(line, reached)) called.add(line);
    }
    return { body: [...taken].map((part) => part.text.replace(VARS, ' ')).join('\n'), called: [...called].join(';\n') };
}

/** Whether a declaration line declares one of these upper-cased names. */
function declares(/** @type {string} */ line, /** @type {Set<string>} */ names) {
    const found = /([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?:AT\s*%[\w.*]+\s*)?:(?!=)/i.exec(line);
    return Boolean(found && found[1].toUpperCase().split(/\s*,\s*/).some((name) => names.has(name)));
}

/**
 * @param {Unit[]} units The project's objects.
 * @param {string[]} tests The texts of the test files.
 * @returns {number[]} The positions in `units` of the objects the tests need, in order.
 */
function neededObjects(units, tests) {
    /** @type {Map<string, number[]>} */
    const byName = new Map();
    /** @type {Map<string, number[]>} */
    const byPlainName = new Map();
    const add = (/** @type {Map<string, number[]>} */ map, /** @type {string} */ name, /** @type {number} */ i) => { map.set(name, [...(map.get(name) || []), i]); };
    units.forEach((unit, i) => {
        // An object can declare another name than its own
        const declared = [...blankComments(unit.stText, { pragmas: true, strings: true }).matchAll(/^\s*(?:TYPE|FUNCTION|FUNCTION_BLOCK|PROGRAM|INTERFACE)\s+(?:(?:PUBLIC|INTERNAL|ABSTRACT|FINAL)\s+)*([A-Za-z_]\w*)/gim)].map((m) => m[1].toUpperCase());
        for (const name of new Set([String(unit.rootName).toUpperCase(), ...declared])) add(byName, name, i);
        for (const name of new Set(plainNames(unit))) add(byPlainName, name, i);
    });
    /** The objects a text names. */
    const named = (/** @type {string} */ text) => {
        const { names, bare } = usedWords([text]);
        // A pragma can ask whether an object exists: `{IF defined (pou: FB_X)}`
        for (const [pragma] of blankComments(text).matchAll(/\{[^}\r\n]*\}/g)) for (const word of pragma.match(/[A-Za-z_]\w*/g) || []) names.add(word.toUpperCase());
        const out = new Set();
        for (const name of names) for (const i of byName.get(name) || []) out.add(i);
        for (const name of bare) for (const i of byPlainName.get(name) || []) out.add(i);
        return out;
    };
    /** @type {Map<number, Set<number>>} */
    const uses = new Map();
    const usesOf = (/** @type {number} */ i) => {
        let found = uses.get(i);
        if (!found) uses.set(i, found = named(units[i].stText));
        return found;
    };
    const withNeeds = (/** @type {Iterable<number>} */ first, /** @type {Set<number>} */ into = new Set()) => {
        const queue = [...first];
        for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
            if (into.has(i)) continue;
            into.add(i);
            queue.push(...usesOf(i));
        }
        return into;
    };
    const needed = withNeeds(tests.flatMap((text) => [...named(text)]));
    if (needed.size === 0) return [];

    // The instances that exist without being named, and the code that runs for them at the start
    const code = units.map((unit) => blankComments(unit.stText, { strings: true }));
    const is = (/** @type {number} */ i, /** @type {RegExp} */ what) => what.test(code[i]);
    const holders = units.flatMap((unit, i) => (unit.rootType === 'GVL' || (unit.rootType === 'POU' && is(i, /^\s*(?:\{[^}]*\}\s*)*PROGRAM\b/i)) ? [i] : []));
    const keepsState = new Set(units.flatMap((unit, i) => (is(i, /\bVAR_STAT\b/i) || (holders.includes(i) && !onlyConstants(code[i])) ? [i] : [])));
    const isFunction = (/** @type {number} */ i) => units[i].rootType === 'POU' && is(i, /^\s*(?:\{[^}]*\}\s*)*FUNCTION\b/i);
    /**
     * What each block's start-up code uses. `touches`: the variables it names. `runs`: the objects it calls.
     * @type {Map<number, {touches: number[], runs: number[]}|undefined>}
     */
    const started = new Map();
    const startOf = (/** @type {number} */ i) => {
        if (!started.has(i)) {
            // The members and the methods the code uses can be a base block's
            const own = [i, ...(isFunction(i) ? [] : bases(i))];
            const start = startCode(own.map((n) => units[n].stText));
            const names = start ? [...named(start.body)] : [];
            const runs = start ? [...named(start.called), ...names.filter((n) => units[n].rootType !== 'GVL')] : [];
            // Which block is behind an interface is not known here: each that has it
            for (const at of runs.filter((n) => units[n].rootType === 'Itf')) runs.push(...implementers(at));
            started.set(i, start && { touches: [...names, ...own], runs });
        }
        return started.get(i);
    };
    const implementers = (/** @type {number} */ at) => units.flatMap((unit, i) => {
        const list = unit.rootType === 'POU' && /\bIMPLEMENTS\s+([\w.,\s]+)/i.exec(code[i]);
        return list && list[1].toUpperCase().split(/\W+/).includes(units[at].rootName.toUpperCase()) ? [i] : [];
    });
    const bases = (/** @type {number} */ i) => {
        const found = new Set([i]);
        for (const n of found) {
            const base = /\bEXTENDS\s+(?:[A-Za-z_]\w*\s*\.\s*)*([A-Za-z_]\w*)/i.exec(code[n]);
            for (const at of (base && byName.get(base[1].toUpperCase())) || []) found.add(at);
        }
        found.delete(i);
        return [...found];
    };
    /** For each holder what its start-up code can reach. */
    const reached = holders.map((i) => {
        const blocks = [...withNeeds([i])].flatMap((n) => (units[n].rootType === 'POU' ? [startOf(n)] : [])).filter(Boolean);
        const runs = blocks.flatMap((start) => (start ? start.runs : []));
        if (units[i].rootType === 'GVL') runs.push(...[...usesOf(i)].filter(isFunction)); // `n : INT := F_Next();`
        return [...new Set([...blocks.flatMap((start) => (start ? start.touches : [])), ...withNeeds(runs)])].filter((n) => keepsState.has(n));
    });
    for (let size = -1; size !== needed.size;) {
        size = needed.size;
        holders.forEach((i, at) => { if (!needed.has(i) && reached[at].some((n) => needed.has(n))) withNeeds([i], needed); });
    }
    return [...needed].sort((a, b) => a - b);
}

module.exports = { neededObjects };
