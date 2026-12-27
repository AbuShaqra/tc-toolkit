/**
 * @file test_stub_packs.js
 * @description R23 library stub packs (src/core/stubPacks.js): which libraries a `.plcproj` references, the
 * pack index cached for a day and kept when a refresh fails, SHA-256 checks, a pack's dependencies coming with
 * it, `off` and a custom folder. Then end to end: a POU that uses a library block compiles and its test passes
 * through runProjectTests once a stub pack (built here with the bundled compiler) is served. All fetches are
 * fakes: no network. The end-to-end part skips when g++ is absent. Last, the "PLC Libraries" view's stub
 * definitions (src/core/stubCatalog.js): a library with no local types takes its pack's blocks and types, spelled
 * as the pack's source spells them; one with local types is left alone.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const { stubPackDirs, stubPacksFor, referencedLibraries, stubVersionRelation, stubLibraryVersion, projectVersions, STLIB_FORMATS } = require('../src/core/stubPacks');
const { stlibTypes, withStubTypes, fillTypes, catalogLibraryNames, catalogLibraryVersions } = require('../src/core/stubCatalog');
const { runProjectTests } = require('../src/core/testRunner');
const { resolveGpp, thisMachine } = require('../src/gpp');
const { compilerNode } = require('./_compilerNode');

const ROOT = path.join(__dirname, '..');
const COMPILER = path.join(ROOT, 'resources/compiler/compiler.cjs');
const DIALECT = path.join(ROOT, 'resources/dialects/twincat3.json');
const INDEX_URL = 'https://example.invalid/stubs/releases/latest/download/index.json';

let errors = 0;
function assert(cond, msg) {
    if (cond) {
        console.log(`[PASS] ${msg}`);
        return;
    }
    console.error(`[FAIL] ${msg}`);
    errors++;
}

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

function plcproj(dir, refs, version = '*') {
    const blocks = refs.map((r) => `    <PlaceholderReference Include="${r}">\n      <DefaultResolution>${r}, ${version} (Some Vendor)</DefaultResolution>\n      <Namespace>${r}</Namespace>\n    </PlaceholderReference>`).join('\n');
    const file = path.join(dir, 'Demo.plcproj');
    fs.writeFileSync(file, `<?xml version="1.0" encoding="utf-8"?>\n<Project>\n  <ItemGroup>\n${blocks}\n  </ItemGroup>\n</Project>\n`);
    return file;
}

/** A fake fetch over `files` (url → Buffer); counts the requests. */
function fakeFetch(files) {
    const impl = async (url) => {
        impl.calls.push(String(url));
        const data = files.get(String(url));
        if (impl.offline) throw new Error('getaddrinfo ENOTFOUND');
        if (!data) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
        return { ok: true, status: 200, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
    };
    impl.calls = [];
    impl.offline = false;
    return impl;
}

async function unit() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-stubs-'));
    try {
        const proj = plcproj(temp, ['LibB', 'Unrelated']);
        const refs = referencedLibraries(proj);
        assert(refs.has('LIBB') && refs.has('UNRELATED') && !refs.has('LIBA'), `references read from the .plcproj (${[...refs]})`);

        const packA = Buffer.from('{"formatVersion":1,"manifest":{"name":"LibA"}}');
        const packB = Buffer.from('{"formatVersion":1,"manifest":{"name":"LibB"}}');
        const index = {
            formatVersion: 1, packVersion: '0.1.0',
            libraries: {
                LibA: { file: 'LibA.stlib', sha256: sha(packA), dependencies: [] },
                LibB: { file: 'LibB.stlib', sha256: sha(packB), dependencies: ['LibA'] },
                LibC: { file: 'LibC.stlib', sha256: 'x', dependencies: [] }
            }
        };
        const base = INDEX_URL.replace('index.json', '');
        const files = new Map([[INDEX_URL, Buffer.from(JSON.stringify(index))], [`${base}LibA.stlib`, packA], [`${base}LibB.stlib`, packB]]);
        const fetchImpl = fakeFetch(files);
        const cacheDir = path.join(temp, 'cache');
        const now = 1_000_000_000_000;
        const opts = { cacheDir, indexUrl: INDEX_URL, fetchImpl, now };

        const progress = [];
        const first = await stubPackDirs(proj, { ...opts, onProgress: (event) => progress.push(event) });
        assert(JSON.stringify(first.used) === '["LibA","LibB"]', `a referenced pack comes with its dependency, dependency first (${first.used})`);
        assert(first.dirs.every((d) => fs.existsSync(path.join(d, `${path.basename(d)}.stlib`))), 'one folder per pack, holding only that pack');
        assert(first.notes.length === 0, `no notes on a clean download (${first.notes})`);
        assert(JSON.stringify(progress) === JSON.stringify([
            { phase: 'index' },
            { phase: 'pack', name: 'LibA', current: 1, total: 2 },
            { phase: 'pack', name: 'LibB', current: 2, total: 2 }
        ]), `progress reports the index and each pack fetched (${JSON.stringify(progress)})`);
        const throwing = await stubPackDirs(proj, { ...opts, cacheDir: fs.mkdtempSync(path.join(temp, 'throw')), onProgress: () => { throw new Error('indicator broke'); } });
        assert(throwing.used.length === 2, 'a progress listener that throws never fails the download');

        fetchImpl.calls.length = 0;
        const quiet = [];
        const second = await stubPackDirs(proj, { ...opts, now: now + 60_000, onProgress: (event) => quiet.push(event) });
        assert(fetchImpl.calls.length === 0 && second.used.length === 2, `a second run within a day fetches nothing (${fetchImpl.calls})`);
        assert(quiet.length === 0, `no progress is reported when everything is cached (${JSON.stringify(quiet)})`);

        fetchImpl.offline = true;
        const offline = await stubPackDirs(proj, { ...opts, now: now + 2 * 24 * 3600 * 1000 });
        assert(offline.used.length === 2 && /using the cached one/.test(offline.notes.join(' ')), `offline after a day: cached index and packs, with a note (${offline.notes})`);
        fetchImpl.offline = false;

        fs.writeFileSync(path.join(offline.dirs[1], 'LibB.stlib'), 'tampered');
        const healedProgress = [];
        const healed = await stubPackDirs(proj, { ...opts, now: now + 60_000, onProgress: (event) => healedProgress.push(event) });
        assert(fs.readFileSync(path.join(healed.dirs[1], 'LibB.stlib')).equals(packB), 'a cached pack that no longer matches its SHA-256 is downloaded again');
        assert(JSON.stringify(healedProgress) === JSON.stringify([{ phase: 'pack', name: 'LibB', current: 1, total: 1 }]),
            `only the pack actually fetched is counted in the step (${JSON.stringify(healedProgress)})`);

        files.set(`${base}LibB.stlib`, Buffer.from('not the indexed bytes'));
        fs.rmSync(path.join(cacheDir, '0.1.0', 'LibB'), { recursive: true });
        const bad = await stubPackDirs(proj, { ...opts, now: now + 60_000 });
        assert(!bad.used.includes('LibB') && /does not match the pack index/.test(bad.notes.join(' ')), `a download that does not match the index is refused (${bad.notes})`);

        const off = await stubPackDirs(proj, { ...opts, mode: 'off' });
        assert(off.dirs.length === 0, '`off` passes no packs');

        const own = path.join(temp, 'own');
        fs.mkdirSync(own);
        fs.writeFileSync(path.join(own, 'Mine.stlib'), '{}');
        const folder = await stubPackDirs(proj, { ...opts, folder: own });
        assert(folder.dirs.length === 1 && folder.dirs[0] === own && folder.used[0] === 'Mine', 'a custom folder is passed as it is, instead of downloading');

        // R33: the virtual Tc3_GlobalTypes_* packs are taken from the index even when the project references
        // nothing, and reach a test run's -L folders (testRunner passes these `dirs` as `libraryDirs`).
        const virtualPack = Buffer.from('{"formatVersion":1,"manifest":{"name":"Tc3_GlobalTypes_Global"}}');
        const virtualIndex = { formatVersion: 1, packVersion: '0.1.3', libraries: {
            Tc3_GlobalTypes_Global: { file: 'Tc3_GlobalTypes_Global.stlib', sha256: sha(virtualPack), dependencies: [] },
            LibA: { file: 'LibA.stlib', sha256: sha(packA), dependencies: [] } } };
        const virtualFiles = new Map([
            [INDEX_URL, Buffer.from(JSON.stringify(virtualIndex))],
            [`${base}Tc3_GlobalTypes_Global.stlib`, virtualPack],
            [`${base}LibA.stlib`, packA]
        ]);
        const noRefsDir = path.join(temp, 'norefs');
        fs.mkdirSync(noRefsDir);
        const noRefs = plcproj(noRefsDir, []);

        const empty = await stubPacksFor(new Set(), { cacheDir: path.join(temp, 'v1'), indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(virtualFiles) });
        assert(JSON.stringify(empty.used) === '["Tc3_GlobalTypes_Global"]' && empty.dirs.length === 1,
            `with no reference at all, the virtual type-system pack is still passed (${empty.used})`);
        assert(empty.files.get('TC3_GLOBALTYPES_GLOBAL') === path.join(empty.dirs[0], 'Tc3_GlobalTypes_Global.stlib'),
            'the virtual pack reaches `files` with its own .stlib path');
        const virtualRun = await stubPackDirs(noRefs, { cacheDir: path.join(temp, 'v2'), indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(virtualFiles) });
        assert(virtualRun.dirs.length === 1 && /Tc3_GlobalTypes_Global$/.test(virtualRun.dirs[0]),
            `a test run passes the virtual pack's folder for -L, with no .plcproj reference (${virtualRun.dirs})`);
        const virtualOff = await stubPackDirs(noRefs, { cacheDir: path.join(temp, 'v3'), indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(virtualFiles), mode: 'off' });
        assert(virtualOff.dirs.length === 0 && virtualOff.used.length === 0, '`off` still passes nothing, virtual pack or not');
        const virtualFolder = await stubPackDirs(noRefs, { cacheDir: path.join(temp, 'v4'), indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(virtualFiles), folder: own });
        assert(virtualFolder.dirs.length === 1 && virtualFolder.used[0] === 'Mine', 'a custom folder still passes exactly its own .stlib files');
        const referencedOnly = await stubPacksFor(new Set(['LIBA']), { cacheDir: path.join(temp, 'v5'), indexUrl: INDEX_URL, now,
            fetchImpl: fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(index))], [`${base}LibA.stlib`, packA]])) });
        assert(JSON.stringify(referencedOnly.used) === '["LibA"]' && !referencedOnly.used.some((name) => /^Tc3_GlobalTypes_/i.test(name)),
            'an index with no virtual pack behaves exactly as before');
        const noVirtualFetch = fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(index))]]));
        const noVirtual = await stubPacksFor(new Set(), { cacheDir: path.join(temp, 'v6'), indexUrl: INDEX_URL, now, fetchImpl: noVirtualFetch });
        assert(noVirtual.dirs.length === 0 && noVirtual.used.length === 0 && noVirtual.files.size === 0 && noVirtual.notes.length === 0,
            'no references and no virtual pack in the index: nothing is selected, with no note');
        assert(noVirtualFetch.calls.length === 1 && noVirtualFetch.calls[0] === INDEX_URL, 'the empty case still loads the index');

        const cyclic = { formatVersion: 1, packVersion: '0.1.1', libraries: {
            LibA: { file: 'LibA.stlib', sha256: sha(packA), dependencies: ['LibB', 'LibA'] },
            LibB: { file: 'LibB.stlib', sha256: sha(packB), dependencies: ['LibA'] } } };
        const loop = await stubPackDirs(proj, { cacheDir: path.join(temp, 'c3'), indexUrl: INDEX_URL, now,
            fetchImpl: fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(cyclic))], [`${base}LibA.stlib`, packA], [`${base}LibB.stlib`, packB]])) });
        assert(loop.used.length === 2, `a dependency cycle in the index (and a self-dependency) neither loops nor drops a pack (${loop.used})`);

        // The pack formats: each one the bundled compiler reads is used, so a new compiler's formats are not missed.
        const reads = /if \(((?:obj\.formatVersion !== \d+(?: && )?)+)\)/.exec(fs.readFileSync(COMPILER, 'utf8'));
        assert(!!reads && [...reads[1].matchAll(/\d+/g)].join() === STLIB_FORMATS.join(), `the formats used are those the bundled compiler reads (${reads && reads[1]})`);
        const formats = async (a, b, complete = true, unserved = '') => {
            const of = { formatVersion: 1, packVersion: '0.1.2', libraries: {
                LibA: { file: 'LibA.stlib', sha256: sha(packA), dependencies: [], stlibFormatVersion: a },
                LibB: { file: 'LibB.stlib', sha256: sha(packB), dependencies: ['LibA', 'LibC'], stlibFormatVersion: b },
                LibC: { file: 'LibB.stlib', sha256: sha(packB), dependencies: ['LibB'] } } };
            const served = new Map([[INDEX_URL, Buffer.from(JSON.stringify(of))], [`${base}LibA.stlib`, packA], [`${base}LibB.stlib`, packB]]);
            served.delete(`${base}${unserved}`);
            return stubPacksFor(new Set(['LIBB']), { cacheDir: fs.mkdtempSync(path.join(temp, 'f')), indexUrl: INDEX_URL, now, complete, fetchImpl: fakeFetch(served) });
        };
        for (const f of STLIB_FORMATS) {
            const r = await formats(f, f);
            assert(r.used.length === 3 && r.notes.length === 0, `a pack of format ${f} is used (${r.used})`);
        }
        const newer = await formats(99, 1);
        assert(newer.used.length === 0 && newer.notes.length === 3 && /LibA is not used, because this version of TC Toolkit does not read its pack's format/.test(newer.notes[0]) && /LibB is not used, because it needs LibA/.test(newer.notes.join(' ')),
            `a pack of an unknown format is left out with a note, and so are the libraries that need it (${newer.notes.join(' ')})`);
        const failed = await formats(1, 1, true, 'LibA.stlib');
        assert(failed.used.length === 0 && failed.dirs.length === 0 && failed.files.size === 0 && /LibA is not available \(HTTP 404/.test(failed.notes[0]), `a library is left out of a test run when a pack it needs fails to download (${failed.notes.join(' ')})`);
        const editor = await formats(99, 1, false);
        assert(editor.used.length === 2 && editor.dirs.length === 2 && editor.notes.length === 1, `the editor keeps a library whose needed pack is missing: it compiles nothing (${editor.used})`);
        const run = await stubPackDirs(proj, { cacheDir: path.join(temp, 'c6'), indexUrl: INDEX_URL, now,
            fetchImpl: fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(index))], [`${base}LibB.stlib`, packB]])) });
        assert(!run.used.includes('LibB') && run.notes.some((n) => /LibB is not used, because it needs LibA/.test(n)), `stubPackDirs, which test runs use, applies that (${run.notes.join(' ')})`);

        // The library version a pack describes (index `libraryVersion`, optional).
        const versioned = { ...index, libraries: { ...index.libraries, LibB: { ...index.libraries.LibB, libraryVersion: '3.3.75.0' } } };
        const at = async (version) => (await stubPackDirs(plcproj(temp, ['LibB'], version), { cacheDir: path.join(temp, 'c5'), indexUrl: INDEX_URL, now,
            fetchImpl: fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(versioned))], [`${base}LibA.stlib`, packA], [`${base}LibB.stlib`, packB]])) })).notes.join(' ');
        const older = await at('3.3.40.0');
        assert(/another version/.test(older) && /LibB \(stub 3\.3\.75\.0, project 3\.3\.40\.0\)/.test(older), `a run says when a stub describes another version than the project pins (${older})`);
        assert(await at('3.3.75') === '' && await at('*') === '', 'the same version, or the latest installed, gives no note');
        const cases = [['3.3.75.0', '3.3.75', 'same'], ['3.4', '3.3', 'other'], ['*', '3.3', 'latest'], ['newest', '3.3', 'latest'], ['3.3', '', 'unknown'], ['', '3.3', 'unknown'], ['3.3.40.0-rc1', '3.3.75.0', 'unknown'], ['4.0.0.0.1', '4.0.0.0', 'unknown']];
        assert(cases.every(([p, s, want]) => stubVersionRelation(p, s) === want), 'only two concrete versions are called the same or different');
        assert([{ toString: 1, valueOf: 1 }, 3.3, ['3.3.75.0'], '9'.repeat(400)].every((v) => stubLibraryVersion({ libraryVersion: v }) === ''), 'a malformed version in the index is ignored, and does not throw');
        const overridden = async (resolution) => {
            const file = plcproj(temp, ['LibB'], '3.3.75.0');
            fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('</Project>', `<ItemGroup><PlaceholderResolution Include="LibB"><Resolution>${resolution}</Resolution></PlaceholderResolution></ItemGroup></Project>`));
            return (await stubPackDirs(file, { cacheDir: path.join(temp, 'c5'), indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(new Map()) })).notes.join(' ');
        };
        assert(/project 3\.3\.40\.0/.test(await overridden('LibB, 3.3.40.0 (Acme)')), 'the project\'s own resolution decides the version');
        await overridden('MyFork, 8.0.0 (Acme)');
        assert(referencedLibraries(path.join(temp, 'Demo.plcproj')).has('MYFORK'), 'the library the project puts in its place is referenced too, as the editor has it');
        assert(await overridden('MyFork, 8.0.0 (Acme)') === '', 'the version of another library, put in its place, is not compared');
        assert(stubLibraryVersion({ libraryVersion: '**3**' }) === '' && stubLibraryVersion({}) === '' && stubLibraryVersion(null) === '', 'a version the index does not give, or not as a version, is not shown');
        // A library with a pack for each of several versions (index `olderVersions`): the project's version decides.
        const packOld = Buffer.from('{"formatVersion":1,"manifest":{"name":"LibB","version":"old"}}');
        const packC = Buffer.from('{"formatVersion":1,"manifest":{"name":"LibC"}}');
        const oldEntry = { libraryVersion: '3.3.40.0', file: 'LibB.3.3.40.0.LibB.stlib', sha256: sha(packOld), dependencies: [], stlibFormatVersion: 1 };
        const several = (extra) => ({ ...versioned, libraries: { ...versioned.libraries, LibB: { ...versioned.libraries.LibB, olderVersions: [{ ...oldEntry, ...extra }] },
            LibC: { file: 'LibC.stlib', sha256: sha(packC), dependencies: ['LibB'], stlibFormatVersion: 1 } } });
        const pick = async (cache, libs, version, extra = {}) => stubPackDirs(plcproj(temp, libs, version), { cacheDir: path.join(temp, cache), indexUrl: INDEX_URL, now,
            fetchImpl: fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(several(extra)))], [`${base}LibA.stlib`, packA], [`${base}LibB.stlib`, packB], [`${base}LibC.stlib`, packC], [`${base}${oldEntry.file}`, packOld]])) });
        const content = (result) => fs.readFileSync(path.join(result.dirs[result.used.indexOf('LibB')], 'LibB.stlib')).toString();
        let chosen = await pick('older1', ['LibB'], '3.3.40');
        assert(content(chosen) === packOld.toString() && chosen.notes.length === 0, `the pack of the version the project pins is used, without a note (${chosen.notes.join(' ')})`);
        assert(!chosen.used.includes('LibA'), 'with the dependencies of that version');
        const newestToo = await pick('older1', ['LibB'], '3.3.75.0');
        assert(content(newestToo) === packB.toString() && content(chosen) === packOld.toString(), 'both versions stay in the cache side by side');
        assert(content(await pick('older1', ['LibB'], '*')) === packB.toString(), 'the latest installed takes the newest pack');
        chosen = await pick('older1', ['LibB'], '3.3.50.0');
        assert(content(chosen) === packB.toString() && /stub 3\.3\.75\.0, project 3\.3\.50\.0/.test(chosen.notes.join(' ')), 'a version without a pack takes the newest, with the note');
        chosen = await pick('older2', ['LibC', 'LibB'], '3.3.40.0', { conflictsWith: ['LibC'] });
        assert(content(chosen) === packB.toString() && chosen.used.includes('LibC') && /stub 3\.3\.75\.0, project 3\.3\.40\.0/.test(chosen.notes.join(' ')), `beside a pack it cannot be loaded with, the newest is used, with the note (${chosen.notes.join(' ')})`);
        assert(content(await pick('older3', ['LibB'], '3.3.40.0', { conflictsWith: ['LibC'] })) === packOld.toString(), 'and the older one where that pack is not loaded');
        assert(content(await pick('older4', ['LibB'], '3.3.40.0', { stlibFormatVersion: 99 })) === packB.toString(), 'an older pack of a format the compiler does not read is not used');
        for (const [n, olderVersions] of ['x', [null, 3, { libraryVersion: '../..' }]].entries()) {
            const malformed = { ...versioned, libraries: { ...versioned.libraries, LibB: { ...versioned.libraries.LibB, olderVersions } } };
            const got = await stubPackDirs(plcproj(temp, ['LibB'], '3.3.40.0'), { cacheDir: path.join(temp, `malformed${n}`), indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(malformed))], [`${base}LibA.stlib`, packA], [`${base}LibB.stlib`, packB]])) });
            assert(content(got) === packB.toString(), 'a malformed list of older versions is ignored');
        }
        // What is loaded decides, whatever brings it: a dependency, the packs always loaded, a local pack, another choice dropped.
        const lib = (name, dependencies = [], extra = {}) => ({ libraryVersion: '2.0.0.0', file: `${name}.stlib`, sha256: sha(Buffer.from(name)), dependencies, stlibFormatVersion: 1, ...extra });
        const old = (name, conflictsWith, dependencies = []) => ({ libraryVersion: '1.0.0.0', file: `${name}.old.stlib`, sha256: sha(Buffer.from(`${name} old`)), dependencies, stlibFormatVersion: 1, conflictsWith });
        let world = 0;
        const load = async (libraries, libs, { missing = [], prepare = () => {}, version = '1.0.0.0' } = {}) => {
            const packCache = path.join(temp, `world${world++}`);
            prepare(packCache);
            const served = new Map([[INDEX_URL, Buffer.from(JSON.stringify({ formatVersion: 1, packVersion: '9.0.0', platform: 'twincat3', libraries }))]]);
            for (const name of Object.keys(libraries)) {
                served.set(`${base}${name}.stlib`, Buffer.from(name));
                served.set(`${base}${name}.old.stlib`, Buffer.from(`${name} old`));
            }
            for (const file of missing) served.delete(`${base}${file}`);
            const got = await stubPackDirs(plcproj(temp, libs, version), { cacheDir: packCache, indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(served) });
            return { ...got, of: (name) => (got.used.includes(name) ? fs.readFileSync(path.join(got.dirs[got.used.indexOf(name)], `${name}.stlib`)).toString() : 'not loaded') };
        };
        let got = await load({ B: lib('B', [], { olderVersions: [old('B', ['C'])] }), C: lib('C'), D: lib('D', ['C']) }, ['B', 'D']);
        assert(got.of('B') === 'B' && got.of('C') === 'C', `a conflicting pack that comes as a dependency counts (${got.used})`);
        got = await load({ B: lib('B', [], { olderVersions: [old('B', ['Tc3_GlobalTypes_X'])] }), Tc3_GlobalTypes_X: lib('Tc3_GlobalTypes_X') }, ['B']);
        assert(got.of('B') === 'B', 'so does one that is always loaded');
        got = await load({ B: lib('B', ['C'], { olderVersions: [old('B', ['A'])] }), C: lib('C'), A: lib('A'), E: lib('E', [], { olderVersions: [old('E', ['C'])] }) }, ['A', 'B', 'E']);
        assert(got.of('B') === 'B' && got.of('E') === 'E', 'one that comes in only because another older pack was dropped counts too');
        got = await load({ B: lib('B', [], { olderVersions: [old('B', ['C'])] }), C: lib('C') }, ['B', 'MyLocal'], { prepare: (packCache) => {
            fs.mkdirSync(path.join(packCache, 'local', 'MyLocal'), { recursive: true });
            fs.writeFileSync(path.join(packCache, 'local', 'MyLocal', 'MyLocal.stlib'), JSON.stringify({ formatVersion: 1, manifest: { name: 'MyLocal' }, dependencies: [{ name: 'C' }] }));
        } });
        assert(got.used.includes('MyLocal') && got.of('C') === 'C' && got.of('B') === 'B', `and one that a local pack needs (${got.used})`);
        got = await load({ B: lib('B', [], { olderVersions: [old('B', [])] }), D: lib('D', ['B']) }, ['B', 'D'], { missing: ['B.old.stlib'] });
        assert(got.of('B') === 'B' && got.used.includes('D') && /stub 2\.0\.0\.0, project 1\.0\.0\.0/.test(got.notes.join(' ')), `an older pack that cannot be fetched gives way to the newest, with the note (${got.notes.join(' ')})`);
        got = await load({ A: lib('A'), B: lib('B', ['A'], { olderVersions: [old('B', [], ['A'])] }) }, ['A', 'B']);
        assert(got.used.join() === 'B,A' && got.of('B') === 'B old' && got.of('A') === 'A', `an older pack comes first: the compiler takes the first pack's of two declarations with one name (${got.used})`);
        const unversioned = lib('B', [], { olderVersions: [old('B', [])] });
        delete unversioned.libraryVersion;
        assert((await load({ B: unversioned }, ['B'])).of('B') === 'B old', 'an older pack is used also where the index does not say the newest version');
        const marked = await load({ B: lib('B', [], { olderVersion: true }) }, ['B'], { missing: ['B.stlib'] });
        assert(!marked.used.includes('B') && marked.notes.length > 0, 'an index that uses our own mark on a newest pack does not make the loading go on for ever');
        const twice = plcproj(temp, ['B'], '1.0.0.0');
        fs.writeFileSync(twice, fs.readFileSync(twice, 'utf8').replace('</Project>', '<ItemGroup><LibraryReference Include="B,2.0.0.0,Some Vendor"><Namespace>B2</Namespace></LibraryReference></ItemGroup></Project>'));
        assert(JSON.stringify(projectVersions(twice)) === '[["B","1.0.0.0"],["B","2.0.0.0"]]', `a library referenced in two versions gives both (${JSON.stringify(projectVersions(twice))})`);
        const pinned = (...list) => catalogLibraryVersions(list.map(([title, version]) => ({ title, include: title, namespace: title, version })));
        assert([...pinned(['LibB', '3.3.40.0'], ['LibA', '*'])].join(' ') === 'LIBB,3.3.40.0 LIBA,*', 'the versions of a catalog');
        assert(!pinned(['LibB', '3.3.40.0'], ['LibB', '3.3.75.0']).has('LIBB') && pinned(['LibB', '3.3.40.0'], ['LibB', '3.3.40']).has('LIBB'), 'projects that pin different versions share one view: it shows the newest');
        const versions = (await stubPacksFor(new Set(['LIBB']), { cacheDir: path.join(temp, 'c5'), indexUrl: INDEX_URL, now, fetchImpl: fakeFetch(new Map()) })).versions;
        assert(versions.get('LIBB') === '3.3.75.0' && !versions.has('LIBA'), 'stubPacksFor gives the versions the index knows');
        plcproj(temp, ['LibB', 'Unrelated']);

        const foreign = { ...index, platform: 'other' };
        const other = await stubPackDirs(proj, { cacheDir: path.join(temp, 'c4'), indexUrl: INDEX_URL, now,
            fetchImpl: fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(foreign))], [`${base}LibA.stlib`, packA], [`${base}LibB.stlib`, packB]])) });
        assert(other.used.length === 0 && /not TwinCAT 3/.test(other.notes.join(' ')), `an index of another platform is not used (${other.notes})`);

        const none = await stubPackDirs(proj, { cacheDir: path.join(temp, 'c2'), indexUrl: INDEX_URL, fetchImpl: fakeFetch(new Map()), now });
        assert(none.dirs.length === 0 && /running without library stubs/.test(none.notes.join(' ')), 'no index and no cache: the run goes on without stubs, with a note');
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

const POU = `<?xml version="1.0" encoding="utf-8"?>
<TcPlcObject Version="1.1.0.1">
  <POU Name="FB_User" Id="{6d1c2f4e-1a2b-4c3d-9e8f-0a1b2c3d4e5f}" SpecialFunc="None">
    <Declaration><![CDATA[FUNCTION_BLOCK FB_User
VAR_OUTPUT
    bIdle : BOOL;
END_VAR
VAR
    axis : DemoLib.ST_DemoRef;
    demo : DemoLib.FB_Demo;
END_VAR]]></Declaration>
    <Implementation>
      <ST><![CDATA[demo(bExecute := TRUE, stRef := axis);
bIdle := NOT demo.bBusy;]]></ST>
    </Implementation>
  </POU>
</TcPlcObject>
`;

const DEMO_LIB = `FUNCTION F_DemoState : INT
VAR_INPUT
    nId : UDINT;
END_VAR
END_FUNCTION

TYPE ST_DemoRef :
STRUCT
    nId : UDINT;
END_STRUCT
END_TYPE

FUNCTION_BLOCK FB_Demo
VAR_INPUT
    bExecute : BOOL;
END_VAR
VAR_OUTPUT
    bBusy : BOOL;
END_VAR
VAR_IN_OUT
    stRef : ST_DemoRef;
END_VAR
END_FUNCTION_BLOCK
`;

const CATALOG_LIB = `TYPE E_DemoMode : (eIdle := 0, eRun := 5); END_TYPE

FUNCTION F_DemoAdd : DINT
VAR_INPUT
    nA : DINT;
    nB : DINT;
END_VAR
F_DemoAdd := nA + nB;
END_FUNCTION
`;

async function catalog() {
    const node = await compilerNode();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-stubs-cat-'));
    try {
        const libSrc = path.join(temp, 'DemoLib.st');
        const built = path.join(temp, 'built');
        fs.writeFileSync(libSrc, DEMO_LIB + CATALOG_LIB);
        const lib = childProcess.spawnSync(node, [COMPILER, '--compile-lib', libSrc, '-o', built, '--lib-name', 'DemoLib', '--lib-version', '0.3.0', '--dialect-file', DIALECT], { encoding: 'utf8' });
        assert(lib.status === 0, `the catalog demo library compiles (${lib.stdout}${lib.stderr})`);
        const stlib = path.join(built, 'DemoLib.stlib');
        const types = stlibTypes(JSON.parse(fs.readFileSync(stlib, 'utf8')));
        const byName = new Map(types.map((t) => [t.name, t]));
        const fb = byName.get('FB_Demo');
        assert(fb && fb.kind === 'fb' && JSON.stringify(fb.members) === JSON.stringify([
            { name: 'bExecute', type: 'BOOL', scope: 'VAR_INPUT' }, { name: 'bBusy', type: 'BOOL', scope: 'VAR_OUTPUT' },
            { name: 'stRef', type: 'ST_DemoRef', scope: 'VAR_IN_OUT' }]),
            `an FB keeps its source spelling and its pins in VAR_INPUT / VAR_OUTPUT / VAR_IN_OUT order (${JSON.stringify(fb)})`);
        assert(byName.get('ST_DemoRef')?.kind === 'struct' && byName.get('ST_DemoRef')?.members[0]?.name === 'nId', 'a struct and its fields');
        const en = byName.get('E_DemoMode');
        assert(en?.kind === 'enum' && en.members.map((m) => `${m.name}=${m.type}`).join(',') === 'eIdle=0,eRun=5', `an enum and its values (${JSON.stringify(en)})`);
        const fn = byName.get('F_DemoAdd');
        assert(fn?.kind === 'function' && fn.returnType === 'DINT' && fn.members.length === 2, `a function, its return type and inputs (${JSON.stringify(fn)})`);

        const entries = [
            { namespace: 'DemoLib', title: 'DemoLib', include: 'DemoLib', types: [] },
            { namespace: 'Other', title: 'Other', types: [] },
            { namespace: 'Local', title: 'DemoLib', exported: true, types: [{ name: 'FB_Demo', kind: 'fb', members: [], methods: [], properties: [] },
                { name: 'ST_DemoRef', kind: 'opaque', members: [], methods: [], properties: [] }] },
            { namespace: 'Part', title: 'DemoLib', types: [
                { name: 'FromTmc', kind: 'fb', members: [], methods: [], properties: [] },
                { name: 'fb_demo', kind: 'opaque', members: [], methods: [], properties: [] },
                { name: 'ST_DemoRef', kind: 'struct', members: [{ name: 'nReal', type: 'LINT' }], methods: [], properties: [] },
                { name: 'E_DemoMode', kind: 'struct', members: [], methods: [], properties: [] }] }
        ];
        const before = JSON.stringify(entries);
        const names = catalogLibraryNames(entries);
        assert(names.has('DEMOLIB') && names.has('OTHER') && names.has('PART') && names.has('LOCAL'), `every library asks for its pack (${[...names]})`);
        const packs = await stubPacksFor(names, { folder: built });
        assert(packs.files.get('DEMOLIB') === stlib, 'a custom folder maps each pack name to its file');
        const filled = withStubTypes(entries, packs.files);
        assert(filled[0].types.length === types.length && filled[0].stub?.packVersion === '0.3.0' && filled[0].stub.partial === false, `an untyped library takes its pack's types, marked as stubs (${JSON.stringify(filled[0].stub)})`);
        assert(filled[0].stub.libraryVersion === '' && withStubTypes(entries, packs.files, new Map([['DEMOLIB', '2.1.0.0']]))[0].stub.libraryVersion === '2.1.0.0', 'the library version a stub describes comes along when it is known');
        assert(filled[1] === entries[1], 'a library with no pack is left as it was');
        const [exportedFb, exportedStruct] = filled[2].types;
        assert(filled[2].types.length === 2 && exportedFb === entries[2].types[0], 'a library XAE exported gets no new types, and no parameters for a block (none is a fact there)');
        assert(exportedStruct.kind === 'struct' && exportedStruct.stub === 'part' && exportedStruct.members[0].name === 'nId' && exportedStruct.members[0].stub === true,
            'but the struct fields the export cannot carry are filled, each marked');
        const part = new Map(filled[3].types.map((t) => [t.name, t]));
        assert(filled[3].stub?.partial === true && part.get('F_DemoAdd')?.stub === 'all', 'a partly known library gets the types it lacks, each marked as a stub');
        assert(part.get('fb_demo')?.stub === 'part' && part.get('fb_demo').kind === 'fb' && part.get('fb_demo').members.length === 3 && !part.has('FB_Demo'),
            'a type known by name only is completed, not listed twice');
        assert(part.get('ST_DemoRef') === entries[3].types[2] && part.get('FromTmc') === entries[3].types[0], 'a known definition is never changed by its stub');
        assert(part.get('E_DemoMode') === entries[3].types[3], 'the same name for another kind of type is left alone');
        assert(JSON.stringify(entries) === before, 'the catalog passed in is not modified');
        const fill = (local, stub) => fillTypes([local], [stub], false).types[0];
        assert(fill({ name: 'T_Id', kind: 'opaque', members: [] }, { name: 'T_Id', kind: 'opaque', members: [], returnType: 'STRING(23)' }).returnType === 'STRING(23)', 'an alias known by name gets the type it stands for');
        const block = fill({ name: 'MC_X', kind: 'pou', members: [] }, { name: 'MC_X', kind: 'fb', members: [{ name: 'a', type: 'INT' }], methods: [], extendsType: 'MC_Base' });
        assert(block.kind === 'fb' && block.members.length === 1 && block.extendsType === 'MC_Base', 'a POU of unknown kind becomes what the stub says, with its base');
        const methods = withStubTypes([{ namespace: 'M', title: 'M', types: [{ name: 'FB_M', kind: 'fb', members: [{ name: 'a', type: 'INT' }],
            methods: [{ name: 'Run' }, { name: 'Own', params: [], returnType: 'INT' }], properties: [] }] }],
        new Map([['M', writeStlib(temp, { functionBlocks: [{ name: 'FB_M', inputs: [], outputs: [], inouts: [], methods: [
            { name: 'RUN', returnType: 'BOOL', parameters: [{ name: 'N', type: 'INT', direction: 'input' }] },
            { name: 'OWN', returnType: 'BOOL', parameters: [{ name: 'X', type: 'INT', direction: 'input' }] }] }] })]]));
        const [run, own] = methods[0].types[0].methods;
        assert(run.params?.length === 1 && run.returnType === 'BOOL' && run.stub === true && !own.stub && own.params.length === 0 && own.returnType === 'INT',
            `a method known by name only gets its parameters; a known one keeps its own (${JSON.stringify([run, own])})`);
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

/** A minimal `.stlib` with this manifest. @returns {string} Its path. */
function writeStlib(dir, manifest) {
    const file = path.join(dir, 'Minimal.stlib');
    fs.writeFileSync(file, JSON.stringify({ formatVersion: 1, manifest: { version: '1.0.0', ...manifest }, sources: [] }));
    return file;
}

async function endToEnd() {
    const node = await compilerNode();
    const gpp = resolveGpp({ configured: '', ...thisMachine() });
    if (gpp.ok !== true) {
        console.log('[SKIP] no usable g++: the end-to-end stub run is a local gate');
        return;
    }
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-stubs-e2e-'));
    try {
        const libSrc = path.join(temp, 'DemoLib.st');
        const built = path.join(temp, 'built');
        fs.writeFileSync(libSrc, DEMO_LIB);
        const lib = childProcess.spawnSync(node, [COMPILER, '--compile-lib', libSrc, '-o', built, '--lib-name', 'DemoLib', '--dialect-file', DIALECT], { encoding: 'utf8' });
        assert(lib.status === 0, `the demo stub library compiles (${lib.stdout}${lib.stderr})`);
        const pack = fs.readFileSync(path.join(built, 'DemoLib.stlib'));
        const index = { formatVersion: 1, packVersion: '0.1.0', libraries: { DemoLib: { file: 'DemoLib.stlib', sha256: sha(pack), dependencies: [] } } };
        const fetchImpl = fakeFetch(new Map([[INDEX_URL, Buffer.from(JSON.stringify(index))], [INDEX_URL.replace('index.json', 'DemoLib.stlib'), pack]]));

        const project = path.join(temp, 'Demo');
        fs.mkdirSync(project);
        const proj = plcproj(project, ['DemoLib']);
        const pou = path.join(project, 'FB_User.TcPOU');
        fs.writeFileSync(pou, POU);
        const testFile = path.join(project, 'FB_User.test.st');
        fs.writeFileSync(testFile, "TEST 'the stub block does nothing'\n    VAR fb : FB_User; END_VAR\n    fb();\n    ASSERT_TRUE(fb.bIdle);\nEND_TEST\n");
        const run = (libraryStubs) => runProjectTests({ dir: project, plcprojPath: proj, objectFiles: new Map([[pou, pou]]) }, [testFile], {
            extensionRoot: ROOT, compilerPath: COMPILER, nodePath: node, gppPath: gpp.path, timeoutMs: 180000, libraryStubs
        });

        const without = await run({ mode: 'off' });
        assert(without.result.exitCode !== 0 && JSON.stringify(without.result.report?.diagnostics ?? []).includes('DemoLib'),
            `without stubs, the POU that uses the library does not compile (${JSON.stringify(without.result.report?.diagnostics ?? []).slice(0, 200)})`);

        const withStubs = await run({ cacheDir: path.join(temp, 'cache'), indexUrl: INDEX_URL, fetchImpl });
        assert(withStubs.result.exitCode === 0 && withStubs.result.report?.summary?.passed === 1,
            `with the stub pack, the test compiles and passes (${withStubs.result.exitCode}; ${JSON.stringify(withStubs.result.report?.summary)}; ${withStubs.result.stderr.slice(0, 300)})`);
        // Fork fc11f627: a test may choose what a library's function returns; the mock ends with its test
        fs.writeFileSync(testFile, ['TEST \'mocked\'', '    MOCK_FUNCTION F_DemoState RETURNS 7;', '    ASSERT_EQ(F_DemoState(nId := 1), 7);', '    ASSERT_EQ(DemoLib.F_DemoState(nId := 1), 7);', 'END_TEST',
            'TEST \'by its library\'', '    MOCK_FUNCTION DemoLib.F_DemoState RETURNS 8;', '    ASSERT_EQ(F_DemoState(nId := 1), 8);', 'END_TEST',
            'TEST \'a stub again\'', '    ASSERT_EQ(F_DemoState(nId := 1), 0);', 'END_TEST', ''].join('\n'));
        const mocked = await run({ cacheDir: path.join(temp, 'cache'), indexUrl: INDEX_URL, fetchImpl });
        assert(mocked.result.report?.summary?.passed === 3, `MOCK_FUNCTION replaces a library's function for its test (${JSON.stringify(mocked.result.report)?.slice(0, 500)}; ${mocked.result.stderr.slice(0, 300)})`);
        assert(withStubs.notes.includes('Library stubs: DemoLib.'), `the run says which stubs it used (${withStubs.notes})`);
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

(async () => {
    await unit();
    await endToEnd();
    await catalog();
    if (errors > 0) {
        console.error(`\n${errors} failure(s)`);
        process.exit(1);
    }
    console.log('\nAll stub pack checks passed.');
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
