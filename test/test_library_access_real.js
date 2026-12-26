/**
 * @file test_library_access_real.js
 * @description The access modifiers a stub pack writes (PRIVATE, PROTECTED, INTERNAL, ABSTRACT, FINAL), from the pack's text to
 * the messages Build Project shows, with the bundled compiler: a wrong use is reported with the library's own word, a right one is not.
 */

'use strict';

const os = require('os');
const path = require('path');
const cc = require('../src/compileCheck');
const { applyArchiveDeclarations, applyPackDeclarations, prepareLibraryCheck, EMPTY_KNOWLEDGE } = require('../src/libraryDecls');
const { archiveDeclarations } = require('../src/core/libraryArchiveDecls');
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
    const checkPack = async (/** @type {string} */ st, /** @type {string[]} */ packs = [packText], /** @type {any[]} */ known = []) => {
        const decls = new Map(known.map((d) => [d.name.toLowerCase(), d])), callables = new Map(), names = new Set();
        applyPackDeclarations(packs.map((text, i) => ({ library: `Syn${i}`, namespace: `Syn${i}`, referenced: true, records: packRecords(text, `G${i}`) })), decls, names, callables);
        const lines = st.split('\n');
        const inputs = [{ name: 'u0.st', filePath: 'u0.st', unit: { stText: st, lines, origins: lines.map((_, n) => ({ componentId: 'x', pane: 'impl', line: n + 1 })) } }];
        const lib = prepareLibraryCheck({ projectDir: os.tmpdir(), inputs, compilerPath: setup.compilerPath, knowledge: { ...EMPTY_KNOWLEDGE, namespaces: new Set(packs.map((_, i) => `syn${i}`)), decls, knownNames: names, callables, stats: { ms: 0 } } });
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
    // Right code that must stay without an error
    const fb = (/** @type {string} */ head, ...body) => ['FUNCTION_BLOCK ' + head, ...body, 'END_FUNCTION_BLOCK', ''].join('\n');
    const method = (/** @type {string} */ head) => `METHOD ${head} : INT\nEND_METHOD`;
    const prop = (/** @type {string} */ head, /** @type {string} */ get, /** @type {string} */ set) => ['PROPERTY ' + head + ' : INT', ('GET ' + get).trim(), 'END_GET', ('SET ' + set).trim(), 'END_SET', 'END_PROPERTY'].join('\n');
    const main = (/** @type {string} */ vars, /** @type {string} */ body) => `PROGRAM Main\nVAR ${vars} n : INT; END_VAR\n${body}\nEND_PROGRAM\n`;
    const accepts = async (/** @type {string} */ what, /** @type {string[]} */ packs, /** @type {string} */ st, known = []) => {
        const got = await checkPack(st, packs, known);
        assert(got.length === 0, `${what} (${got.join(' | ')})`);
    };
    const refuses = async (/** @type {string} */ what, /** @type {RegExp} */ want, /** @type {string[]} */ packs, /** @type {string} */ st, known = []) => {
        const got = await checkPack(st, packs, known);
        assert(got.length === 1 && want.test(got[0]), `${what} (${got.join(' | ')})`);
    };
    // Two referenced libraries have a block of one name: only what both say counts, whichever the project means
    await accepts('two libraries: open in the one the project names', [fb('FB_X', method('PRIVATE Go')), fb('FB_X', method('Go'))], main('x : Syn1.FB_X;', 'n := x.Go();'));
    await accepts('two libraries: ABSTRACT in one', [fb('ABSTRACT FB_X', method('ABSTRACT Go')), fb('FB_X', method('Go'))], main('x : Syn1.FB_X;', 'n := x.Go();'));
    await accepts('two libraries: FINAL in one', [fb('FINAL FB_X'), fb('FB_X')], fb('FB_U EXTENDS Syn1.FB_X') + main('x : FB_U;', 'x();'));
    await accepts('two libraries: PROTECTED in one, no such member in the other', [fb('FB_X', method('PROTECTED Go')), fb('FB_X', method('Stop'))], fb('FB_U EXTENDS Syn1.FB_X', method('Go')) + main('x : FB_U;', 'n := x.Go();'));
    await refuses('two libraries: closed in both', /Cannot call PRIVATE method 'Go'/, [fb('FB_X', method('PRIVATE Go')), fb('FB_X', method('PRIVATE Go'))], main('x : Syn1.FB_X;', 'n := x.Go();'));
    await refuses('two libraries: PRIVATE in one, INTERNAL in the other', /'Go' of 'FB_X'/, [fb('FB_X', method('PRIVATE Go')), fb('FB_X', method('INTERNAL Go'))], main('x : Syn1.FB_X;', 'n := x.Go();'));
    const closedBase = fb('FB_B', method('PRIVATE Go')) + fb('FB_X EXTENDS FB_B');
    await accepts('two libraries: closed in the base of one', [closedBase, fb('FB_X', method('Go'))], main('x : Syn1.FB_X;', 'n := x.Go();'));
    await accepts('two libraries: ABSTRACT in the base of one', [fb('ABSTRACT FB_B', method('ABSTRACT Go')) + fb('ABSTRACT FB_X EXTENDS FB_B'), fb('FB_X', method('Go'))], fb('FB_U EXTENDS Syn1.FB_X') + main('x : FB_U;', 'x();'));
    await refuses('two libraries: closed in the base of both', /Cannot call PRIVATE method 'Go'/, [closedBase, closedBase], main('x : Syn1.FB_X;', 'n := x.Go();'));
    // The same for two libraries installed as archives
    {
        const archive = (/** @type {string} */ text, /** @type {number} */ i) => ({ library: `Arc${i}`, namespace: `Arc${i}`, ...archiveDeclarations(packRecords(text, `G${i}`), { library: `Arc${i}`, namespace: `Arc${i}` }) });
        const kept = (/** @type {string[]} */ ...texts) => { const decls = new Map(); applyArchiveDeclarations(texts.map(archive), decls, new Set(), new Map()); return decls.get('fb_x').methods[0].visibility; };
        assert(kept(fb('FB_X', method('PRIVATE Go')), fb('FB_X', method('Go'))) === undefined, 'two archives: open in one');
        assert(kept(fb('FB_X', method('PRIVATE Go')), fb('FB_X', method('PRIVATE Go'))) === 'PRIVATE', 'two archives: closed in both');
        assert(kept(fb('FB_X', method('PRIVATE Go')), fb('FB_Y')) === 'PRIVATE', 'one archive with that name');
    }
    // A project block repeats what its library base keeps to itself
    for (const access of ['INTERNAL', 'PRIVATE']) {
        await accepts(`a derived block has a property whose SET is ${access} in the base`, [fb('FB_D', prop('Q', '', access))], fb('FB_U EXTENDS FB_D', prop('Q', '', access)) + main('u : FB_U;', 'n := u.Q;'));
    }
    const itf = `INTERFACE I_L\n${method('Req')}\nEND_INTERFACE\n`;
    await accepts('a derived block has a method that is INTERNAL in the base, for an interface', [itf + fb('FB_B IMPLEMENTS I_L', method('INTERNAL Req'))], fb('FB_U EXTENDS FB_B', method('INTERNAL Req')) + main('x : FB_U;', 'x();'));
    await accepts('an interface that a base of the library block implements', [itf + fb('FB_B IMPLEMENTS I_L', method('INTERNAL Req')) + fb('FB_D EXTENDS FB_B', method('INTERNAL Req'))], fb('FB_U EXTENDS FB_D IMPLEMENTS I_L') + main('x : FB_U;', 'x();'));
    // A library block that no pack or archive describes may have more members than its entry
    const partly = { kind: 'fb', name: 'FB_D', extendsType: 'FB_X', io: [], methods: [], properties: [], actions: [], locals: [], implementsTypes: [], ioComplete: true, origin: 'sig', topLevel: true, library: 'Other', namespace: 'Other' };
    await accepts('a block between, known in part, may provide the ABSTRACT method', [fb('ABSTRACT FB_X', method('ABSTRACT Go'))], fb('FB_U EXTENDS FB_D') + main('x : FB_U;', 'x();'), [partly]);
    await refuses('its own pack says that it does not', /does not provide the ABSTRACT method 'Go'/, [fb('ABSTRACT FB_X', method('ABSTRACT Go')) + fb('ABSTRACT FB_D EXTENDS FB_X')], fb('FB_U EXTENDS FB_D') + main('x : FB_U;', 'x();'), [{ ...partly, library: 'Syn0', namespace: 'Syn0' }]);
    await accepts('an accessor closed to the project is not asked of it', [fb('ABSTRACT FB_X', prop('ABSTRACT Q', '', 'INTERNAL'))], fb('FB_U EXTENDS FB_X', 'PROPERTY Q : INT\nGET\nEND_GET\nEND_PROPERTY') + main('x : FB_U;', 'n := x.Q;'));
    if (errors > 0) {
        console.error(`\n${errors} assertion(s) failed.`);
        process.exit(1);
    }
    console.log('\nAll library access tests passed.');
})().catch((e) => { console.error(e); process.exit(1); });
