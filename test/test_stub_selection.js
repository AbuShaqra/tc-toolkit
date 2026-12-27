/**
 * @file test_stub_selection.js
 * @description Which of a project's stub packs a test run compiles (src/core/stubSelection.js): those that declare a
 * name the sources or tests use, with what they really need. Then through runProjectTests with a stand-in for the
 * compiler: a run that stops without a test report is repeated with every pack, and no other run is.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { neededPacks, usedWords } = require('../src/core/stubSelection');
const { runProjectTests } = require('../src/core/testRunner');

const ROOT = path.join(__dirname, '..');
const INDEX_URL = 'https://example.invalid/stubs/index.json';

let errors = 0;
function assert(cond, msg) {
    if (cond) {
        console.log(`[PASS] ${msg}`);
        return;
    }
    console.error(`[FAIL] ${msg}`);
    errors++;
}

/** A `.stlib` of `names` (blocks, or `E.member` for an enumeration) that lists `listed` and really uses `used`. */
function stlib(name, names, { used = [], listed = used, namespace = name, chunks = true } = {}) {
    const enums = new Map();
    for (const n of names.filter((x) => x.includes('.'))) enums.set(n.split('.')[0], [...(enums.get(n.split('.')[0]) || []), { name: n.split('.')[1] }]);
    return JSON.stringify({
        formatVersion: 1,
        manifest: {
            name, stNamespace: namespace, version: '1',
            functionBlocks: names.filter((n) => !n.includes('.')).map((n) => ({ name: n.toUpperCase() })),
            types: [...enums].map(([n, members]) => ({ name: n.toUpperCase(), kind: 'enum', members }))
        },
        ...(chunks ? { chunks: [{ name: 'X', deps: [...used.map((library) => ({ library, name: 'T' })), { name: 'OWN' }] }] } : {}),
        dependencies: [...listed, 'iec-std-functions'].map((n) => ({ name: n, version: '1' }))
    });
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-stub-selection-'));

/** @param {Record<string, string>} packs */
function written(packs) {
    const dir = fs.mkdtempSync(path.join(temp, 'packs-'));
    return new Map(Object.entries(packs).map(([name, text]) => {
        const file = path.join(dir, `${name}.stlib`);
        fs.writeFileSync(file, text);
        return [name.toUpperCase(), file];
    }));
}

function selection() {
    const files = written({
        LibBase: stlib('LibBase', ['T_Base', 'E_State.Ready', 'E_State.Error']),
        LibMotion: stlib('LibMotion', ['FB_Move', 'T_Axis__LIBMOTION'], { used: ['LibBase'] }),
        LibUnused: stlib('LibUnused', ['FB_Else'], { used: ['LibBase'] }),
        LibLocal: stlib('LibLocal', ['FB_Local'], { used: ['LibBase'], listed: ['LibBase', 'LibUnused', 'LibMotion', 'Tc3_GlobalTypes_X'] }),
        LibOld: stlib('LibOld', ['FB_Old'], { listed: ['LibBase'], chunks: false }),
        LibHidden: stlib('LibHidden', ['Set', 'FB_Hidden']),
        Tc3_GlobalTypes_X: stlib('Tc3_GlobalTypes_X', ['T_Virtual', 'T_Axis', 'E_Mode.Idle'], { used: ['LibHidden'], namespace: 'X' })
    });
    const all = ['LibMotion', 'LibUnused', 'LibLocal', 'LibOld'];
    const pick = (text, referenced = all) => neededPacks(files, new Set(referenced.map((n) => n.toUpperCase())), [text]).join(' ');

    assert(pick('a : INT; b := a + 1;') === '', `code that names nothing of a library needs no pack (${pick('a : INT;')})`);
    assert(pick('fb : fb_move;') === 'LIBBASE LIBMOTION', `a used block takes its pack and the packs that one needs, in the given order (${pick('fb : fb_move;')})`);
    assert(pick('ax : T_Axis;') === 'LIBBASE LIBMOTION', `a type the compiler renamed (T_X__LIB) is found by its own name, and a virtual library does not add to it (${pick('ax : T_Axis;')})`);
    assert(pick('ax : X.T_Axis;') === 'LIBBASE LIBMOTION LIBHIDDEN TC3_GLOBALTYPES_X', `a name qualified with the virtual library's namespace takes that one (${pick('ax : X.T_Axis;')})`);
    assert(pick('fb : FB_Local;') === 'LIBBASE LIBLOCAL', `a pack that lists all packs of its compile takes only those it uses (${pick('fb : FB_Local;')})`);
    assert(pick('fb : FB_Old;') === 'LIBBASE LIBOLD', `a pack that does not record its uses takes what it lists (${pick('fb : FB_Old;')})`);
    assert(pick('x := Ready;') === 'LIBBASE' && pick('x := E_Mine.Ready;') === '', 'a bare enumeration value takes its pack; one behind a dot is found by what stands before it');
    assert(pick('v : T_Virtual;') === 'LIBHIDDEN TC3_GLOBALTYPES_X', `a type only a virtual library has takes that library (${pick('v : T_Virtual;')})`);
    assert(pick('Set := Idle;') === '', `a word is not matched with a virtual library's enumeration values, nor with packs only it needs (${pick('Set := Idle;')})`);
    assert(pick('fb : FB_Move;', ['LibOld']) === '', 'nor with a pack the project does not reference');
    assert(pick('// FB_Move\n(* FB_Else (* FB_Old *) FB_Local *) /* FB_Move */ a := 1;') === '', 'comments name nothing');
    assert(pick("s := 'it$'s FB_Local (* T_Virtual'; w := \"FB_Old\"; fb : FB_Move;") === 'LIBBASE LIBMOTION', 'nor do strings, and what follows one is read');
    for (const text of ["(* a (* b *) don't *) fb : FB_Move; (* it's *)", "/* don't */ fb : FB_Move; /* it's */", "{warning don't}\nfb : FB_Move;\n{warning 'x'}", "// don't\r\nfb : FB_Move; // it's"]) {
        assert(pick(text) === 'LIBBASE LIBMOTION', `an apostrophe in a comment or pragma hides no code (${JSON.stringify(text)}: ${pick(text)})`);
    }
    assert(pick("s := 'a'; fb : FB_Move;") === 'LIBBASE LIBMOTION', 'what follows a string is read');

    assert(pick("{warning don't}\ns := '(*'; fb : FB_Move;") === 'LIBBASE LIBMOTION', 'nor does one in a pragma make a string of what follows');

    fs.writeFileSync(/** @type {string} */ (files.get('LIBUNUSED')), 'no JSON');
    assert(pick('a : INT;') === 'LIBUNUSED', `a pack that cannot be read is kept: the compiler says what is wrong with it (${pick('a : INT;')})`);
    const started = Date.now();
    usedWords([`${'a.'.repeat(20000)}b`, '(*'.repeat(20000)]);
    assert(Date.now() - started < 2000, `odd input is read in time (${Date.now() - started} ms)`);
}

const POU = (body) => `<?xml version="1.0" encoding="utf-8"?>
<TcPlcObject Version="1.1.0.1"><POU Name="FB_User" Id="{00000000-0000-0000-0000-000000000001}" SpecialFunc="None"><Declaration><![CDATA[FUNCTION_BLOCK FB_User
VAR
${body}
END_VAR
]]></Declaration><Implementation><ST><![CDATA[]]></ST></Implementation></POU></TcPlcObject>
`;

/** A stand-in for the compiler: writes down the packs of each run and answers what `answers` says for that run. */
function fakeCompiler(dir, answers) {
    const log = path.join(dir, 'runs.json');
    const file = path.join(dir, 'compiler.js');
    fs.writeFileSync(log, '[]');
    fs.writeFileSync(file, `const fs = require('fs'), path = require('path');
const runs = JSON.parse(fs.readFileSync(${JSON.stringify(log)}, 'utf8'));
runs.push(process.argv.flatMap((a, i, all) => (all[i - 1] === '-L' ? [path.basename(a)] : [])));
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(runs));
const answer = ${JSON.stringify(answers)}[runs.length - 1];
if (answer.report) console.log(JSON.stringify(answer.report));
process.exitCode = answer.code;
if (answer.hang) setTimeout(() => {}, 60000);
`);
    return { file, runs: () => JSON.parse(fs.readFileSync(log, 'utf8')) };
}

async function retries() {
    const packs = {
        LibUsed: stlib('LibUsed', ['FB_Used']), LibOther: stlib('LibOther', ['FB_Other'])
    };
    const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
    const index = { formatVersion: 1, packVersion: '1', libraries: Object.fromEntries(Object.entries(packs).map(([n, t]) => [n, { file: `${n}.stlib`, sha256: sha(t), dependencies: [] }])) };
    const served = new Map([[INDEX_URL, JSON.stringify(index)], ...Object.entries(packs).map(([n, t]) => /** @type {[string, string]} */ ([INDEX_URL.replace('index.json', `${n}.stlib`), t]))]);
    const fetchImpl = /** @type {any} */ (async (url) => ({ ok: served.has(String(url)), status: 200, arrayBuffer: async () => new Uint8Array(Buffer.from(served.get(String(url)) || '')).buffer }));

    const passed = { code: 0, report: { version: 2, files: [{ path: 'a', tests: [{ name: 't', status: 'passed' }] }], diagnostics: [] } };
    const failedTest = { code: 1, report: { version: 2, files: [{ path: 'a', tests: [{ name: 't', status: 'failed' }] }], diagnostics: [] } };
    const stopped = (message) => ({ code: 2, report: { version: 2, files: [], diagnostics: [{ severity: 'error', message }] } });
    const run = async (body, answers, extra = {}, stubs = {}) => {
        const dir = fs.mkdtempSync(path.join(temp, 'run-'));
        const plcproj = path.join(dir, 'Demo.plcproj');
        fs.writeFileSync(plcproj, `<Project><ItemGroup>${Object.keys(packs).map((n) => `<PlaceholderReference Include="${n}"><DefaultResolution>${n}, * (V)</DefaultResolution><Namespace>${n}</Namespace></PlaceholderReference>`).join('')}</ItemGroup></Project>`);
        const pou = path.join(dir, 'FB_User.TcPOU');
        fs.writeFileSync(pou, POU(body));
        const test = path.join(dir, 'FB_User.test.st');
        fs.writeFileSync(test, "TEST 't'\n    VAR fb : FB_User; END_VAR\n    fb();\nEND_TEST\n");
        const compiler = fakeCompiler(dir, answers);
        const got = await runProjectTests({ dir, plcprojPath: plcproj, objectFiles: new Map([[pou, pou]]) }, [test], {
            extensionRoot: ROOT, compilerPath: compiler.file, timeoutMs: 30000,
            libraryStubs: { cacheDir: path.join(temp, 'cache'), indexUrl: INDEX_URL, fetchImpl, ...stubs }, ...extra
        });
        return { ...got, runs: compiler.runs().map((r) => r.join(' ')) };
    };

    const used = await run('fb : FB_Used;', [passed]);
    assert(used.runs.join('|') === 'LibUsed' && used.notes.includes('Library stubs: LibUsed.'), `only the pack the code names is compiled, and the run says so (${used.runs.join('|')}; ${used.notes})`);
    const red = await run('fb : FB_Used;', [failedTest]);
    assert(red.runs.length === 1 && red.result.report.files.length === 1, 'a failed test is a result: no second run');
    const second = await run('fb : FB_Used;', [stopped('first'), passed]);
    assert(second.runs.join('|') === 'LibUsed|LibUsed LibOther' && second.result.exitCode === 0 && second.notes.includes('Library stubs: LibUsed, LibOther.'),
        `a run that stops before the tests is repeated with every pack (${second.runs.join('|')}; ${second.notes})`);
    assert(second.notes.some((n) => /again with every library stub/.test(n)) && !used.notes.some((n) => /again/.test(n)), 'and the notes say that it was');
    const both = await run('fb : FB_Used;', [stopped('first'), stopped('second')]);
    assert(both.runs.length === 2 && both.result.report.diagnostics[0].message === 'second', 'the messages are those of the run with every pack');
    const silent = await run('fb : FB_Used;', [{ code: 1 }, passed]);
    assert(silent.runs.length === 2 && silent.result.exitCode === 0, 'a run without a report is repeated too');
    const every = await run('fb : FB_Used; fc : FB_Other;', [stopped('only')]);
    assert(every.runs.join('|') === 'LibUsed LibOther', `a run that had every pack is not repeated (${every.runs.join('|')})`);
    const late = await run('fb : FB_Used;', [{ code: 0, hang: true }, passed], { timeoutMs: 1500 });
    assert(late.runs.length === 1 && late.result.outcome === 'timeout', 'a run that timed out is not repeated');
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 1000);
    const cancelled = await run('fb : FB_Used;', [{ code: 0, hang: true }, passed], { signal: abort.signal });
    assert(cancelled.runs.length <= 1 && cancelled.result.outcome === 'cancelled', 'a cancelled run is not repeated');
    const listed = await run('fb : FB_Used;', [{ code: 0, report: { files: [{ path: 'a', tests: [] }] } }], { mode: ['--list-tests'] });
    assert(listed.runs.join('|') === 'LibUsed', 'listing the tests takes the same packs');

    const folder = fs.mkdtempSync(path.join(temp, 'own-'));
    for (const [name, text] of Object.entries(packs)) fs.writeFileSync(path.join(folder, `${name}.stlib`), text);
    const own = await run('fb : FB_Used;', [stopped('own')], {}, { folder });
    assert(own.runs.join('|') === path.basename(folder), `a folder of the user's own packs is passed as it is (${own.runs.join('|')})`);
}

(async () => {
    try {
        selection();
        await retries();
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
    if (errors > 0) {
        console.error(`\n${errors} failure(s)`);
        process.exit(1);
    }
    console.log('\nAll stub selection checks passed.');
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
