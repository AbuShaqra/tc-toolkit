/**
 * @file test_local_stubs.js
 * @description Local stub packs generated from installed `.library` archives (src/core/localStubs.js):
 * the ST emitter, the compilation to a `.stlib` in the local stubs library, the local pack lookup in
 * `stubPacksFor` and the catalog.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const local = require('../src/core/localStubs');
const libraryFormat = require('../src/core/libraryFormat');
const { stubPacksFor } = require('../src/core/stubPacks');
const { loadCatalog } = require('../src/core/stubLibrary');
const { makeProjectInfo, zip, varint } = require('./_libraryArchive');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { errors++; console.error(`[FAIL] ${msg}`); }
}

const records = {
    entries: new Map([
        ['FB_DEMO', {
            name: 'FB_Demo', category: 'pou', hidden: false, internal: false,
            record: {
                name: 'FB_Demo', kind: 'FUNCTION_BLOCK', extends: null, implements: [],
                inputs: [{ name: 'bGo', type: 'BOOL', default: 'FALSE', constant: false }],
                outputs: [{ name: 'nCount', type: 'UINT', default: '', constant: false }],
                in_out: [], returns: '', doc: 'vendor text must not be copied',
                methods: [{ name: 'On', inputs: [], outputs: [], in_out: [], returns: 'BOOL', doc: 'vendor method text' }],
                properties: [{ name: 'Count', type: 'UINT', get: true, set: true, doc: 'vendor property text' }]
            }
        }],
        ['E_MODE', {
            name: 'E_Mode', category: 'type', hidden: false, internal: false,
            record: { name: 'E_Mode', kind: 'enum', base: 'UINT', extends: null, fields: [], values: [{ name: 'Idle', value: '0' }, { name: 'Run', value: '1' }] }
        }],
        ['ST_DEMO', {
            name: 'ST_Demo', category: 'type', hidden: false, internal: false,
            record: { name: 'ST_Demo', kind: 'struct', base: '', extends: null, values: [], fields: [{ name: 'x', type: 'LREAL', default: '0.0', constant: false }] }
        }]
    ]),
    globals: [{ name: 'cOne', type: 'INT', value: '1', constant: true, list: 'GVL_Demo' }]
};

const st = local.stubSource('DemoLib', records);
assert(st.includes('FUNCTION_BLOCK FB_Demo') && st.includes('END_FUNCTION_BLOCK'), 'emits a function block with an empty body');
assert(st.includes('METHOD On : BOOL'), 'keeps a member name that is a keyword (On)');
const derivable = {
    entries: new Map([
        ['FB_CLOCKED', { name: 'FB_Clocked', category: 'pou', hidden: false, internal: false, record: {
            name: 'FB_Clocked', kind: 'FUNCTION_BLOCK', extends: null, implements: [], inputs: [], outputs: [], in_out: [], returns: '',
            methods: [
                { name: 'FB_init', inputs: [{ name: 'Name', type: 'STRING' }, { name: 'Entry', type: 'ST_Entry' }], outputs: [], in_out: [], returns: 'BOOL' },
                { name: 'Step', visibility: 'PROTECTED', inputs: [], outputs: [], in_out: [], returns: '' }
            ],
            properties: []
        } }],
        ['FB_OWNER', { name: 'FB_Owner', category: 'pou', hidden: false, internal: false, record: {
            name: 'FB_Owner', kind: 'FUNCTION_BLOCK', extends: null, implements: [], inputs: [], outputs: [], in_out: [], returns: '', methods: [], properties: [],
            locals: [
                { name: '_n', type: 'INT', default: '4' },
                { name: '_text', type: 'STRING(20)' },
                { name: '_a', type: "FB_Clocked(Name := 'a, b', Entry := EVENTS.Lost)" },
                { name: '_b', type: "FB_Clocked(Name := 'b', Unknown := EVENTS.Lost)" }
            ]
        } }]
    ]),
    globals: []
};
const derivedSt = local.stubSource('DemoLib', derivable);
assert(derivedSt.includes('METHOD FB_init : BOOL') && derivedSt.includes('METHOD PROTECTED Step'), 'emits FB_init and a protected method');
assert(/VAR\n\s+_n : INT := 4;\n\s+_text : STRING\(20\);/.test(derivedSt), 'emits the variables a derived block reads');
assert(derivedSt.includes('_a_Entry_stub : ST_Entry;') && derivedSt.includes("_a : FB_Clocked(Name := 'a, b', Entry := _a_Entry_stub);"),
    'an init argument from elsewhere in the library becomes a variable of the input\'s type');
assert(!derivedSt.includes('_b :'), 'a variable with an init argument of unknown type is left out');
// Initial values the compiler reads: durations, dates and typed literals too; never one it refuses
const valued = (rows) => local.stubSource('DemoLib', { globals: [], entries: new Map([['F_VALUED', { name: 'F_Valued', category: 'pou', hidden: false, internal: false,
    record: { name: 'F_Valued', kind: 'FUNCTION', returns: 'BOOL', outputs: [], in_out: [], inputs: rows.map(([name, type, value]) => ({ name, type, default: value })) } }]]) });
const valuedSt = valued([['a', 'TIME', 'T#1S'], ['b', 'TIME', 't#1h30m'], ['c', 'LTIME', 'LTIME#5US'], ['d', 'DATE', 'D#2020-1-1'], ['e', 'DT', 'DT#2020-1-1-0:0:0'],
    ['f', 'TOD', 'TOD#1:2:3'], ['g', 'INT', 'INT#5'], ['h', 'WORD', '16#FF'], ['i', 'BYTE', 'BYTE#16#FF'], ['j', 'REAL', '5.'], ['k', 'STRING', "'x'"], ['l', 'POINTER TO INT', '0'],
    ['m', 'TIME', 'T#1.5s'], ['n', 'TIME', 'T#1.125h'], ['o', 'LTIME', 'T#5ms']]);
for (const want of ['a : TIME := T#1S;', 'b : TIME := t#1h30m;', 'c : LTIME := LTIME#5US;', 'd : DATE := D#2020-1-1;', 'e : DT := DT#2020-1-1-0:0:0;', 'f : TOD := TOD#1:2:3;',
    'g : INT := INT#5;', 'h : WORD := 16#FF;', 'i : BYTE := BYTE#16#FF;', 'j : REAL := 5.0;', "k : STRING := 'x';", 'l : POINTER TO INT := 0;', 'm : TIME := T#1.5s;', 'n : TIME := T#1.125h;', 'o : LTIME := T#5ms;']) {
    assert(valuedSt.includes(want), `keeps the initial value of ${want}`);
}
const refusedSt = valued([['a', 'REFERENCE TO INT', '0'], ['b', 'POINTER TO INT', '5'], ['c', 'INT', 'cSynMax'], ['d', 'TIME', 'T#0'], ['e', 'TIME', '5'], ['f', 'TIME', 'T#5us'], ['g', 'TIME', 'T#1ms5us'],
    ['h', 'TIME', 'T#1.5ms'], ['i', 'TIME', 'T#1.0005s'], ['j', 'LTIME', 'T#5us']]);
assert(!refusedSt.includes(':='), `leaves out an initial value the compiler refuses (${(/VAR_INPUT[\s\S]*END_VAR/.exec(refusedSt) || [''])[0]})`);
// BIT is the type of a STRUCT member only
const typed = (kind) => local.stubSource('DemoLib', { globals: [], entries: new Map([['ST_BITS', { name: 'ST_Bits', category: 'type', hidden: false, internal: false,
    record: { name: 'ST_Bits', kind, fields: [{ name: 'bLow', type: 'BIT', default: 'TRUE' }, { name: 'bHigh', type: 'BIT', default: '1' }] } }]]) });
assert(typed('struct').includes('bLow : BIT := TRUE;') && typed('struct').includes('bHigh : BIT := 1;'), 'keeps the initial value of a BIT member of a struct');
assert(!typed('union').includes(':=') && !valued([['a', 'BIT', 'TRUE']]).includes(':='), 'writes none for a BIT anywhere else');
const compilerFile = path.join(__dirname, '..', 'resources', 'compiler', 'compiler.cjs');
if (fs.existsSync(compilerFile) && Number(process.versions.node.split('.')[0]) >= 22) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tctk-valued-'));
    fs.writeFileSync(path.join(dir, 'v.st'), valuedSt + refusedSt.replace(/F_Valued/g, 'F_Refused') + typed('struct'));
    const run = spawnSync(process.execPath, [compilerFile, '--check', '--json', 'v.st', '--dialect-file', path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json')],
        { cwd: dir, encoding: 'utf8', windowsHide: true });
    fs.rmSync(dir, { recursive: true, force: true });
    const messages = JSON.parse(run.stdout).diagnostics.map((d) => `${d.severity}: ${d.message}`);
    assert(messages.length === 0, `the compiler takes every one of them (${messages.join(' | ')})`);
}
assert(st.includes('PROPERTY Count : UINT') && st.includes('GET') && st.includes('SET'), 'emits a property with its accessors');
assert(st.includes('TYPE E_Mode :') && st.includes('TYPE ST_Demo :') && st.includes('VAR_GLOBAL CONSTANT'), 'emits types and the global list');
assert(!st.includes('vendor text') && !st.includes('vendor method') && !st.includes('vendor property'), 'copies no vendor comment text');

const fakeStlib = { manifest: {}, sources: [{ source: 'FUNCTION_BLOCK FB_Demo\n    METHOD Do : BOOL\n    END_METHOD\nEND_FUNCTION_BLOCK\n' }] };
const fakeRecords = {
    entries: new Map([['FB_DEMO', { record: { doc: 'Demo doc.', methods: [{ name: 'Do', doc: 'Does it.' }], properties: [] } }]]),
    globals: []
};
const fakeDocs = local.docsForLocalStub('DemoLib', fakeStlib, 'x.library', fakeRecords);
assert(fakeDocs.notice === local.LOCAL_STUB_NOTICE && /Generated locally by TC Toolkit/.test(local.LOCAL_STUB_NOTICE)
    && /No license is granted/.test(local.LOCAL_STUB_NOTICE) && /Not affiliated with or endorsed by Beckhoff/.test(local.LOCAL_STUB_NOTICE),
    'the local stub docs file carries the provenance/local-use notice');
const fakeFb = fakeDocs.symbols.find((x) => x.name === 'FB_Demo');
const fakeMethod = fakeDocs.symbols.find((x) => x.owner === 'FB_Demo' && x.name === 'Do');
assert(fakeFb && fakeFb.summary === 'Demo doc.' && fakeMethod && fakeMethod.summary === 'Does it.',
    'docsForLocalStub maps record and method comments to the symbol summaries');
assert(typeof fakeDocs.description === 'string' && /^Locally generated stub declarations for DemoLib/.test(fakeDocs.description)
    && /1 block\/function/.test(fakeDocs.description),
    `docsForLocalStub writes an automatic library description when metadata has none (${JSON.stringify(fakeDocs.description)})`);

/** The objects of a `.library` archive as `readLibrary` returns them, one [guid, parent guid, type guid, ST text] each. */
const archiveNodes = (rows) => ({ nodes: new Map(rows.map(([guid, parent, type, text]) => [guid, {
    guid, meta: { Guid: guid, ParentGuid: parent, TypeGuid: type, Name: guid },
    object: { fields: { Interface: { fields: { TextDocument: { fields: { TextBlobForSerialisation: text } } } } } }
}])) });

function writeIndex(cacheDir, indexUrl, libraries = {}) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'index.json'), JSON.stringify({
        indexUrl, fetchedAt: Date.now(), index: { formatVersion: 1, platform: 'twincat3', packVersion: '0.6.0', libraries }
    }));
}

(async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tctk-local-stubs-'));
    try {
        const indexUrl = 'https://example.invalid/index.json';
        writeIndex(cacheDir, indexUrl);
        const demoDir = path.join(local.localStubsDir(cacheDir), 'DemoLib');
        fs.mkdirSync(demoDir, { recursive: true });
        const demoFile = path.join(demoDir, 'DemoLib.stlib');
        fs.writeFileSync(demoFile, JSON.stringify({ manifest: { name: 'DemoLib', version: '0.1.0' }, dependencies: [] }));
        const found = await stubPacksFor(new Set(['DEMOLIB']), { cacheDir, indexUrl, now: Date.now() });
        assert(found.files.get('DEMOLIB') === demoFile && found.dirs.includes(demoDir), 'stubPacksFor uses a local stub pack for a library absent from the public index');
        assert(found.used.includes('DemoLib') && found.notes.length === 0, 'the local pack is in used, with no note');

        const catalog = await loadCatalog({ cacheDir, indexUrl, now: Date.now() });
        assert(catalog.libraries.some((l) => l.name === 'DemoLib' && l.stlibFile === demoFile), 'the catalog lists the local stub pack');
        const off = await stubPacksFor(new Set(['DEMOLIB']), { cacheDir, indexUrl, mode: 'off', now: Date.now() });
        assert(off.files.size === 0, 'mode off uses no local pack');

        // A local pack generated before the notice existed is stale even when its source is unchanged.
        const staleSource = path.join(cacheDir, 'Stale.library');
        fs.writeFileSync(staleSource, 'x');
        const staleStat = fs.statSync(staleSource);
        const staleDir = path.join(local.localStubsDir(cacheDir), 'StaleLib');
        fs.mkdirSync(staleDir, { recursive: true });
        fs.writeFileSync(path.join(staleDir, 'StaleLib.stlib'), JSON.stringify({ manifest: { name: 'StaleLib', version: '0.1.0' }, dependencies: [] }));
        const staleMeta = path.join(staleDir, 'StaleLib.local.json');
        const staleIdentity = { library: 'StaleLib', source: staleSource, identity: `${staleStat.size}:${staleStat.mtimeMs}`, generatedAt: 1 };
        fs.writeFileSync(staleMeta, JSON.stringify(staleIdentity));
        assert(local.localStubStale('StaleLib', cacheDir) === true, 'a local pack whose sidecar has no notice is stale');
        fs.writeFileSync(staleMeta, JSON.stringify({ ...staleIdentity, notice: local.LOCAL_STUB_NOTICE }));
        assert(local.localStubStale('StaleLib', cacheDir) === true, 'a local pack an older generator made is stale');
        fs.writeFileSync(staleMeta, JSON.stringify({ ...staleIdentity, notice: local.LOCAL_STUB_NOTICE, revision: local.STUB_REVISION }));
        // The packs it was compiled against: another version of one makes it stale
        const depDir = path.join(cacheDir, 'deps');
        fs.mkdirSync(depDir, { recursive: true });
        const staleFile = path.join(staleDir, 'StaleLib.stlib');
        const withoutDeps = fs.readFileSync(staleFile);
        fs.writeFileSync(staleFile, JSON.stringify({ manifest: { name: 'StaleLib', version: '0.1.0' }, dependencies: [{ name: 'DepLib' }, { name: 'iec-std-functions' }] }));
        fs.writeFileSync(staleFile, JSON.stringify({ manifest: { name: 'StaleLib', version: '0.1.0' }, dependencies: [{ name: 'DepLib' }, { name: 'iec-std-functions' }, { name: 'twincat3-standard' }, { name: 'TwinCAT3-Memory' }] }));
        assert(local.localDependencies(staleFile).join() === 'DepLib', `the compiler's own libraries are no dependencies of a local pack (${local.localDependencies(staleFile).join()})`);
        const depFile = path.join(depDir, 'DepLib.stlib');
        fs.writeFileSync(depFile, '{}');
        const depStat = fs.statSync(depFile);
        const current = { ...staleIdentity, notice: local.LOCAL_STUB_NOTICE, revision: local.STUB_REVISION };
        assert(local.localStubStale('StaleLib', cacheDir, [depDir]) === true, 'a local pack that does not record its dependency is stale');
        fs.writeFileSync(staleMeta, JSON.stringify({ ...current, packs: { DEPLIB: `${depStat.size}:${depStat.mtimeMs}` } }));
        assert(local.localStubStale('StaleLib', cacheDir, [depDir]) === false, 'a local pack is current with the dependency it was compiled against');
        fs.writeFileSync(depFile, '{"newer":true}');
        assert(local.localStubStale('StaleLib', cacheDir, [depDir]) === true, 'another version of a dependency makes a local pack stale');
        assert(local.localStubStale('StaleLib', cacheDir) === false, 'without the dependency packs at hand nothing is claimed about them');
        fs.writeFileSync(staleFile, withoutDeps);
        assert(local.localStubStale('StaleLib', cacheDir) === false, 'a local pack without its docs is not recompiled; docs are repaired separately');
        assert(local.localDocsReady('StaleLib', cacheDir) === false, 'a local pack without its docs file is not docs-ready');
        const staleDocs = path.join(staleDir, 'StaleLib.docs.json');
        fs.writeFileSync(staleDocs, JSON.stringify({ formatVersion: 1, library: 'StaleLib', description: '', notice: local.LOCAL_STUB_NOTICE, symbols: [] }));
        assert(local.localStubStale('StaleLib', cacheDir) === false, 'a local pack whose docs has no description is not recompiled');
        assert(local.localDocsReady('StaleLib', cacheDir) === false, 'a local pack whose docs has no description is not docs-ready');
        fs.writeFileSync(staleDocs, JSON.stringify({ formatVersion: 1, library: 'StaleLib', description: 'A local stub.', notice: local.LOCAL_STUB_NOTICE, symbols: [] }));
        assert(local.localDocsReady('StaleLib', cacheDir) === true, 'a local pack with the notice and auto-description is docs-ready');
        // The primary description source is the projectinfo beside the installed archive, normalized.
        const piDir = path.join(cacheDir, 'pi');
        fs.mkdirSync(path.join(piDir, 'Beckhoff', 'Demo', '1.0.0'), { recursive: true });
        const piSource = path.join(piDir, 'Beckhoff', 'Demo', '1.0.0', 'Demo.library');
        fs.writeFileSync(piSource, 'x');
        fs.writeFileSync(path.join(path.dirname(piSource), 'projectinfo'), makeProjectInfo({
            Title: 'Demo', Placeholder: 'Demo', DefaultNamespace: 'Demo', Version: '1.0.0',
            Description: '  A   demo\n library.  '
        }));
        assert(local.localDescription('Demo', piSource, fakeRecords) === 'A demo library.',
            'localDescription uses the projectinfo description with whitespace normalized');
        fs.writeFileSync(path.join(path.dirname(piSource), 'projectinfo'), makeProjectInfo({
            Title: 'Demo', Placeholder: 'Demo', DefaultNamespace: 'Demo', Version: '1.0.0', Description: 'x'.repeat(400)
        }));
        const longDesc = local.localDescription('Demo', piSource, fakeRecords);
        assert(longDesc.length === 300 && longDesc.endsWith('...'), `localDescription caps a long projectinfo description (${longDesc.length})`);
        writeIndex(cacheDir, indexUrl);
        const offCatalog = await loadCatalog({ cacheDir, indexUrl, mode: 'off' });
        assert(offCatalog.libraries.some((l) => l.name === 'DemoLib'), 'the catalogue lists cached local stubs with library stubs off too');

        // Synthetic repo-free docs repair: an old docs file with an empty description is rebuilt from
        // the existing .stlib + archive and the catalogue serves the repaired description.
        const synCache = path.join(cacheDir, 'syn-cache');
        const synDir = path.join(local.localStubsDir(synCache), 'SynthLib');
        fs.mkdirSync(synDir, { recursive: true });
        const synSource = path.join(cacheDir, 'Synth.library');
        fs.writeFileSync(synSource, zip([
            ['__shared_data_storage_string_table__.auxiliary', varint(0)],
            ['__shared_data_storage_schema_table__.auxiliary', varint(0)]
        ]));
        fs.writeFileSync(path.join(synDir, 'SynthLib.stlib'), JSON.stringify({
            formatVersion: 1, manifest: { name: 'SynthLib', version: '0.1.0', functionBlocks: [{ name: 'FB_DEMO', methods: [] }] },
            sources: [{ fileName: 'SynthLib.st', source: 'FUNCTION_BLOCK FB_Demo\nMETHOD Do : BOOL\nEND_METHOD\nEND_FUNCTION_BLOCK\n' }]
        }));
        const synStat = fs.statSync(synSource);
        fs.writeFileSync(local.localMetaFile('SynthLib', synCache), JSON.stringify({
            library: 'SynthLib', source: synSource, identity: `${synStat.size}:${synStat.mtimeMs}`, notice: local.LOCAL_STUB_NOTICE
        }));
        fs.writeFileSync(local.localDocsFile('SynthLib', synCache), JSON.stringify({
            formatVersion: 1, library: 'SynthLib', description: '', notice: local.LOCAL_STUB_NOTICE, symbols: []
        }));
        assert(local.localDocsReady('SynthLib', synCache) === false, 'synthetic old docs with an empty description are not ready');
        assert(local.ensureLocalStubDocs('SynthLib', synCache) === true, 'ensureLocalStubDocs repairs old docs without a compiler or installed library');
        const synDocs = JSON.parse(fs.readFileSync(local.localDocsFile('SynthLib', synCache), 'utf8'));
        assert(synDocs.description.includes('SynthLib') && /1 block\/function/.test(synDocs.description)
            && synDocs.symbols.some((s) => s.name === 'FB_Demo' && s.owner === undefined)
            && synDocs.symbols.some((s) => s.name === 'Do' && s.owner === 'FB_Demo'),
            'repaired docs carry the auto-description and the symbols the .stlib declares');
        writeIndex(synCache, indexUrl);
        const synCatalog = await loadCatalog({ cacheDir: synCache, indexUrl, mode: 'off' });
        const synLib = synCatalog.libraries.find((l) => l.name === 'SynthLib');
        const synGot = synLib ? await synCatalog.docsOf(synLib) : { docs: null };
        assert(synGot.docs && synGot.docs.description.includes('SynthLib'), 'the catalogue serves repaired synthetic local docs');

        // Init arguments: the FB_init of an archive's block reaches the compiled pack, so a declaration can pass them
        const bundled = path.join(__dirname, '..', 'resources', 'compiler', 'compiler.cjs');
        if (fs.existsSync(bundled) && Number(process.versions.node.split('.')[0]) >= 22) {
            const TOP = '00000000-0000-0000-0000-000000000000';
            const BLOCK = '6f9dac99-8de1-4efc-8465-68ac443b7d08';
            const METHOD = 'f8a58466-d7f6-439f-bbb8-d4600e41d099';
            const STRUCTURE = '2db5746d-d284-4425-9f7f-2663a34b0ebc';
            const flags = 'bInitRetains : BOOL; bInCopyCode : BOOL;';
            const initSource = path.join(cacheDir, 'InitLib.library');
            fs.writeFileSync(initSource, 'x');
            const stubOf = async (/** @type {string} */ name, /** @type {any[]} */ rows) => {
                const readLibrary = libraryFormat.readLibrary;
                /** @type {any} */ (libraryFormat).readLibrary = () => archiveNodes(rows);
                try {
                    return await local.ensureLocalStub(name, {
                        cacheDir: path.join(cacheDir, 'init-cache'), libraryFile: initSource, compilerPath: bundled,
                        nodeCommand: process.execPath, extensionRoot: path.resolve(__dirname, '..'), dependencyDirs: []
                    });
                } finally {
                    /** @type {any} */ (libraryFormat).readLibrary = readLibrary;
                }
            };
            const initStub = await stubOf('InitLib', [
                ['a', TOP, BLOCK, 'FUNCTION_BLOCK FB_Sized'],
                ['a1', 'a', METHOD, `METHOD FB_init : BOOL\nVAR_INPUT ${flags} nSize : UDINT; END_VAR`],
                ['b', TOP, BLOCK, 'FUNCTION_BLOCK FB_Plain']
            ]);
            assert(initStub.ok, `a pack with an FB_init that takes an argument compiles (${initStub.note})`);
            // An older pack that cannot be fetched: the local pack is made beside the newest, never without the library
            const packSource = path.join(cacheDir, 'dep-src');
            fs.mkdirSync(packSource, { recursive: true });
            fs.writeFileSync(path.join(packSource, 'b.st'), 'TYPE ST_B :\nSTRUCT\n a : INT;\nEND_STRUCT\nEND_TYPE\n');
            const depBuild = spawnSync(process.execPath, [bundled, '--compile-lib', path.join(packSource, 'b.st'), '-o', packSource, '--lib-name', 'DepLib', '--lib-version', '2.0.0',
                '--dialect-file', path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json')], { encoding: 'utf8', windowsHide: true });
            assert(depBuild.status === 0, `the pack the local one needs compiles (${depBuild.stderr})`);
            const depPack = fs.readFileSync(path.join(packSource, 'DepLib.stlib'));
            const depIndex = { formatVersion: 1, packVersion: '1', libraries: { DepLib: {
                libraryVersion: '2.0.0.0', file: 'DepLib.stlib', sha256: require('crypto').createHash('sha256').update(depPack).digest('hex'), dependencies: [],
                stlibFormatVersion: JSON.parse(depPack.toString()).formatVersion,
                olderVersions: [{ libraryVersion: '1.0.0.0', file: 'gone.stlib', sha256: '00', dependencies: [], stlibFormatVersion: 1 }] } } };
            const readArchive = libraryFormat.readLibrary;
            /** @type {any} */ (libraryFormat).readLibrary = () => archiveNodes([['a', TOP, BLOCK, 'FUNCTION_BLOCK FB_Mine\nVAR_INPUT\n  stIn : ST_B;\nEND_VAR']]);
            try {
                const loaded = await stubPacksFor(new Set(['DEPLIB', 'NEEDSDEP']), {
                    cacheDir: path.join(cacheDir, 'retry-cache'), indexUrl: 'https://x.invalid/index.json', versions: new Map([['DEPLIB', '1.0.0.0']]), complete: true,
                    fetchImpl: /** @type {any} */ (async (/** @type {string} */ url) => {
                        const body = String(url).endsWith('/index.json') ? Buffer.from(JSON.stringify(depIndex)) : String(url).endsWith('/DepLib.stlib') ? depPack : null;
                        return body ? { ok: true, arrayBuffer: async () => body } : { ok: false, status: 404 };
                    }),
                    localStubs: { libraryFile: initSource, compilerPath: bundled, nodeCommand: process.execPath, extensionRoot: path.resolve(__dirname, '..') }
                });
                const made = loaded.files.get('NEEDSDEP');
                assert(loaded.files.has('DEPLIB') && made && /stIn/.test(JSON.parse(fs.readFileSync(made, 'utf8')).sources[0].source),
                    `a local pack keeps what needs a library whose older pack is missing (${loaded.used}; ${loaded.notes.join(' ')})`);
            } finally {
                /** @type {any} */ (libraryFormat).readLibrary = readArchive;
            }
            const errorsOf = (declaration, stub = initStub) => {
                const program = path.join(cacheDir, 'init-main.st');
                fs.writeFileSync(program, `PROGRAM MAIN\nVAR\n    ${declaration}\nEND_VAR\nEND_PROGRAM\n`);
                const run = spawnSync(process.execPath, [bundled, '--check', '--json', program,
                    '--dialect-file', path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json'),
                    '-L', path.dirname(stub.file)], { encoding: 'utf8', windowsHide: true });
                try {
                    return JSON.parse(run.stdout).diagnostics.filter((d) => d.severity === 'error').map((d) => d.message).join(' | ');
                } catch { return `no report: ${run.stdout}${run.stderr}`; }
            };
            if (initStub.ok) {
                const accepted = errorsOf('fb : FB_Sized(nSize := 8);');
                assert(accepted === '', `an init argument of a stubbed block compiles (${accepted})`);
                const wrong = errorsOf('fb : FB_Sized(nSice := 8);');
                assert(/has no FB_init input 'NSICE'/i.test(wrong), `an init argument the block does not have is an error (${wrong})`);
                const none = errorsOf('fb : FB_Plain(nSize := 8);');
                assert(/has no FB_init method to take init arguments/.test(none), `a block without FB_init takes no init argument (${none})`);
            }
            // The compiler stops at a declaration it cannot parse, and reports what the stub declares after it as undefined
            const ownNames = await stubOf('OwnNames', [
                ['a', TOP, BLOCK, 'FUNCTION_BLOCK FB_File\nVAR\n  nOpen : INT;\n  hFile : SysLib.SysTypes.T_Handle;\nEND_VAR'],
                ['a1', 'a', METHOD, 'METHOD Open : SysLib.T_Result\nVAR_INPUT\n  sName : STRING;\nEND_VAR'],
                ['b', TOP, BLOCK, 'FUNCTION_BLOCK FB_Alerter\nVAR\n  _sink : I_Sink;\nEND_VAR'],
                ['b1', 'b', METHOD, `METHOD FB_init : BOOL\nVAR_INPUT ${flags} itfSink : I_Sink; END_VAR`],
                ['b2', 'b', METHOD, 'METHOD Attach : BOOL\nVAR_INPUT\n  itfOther : OwnNames.I_Sink;\nEND_VAR'],
                ['b4', 'b', METHOD, 'METHOD Text : BOOL\nVAR_IN_OUT CONSTANT\n  sKey : STRING;\nEND_VAR\nVAR_INPUT\n  nLast : INT;\nEND_VAR'],
                ['b3', 'b', METHOD, 'METHOD Detach : BOOL\nVAR_INPUT\n  itfOther : Elsewhere.I_Sink;\nEND_VAR'],
                ['c', TOP, '6654496c-404d-479a-aad2-8551054e5f1e', 'INTERFACE I_Sink'],
                // A variable named like a type the compiler does not know is not that type
                ['GVL_Own', TOP, 'ffbfa93a-b94d-45fc-a329-229860183b1d', 'VAR_GLOBAL\n  Clock : CLOCK;\n  nPlain : INT;\nEND_VAR']
            ]);
            // An array bound that is one of the block's own constants
            const ownBound = await stubOf('OwnBound', [
                ['a', TOP, BLOCK, 'FUNCTION_BLOCK FB_Fifo\nVAR_INPUT\n  aIn : ARRAY[0..n] OF INT;\nEND_VAR\nVAR\n  fifo : ARRAY[0..n] OF DWORD;\n  nPlain : INT;\nEND_VAR\nVAR CONSTANT\n  n : UINT := 5;\n  tUnused : TIME := T#1S;\n  nLost : UINT := F_Any();\nEND_VAR']
            ]);
            assert(ownBound.ok, `a pack builds with a bound that is the block's own constant (${ownBound.note})`);
            if (ownBound.ok) {
                const source = JSON.parse(fs.readFileSync(ownBound.file, 'utf8')).sources.map((s) => s.source).join('\n');
                assert(/VAR CONSTANT\n\s*n : UINT := 5;\n\s*END_VAR/.test(source) && /fifo : ARRAY/.test(source), 'the constant the bound names is kept, no other');
            }
            // TwinCAT takes 16#FFFF in an INT enumeration for its bits, the compiler not
            const wide = await stubOf('WideEnum', [['a', TOP, STRUCTURE, 'TYPE E_Wide :\n(\n  eA := 1,\n  eNone := 16#FFFF,\n  eSame := eA\n) INT;\nEND_TYPE']]);
            assert(wide.ok && /eNone := -1,\n\s*eSame := eA/.test(JSON.parse(fs.readFileSync(wide.file, 'utf8')).sources.map((s) => s.source).join('\n')), `an enumeration value outside its base type is written as the one with its bits (${wide.note})`);
            // An alias with no base is not written, so what uses it cannot stay either
            const noBase = await stubOf('NoBase', [
                ['a', TOP, STRUCTURE, 'TYPE T_Empty : ;\nEND_TYPE'],
                ['b', TOP, BLOCK, 'FUNCTION_BLOCK FB_User\nVAR_INPUT\n  tEmpty : T_Empty;\n  nKept : INT;\nEND_VAR']
            ]);
            assert(noBase.ok, `a pack builds without a type its stub does not write (${noBase.note})`);
            if (noBase.ok) {
                const source = JSON.parse(fs.readFileSync(noBase.file, 'utf8')).sources.map((s) => s.source).join('\n');
                assert(!/T_Empty/.test(source) && /nKept : INT/.test(source), 'only what uses that type is left out');
            }
            assert(ownNames.ok, `a pack builds without the declaration the compiler cannot parse (${ownNames.note})`);
            if (ownNames.ok) {
                const source = JSON.parse(fs.readFileSync(ownNames.file, 'utf8')).sources.map((s) => s.source).join('\n');
                assert(!/hFile|Clock/i.test(source) && /nOpen : INT/.test(source) && /nPlain : INT/.test(source), 'only the variables of an unknown type are left out');
                assert(/_sink : I_Sink;/.test(source) && /itfSink : I_Sink;/.test(source), 'what uses a type the stub declares itself is kept');
                assert(/VAR_IN_OUT CONSTANT\n\s*sKey : STRING;\n\s*END_VAR\n\s*VAR_INPUT\n\s*nLast/.test(source), 'an in-out parameter that takes a literal stays one, in its place');
                assert(/METHOD Attach/.test(source), 'a type qualified with the library\'s own name is kept');
                assert(!/Detach/.test(source), 'a qualified spelling of it that the compiler does not resolve costs only its own use');
                const sink = errorsOf('itf : I_Sink;\n    fb : FB_Alerter(itfSink := itf);', ownNames);
                assert(sink === '', `its FB_init takes the argument (${sink})`);
            }
        } else {
            console.log('[SKIP] no bundled compiler or Node older than 22 (init-argument test)');
        }

        const store = 'C:\\ProgramData\\Beckhoff\\TwinCAT\\PlcEngineering\\Managed Libraries';
        const speech = path.join(store, 'Beckhoff Automation GmbH', 'Tc3_Speech', '1.0.8.0', 'Tc3_Speech.library');
        const compiler = path.join(__dirname, '..', 'resources', 'compiler', 'compiler.cjs');
        if (fs.existsSync(speech) && fs.existsSync(compiler)) {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tctk-local-gen-'));
            const built = [];
            const res = await local.ensureLocalStub('Tc3_Speech', {
                cacheDir: outDir, libraryFile: speech, compilerPath: compiler, nodeCommand: process.execPath,
                extensionRoot: path.resolve(__dirname, '..'), dependencyDirs: [], onBuild: (name) => built.push(name)
            });
            assert(res.ok && res.generated && fs.existsSync(res.file), `ensureLocalStub compiles an installed .library into a local .stlib${res.ok ? '' : ` (${res.note})`}`);
            assert(JSON.stringify(built) === '["Tc3_Speech"]', 'onBuild names the pack when it is generated');
            if (res.ok) {
                const pack = JSON.parse(fs.readFileSync(res.file, 'utf8'));
                assert(pack.manifest.name === 'Tc3_Speech' && Array.isArray(pack.sources), 'the local pack is a .stlib with its manifest and source');
                const meta = JSON.parse(fs.readFileSync(path.join(path.dirname(res.file), 'Tc3_Speech.local.json'), 'utf8'));
                assert(meta.notice === local.LOCAL_STUB_NOTICE, 'the local pack sidecar carries the local-stub notice');
                const docsFile = path.join(path.dirname(res.file), 'Tc3_Speech.docs.json');
                assert(fs.existsSync(docsFile), 'the local pack also writes its <Lib>.docs.json beside the .stlib');
                if (fs.existsSync(docsFile)) {
                    const docs = JSON.parse(fs.readFileSync(docsFile, 'utf8'));
                    const fb = docs.symbols.find((x) => x.name === 'FB_TextToSpeech');
                    assert(docs.notice === local.LOCAL_STUB_NOTICE, 'the local pack docs file carries the local-stub notice');
                    assert(typeof docs.description === 'string' && docs.description.includes('Tc3_Speech') && docs.description.length > 0,
                        `the local docs file carries an automatic library description (${JSON.stringify(docs.description)})`);
                    assert(docs.formatVersion === 1 && docs.library === 'Tc3_Speech' && fb && fb.summary === 'Text to speech function block.',
                        'the local docs file carries the archive comment as the symbol summary');
                    assert(fb && String(fb.declaration).includes('FUNCTION_BLOCK FB_TextToSpeech'), 'the docs symbol carries its ST declaration');
                    writeIndex(outDir, 'https://example.invalid/local-index.json');
                    const cat = await loadCatalog({ cacheDir: outDir, indexUrl: 'https://example.invalid/local-index.json', now: Date.now() });
                    const localLib = cat.libraries.find((l) => l.name === 'Tc3_Speech');
                    const got = localLib ? await cat.docsOf(localLib) : { docs: null };
                    const gotFb = got.docs && got.docs.symbols.find((x) => x.name === 'FB_TextToSpeech');
                    assert(gotFb && gotFb.summary === 'Text to speech function block.', 'the MCP catalog reads the local docs summaries');

                    // Old docs with an empty description are repaired from the existing .stlib and archive
                    // without recompiling, and the repaired description is what the catalogue serves.
                    fs.writeFileSync(docsFile, JSON.stringify({ formatVersion: 1, library: 'Tc3_Speech', description: '', notice: local.LOCAL_STUB_NOTICE, symbols: [] }));
                    const repairedCat = await loadCatalog({ cacheDir: outDir, indexUrl: 'https://example.invalid/local-index.json', mode: 'off', now: Date.now() });
                    const repairedLib = repairedCat.libraries.find((l) => l.name === 'Tc3_Speech');
                    const repairedDocs = repairedLib ? await repairedCat.docsOf(repairedLib) : { docs: null };
                    assert(repairedDocs.docs && repairedDocs.docs.description.includes('Tc3_Speech')
                        && repairedDocs.docs.symbols.some((x) => x.name === 'FB_TextToSpeech'),
                        'the catalogue repairs old local docs with an automatic description without recompiling');
                }
                const genOptions = {
                    cacheDir: outDir, libraryFile: speech, compilerPath: compiler, nodeCommand: process.execPath,
                    extensionRoot: path.resolve(__dirname, '..'), dependencyDirs: []
                };
                built.length = 0;
                const again = await local.ensureLocalStub('Tc3_Speech', { ...genOptions, onBuild: (name) => built.push(name) });
                assert(again.ok && !again.generated, 'a second call reuses the current local pack');
                assert(built.length === 0, 'a reused local pack reports no build');
                const docsAfter = local.localDocsFile('Tc3_Speech', outDir);
                fs.rmSync(docsAfter, { force: true });
                const docsOnly = await local.ensureLocalStub('Tc3_Speech', { ...genOptions, onBuild: (name) => built.push(name) });
                assert(docsOnly.ok && !docsOnly.generated && built.length === 0 && local.localDocsReady('Tc3_Speech', outDir),
                    'a missing docs file is regenerated alone, without recompiling the pack');
                const metaFile = local.localMetaFile('Tc3_Speech', outDir);
                const oldMeta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
                delete oldMeta.notice;
                fs.writeFileSync(metaFile, JSON.stringify(oldMeta, null, 2));
                const forced = await local.ensureLocalStub('Tc3_Speech', { ...genOptions, onBuild: (name) => built.push(name) });
                assert(forced.ok && forced.generated, 'a local pack whose sidecar lacks the notice is regenerated');
                assert(JSON.stringify(built) === '["Tc3_Speech"]', 'a regenerated local pack reports its build');
                assert(JSON.parse(fs.readFileSync(metaFile, 'utf8')).notice === local.LOCAL_STUB_NOTICE, 'the regenerated sidecar carries the notice');

            }
            fs.rmSync(outDir, { recursive: true, force: true });
        } else {
            console.log('[SKIP] no installed Tc3_Speech .library or bundled compiler (generation test)');
        }
    } finally {
        fs.rmSync(cacheDir, { recursive: true, force: true });
    }
    if (errors > 0) {
        console.error(`\n${errors} local-stub assertion(s) failed.`);
        process.exit(1);
    }
    console.log('\nAll local-stub assertions passed.');
})();
