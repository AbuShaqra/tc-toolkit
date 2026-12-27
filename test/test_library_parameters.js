/**
 * @file test_library_parameters.js
 * @description The library parameters a project sets in its `.plcproj` (src/core/libraryParameters.js): reading them,
 * writing them into a pack's text, and a whole test run with the bundled compiler and g++ on packs compiled with them.
 * Every library is SYNTHETIC. The Build Project side is in test_library_false_errors_real.js.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseLibraryReferences } = require('../src/lsp/plcprojRefs');
const { libraryParameters, withParameters } = require('../src/core/libraryParameters');
const { compileStub } = require('../src/core/localStubs');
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
    assert(read(`<!-- ${reference('Syn')} -->` + reference('Syn').replace('</Pl', '<!-- <Parameters><Parameter ListName="P"><Key>C</Key><Value>1</Value></Parameter></Parameters> --></Pl')).length === 0, 'READ: nothing from a comment');

    const source = ['(* Global list: Param *)', 'VAR_GLOBAL CONSTANT', '    cMax : INT := 3;', '    sPath : STRING(80);', '    bOn : BOOL := FALSE;', 'END_VAR', '(* Global list: Other *)', 'VAR_GLOBAL CONSTANT', '    cMax : INT := 4;', 'END_VAR',
        '(* Global list: Param *)', 'VAR_GLOBAL', '    nVar : INT := 5;', 'END_VAR', 'FUNCTION_BLOCK FB', 'VAR_INPUT', '    cMax : INT := 3;', 'END_VAR', 'END_FUNCTION_BLOCK'].join('\n');
    const set = (/** @type {Array<[string, string]>} */ ...rows) => withParameters(source, rows.map(([key, value]) => ({ names: new Set(['syn']), list: 'param', key, value })));
    assert(set(['cmax', '10']) === source.replace('cMax : INT := 3', 'cMax : INT := 10'), 'WRITE: the constant of that list, and nothing else of its name');
    assert(set(['spath', "'C:\\x := 1;'"]).includes("sPath : STRING(80) := 'C:\\x := 1;';") && set(['bon', 'true']).includes('bOn : BOOL := TRUE;'), 'WRITE: a text and a BOOL');
    assert(set(['cmax', '2 * 5']) === source && set(['cmax', "'x'"]) === source && set(['nvar', '6']) === source && set(['nope', '6']) === source, 'WRITE: no expression, no value of another type, no variable, no unknown name');
}

async function running() {
    const gpp = resolveGpp({ configured: '', ...thisMachine() });
    if (gpp.ok !== true) { console.log('[SKIP] no usable g++ on this machine'); return; }
    const compilerPath = path.join(ROOT, 'resources', 'compiler', 'compiler.cjs');
    const dialectFile = path.join(ROOT, 'resources', 'dialects', 'twincat3.json');
    const built = path.join(temp, 'built');
    fs.mkdirSync(built);
    const pack = async (/** @type {string} */ name, /** @type {string} */ st) => {
        const stSource = path.join(temp, `${name}.st`);
        fs.writeFileSync(stSource, st);
        const r = await compileStub({ compilerPath, compilerLibs: path.join(path.dirname(compilerPath), 'libs'), dialectFile, nodeCommand: process.execPath, stSource, outDir: built, name, dependencyDirs: [built] });
        if (!r.ok) throw new Error(`${name}: ${r.message}`);
        return fs.readFileSync(path.join(built, `${name}.stlib`));
    };
    const base = await pack('Syn', '(* Global list: Param *)\nVAR_GLOBAL CONSTANT\n    cMax : INT := 3;\nEND_VAR\n\nTYPE ST_Syn :\nSTRUCT\n    a : ARRAY[1..Param.cMax] OF INT;\nEND_STRUCT\nEND_TYPE\n');
    const user = await pack('SynUser', 'FUNCTION_BLOCK FB_SynUser\nVAR_IN_OUT\n    st : ST_Syn;\nEND_VAR\nEND_FUNCTION_BLOCK\n');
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
    const [first] = fs.readdirSync(path.join(cacheDir, 'parameters', 'Syn'));
    const at = fs.statSync(path.join(cacheDir, 'parameters', 'Syn', first, 'Syn.stlib')).mtimeMs;
    const again = await run([['PARAM', 'CMAX', '10']]);
    assert(again.passed && made() === 2 && fs.statSync(path.join(cacheDir, 'parameters', 'Syn', first, 'Syn.stlib')).mtimeMs === at, 'RUN: they are compiled once');
    const wrong = await run([['PARAM', 'CMAX', '-10']], false);
    assert(/not the project's|bounds/i.test(wrong.said) || !wrong.passed, `RUN: a value the library cannot have is said (${wrong.said})`);
}

(async () => {
    try {
        reading();
        await running();
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
    if (errors > 0) { console.error(`\n${errors} failure(s)`); process.exitCode = 1; return; }
    console.log('\nAll library parameter checks passed.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
