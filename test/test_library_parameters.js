/**
 * @file test_library_parameters.js
 * @description The library parameters a project sets in its `.plcproj` (src/core/libraryParameters.js): reading them,
 * writing them into a pack's text, and a whole test run with the bundled compiler and g++ on packs compiled with them.
 * Every library is SYNTHETIC. The Build Project side is in test_library_false_errors_real.js.
 */

'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseLibraryReferences } = require('../src/lsp/plcprojRefs');
const { libraryParameters, withParameters, packsWithParameters } = require('../src/core/libraryParameters');
const { runProjectTests } = require('../src/core/testRunner');
const { resolveGpp, thisMachine } = require('../src/gpp');

const ROOT = path.join(__dirname, '..');
const INDEX_URL = 'https://example.invalid/stubs/index.json';
let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-library-parameters-'));
const reference = (/** @type {string} */ name, /** @type {Array<[string, string, string]>} */ rows = []) => `<PlaceholderReference Include="${name}"><DefaultResolution>${name}, * (Synthetic)</DefaultResolution><Namespace>${name}</Namespace>${
    rows.length ? `<Parameters>${rows.map(([list, key, value]) => `<Parameter ListName="${list}"><Key>${key}</Key><Value>${value}</Value></Parameter>`).join('')}</Parameters>` : ''}</PlaceholderReference>`;

function reading() {
    const read = (/** @type {string} */ xml) => libraryParameters(parseLibraryReferences(xml));
    const [p, text] = read(reference('Syn', [['PARAM', 'CMAX', '10'], ['PARAM', 'SPATH', '\'a&amp;b &lt;c&gt;\'']]));
    assert(p.list === 'param' && p.key === 'cmax' && p.value === '10' && p.names.has('syn'), 'READ: the list, the constant and the value');
    assert(text.value === "'a&b <c>'", `READ: a text without its XML escapes (${text.value})`);
    assert(read(reference('Syn', [['P', 'C', '1']]) + reference('Syn', [['P', 'C', '2']])).length === 0, 'READ: one that is set twice, differently, is not known');
    assert(read(reference('Syn', [['P', 'C', ' (2 + 3) * 4 - 7 / 2 '], ['P', 'D', '16#10 MOD 5'], ['P', 'E', '1 / 0'], ['P', 'F', 'cX + 1']])).map((x) => x.value).join('|') === '17|1|1 / 0|cX + 1', 'READ: an expression of whole numbers is worked out');
    assert(read(`<!-- ${reference('Syn')} -->` + reference('Syn').replace('</Pl', '<!-- <Parameters><Parameter ListName="P"><Key>C</Key><Value>1</Value></Parameter></Parameters> --></Pl')).length === 0, 'READ: nothing from a comment');

    const source = ['(* Global list: Param *)', 'VAR_GLOBAL CONSTANT', '    cMax : INT := 3;', '    sPath : STRING(80);', '    bOn : BOOL := FALSE;', 'END_VAR', '(* Global list: Other *)', 'VAR_GLOBAL CONSTANT', '    cMax : INT := 4;', 'END_VAR',
        '(* Global list: Param *)', 'VAR_GLOBAL', '    nVar : INT := 5;', 'END_VAR', 'FUNCTION_BLOCK FB', 'VAR_INPUT', '    cMax : INT := 3;', 'END_VAR', 'END_FUNCTION_BLOCK'].join('\n');
    const set = (/** @type {Array<[string, string]>} */ ...rows) => withParameters(source, rows.map(([key, value]) => ({ names: new Set(['syn']), list: 'param', key, value })));
    assert(set(['cmax', '10']) === source.replace('cMax : INT := 3', 'cMax : INT := 10'), 'WRITE: the constant of that list, and nothing else of its name');
    assert(set(['spath', "'C:\\x := 1;'"]).includes("sPath : STRING(80) := 'C:\\x := 1;';") && set(['bon', 'true']).includes('bOn : BOOL := TRUE;'), 'WRITE: a text and a BOOL');
    assert(set(['cmax', '2 * 5']) === source && set(['cmax', "'x'"]) === source && set(['nvar', '6']) === source && set(['nope', '6']) === source, 'WRITE: no expression, no value of another type, no variable, no unknown name');
}

/** Packs that need each other, a virtual one with a namespace of its own, and one the new value does not suit. */
async function groups() {
    const compilerPath = path.join(ROOT, 'resources', 'compiler', 'compiler.cjs');
    const dialectFile = path.join(ROOT, 'resources', 'dialects', 'twincat3.json');
    const libs = path.join(path.dirname(compilerPath), 'libs');
    const compiler = (/** @type {string[]} */ ...args) => childProcess.spawnSync(process.execPath, [compilerPath, ...args, '--dialect-file', dialectFile, '-L', libs], { encoding: 'utf8' });
    const home = path.join(temp, 'groups');
    fs.mkdirSync(home);
    const build = (/** @type {Record<string, string>} */ sources, /** @type {string[]} */ ...dirs) => {
        const manifest = path.join(home, 'group.json');
        fs.writeFileSync(manifest, JSON.stringify({ libraries: Object.entries(sources).map(([name, st]) => { const file = path.join(home, `${name}.st`); fs.writeFileSync(file, st); return { name, version: '0.1.0', files: [file], ...(name === 'Syn_Virtual' ? { stNamespace: 'GLOBAL' } : {}) }; }) }));
        const r = compiler('--compile-libs', manifest, '-o', home, ...dirs.flatMap((d) => ['-L', d]));
        if (r.status !== 0) throw new Error(r.stdout + r.stderr);
        for (const name of Object.keys(sources)) { fs.mkdirSync(path.join(home, name)); fs.renameSync(path.join(home, `${name}.stlib`), path.join(home, name, `${name}.stlib`)); }
    };
    const dirOf = (/** @type {string} */ n) => path.join(home, n);
    const at = (/** @type {string} */ n) => { const s = fs.statSync(path.join(n)); return s.mtimeMs; };
    build({
        SynA: '(* Global list: Param *)\nVAR_GLOBAL CONSTANT\n    cMax : INT := 3;\nEND_VAR\nTYPE ST_A :\nSTRUCT\n    a : ARRAY[1..Param.cMax] OF INT;\n    p : POINTER TO ST_C;\nEND_STRUCT\nEND_TYPE\n',
        SynC: 'TYPE ST_C :\nSTRUCT\n    p : POINTER TO ST_A;\nEND_STRUCT\nEND_TYPE\n',
        SynD: 'TYPE ST_D :\nSTRUCT\n    c : ST_C;\nEND_STRUCT\nEND_TYPE\n',
        SynE: 'TYPE ST_E :\nSTRUCT\n    n : INT;\nEND_STRUCT\nEND_TYPE\n'
    });
    build({ Syn_Virtual: 'TYPE ST_V :\nSTRUCT\n    d : ST_D;\n    a : ST_A;\nEND_STRUCT\nEND_TYPE\n' }, ...['SynA', 'SynC', 'SynD'].map(dirOf));
    build({ SynB: 'TYPE ST_B :\nSTRUCT\n    b : ARRAY[cMax..5] OF INT;\nEND_STRUCT\nEND_TYPE\n' }, dirOf('SynA'), dirOf('SynC'));
    const cacheDir = path.join(temp, 'made');
    const o = { cacheDir, compilerPath, dialectFile, nodeCommand: process.execPath };
    const set = [{ names: new Set(['syna']), list: 'param', key: 'cmax', value: '10' }];
    const packs = (/** @type {string[]} */ ...names) => ({ dirs: names.map(dirOf), used: names });
    const check = (/** @type {string[]} */ dirs, /** @type {string} */ st) => { const file = path.join(home, 'p.st'); fs.writeFileSync(file, st); const r = compiler('--check', file, ...dirs.flatMap((d) => ['-L', d])); return r.status === 0 ? '' : (r.stdout + r.stderr).slice(0, 400); };
    const good = await packsWithParameters(packs('Syn_Virtual', 'SynD', 'SynA', 'SynC', 'SynE'), set, o);
    const said = check(good.dirs, 'PROGRAM Main\nVAR\n    v : GLOBAL.ST_V;\n    c : ST_C;\n    n : INT;\nEND_VAR\nn := v.a.a[8];\nEND_PROGRAM\n');
    assert(good.notes.length === 0 && good.dirs.filter((d) => !d.startsWith(home)).length === 4 && good.dirs[4] === dirOf('SynE'), `GROUP: packs that need each other, directly or not, are compiled together, and the others stay (${good.notes}; ${good.dirs})`);
    assert(said === '', `GROUP: a virtual library keeps its namespace, and the set fits together (${said})`);
    const bad = await packsWithParameters(packs('SynA', 'SynC', 'SynB'), set, o);
    assert(bad.dirs.every((d) => d.startsWith(home)) && /\(\[SynB\] The upper bound 5 /.test(bad.notes.join()), `GROUP: where one does not compile with the value, all stay as they were (${bad.notes})`);
    assert(check(bad.dirs, 'PROGRAM Main\nVAR\n    b : ST_B;\nEND_VAR\nEND_PROGRAM\n') === '', `GROUP: and still fit together (${bad.dirs})`);
    const failed = await packsWithParameters(packs('SynA', 'SynC', 'SynB'), set, { ...o, nodeCommand: path.join(temp, 'no-node') });
    assert(failed.notes.join() === bad.notes.join(), `GROUP: a failure is remembered (${failed.notes})`);
    const abort = new AbortController();
    abort.abort();
    const other = [{ ...set[0], value: '11' }];
    const stopped = await packsWithParameters(packs('SynA', 'SynC'), other, { ...o, signal: abort.signal });
    assert(stopped.dirs.every((d) => d.startsWith(home)), 'GROUP: a cancelled run compiles none');
    const two = await Promise.all([packsWithParameters(packs('SynA', 'SynC'), other, o), packsWithParameters(packs('SynA', 'SynC'), other, o)]);
    assert(two.every((r) => r.notes.length === 0 && r.dirs.every((d) => !d.startsWith(home) && at(d) > 0)), `GROUP: two runs at once, and no failure kept from a cancelled one (${two.map((r) => r.notes)})`);
    fs.writeFileSync(path.join(temp, 'no-folder'), '');
    const blocked = await packsWithParameters(packs('SynA', 'SynC'), other, { ...o, cacheDir: path.join(temp, 'no-folder') });
    assert(blocked.dirs.every((d) => d.startsWith(home)) && blocked.notes.length === 1, 'GROUP: a cache that cannot be written is a note, not a failed run');
}

async function running() {
    const gpp = resolveGpp({ configured: '', ...thisMachine() });
    if (gpp.ok !== true) { console.log('[SKIP] no usable g++ on this machine'); return; }
    const compilerPath = path.join(ROOT, 'resources', 'compiler', 'compiler.cjs');
    const dialectFile = path.join(ROOT, 'resources', 'dialects', 'twincat3.json');
    const built = path.join(temp, 'built');
    fs.mkdirSync(built);
    const pack = (/** @type {string} */ name, /** @type {string} */ st) => {
        const stSource = path.join(temp, `${name}.st`);
        fs.writeFileSync(stSource, st);
        const r = childProcess.spawnSync(process.execPath, [compilerPath, '--compile-lib', stSource, '-o', built, '--lib-name', name, '--lib-version', '0.1.0', '--dialect-file', dialectFile, '-L', path.join(path.dirname(compilerPath), 'libs'), '-L', built], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`${name}: ${r.stdout}${r.stderr}`);
        return fs.readFileSync(path.join(built, `${name}.stlib`));
    };
    const base = pack('Syn', '(* Global list: Param *)\nVAR_GLOBAL CONSTANT\n    cMax : INT := 3;\nEND_VAR\n\nTYPE ST_Syn :\nSTRUCT\n    a : ARRAY[1..Param.cMax] OF INT;\nEND_STRUCT\nEND_TYPE\n');
    const user = pack('SynUser', 'FUNCTION_BLOCK FB_SynUser\nVAR_IN_OUT\n    st : ST_Syn;\nEND_VAR\nEND_FUNCTION_BLOCK\n');
    const files = /** @type {Array<[string, Buffer, string[]]>} */ ([['Syn', base, []], ['SynUser', user, ['Syn']]]);
    const index = { formatVersion: 1, packVersion: '1', libraries: Object.fromEntries(files.map(([n, b, dependencies]) => [n, { file: `${n}.stlib`, sha256: crypto.createHash('sha256').update(b).digest('hex'), dependencies, stlibFormatVersion: JSON.parse(String(b)).formatVersion }])) };
    const served = new Map(/** @type {Array<[string, Buffer]>} */ ([[INDEX_URL, Buffer.from(JSON.stringify(index))], ...files.map(([n, b]) => [INDEX_URL.replace('index.json', `${n}.stlib`), b])]));
    const fetchImpl = /** @type {any} */ (async (/** @type {string} */ url) => ({ ok: served.has(String(url)), status: 200, arrayBuffer: async () => new Uint8Array(served.get(String(url)) || Buffer.alloc(0)).buffer }));
    const cacheDir = path.join(temp, 'cache');
    const run = async (/** @type {Array<[string, string, string]>} */ rows, index8 = true) => {
        const dir = fs.mkdtempSync(path.join(temp, 'run-'));
        const plcprojPath = path.join(dir, 'Demo.plcproj');
        fs.writeFileSync(plcprojPath, `<Project><ItemGroup>${reference('Syn', rows)}${reference('SynUser')}</ItemGroup></Project>`);
        const pou = path.join(dir, 'FB_Mine.TcPOU');
        fs.writeFileSync(pou, `<?xml version="1.0" encoding="utf-8"?>\n<TcPlcObject Version="1.1.0.1"><POU Name="FB_Mine" Id="{00000000-0000-0000-0000-000000000001}" SpecialFunc="None"><Declaration><![CDATA[FUNCTION_BLOCK FB_Mine
VAR_OUTPUT
	fb : FB_SynUser;
	st : ST_Syn;
	own : ARRAY[1..cMax] OF INT;
	n : INT;
END_VAR
]]></Declaration><Implementation><ST><![CDATA[${index8 ? 'st.a[8] := 7;\nfb(st := st);\nown[10] := 1;\nn := st.a[8] + own[10];' : 'n := cMax;'}
]]></ST></Implementation></POU></TcPlcObject>\n`);
        const test = path.join(dir, 'FB_Mine.test.st');
        fs.writeFileSync(test, `TEST 't'\n    VAR fb : FB_Mine; END_VAR\n    fb();\n    ASSERT_EQ(fb.n, ${index8 ? 8 : 3});\nEND_TEST\n`);
        const got = await runProjectTests({ dir, plcprojPath, objectFiles: new Map([[pou, pou]]) }, [test], { extensionRoot: ROOT, compilerPath, gppPath: gpp.path, timeoutMs: 120000, libraryStubs: { cacheDir, indexUrl: INDEX_URL, fetchImpl } });
        const report = got.result.report || {};
        return { passed: got.result.exitCode === 0 && (report.files || []).flatMap((/** @type {any} */ f) => f.tests).every((/** @type {any} */ t) => t.status === 'passed'), said: `${(report.diagnostics || []).map((/** @type {any} */ d) => d.message).join(' | ')} ${got.result.stderr.slice(0, 300)} ${got.notes.join(' ')}`, notes: got.notes.join(' ') };
    };
    const made = () => { const at = path.join(cacheDir, 'parameters'); return fs.existsSync(at) ? fs.readdirSync(at, { recursive: true }).filter((f) => /\.stlib$/.test(String(f))).length : 0; };
    const plain = await run([], false);
    assert(plain.passed && made() === 0, `RUN: without a parameter the packs are as they were (${plain.said})`);
    const raised = await run([['PARAM', 'CMAX', '10']]);
    assert(raised.passed && made() === 2, `RUN: the size the project sets, in the library, in a library that needs it and in the project (${made()} made; ${raised.said})`);
    const [first] = fs.readdirSync(path.join(cacheDir, 'parameters'));
    const at = fs.statSync(path.join(cacheDir, 'parameters', first, 'Syn', 'Syn.stlib')).mtimeMs;
    const again = await run([['PARAM', 'CMAX', '10']]);
    assert(again.passed && made() === 2 && fs.statSync(path.join(cacheDir, 'parameters', first, 'Syn', 'Syn.stlib')).mtimeMs === at, 'RUN: they are compiled once');
    const wrong = await run([['PARAM', 'CMAX', '-10']], false);
    assert(/not the project's|bounds/i.test(wrong.said) || !wrong.passed, `RUN: a value the library cannot have is said (${wrong.said})`);
}

(async () => {
    try {
        reading();
        if (Number(process.versions.node.split('.')[0]) < 22) console.log(`[SKIP] the compiler needs Node 22, this is ${process.versions.node}`);
        else {
            await groups();
            await running();
        }
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
    if (errors > 0) { console.error(`\n${errors} failure(s)`); process.exitCode = 1; return; }
    console.log('\nAll library parameter checks passed.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
