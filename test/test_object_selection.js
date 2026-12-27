/**
 * @file test_object_selection.js
 * @description Which of a project's objects a test run compiles (src/core/objectSelection.js): those the tests need, so
 * a broken object elsewhere does not stop them. First the choice, then through runProjectTests with a stand-in for the
 * compiler, then with the bundled one.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { neededObjects } = require('../src/core/objectSelection');
const { runProjectTests } = require('../src/core/testRunner');
const { checkCompileSetup } = require('../src/core/compile');

const ROOT = path.resolve(__dirname, '..');
let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

const fb = (name, vars = '', body = '', head = '') => ({ rootName: name, rootType: 'POU', stText: `FUNCTION_BLOCK ${name} ${head}\nVAR\n${vars}\nEND_VAR\n${body}\nEND_FUNCTION_BLOCK` });
const fc = (name, body = '') => ({ rootName: name, rootType: 'POU', stText: `FUNCTION ${name} : INT\n${body}\nEND_FUNCTION` });
const prg = (name, vars = '', body = '') => ({ rootName: name, rootType: 'POU', stText: `PROGRAM ${name}\nVAR\n${vars}\nEND_VAR\n${body}\nEND_PROGRAM` });
const gvl = (name, vars, pragma = '') => ({ rootName: name, rootType: 'GVL', stText: `${pragma}\nVAR_GLOBAL\n${vars}\nEND_VAR` });
const dut = (name, text) => ({ rootName: name, rootType: 'DUT', stText: `TYPE ${name} :\n${text}\nEND_TYPE` });

function selection() {
    const pick = (units, ...tests) => neededObjects(units, tests).map((i) => units[i].rootName).join(' ');
    const test = (vars, body = '') => `TEST 't'\nVAR ${vars} END_VAR\n${body}\nEND_TEST`;
    const chain = [fb('FB_A', 'b : FB_B;'), fb('FB_B', '', '', 'EXTENDS FB_Base IMPLEMENTS I_X'), fb('FB_Base', 's : ST_X;'), dut('ST_X', 'STRUCT\n n : INT;\nEND_STRUCT'),
        { rootName: 'I_X', rootType: 'Itf', stText: 'INTERFACE I_X\nEND_INTERFACE' }, fb('FB_Broken', 'x : NoSuchType;'), prg('MAIN', 'a : FB_A; z : FB_Broken;')];
    assert(pick(chain, test('a : fb_a;')) === 'FB_A FB_B FB_Base ST_X I_X', `what the tests name and what that needs, in any case of letters (${pick(chain, test('a : fb_a;'))})`);
    assert(pick(chain, test('n : INT;')) === '', 'a test of nothing of the project needs none');
    assert(pick(chain, test('n : INT;', "// FB_A\n(* FB_B *) ASSERT_TRUE(TRUE, 'FB_Broken');")) === '', 'not what a comment or a string names');
    const lists = [gvl('GVL_Io', 'bStart AT %I* : BOOL;\nnA, nB : INT;'), gvl('GVL_Q', 'nQ : INT;', "{attribute 'qualified_only'}"), dut('E_S', '(eIdle := 0, eRun)'), fb('FB_U', '', 'x := eRun;')];
    assert(pick(lists, test('', 'ASSERT_TRUE(bStart);')) === 'GVL_Io' && pick(lists, test('', 'nB := 1;')) === 'GVL_Io', 'a list by the plain name of its variable');
    assert(pick(lists, test('', 'GVL_Q.nQ := 1;')) === 'GVL_Q' && pick(lists, test('', 'nQ := 1;')) === '', 'one that needs its name in front only by that name');
    assert(pick(lists, test('u : FB_U;')) === 'E_S FB_U', 'an enumeration by the plain name of a value');
    assert(pick(lists, test('u : FB_Z;', 'u.nA := 1;')) === '', 'the member of something else is not a list\'s variable');
    assert(pick([fb('FB_P', '', '{IF defined (pou: FB_Opt)}\nx := 1;\n{END_IF}'), fb('FB_Opt')], test('p : FB_P;')) === 'FB_P FB_Opt', 'what a pragma asks about is there');
    // Left out, these would change a result without a word: their start-up code writes to what the tests read
    const init = 'METHOD FB_init : BOOL\nGVL_Count.n := GVL_Count.n + 1;\nEND_METHOD';
    const starts = [gvl('GVL_Count', 'n : INT;'), fb('FB_Reg', '', init), gvl('GVL_Inst', 'r : FB_Reg;'), prg('P_Inst', 'r : FB_Reg;'), gvl('GVL_Else', 'o : FB_Other;'), fb('FB_Other', '', 'METHOD FB_init : BOOL\nEND_METHOD')];
    assert(pick(starts, test('', 'ASSERT_EQ(GVL_Count.n, 2);')) === 'GVL_Count FB_Reg GVL_Inst P_Inst', `a global instance whose FB_init writes to a list the tests read (${pick(starts, test('', 'ASSERT_EQ(GVL_Count.n, 2);'))})`);
    assert(pick(starts, test('x : INT;')) === '', 'and only then');
    assert(pick([gvl('GVL_Count', 'n : INT;'), fc('F_Next', 'GVL_Count.n := 5;'), gvl('GVL_Ids', 'id : INT := F_Next();')], test('', 'x := GVL_Count.n;')) === 'GVL_Count F_Next GVL_Ids', 'a function that gives a global its first value');
    // Only what runs at the start counts, with what it calls
    const later = (start, rest = '', vars = '', head = '') => [gvl('GVL_Count', 'n : INT;'), { rootName: 'GVL_Const', rootType: 'GVL', stText: 'VAR_GLOBAL CONSTANT\nnMax : INT := 3;\nEND_VAR' },
        fb('FB_Tool', '', 'METHOD Up : BOOL\nGVL_Count.n := 1;\nEND_METHOD'), fb('FB_Root', '', 'METHOD Join : BOOL\nGVL_Count.n := 7;\nEND_METHOD'),
        fb('FB_L', vars, `x := GVL_Count.n;\nMETHOD FB_init : BOOL\n${start}\nEND_METHOD\n${rest}`, head), gvl('GVL_L', 'l : FB_L;')];
    const count = test('', 'ASSERT_EQ(GVL_Count.n + GVL_Const.nMax, 2);');
    const holds = (units) => / GVL_L$/.test(pick(units, count));
    assert(!holds(later('a := 1;')) && !holds(later('a := GVL_Const.nMax;')), 'not a block whose FB_init touches none of it, or a constant only');
    assert(holds(later('Join();', 'METHOD PRIVATE Join : BOOL\nGVL_Count.n := 2;\nEND_METHOD')) && holds(later('Join();', '', '', 'EXTENDS FB_Root')), 'its own method that FB_init calls, a base block\'s too');
    assert(holds(later('tool.Up();', '', 'k : INT;\ntool : FB_Tool;')), 'the block of a member it calls');
    assert(!holds(later('_tool := tool;', '', '_tool : REFERENCE TO FB_Tool;\ntool : FB_Tool;')), 'not that of one it only stores');
    assert(holds([...later('ipT.Up();', '', 'ipT : I_T;'), { rootName: 'I_T', rootType: 'Itf', stText: 'INTERFACE I_T\nEND_INTERFACE' }, fb('FB_T', '', 'METHOD Up : BOOL\nGVL_Count.n := 1;\nEND_METHOD', 'IMPLEMENTS I_T')].sort((a, b) => Number(a.rootName === 'GVL_L') - Number(b.rootName === 'GVL_L'))), 'a block behind an interface it calls');
    assert(holds([...later('a := 1;').slice(0, -2), fc('F_Next', 'GVL_Count.n := 5;'), fb('FB_L', 'id : INT := F_Next();'), gvl('GVL_L', 'l : FB_L;')]), 'a function that gives a member its first value');
    assert(holds(later('a := 1;', "{attribute 'call_after_init'}\nMETHOD Late : BOOL\nGVL_Count.n := 2;\nEND_METHOD")), 'a method that is called after the start');
    const stat = { rootName: 'FB_Stat', rootType: 'POU', stText: 'FUNCTION_BLOCK FB_Stat\nVAR_STAT\n n : INT;\nEND_VAR\nMETHOD FB_init : BOOL\nn := n + 1;\nEND_METHOD\nEND_FUNCTION_BLOCK' };
    assert(pick([stat, gvl('GVL_S', 'a : FB_Stat;')], test('s : FB_Stat;')) === 'FB_Stat GVL_S', 'another instance of a block that counts its instances');
}

const xml = (unit) => {
    const at = unit.stText.indexOf('END_VAR') + 7;
    const pou = unit.rootType === 'POU';
    return `<?xml version="1.0" encoding="utf-8"?>\n<TcPlcObject Version="1.1.0.1">\n  <${unit.rootType} Name="${unit.rootName}" Id="{00000000-0000-0000-0000-000000000001}"${pou ? ' SpecialFunc="None"' : ''}>\n    <Declaration><![CDATA[${pou ? unit.stText.slice(0, at) : unit.stText}]]></Declaration>\n`
        + `${pou ? `    <Implementation>\n      <ST><![CDATA[${unit.stText.slice(at).replace(/\nEND_\w+$/, '')}]]></ST>\n    </Implementation>\n` : ''}  </${unit.rootType}>\n</TcPlcObject>`;
};

async function runs() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-objects-'));
    try {
        const units = [fb('FB_Good', 'n : INT;', 'n := n + 1;'), fb('FB_Broken', 'x : NoSuchType;'), prg('MAIN', 'b : FB_Broken;')];
        const files = units.map((u) => { const f = path.join(temp, `${u.rootName}.TcPOU`); fs.writeFileSync(f, xml(u)); return f; });
        const plcproj = path.join(temp, 'Demo.plcproj');
        fs.writeFileSync(plcproj, `<Project><ItemGroup>${units.map((u) => `<Compile Include="${u.rootName}.TcPOU"><SubType>Code</SubType>${u.rootName === 'MAIN' ? '<CompilerDefines>X</CompilerDefines>' : ''}</Compile>`).join('')}</ItemGroup></Project>`);
        const project = { dir: temp, plcprojPath: plcproj, objectFiles: new Map(files.map((f) => [f, f])) };
        const testFile = (name, text) => { const f = path.join(temp, name); fs.writeFileSync(f, text); return f; };
        const good = testFile('Good.test.st', "TEST 'good'\n    VAR g : FB_Good; END_VAR\n    g();\n    ASSERT_EQ(g.n, 1);\nEND_TEST\n");
        const log = path.join(temp, 'runs.json');
        const standIn = async (answers, test = good) => {
            fs.writeFileSync(log, '[]');
            const compiler = path.join(temp, 'compiler.js');
            fs.writeFileSync(compiler, `const fs = require('fs'); const a = process.argv.slice(2); const runs = JSON.parse(fs.readFileSync(${JSON.stringify(log)}));
const own = a.filter((x, i) => /^\\d+\\.st$/.test(x) && !/^--/.test(a[i - 1])); runs.push({ own, defines: a.filter((x, i) => a[i - 1] === '--file-define') }); fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(runs));
const x = ${JSON.stringify(answers)}[runs.length - 1]; console.log(JSON.stringify({ version: 2, files: x ? [] : [{ path: 't1.st', tests: [{ name: 'good', status: 'passed' }] }], diagnostics: (x || []).map(([file, message]) => ({ file, line: 1, severity: 'error', message })) })); process.exitCode = x ? 2 : 0;`);
            const got = await runProjectTests(project, [test], { extensionRoot: ROOT, compilerPath: compiler, timeoutMs: 30000 });
            return { ...got, runs: JSON.parse(fs.readFileSync(log, 'utf8')) };
        };
        const first = await standIn([]);
        assert(first.runs.length === 1 && first.runs[0].own.join() === '1.st' && first.runs[0].defines.length === 0, `only the object the test needs is compiled, without the others' defines (${JSON.stringify(first.runs)})`);
        assert(first.notes.some((n) => /1 of the project's 3 objects/.test(n)) && !first.notes.some((n) => /not passed/.test(n)), `and the run says so (${first.notes})`);
        const again = await standIn([[['1.st', 'first']]]);
        assert(again.runs.length === 2 && again.runs[1].own.length === 3 && again.runs[1].defines.length === 1 && again.result.exitCode === 0, 'one that does not compile is repeated with every object');
        assert(again.notes.some((n) => /ran again with every object/.test(n)), `and the notes say that it was (${again.notes})`);
        const both = await standIn([[['1.st', 'first']], [['2.st', 'elsewhere'], ['1.st', 'here'], ['t1.st', 'in the test']]]);
        assert(both.result.report.diagnostics.map((d) => d.message).join() === 'here,in the test', `when both stop, the errors of what the tests need are shown (${JSON.stringify(both.result.report.diagnostics)})`);
        assert(both.notes.some((n) => /1 more error/.test(n)), `and the notes count the others (${both.notes})`);
        const other = await standIn([[['1.st', 'first']], [['2.st', 'elsewhere']]]);
        assert(other.result.report.diagnostics[0].message === 'elsewhere', 'all errors, when none is in what the tests need');

        const setup = await checkCompileSetup({ compilerPath: '', nodePath: '' }, { extensionRoot: ROOT });
        if (!setup.ok) return console.log('[SKIP] with the bundled compiler: no Node.js for it');
        const real = (test) => runProjectTests(project, [test], { extensionRoot: ROOT, compilerPath: setup.compilerPath, nodePath: setup.nodeCommand, nodeEnv: setup.nodeEnv, mode: ['--list-tests'], timeoutMs: 60000 });
        const listed = await real(good);
        assert(listed.result.exitCode === 0 && listed.result.report.files.length === 1, `BUNDLED: a test runs beside an object that does not compile (${JSON.stringify(listed.result.report?.diagnostics)})`);
        const none = await real(testFile('None.test.st', "TEST 'none'\n    ASSERT_TRUE(TRUE);\nEND_TEST\n"));
        assert(none.result.exitCode === 0 && none.result.report.files.length === 1, `BUNDLED: so does one that needs no object (${none.result.stderr}; ${JSON.stringify(none.result.report?.diagnostics)})`);
        const needs = await real(testFile('Needs.test.st', "TEST 'needs'\n    VAR b : FB_Broken; END_VAR\n    b();\nEND_TEST\n"));
        assert(needs.result.exitCode !== 0 && /NoSuchType/.test(JSON.stringify(needs.result.report.diagnostics)), 'BUNDLED: a test of the broken object says what is wrong with it');
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

(async () => {
    selection();
    await runs();
    if (errors > 0) {
        console.error(`\n${errors} failure(s)`);
        process.exit(1);
    }
    console.log('\nAll object selection checks passed.');
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
