/**
 * @file _compilerNode.js
 * @description The Node a test runs the bundled compiler with: the one the commands would find (Node 22 or newer),
 * not the one running the suite, which on CI is 16 or 20 too.
 */

'use strict';

const cc = require('../src/compileCheck');

/** @returns {Promise<string>} The executable; without a usable one the suite's own, so the test fails and says why. */
async function compilerNode() {
    const setup = await cc.checkSetup({ compilerPath: '', nodePath: process.env.TWINCAT_COMPILER_NODE || '' });
    return setup.ok ? setup.nodeCommand : process.execPath;
}

module.exports = { compilerNode };
