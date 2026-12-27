/**
 * @file test_exact_stub_decls.js
 * @description Compile Project's library declarations when a stub pack is of the very version the project uses: the
 * pack goes before the `.tmc` and the signature dump, which keep what it lacks. The version in use is the one the
 * project pins, or for `*` the newest installed. Without that match a pack only fills gaps, as before.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cc = require('../src/compileCheck');
const { applyPackDeclarations, gatherLibraryKnowledge, prepareLibraryCheck, EMPTY_KNOWLEDGE } = require('../src/libraryDecls');
const { packRecords } = require('../src/core/stubPackDecls');
const { versionsInUse } = require('../src/core/stubPacks');

let errors = 0;
function assert(cond, msg) {
    if (cond) {
        console.log(`[PASS] ${msg}`);
        return;
    }
    console.error(`[FAIL] ${msg}`);
    errors++;
}

const row = (name, type, more = {}) => ({ name, type, value: '', ...more });
const shown = (rows) => (rows || []).map((m) => `${m.name}:${m.type || ''}${m.value ? `=${m.value}` : ''}`).join(' ');

/** The declaration of `known` after a pack of its library (or of `library`) was applied. */
function after(known, source, { exact = true, library = 'SynA', name = known.name, others = [] } = {}) {
    const decls = new Map([known, ...others].map((d) => [d.name.toLowerCase(), { topLevel: true, library: 'SynA', namespace: 'SynA', origin: 'tmc', ...d }]));
    const callables = new Map([...decls].filter(([, d]) => /^(?:fb|function)$/.test(d.kind)).map(([k, d]) => [k, [{ ...d }]]));
    applyPackDeclarations([{ library, namespace: library, referenced: true, exact, records: packRecords(source, `${library}_Globals`) }], /** @type {any} */ (decls), new Set(decls.keys()), /** @type {any} */ (callables));
    return { ...decls.get(name.toLowerCase()), callables: callables.get(name.toLowerCase()) };
}

function merge() {
    const FB = 'FUNCTION_BLOCK FB_T EXTENDS FB_Base\nVAR_INPUT\n    a : LREAL := 2;\n    c : INT;\nEND_VAR\nVAR_OUTPUT\n    q : BOOL;\nEND_VAR\nMETHOD M : LREAL\nVAR_INPUT\n    x : INT;\nEND_VAR\nEND_METHOD\nMETHOD PRIVATE Hidden\nEND_METHOD\nEND_FUNCTION_BLOCK\n';
    const block = { kind: 'fb', name: 'FB_T', origin: 'sig', ioComplete: true, extendsType: '', actions: ['Go'],
        io: [row('a', 'INT', { scope: 'VAR_INPUT', optional: true }), row('old', 'INT', { scope: 'VAR_INPUT' }), row('q', 'BOOL', { scope: 'VAR_OUTPUT' })],
        methods: [{ name: 'M', returnType: 'BOOL', params: [] }, { name: 'Own', returnType: 'INT', params: [] }], properties: [] };
    const fb = after(block, FB);
    assert(shown(fb.io) === 'a:LREAL=2 old:INT q:BOOL c:INT', `where each has a parameter the other lacks, both stay (${shown(fb.io)})`);
    assert(fb.io[0].optional === true && fb.ioComplete === false && fb.origin === 'pack', 'an input the dump knows may be left out stays so; a list the two do not agree on is in doubt');
    const same = after(block, 'FUNCTION_BLOCK FB_T\nVAR_INPUT\n    old : LREAL;\nEND_VAR\nVAR_OUTPUT\n    q : BOOL;\nEND_VAR\nEND_FUNCTION_BLOCK\n');
    assert(shown(same.io) === 'a:INT old:LREAL q:BOOL' && same.ioComplete === true, `one with nothing new gives the types; what it lacks stays, in its place (${shown(same.io)})`);
    assert(fb.extendsType === 'FB_Base' && fb.actions.join() === 'Go', `the base comes from the pack, the actions stay (${fb.extendsType}; ${fb.actions})`);
    const m = Object.fromEntries(fb.methods.map((x) => [x.name, x]));
    assert(m.M.returnType === 'LREAL' && shown(m.M.params) === 'x:INT' && m.Own.returnType === 'INT' && m.Hidden.visibility === 'PRIVATE', `so do methods, with their access (${JSON.stringify(fb.methods)})`);
    assert(m.M.fromPack === true && !m.Own.fromPack, 'a method whose parameters are the pack\'s is marked: it may lack one');
    assert(fb.callables.length === 1 && shown(fb.callables[0].io) === shown(fb.io), `the block a call means has the same parameters (${shown(fb.callables[0].io)})`);

    const loose = after(block, FB, { exact: false });
    assert(shown(loose.io) === 'a:INT old:INT q:BOOL' && loose.methods[0].returnType === 'BOOL' && loose.methods.length === 3, 'a pack of another version only adds the members that are missing');
    assert(shown(after(block, FB, { library: 'SynB' }).io) === shown(block.io), 'and a pack of another library changes nothing');
    assert(shown(after({ ...block, origin: 'archive' }, FB).io) === shown(block.io), 'an installed .library archive goes before the pack');

    const struct = after({ kind: 'struct', name: 'ST_T', members: [row('a', 'INT'), row('z', 'INT')] }, 'TYPE ST_T :\nSTRUCT\n    a : DINT;\n    b : REAL;\nEND_STRUCT\nEND_TYPE\n');
    assert(shown(struct.members) === 'a:DINT b:REAL z:INT', `a structure takes the pack's fields (${shown(struct.members)})`);
    const empty = after({ kind: 'struct', name: 'ST_T', members: [row('a', 'INT')] }, 'TYPE ST_T :\nSTRUCT\nEND_STRUCT\nEND_TYPE\n');
    assert(shown(empty.members) === 'a:INT', 'a pack that knows no fields says nothing');
    const enumeration = after({ kind: 'enum', name: 'E_T', origin: 'sig', baseType: '', values: [{ name: 'eA', value: '' }, { name: 'eZ', value: '' }] }, 'TYPE E_T :\n(eA := 4, eB := 5) UINT;\nEND_TYPE\n');
    assert(shown(enumeration.values) === 'eA:=4 eB:=5 eZ:' && enumeration.baseType === 'UINT', `an enumeration takes the pack's values and base (${shown(enumeration.values)}; ${enumeration.baseType})`);
    assert(after({ kind: 'alias', name: 'T_T', baseType: 'DWORD' }, 'TYPE T_T : STRING(23);\nEND_TYPE\n').baseType === 'STRING(23)', 'an alias takes the pack\'s type');
    const kw = after({ kind: 'function', name: 'F_T', returnType: 'BOOL', io: [row('Abstract', 'INT', { scope: 'VAR_INPUT' })] }, 'FUNCTION F_T : BOOL\nVAR_INPUT\n    Abstract_ : DINT;\nEND_VAR\nEND_FUNCTION\n');
    assert(shown(kw.io) === 'Abstract:DINT', `a parameter the pack spells with _ because its name is a keyword is the same one (${shown(kw.io)})`);
    const typed = (was, now) => after({ kind: 'alias', name: 'T_T', baseType: was }, `TYPE T_T : ${now};\nEND_TYPE\n`).baseType;
    assert(typed('STRING(10)', 'STRING(23)') === 'STRING(10)' && typed('STRING', 'STRING(23)') === 'STRING(23)' && typed('ARRAY[1..5] OF SynA.T_X', 'ARRAY[1..9] OF T_X') === 'ARRAY[1..5] OF SynA.T_X' && typed('ARRAY[1..5] OF INT', 'ARRAY[1..5, 1..2] OF INT') === 'ARRAY[1..5, 1..2] OF INT',
        'a size stays as the project has it, where nothing else differs');
    const fn = after({ kind: 'function', name: 'F_T', origin: 'sig', returnType: 'INT', io: [row('a', 'INT', { scope: 'VAR_INPUT' })] }, 'FUNCTION F_T : LREAL\nVAR_INPUT\n    a : LREAL;\nEND_VAR\nEND_FUNCTION\n');
    assert(fn.returnType === 'LREAL' && shown(fn.io) === 'a:LREAL', `a function takes the pack's (${fn.returnType} ${shown(fn.io)})`);
    assert(after({ kind: 'struct', name: 'X_T', members: [row('a', 'INT')] }, 'TYPE X_T : INT;\nEND_TYPE\n').kind === 'struct', 'a type of another kind stays what it is');

    const LIST = '(* Global list: GVL_T *)\nVAR_GLOBAL CONSTANT\n    cMax : UDINT := 99;\n    cNew : INT := 7;\nEND_VAR\n';
    const list = (origin, more = {}) => shown(after({ kind: 'gvl', name: 'GVL_T', origin, members: [row('cMax', 'DINT', { value: '15', constant: true })], ...more }, LIST).members);
    assert(list('tmc') === 'cMax:UDINT=15 cNew:INT=7', `a constant keeps the value of the .tmc, as the project may set it (${list('tmc')})`);
    assert(list('sig') === 'cMax:UDINT=99 cNew:INT=7', `one of the dump takes the pack's (${list('sig')})`);
    assert(list('tmc', { shared: true }) === 'cMax:DINT=15 cNew:INT=7', `a list several libraries share only gains variables (${list('tmc', { shared: true })})`);
}

function versions() {
    const installed = [{ title: 'Lib_A', version: '3.9.0.0', company: 'V' }, { title: 'Lib_A', version: '3.10.0.0', company: 'V' }, { title: 'Lib_B', version: '1.0.0.0', company: 'V' }, { title: 'Lib_C', version: '1.0', company: 'V' }, { title: 'LIB_C', version: '2.0', company: 'Other' }];
    const used = versionsInUse(new Map([['LIB_A', '*'], ['LIB_B', '0.9.0.0'], ['LIB_C', '*'], ['LIB_D', '*'], ['LIB_E', 'newest']]), installed);
    assert(used.get('LIB_A') === '3.10.0.0', `the newest installed version stands for "*" (${used.get('LIB_A')})`);
    assert(used.get('LIB_B') === '0.9.0.0', 'a pinned version stays, whatever is installed');
    assert(used.get('LIB_C') === '*', 'two companies have a library of the name: which one is not known here');
    assert(used.get('LIB_D') === '*' && used.get('LIB_E') === 'newest', 'and so is a library that is not installed');
}

function gathered() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-exact-stub-'));
    try {
        const dir = path.join(temp, 'Demo');
        const cache = path.join(temp, 'cache');
        fs.mkdirSync(path.join(cache, '1', 'SynLib'), { recursive: true });
        fs.mkdirSync(dir);
        const project = (version) => fs.writeFileSync(path.join(dir, 'Demo.plcproj'), `<Project><ItemGroup><PlaceholderReference Include="SynLib"><DefaultResolution>SynLib, ${version} (V)</DefaultResolution><Namespace>SynLib</Namespace></PlaceholderReference></ItemGroup></Project>`);
        fs.writeFileSync(path.join(dir, 'Demo.tmc'), '<TcModuleClass><DataTypes><DataType><Name GUID="{00000000-0000-0000-0000-000000000001}" Namespace="SynLib">ST_Syn</Name><BitSize>16</BitSize><SubItem><Name>a</Name><Type>INT</Type><BitSize>16</BitSize><BitOffs>0</BitOffs></SubItem></DataType></DataTypes></TcModuleClass>');
        fs.writeFileSync(path.join(cache, 'index.json'), JSON.stringify({ index: { packVersion: '1', libraries: { SynLib: { libraryVersion: '2.0.0.0', dependencies: [] } } } }));
        fs.writeFileSync(path.join(cache, '1', 'SynLib', 'SynLib.stlib'), JSON.stringify({ manifest: { name: 'SynLib', namespace: 'SynLib' }, sources: [{ fileName: 'SynLib.st', source: 'TYPE ST_Syn :\nSTRUCT\n    a : DINT;\nEND_STRUCT\nEND_TYPE\n' }] }));
        const field = (version, installed) => {
            project(version);
            const libraries = installed.map((v) => ({ title: 'SynLib', version: v, company: 'V', namespace: 'SynLib', file: `x/${v}/SynLib.compiled-library` }));
            const known = gatherLibraryKnowledge({ projectDir: dir, roots: [], stubCacheDir: cache, installedLibraries: { namespaces: ['SynLib'], titles: ['SynLib'], libraries } });
            return shown(/** @type {any} */ (known.decls.get('st_syn')).members);
        };
        assert(field('2.0.0.0', []) === 'a:DINT', `a pinned version the pack describes: the pack goes first (${field('2.0.0.0', [])})`);
        assert(field('*', ['1.0.0.0', '2.0.0.0']) === 'a:DINT', 'so it does for "*" when the newest installed is that version');
        assert(field('*', ['2.0.0.0', '3.0.0.0']) === 'a:INT', 'not when a newer one is installed');
        assert(field('*', []) === 'a:INT' && field('1.0.0.0', ['2.0.0.0']) === 'a:INT', 'nor when none is, or the project pins another');
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

/** Correct code against a pack that writes less than the library has: through the bundled compiler. */
async function compiled() {
    const setup = await cc.checkSetup({ compilerPath: process.env.TWINCAT_COMPILER_BUNDLE || '', nodePath: process.env.TWINCAT_COMPILER_NODE || '' });
    if (!setup.ok) {
        console.log(`[SKIP] with the real compiler: ${setup.problems.map((p) => p.message).join(' ')}`);
        return;
    }
    const dialectFile = path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json');
    /** The errors of a program with these variables and this body. */
    const check = async (known, pack, vars, body, exact = true) => {
        const decls = new Map(known.map((d) => [d.name.toLowerCase(), { topLevel: true, library: 'SynA', namespace: 'SynA', origin: 'tmc', methods: [], properties: [], actions: [], extendsType: '', ...JSON.parse(JSON.stringify(d)) }]));
        const names = new Set([...decls.values()].flatMap((d) => [d.name, ...[d.io, d.members, d.values, d.methods].flatMap((l) => (l || []).map((x) => x.name))]).map((n) => n.toLowerCase()));
        const callables = new Map();
        applyPackDeclarations([{ library: 'SynA', namespace: 'SynA', referenced: true, exact, records: packRecords(pack, 'SynA_Globals') }], /** @type {any} */ (decls), names, callables);
        for (const d of decls.values()) for (const n of [d.name, ...[d.io, d.members, d.values, d.methods].flatMap((l) => (l || []).map((x) => x.name))]) names.add(n.toLowerCase());
        const st = `PROGRAM Main\nVAR ${vars} END_VAR\n${body}\nEND_PROGRAM\n`;
        const lines = st.split('\n');
        const inputs = [{ name: 'u0.st', filePath: 'u0.st', unit: { stText: st, lines, origins: lines.map((_, n) => ({ componentId: 'x', pane: 'impl', line: n + 1 })) } }];
        const lib = prepareLibraryCheck({ projectDir: os.tmpdir(), inputs: /** @type {any} */ (inputs), compilerPath: setup.compilerPath, knowledge: /** @type {any} */ ({ ...EMPTY_KNOWLEDGE, namespaces: new Set(['syna']), decls, knownNames: names, callables, stats: { ms: 0 } }) });
        const r = await cc.runCheck(/** @type {any} */ ({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile, inputs: lib.inputs, extraFiles: lib.extraFiles, libraryFilter: lib.filter, libraryReclassify: lib.reclassify }));
        return r.status === 'done' ? [...r.diagnostics, ...r.general, ...r.libraryMessages].filter((d) => d.severity === 'error').map((d) => d.message) : [`status ${r.status} ${r.message}`];
    };
    const cases = /** @type {Array<[string, any[], string, string, string]>} */ ([
        ['an array sized by a library parameter keeps the size the project gives it', [{ kind: 'struct', name: 'ST_T', members: [row('a', 'ARRAY[1..200] OF INT')] }],
            'TYPE ST_T :\nSTRUCT\n    a : ARRAY[1..100] OF INT;\nEND_STRUCT\nEND_TYPE\n', 's : ST_T; b : ARRAY[1..200] OF INT;', 's.a[150] := 1; b := s.a;'],
        ['a method keeps the parameter the pack left out', [{ kind: 'fb', name: 'FB_T', io: [], methods: [{ name: 'Send', returnType: 'BOOL', params: [row('a', 'INT', { scope: 'VAR_INPUT' }), row('h', 'STRING', { scope: 'VAR_INPUT' }), row('b', 'INT', { scope: 'VAR_INPUT' })] }] }],
            'FUNCTION_BLOCK FB_T\nMETHOD Send : BOOL\nVAR_INPUT\n    a : INT;\n    b : INT;\nEND_VAR\nEND_METHOD\nEND_FUNCTION_BLOCK\n', 'f : FB_T; s : STRING;', 'f.Send(1, s, 3);'],
        ['so does FB_init', [{ kind: 'fb', name: 'FB_T', origin: 'sig', ioComplete: true, io: [], methods: [{ name: 'FB_init', returnType: 'BOOL', params: [row('nSize', 'INT', { scope: 'VAR_INPUT' }), row('itf', 'INT', { scope: 'VAR_INPUT' })] }] }],
            'FUNCTION_BLOCK FB_T\nMETHOD FB_init : BOOL\nVAR_INPUT\n    nSize : INT;\nEND_VAR\nEND_METHOD\nEND_FUNCTION_BLOCK\n', 'f : FB_T(nSize := 3, itf := 4);', 'f();'],
        ['a variable only the pack has does not make a value ambiguous', [{ kind: 'gvl', name: 'GVL_S', origin: 'sig', members: [row('cA', 'INT', { value: '1', constant: true })] }, { kind: 'enum', name: 'E_U', baseType: 'INT', values: [{ name: 'Busy', value: '1' }] }],
            '(* Global list: GVL_S *)\nVAR_GLOBAL\n    Busy : BOOL;\nEND_VAR\n(* Global list: GVL_S *)\nVAR_GLOBAL CONSTANT\n    cA : INT := 1;\nEND_VAR\n', 'u : E_U; n : INT;', 'u := Busy; n := cA;'],
        ['nor does a value only the pack has', [{ kind: 'enum', name: 'E_T', baseType: 'INT', values: [{ name: 'eA', value: '1' }] }, { kind: 'enum', name: 'E_U', library: 'SynB', namespace: 'SynB', baseType: 'INT', values: [{ name: 'eNew', value: '3' }] }],
            'TYPE E_T :\n(eA := 1, eNew := 2) INT;\nEND_TYPE\n', 't : E_T; u : E_U;', 't := eA; u := eNew;'],
        ['an input the dump does not call required is not', [{ kind: 'function', name: 'F_T', origin: 'sig', returnType: 'BOOL', io: [row('a', 'INT', { scope: 'VAR_INPUT' }), row('p', 'INT', { scope: 'VAR_INPUT' })] }],
            'FUNCTION F_T : BOOL\nVAR_INPUT\n    a : INT;\n    p : INT;\nEND_VAR\nEND_FUNCTION\n', 'b : BOOL;', 'b := F_T(a := 1);'],
        ['an in-out the .tmc writes as a reference keeps its array size', [{ kind: 'fb', name: 'FB_T', io: [row('a', 'REFERENCE TO ARRAY [1..200] OF INT', { scope: 'VAR_IN_OUT' })] }],
            'FUNCTION_BLOCK FB_T\nVAR_IN_OUT\n    a : ARRAY[1..100] OF INT;\nEND_VAR\nEND_FUNCTION_BLOCK\n', 'f : FB_T; b : ARRAY[1..200] OF INT;', 'f(a := b);'],
        ['so does an array of strings', [{ kind: 'struct', name: 'ST_T', members: [row('a', 'ARRAY[1..200] OF STRING')] }],
            'TYPE ST_T :\nSTRUCT\n    a : ARRAY[1..100] OF STRING(80);\nEND_STRUCT\nEND_TYPE\n', 's : ST_T;', "s.a[150] := 'x';"],
        ['a pack with a new parameter that left another out', [{ kind: 'function', name: 'F_T', origin: 'sig', returnType: 'BOOL', io: [row('a', 'INT', { scope: 'VAR_INPUT' }), row('h', 'STRING', { scope: 'VAR_INPUT' }), row('b', 'INT', { scope: 'VAR_INPUT' })] }],
            'FUNCTION F_T : BOOL\nVAR_INPUT\n    a : INT;\n    b : INT;\n    c : INT := 1;\nEND_VAR\nEND_FUNCTION\n', 'b : BOOL; s : STRING;', 'b := F_T(1, s, 3);'],
        ['a dump of an older build gives way to the pack\'s list and order', [{ kind: 'function', name: 'F_T', origin: 'sig', returnType: 'BOOL', io: [row('a', 'INT', { scope: 'VAR_INPUT' }), row('c', 'STRING', { scope: 'VAR_INPUT' })] }],
            'FUNCTION F_T : BOOL\nVAR_INPUT\n    a : INT;\n    b : INT;\n    c : STRING;\nEND_VAR\nEND_FUNCTION\n', 'b : BOOL;', "b := F_T(1, 2, 'x');"]
    ]);
    const got = await Promise.all(cases.map(([, known, pack, vars, body]) => check(known, pack, vars, body)));
    cases.forEach(([what], i) => assert(got[i].length === 0, `COMPILED: ${what} (${got[i].join(' | ')})`));
    const sub = await check([{ kind: 'function', name: 'F_T', origin: 'sig', returnType: 'BOOL', io: [row('a', 'INT (0..9)', { scope: 'VAR_INPUT' })] }], 'FUNCTION F_T : BOOL\nVAR_INPUT\n    a : INT;\nEND_VAR\nEND_FUNCTION\n', 'b : BOOL;', 'b := F_T(12);');
    assert(sub.some((m) => /outside the subrange/.test(m)), `COMPILED: a subrange the pack does not write is still checked (${sub.join(' | ')})`);
    const wrong = await check([{ kind: 'struct', name: 'ST_T', members: [row('a', 'INT')] }], 'TYPE ST_T :\nSTRUCT\n    a : INT;\n    s : STRING;\nEND_STRUCT\nEND_TYPE\n', 't : ST_T; n : INT;', 'n := t.s;');
    assert(wrong.length === 1 && /STRING/.test(wrong[0]), `COMPILED: a wrong use of a field only the pack has is reported (${wrong.join(' | ')})`);
}

(async () => {
    merge();
    versions();
    gathered();
    await compiled();
    if (errors > 0) {
        console.error(`\n${errors} failure(s)`);
        process.exit(1);
    }
    console.log('\nAll exact stub declaration checks passed.');
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
