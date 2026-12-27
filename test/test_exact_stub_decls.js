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
const { applyPackDeclarations, gatherLibraryKnowledge } = require('../src/libraryDecls');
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
    assert(shown(fb.io) === 'a:LREAL=2 old:INT q:BOOL c:INT', `a block's parameters take the pack's types; the ones it lacks stay, in their order (${shown(fb.io)})`);
    assert(fb.io[0].optional === true && fb.ioComplete === true && fb.origin === 'sig', 'what the dump knows of them stays: a complete list, an input that may be left out');
    assert(fb.extendsType === 'FB_Base' && fb.actions.join() === 'Go', `the base comes from the pack, the actions stay (${fb.extendsType}; ${fb.actions})`);
    const m = Object.fromEntries(fb.methods.map((x) => [x.name, x]));
    assert(m.M.returnType === 'LREAL' && shown(m.M.params) === 'x:INT' && m.Own.returnType === 'INT' && m.Hidden.visibility === 'PRIVATE', `so do methods, with their access (${JSON.stringify(fb.methods)})`);
    assert(m.M.fromPack === true, 'a method of the pack is marked: it may lack a parameter');
    assert(fb.callables.length === 1 && shown(fb.callables[0].io) === shown(fb.io), `the block a call means has the same parameters (${shown(fb.callables[0].io)})`);

    const loose = after(block, FB, { exact: false });
    assert(shown(loose.io) === 'a:INT old:INT q:BOOL' && loose.methods[0].returnType === 'BOOL' && loose.methods.length === 3, 'a pack of another version only adds the members that are missing');
    assert(shown(after(block, FB, { library: 'SynB' }).io) === shown(block.io), 'and a pack of another library changes nothing');
    assert(shown(after({ ...block, origin: 'archive' }, FB).io) === shown(block.io), 'an installed .library archive goes before the pack');

    const struct = after({ kind: 'struct', name: 'ST_T', members: [row('a', 'INT'), row('z', 'INT')] }, 'TYPE ST_T :\nSTRUCT\n    a : DINT;\n    b : REAL;\nEND_STRUCT\nEND_TYPE\n');
    assert(shown(struct.members) === 'a:DINT z:INT b:REAL', `a structure takes the pack's fields (${shown(struct.members)})`);
    const empty = after({ kind: 'struct', name: 'ST_T', members: [row('a', 'INT')] }, 'TYPE ST_T :\nSTRUCT\nEND_STRUCT\nEND_TYPE\n');
    assert(shown(empty.members) === 'a:INT', 'a pack that knows no fields says nothing');
    const enumeration = after({ kind: 'enum', name: 'E_T', origin: 'sig', baseType: '', values: [{ name: 'eA', value: '' }, { name: 'eZ', value: '' }] }, 'TYPE E_T :\n(eA := 4, eB := 5) UINT;\nEND_TYPE\n');
    assert(shown(enumeration.values) === 'eA:=4 eZ: eB:=5' && enumeration.baseType === 'UINT', `an enumeration takes the pack's values and base (${shown(enumeration.values)}; ${enumeration.baseType})`);
    assert(after({ kind: 'alias', name: 'T_T', baseType: 'STRING(10)' }, 'TYPE T_T : STRING(23);\nEND_TYPE\n').baseType === 'STRING(23)', 'an alias takes the pack\'s type');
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

merge();
versions();
gathered();
if (errors > 0) {
    console.error(`\n${errors} failure(s)`);
    process.exit(1);
}
console.log('\nAll exact stub declaration checks passed.');
