/**
 * @file test_large_project_run.js
 * @description A test run of a project with many objects. Windows takes 32,767 characters of command line, so the run
 * passes short names of its temporary folder; what it reports has the names a user knows. A stand-in for the compiler
 * records its arguments.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { exportProjectSources, runProjectTests } = require('../src/core/testRunner');

const ROOT = path.resolve(__dirname, '..');
const WINDOWS_LIMIT = 32767;
let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

/** An object file: a block, or a global list. */
const object = (/** @type {string} */ name, gvl = false) => `<?xml version="1.0" encoding="utf-8"?>\n<TcPlcObject Version="1.1.0.1">\n  <${gvl ? 'GVL' : 'POU'} Name="${name}" Id="{00000000-0000-0000-0000-000000000001}"${gvl ? '' : ' SpecialFunc="None"'}>\n`
    + `    <Declaration><![CDATA[${gvl ? 'VAR_GLOBAL\n    n : INT;\nEND_VAR' : `FUNCTION_BLOCK ${name}\nVAR\n    x : INT;\nEND_VAR`}]]></Declaration>\n`
    + `${gvl ? '' : '    <Implementation>\n      <ST><![CDATA[x := 1;]]></ST>\n    </Implementation>\n'}  </${gvl ? 'GVL' : 'POU'}>\n</TcPlcObject>`;

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-large-project-'));
    try {
        const objectFiles = new Map(), tests = [];
        for (let i = 1; i <= 1500; i++) {
            const gvl = i % 10 === 0;
            const name = `${gvl ? 'GVL' : 'FB'}_AnObjectWithARatherLongName_${i}`;
            const file = path.join(dir, `${name}.${gvl ? 'TcGVL' : 'TcPOU'}`);
            fs.writeFileSync(file, object(name, gvl));
            objectFiles.set(file, file);
            if (i % 5 === 1) {
                tests.push(path.join(dir, `${name}.test.st`));
                // Together the tests need every object: a run compiles no other
                const vars = [0, 1, 2, 3, 4].map((k) => ((i + k) % 10 ? `f${k} : FB_AnObjectWithARatherLongName_${i + k};` : `n : INT := GVL_AnObjectWithARatherLongName_${i + k}.n;`));
                fs.writeFileSync(tests[tests.length - 1], `TEST 'case ${i}'\nVAR ${vars.join(' ')} END_VAR\nEND_TEST\n`);
            }
        }
        const plcproj = path.join(dir, 'Demo.plcproj');
        fs.writeFileSync(plcproj, `<Project><ItemGroup><Compile Include="FB_AnObjectWithARatherLongName_1.TcPOU"><SubType>Code</SubType><CompilerDefines>FAST</CompilerDefines></Compile></ItemGroup></Project>`);
        // Reports every test file, and a message on the first source and the first test, as it was given them
        const compiler = path.join(dir, 'compiler.js');
        const seen = path.join(dir, 'seen.json');
        fs.writeFileSync(compiler, `const fs = require('fs'); const a = process.argv.slice(2);
const tests = a.flatMap((x, i) => (a[i - 1] === '--test' ? [x] : []));
const sources = a.filter((x, i) => /\\.st$/.test(x) && !/^--/.test(a[i - 1]));
const all = [...sources, ...tests];
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: a, missing: all.filter((f) => !fs.existsSync(f)), firstSource: fs.readFileSync(sources[0], 'utf8'), firstTest: fs.readFileSync(tests[0], 'utf8') }));
process.stderr.write(sources[0] + ':3:1: error: from g++\\n');
console.log(JSON.stringify({ version: 2, files: tests.map((t) => ({ path: t, tests: [{ name: 'x', status: 'passed' }] })),
    diagnostics: [{ file: sources[0], line: 3, severity: 'warning', message: 'in ' + sources[1] }, { file: tests[0], line: 1, severity: 'warning', message: 'm' }] }));`);
        const { result, inputs } = await runProjectTests({ dir, plcprojPath: plcproj, objectFiles }, tests, { extensionRoot: ROOT, compilerPath: compiler, timeoutMs: 60000 });
        assert(result.outcome === 'exit' && result.exitCode === 0, `1500 objects and 300 test files start (${result.outcome}; ${result.stderr.slice(0, 120)})`);
        if (!fs.existsSync(seen)) return;
        const { args, missing, firstSource, firstTest } = JSON.parse(fs.readFileSync(seen, 'utf8'));
        const length = [process.execPath, compiler, ...args].reduce((n, a) => n + a.length + 3, 0);
        assert(length < WINDOWS_LIMIT, `their command line fits Windows (${length})`);
        assert(missing.length === 0 && /AnObjectWithARatherLongName_1\b/.test(firstSource) && /case 1'/.test(firstTest), 'the compiler finds every file under its short name');
        const lists = args.filter((a, i) => args[i - 1] === '--global-list');
        assert(lists.length === 150 && lists.every((l) => /=GVL_AnObjectWithARatherLongName_\d+$/.test(l)), `every global list has its own name (${lists.length}, ${lists[0]})`);
        const define = args[args.indexOf('--file-define') + 1];
        assert(define === `${args.find((a) => /\.st$/.test(a))}=FAST`, `an object's own define goes to its file (${define})`);
        const report = result.report;
        assert(report.files.length === 300 && report.files.every((f, i) => f.path === tests[i]), `the results name the test files themselves (${report.files[0].path})`);
        const [source, test] = report.diagnostics;
        assert(path.basename(source.file) === 'FB_AnObjectWithARatherLongName_1.st' && /in .*FB_AnObjectWithARatherLongName_2\.st$/.test(source.message), `a message names the object (${source.file}: ${source.message})`);
        assert(inputs.some((i) => path.resolve(i.name) === path.resolve(source.file)), 'and is known as one on an exported file');
        assert(test.file === tests[0], `one on a test names the test file (${test.file})`);
        // A test file that is gone is the compiler's to report, and does not stop the others
        const gone = path.join(dir, 'Gone.test.st');
        await runProjectTests({ dir, plcprojPath: plcproj, objectFiles: new Map([...objectFiles].slice(0, 2)) }, [tests[0], gone], { extensionRoot: ROOT, compilerPath: compiler, timeoutMs: 60000 }).catch((e) => assert(false, `a missing test file does not end the run (${e.message})`));
        const { args: withGone } = JSON.parse(fs.readFileSync(seen, 'utf8'));
        assert(withGone.filter((a, i) => withGone[i - 1] === '--test').join() === `t1.st,${gone}`, 'a missing test file is passed under its own path');
        // Names that are the same in the characters a name may have
        const twins = new Map(['GVL_\u00e4', 'GVL_\u00f6'].map((name, i) => { const file = path.join(dir, `twin${i}.TcGVL`); fs.writeFileSync(file, object(name, true)); return [file, file]; }));
        const out = fs.mkdtempSync(path.join(dir, 'out-'));
        const exported = await exportProjectSources({ dir, objectFiles: twins }, out);
        assert(new Set(exported.globalLists.map((g) => g.name)).size === 2 && new Set(exported.inputs.map((i) => i.shown)).size === 2, `they stay two lists and two files (${exported.globalLists.map((g) => g.name)})`);
        // Two lists of one name are an error the compiler explains: they keep it
        const real = new Map(['GVL_\u00e4', 'GVL__', 'gvl__'].map((name, i) => { const file = path.join(dir, `real${i}.TcGVL`); fs.writeFileSync(file, object(name, true)); return [file, file]; }));
        const lists2 = (await exportProjectSources({ dir, objectFiles: real }, fs.mkdtempSync(path.join(dir, 'out-')))).globalLists.map((g) => g.name).join();
        assert(lists2 === 'GVL___2,GVL__,gvl__', `a list keeps its name when nothing in it had to change (${lists2})`);
        assert(/FB_AnObjectWithARatherLongName_1\.st:3:1: error/.test(result.stderr), `so does what g++ says (${result.stderr.trim()})`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().then(() => {
    if (errors > 0) {
        console.error(`\n${errors} failure(s)`);
        process.exit(1);
    }
    console.log('\nAll large project run checks passed.');
}, (e) => {
    console.error(e);
    process.exit(1);
});
