/**
 * @file test_mcp_compile_cpp.js
 * @description The `generateCpp` option of the MCP tool `compile` (src/mcp/buildTools.js, src/core/compile.js): after a
 * check with no errors the C++ generation runs too, and the result says that it works or each place it stops at, on the
 * file, component and pane line. In process, with the bundled compiler, on a temp copy of sample/ with a SYNTHETIC library
 * (test/_synthLibProject.js). Skips where the compiler cannot run (Node < 22).
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBuildTools } = require('../src/mcp/buildTools');
const { createProjectCache } = require('../src/mcp/scope');
const { checkSetup } = require('../src/compileCheck');
const { placeGenerateErrors } = require('../src/core/compile');
const { SIGNATURES, TMC, pouXml } = require('./_synthLibProject');

const SAMPLE = path.join(__dirname, '..', 'sample');
let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

/** Placing what the compiler prints, without running it. */
function placing() {
    const input = { name: '1.st', filePath: 'C:\\p\\FB.TcPOU', unit: { lines: ['FUNCTION_BLOCK FB', 'x : T_No;'], origins: [
        { componentId: 'root', pane: 'decl', line: 1 }, { componentId: 'root', pane: 'decl', line: 2 }] } };
    const run = { inputs: [input], extraFiles: [{ name: 'lib-1.st', text: 'TYPE ST_Lib :\nSTRUCT\nEND_STRUCT\nEND_TYPE', globalListName: null }, { name: 'lib-2.st', text: 'VAR_GLOBAL\nEND_VAR', globalListName: 'GVL_Lib' }] };
    const got = placeGenerateErrors(['Compilation failed:', "./1.st:2:5: error: Undefined type 'T_No' in FUNCTION_BLOCK 'FB'", '    2 | x : T_No;', '1.st:1:1: warning: w', "1.st:2:5: error: Undefined type 'T_No' in FUNCTION_BLOCK 'FB'",
        'lib-1.st:2:1: error: first', 'lib-2.st:1:1: error: second', 'error: nowhere', '2 error(s), 1 warning(s)'].join('\n'), /** @type {any} */ (run));
    assert(got.problems.length === 1 && got.problems[0].filePath === input.filePath && got.problems[0].line === 2 && got.problems[0].column === 5 && got.problems[0].pane === 'decl',
        `PLACE: an error on its file, component and line, once (${JSON.stringify(got.problems)})`);
    assert(got.other.join('|') === 'in the declaration of the library symbol ST_Lib: first|in the declaration of the library symbol GVL_Lib: second|nowhere', `PLACE: one in a library declaration names the symbol, one without a place stays (${got.other.join('|')})`);
    const rest = placeGenerateErrors(['1.st: error: no line', '[iec-std] error: of a library', '    7 | s := \'x: error: y\';', 'lib-3.st:6:3: error: in the second', 'Error: Cannot write C:\\T\\twincat-compile-Ab1\\project.cpp'].join('\n'),
        /** @type {any} */ ({ inputs: [input], extraFiles: [{ name: 'lib-3.st', text: 'TYPE ST_A :\nSTRUCT\nEND_STRUCT\nEND_TYPE\nFUNCTION_BLOCK FB_B\nVAR\nEND_VAR\nEND_FUNCTION_BLOCK\nTYPE ST_C :\nSTRUCT\nEND_STRUCT\nEND_TYPE', globalListName: null }] }));
    assert(rest.problems.length === 1 && rest.problems[0].filePath === input.filePath && rest.problems[0].line === 1 && rest.problems[0].message === 'no line', `PLACE: an error with a file and no line is on that object (${JSON.stringify(rest.problems)})`);
    assert(rest.other.join('|') === '[iec-std] of a library|in the declaration of the library symbol FB_B: in the second|Cannot write project.cpp', `PLACE: the library named, the nearest declaration of a shared file, no temp folder, no source line (${rest.other.join('|')})`);
    const odd = placeGenerateErrors(["1.st:2:5: warning: text 'a: error: b' is odd", 'lib-4.st: error: no line', "error: Cannot copy a/b to '/tmp/twincat-compile-x/1.st'", `error: mkdtemp '${path.join(os.tmpdir(), 'twincat-compile-XXXXXX')}'`].join('\n'),
        /** @type {any} */ ({ inputs: [input], extraFiles: [{ name: 'lib-4.st', text: 'TYPE ST_A :\nSTRUCT\nEND_STRUCT\nEND_TYPE\nFUNCTION_BLOCK FB_B\nEND_FUNCTION_BLOCK', globalListName: null }] }));
    assert(odd.problems.length === 0 && odd.other.join('|') === "in the declaration of a library symbol: no line|Cannot copy a/b to '1.st'|mkdtemp ''", `PLACE: no warning, no guessed symbol, only the temp folder cut (${JSON.stringify(odd.problems)} ${odd.other.join('|')})`);
}

(async () => {
    placing();
    const setup = await checkSetup({ compilerPath: '', nodePath: '' });
    if (!setup.ok || Number(process.versions.node.split('.')[0]) < 22) { console.log(`[SKIP] the runs with the compiler: ${setup.ok ? `Node ${process.versions.node}` : setup.problems.map((p) => p.message).join(' ')}`); return; }
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-mcp-cpp-'));
    try {
        const root = path.join(temp, 'ws');
        fs.cpSync(SAMPLE, root, { recursive: true });
        const dir = path.join(root, 'TcToolkitSample2', 'TcToolkitSample2', 'TcToolkitSample2_PLC');
        const plcproj = path.join(dir, 'TcToolkitSample2_PLC.plcproj');
        fs.writeFileSync(plcproj, fs.readFileSync(plcproj, 'utf8')
            .replace('<Compile Include="POUs\\MAIN.TcPOU">', '<Compile Include="POUs\\P_LibUse.TcPOU">\r\n      <SubType>Code</SubType>\r\n    </Compile>\r\n    <Compile Include="POUs\\MAIN.TcPOU">')
            .replace('<PlaceholderReference Include="Tc2_Standard">', '<PlaceholderReference Include="Synthetic Motion Library">\r\n      <DefaultResolution>Synthetic Motion Library, * (Synthetic Co)</DefaultResolution>\r\n      <Namespace>SynMotion</Namespace>\r\n    </PlaceholderReference>\r\n    <PlaceholderReference Include="Tc2_Standard">'));
        fs.writeFileSync(path.join(root, 'library-signatures.xml'), SIGNATURES);
        fs.writeFileSync(path.join(dir, 'SynLib.tmc'), TMC);
        const pou = path.join(dir, 'POUs', 'P_LibUse.TcPOU');
        const write = (/** @type {string} */ ...code) => fs.writeFileSync(pou, pouXml('P_LibUse', 'PROGRAM P_LibUse\r\nVAR\r\n\tbOk : BOOL;\r\n\tnSum : DINT;\r\nEND_VAR', code.join('\r\n')));
        write('nSum := F_SynAdd(nA := 1, nB := 2);');
        const cache = createProjectCache(root);
        let crashing = '';
        const toolOf = () => /** @type {any} */ (createBuildTools(/** @type {any} */ ({ root: async () => root, projects: async () => cache.get(), lsp: async () => { throw new Error('not used'); },
            unsavedDir: () => path.join(temp, 'unsaved'), configDir: () => path.join(temp, 'config'), settingsEnv: crashing ? { TC_TOOLKIT_COMPILER_PATH: crashing } : {} })).find((t) => t.name === 'compile'));
        const tool = toolOf();
        /** @type {string[]} */
        let progress = [];

        const run = async (/** @type {any} */ args, cancelAt = '') => {
            progress = [];
            let cancelled = false;
            /** @type {Array<() => void>} */
            const listeners = [];
            const text = await toolOf().run(args, { cancelled: () => cancelled, onCancelled: (/** @type {() => void} */ fn) => { if (cancelled) fn(); else listeners.push(fn); },
                progress: (/** @type {string} */ m) => { progress.push(m); if (cancelAt && m.includes(cancelAt)) setTimeout(() => { cancelled = true; listeners.forEach((fn) => fn()); }, 50); }, request: async () => null, clientCapabilities: {} });
            return String(text);
        };
        const runTemp = path.join(temp, 'run');
        fs.mkdirSync(runTemp);
        for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = runTemp;
        const files = () => fs.readdirSync(root, { recursive: true }).length;
        const before = files();
        const project = 'TcToolkitSample2_PLC';

        assert(tool.inputSchema.properties.generateCpp.type === 'boolean' && /generateCpp/.test(tool.description), 'TOOL: the option is in the schema and the description');
        const plain = await run({ project });
        assert(/no C\+\+ generated/.test(plain) && !/C\+\+ generation/.test(plain) && progress.length === 1, 'DEFAULT: the check alone, as before');
        const good = await run({ project, generateCpp: true });
        assert(/: 0 error\(s\)/.test(good) && /C\+\+ generation: works \(\d+ lines of C\+\+/.test(good) && /Synthetic Motion Library/.test(good) && /empty bodies/.test(good),
            `WORKS: the result says so, and which library code is empty (${good.split('\n').filter((l) => /C\+\+/.test(l)).join(' | ')})`);
        assert(progress.some((m) => /Generating C\+\+/.test(m)) && files() === before && /Generated files: none/.test(good), 'WORKS: with progress, and no file is written');

        write('nSum := 1;', 'bOk := F_SynLongTime(tSpan := T#1S);');
        const stops = await run({ project, generateCpp: true });
        assert(/: 0 error\(s\)/.test(stops) && /C\+\+ generation: stopped with \d+ error/.test(stops), `STOPS: beside a clean check (${stops})`);
        assert(/ {4}\S*P_LibUse\.TcPOU {2}root {2}implementation {2}2:\d+ {2}error {2}.*F_SynLongTime/i.test(stops), 'STOPS: at the file, component and line');
        assert(/no usable declaration.*F_SynLongTime/.test(stops) && !/Fix the errors with write_object/.test(stops), 'STOPS: the library symbol without a declaration is named, and nobody is told to fix right code');

        write(...Array.from({ length: 45 }, () => 'bOk := F_SynLongTime(tSpan := T#1S);'));
        const many = await run({ project, generateCpp: true });
        assert(/stopped with 45 error/.test(many) && many.split('\n').filter((l) => /Undeclared function 'F_SynLongTime'/.test(l)).length === 40 && / {4}… and 5 more\./.test(many), 'STOPS: a long list is cut, with the full count');

        write('nSum := nNope;');
        const wrong = await run({ project, generateCpp: true });
        assert(/: 1 error\(s\)/.test(wrong) && /C\+\+ generation: not tried, the check has errors/.test(wrong) && !progress.some((m) => /Generating/.test(m)), 'ERRORS: a check with errors generates nothing');

        write('nSum := 1;');
        assert(await run({ project, generateCpp: true }, 'Generating') === 'Cancelled.' && fs.readdirSync(runTemp).length === 0, `CANCEL: during the generation, and its folder is gone (${fs.readdirSync(runTemp)})`);

        assert(await run({ project }, 'Checking') === 'Cancelled.' && fs.readdirSync(runTemp).length === 0, 'CANCEL: so during the check');

        const both = await run({ generateCpp: true });
        assert((both.match(/C\+\+ generation: works/g) || []).length === 2 && !/twincat-compile-/.test(both), 'ALL: each project has its own answer');

        // A compiler that checks and then crashes
        const crash = path.join(temp, 'crash.cjs');
        fs.writeFileSync(crash, `if (process.argv.includes('--check')) require(${JSON.stringify(path.resolve(__dirname, '..', 'resources', 'compiler', 'compiler.cjs'))}); else { console.error('x.cjs:1\\n  throw new Error(error)\\n\\nRangeError: Maximum call stack size exceeded\\n    at f\\n\\nNode.js v1'); process.exit(1); }`);
        crashing = crash;
        const crashed = await run({ project, generateCpp: true });
        assert(/C\+\+ generation: did not finish\. .*RangeError: Maximum call stack/.test(crashed), `CRASH: the reason, not the last line (${crashed.split('\n').filter((l) => /C\+\+ gen/.test(l))})`);
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
})().catch((e) => { console.error(e); errors++; }).finally(() => {
    if (errors > 0) { console.error(`\n${errors} assertion(s) failed.`); process.exitCode = 1; return; }
    console.log('\nAll MCP C++ generation assertions passed.');
});
