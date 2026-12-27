/**
 * @file core/objectSelection.js
 * @description Which of a project's objects the tests need, for a project that does not compile: one broken object would
 * stop the tests of all others. A project that compiles is always tested whole, so a result never depends on this choice
 * without a word: an object left out can matter although nothing names it, as a global instance whose `FB_init` sets a
 * variable the tests read. `runProjectTests` says when it used the choice.
 *
 * It goes by name, as for the stub packs (core/stubSelection.js): the objects the tests name, by their own name or by that
 * of a global variable or an enumeration value, and what those name in turn. It may take an object too many.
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
    const needed = new Set(tests.flatMap((text) => [...named(text)]));
    for (const i of needed) for (const next of named(units[i].stText)) needed.add(next); // a Set also visits what is added on the way
    return [...needed].sort((a, b) => a - b);
}

module.exports = { neededObjects };
