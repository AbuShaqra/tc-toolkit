/**
 * @file test_library_access_real.js
 * @description The access modifiers a stub pack writes (PRIVATE, PROTECTED, INTERNAL, ABSTRACT, FINAL), from the pack's text to
 * the messages Build Project shows, with the bundled compiler: a wrong use is reported with the library's own word, a right one is not.
 */

'use strict';

const os = require('os');
const path = require('path');
const cc = require('../src/compileCheck');
const { applyPackDeclarations, prepareLibraryCheck, EMPTY_KNOWLEDGE } = require('../src/libraryDecls');
const { packRecords } = require('../src/core/stubPackDecls');

const dialectFile = path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json');
let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

(async () => {
    const setup = await cc.checkSetup({ compilerPath: process.env.TWINCAT_COMPILER_BUNDLE || '', nodePath: process.env.TWINCAT_COMPILER_NODE || '' });
    if (!setup.ok) {
        console.log(`[SKIP] library access with the real compiler: ${setup.problems.map((p) => p.message).join(' ')}`);
        return;
    }
    const packText = ['INTERFACE I_SynL', 'METHOD Req : INT', 'END_METHOD', 'END_INTERFACE', 'FUNCTION_BLOCK FB_SynL IMPLEMENTS I_SynL',
        ...['INTERNAL Hid', 'PRIVATE Prv', 'PROTECTED Prt', 'INTERNAL Req'].flatMap((m) => [`METHOD ${m} : INT`, 'END_METHOD']),
        'PROPERTY Pr : INT', 'GET', 'END_GET', 'SET PRIVATE', 'END_SET', 'END_PROPERTY', 'END_FUNCTION_BLOCK',
        'FUNCTION_BLOCK ABSTRACT FB_SynAbs', 'METHOD ABSTRACT A : INT', 'END_METHOD', 'END_FUNCTION_BLOCK', 'FUNCTION_BLOCK FINAL FB_SynFin', 'END_FUNCTION_BLOCK', ''].join('\n');
    const checkPack = async (/** @type {string} */ st) => {
        const decls = new Map(), callables = new Map(), names = new Set();
        applyPackDeclarations([{ library: 'SynA', namespace: 'SynA', referenced: true, records: packRecords(packText, 'G') }], decls, names, callables);
        const lines = st.split('\n');
        const inputs = [{ name: 'u0.st', filePath: 'u0.st', unit: { stText: st, lines, origins: lines.map((_, n) => ({ componentId: 'x', pane: 'impl', line: n + 1 })) } }];
        const lib = prepareLibraryCheck({ projectDir: os.tmpdir(), inputs, compilerPath: setup.compilerPath, knowledge: { ...EMPTY_KNOWLEDGE, namespaces: new Set(['syna']), decls, knownNames: names, callables, stats: { ms: 0 } } });
        const r = await cc.runCheck({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile, inputs: lib.inputs, extraFiles: lib.extraFiles, libraryFilter: lib.filter, libraryReclassify: lib.reclassify });
        return r.status === 'done' ? [...r.diagnostics, ...r.general, ...r.libraryMessages].filter((d) => d.severity === 'error').map((d) => `${d.line} ${d.message}`) : [`status ${r.status} ${r.message}`];
    };
    const wrong = await checkPack(['FUNCTION_BLOCK FB_NoA EXTENDS FB_SynAbs', 'END_FUNCTION_BLOCK', 'FUNCTION_BLOCK FB_X EXTENDS FB_SynFin', 'END_FUNCTION_BLOCK', 'PROGRAM Main',
        'VAR f : FB_SynL; a : FB_SynAbs; n : INT; x : FB_X; y : FB_NoA; END_VAR', 'n := f.Hid();', 'n := f.Prv();', 'n := f.Prt();', 'f.Pr := 3;', 'n := f.Pr;', 'END_PROGRAM', ''].join('\n'));
    for (const want of [/^1 .*does not provide the ABSTRACT method 'A'/, /^3 Cannot extend FINAL/, /^6 Cannot instantiate ABSTRACT/, /^7 Cannot call INTERNAL method 'Hid' of 'FB_SynL': only its library/,
        /^8 Cannot call PRIVATE method 'Prv'/, /^9 Cannot call PROTECTED method 'Prt'/, /^10 Cannot access PRIVATE SET of property 'Pr'/]) {
        assert(wrong.filter((m) => want.test(m)).length === 1, `${want.source} IS reported`);
    }
    assert(wrong.length === 7, `and nothing else (${wrong.join(' | ')})`);
    const right = await checkPack(['FUNCTION_BLOCK FB_Ok EXTENDS FB_SynAbs', 'METHOD A : INT', 'A := 1;', 'END_METHOD', 'END_FUNCTION_BLOCK', 'FUNCTION_BLOCK FB_Der EXTENDS FB_SynL', 'METHOD T : INT', 'T := SUPER^.Prt();', 'END_METHOD', 'END_FUNCTION_BLOCK',
        'PROGRAM Main', 'VAR o : FB_Ok; d : FB_Der; i : I_SynL; n : INT; END_VAR', 'n := o.A() + d.T(); i := d; n := i.Req(); n := d.Pr;', 'END_PROGRAM', ''].join('\n'));
    assert(right.length === 0, `a derived block, an interface and an open accessor are accepted (${right.join(' | ')})`);
    if (errors > 0) {
        console.error(`\n${errors} assertion(s) failed.`);
        process.exit(1);
    }
    console.log('\nAll library access tests passed.');
})().catch((e) => { console.error(e); process.exit(1); });
