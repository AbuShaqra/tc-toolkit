/**
 * @file core/stubPacks.js
 * @description Library stub packs for unit test runs (R23). A test run compiles the project's objects, and a
 * POU that uses a vendor library block (`AXIS_REF`, `MC_Power` …) does not compile without that library's
 * declarations. A stub pack is one compiled `.stlib` per library: every type and block of the library with
 * empty bodies, named as the library names them. This module finds the libraries a
 * `.plcproj` references, downloads the matching packs once into a cache (`~/.tc-toolkit/library-stubs`), and
 * returns one folder per pack for the compiler's `-L`.
 *
 * Only the packs a project references, plus TwinCAT's virtual `Tc3_GlobalTypes_*` libraries (every project has
 * them and a `.plcproj` never references one), are returned. A pack's own dependencies come with it (Tc2_MC2 needs
 * Tc2_System's types). A test run compiles those its code names (core/stubSelection.js).
 *
 * The index (`index.json`) is fetched at most once a day; when it cannot be fetched (offline, blocked), the cached
 * index and packs are used, and a run without packs still runs (its POUs that use library blocks fail to compile,
 * as before). Each pack's SHA-256 is checked against the index before it is used.
 *
 * vscode-free: the Test Explorer and the MCP server (`run_tests`) share it through `runProjectTests`.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { parseLibraryReferences } = require('../lsp/plcprojRefs');
const { maskXmlComments, referencedVersion, compareVersions } = require('./libraryReferences');
const { ensureLocalStub, scanLocalStubs, localDependencies, localStubStale } = require('./localStubs');

/** Where the packs are published (a public repository's latest release). */
const DEFAULT_INDEX_URL = 'https://github.com/AbuShaqra/tc-toolkit-stubs/releases/latest/download/index.json';
/**
 * The `.stlib` formats the bundled compiler reads: 2 has globals under another C++ name, 3 has `ANY` inputs, 4 has a
 * STRUCT with `BIT` members, 5 records C++ names it renamed. A pack
 * of another format is not used. test_stub_packs.js compares this with the compiler.
 */
const STLIB_FORMATS = [1, 2, 3, 4, 5];
/** How long a fetched index is trusted before it is fetched again. */
const INDEX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const PACK_NAME = /^[A-Za-z0-9_]+$/;
/**
 * TwinCAT's virtual type-system libraries (`Tc3_GlobalTypes_Global`, `_MC`, …): XAE creates them in every
 * project and a `.plcproj` never references them, so a project's reference list can never name one. They are
 * taken from the index whenever it has them (R33).
 */
const VIRTUAL_PACK = /^Tc3_GlobalTypes_/i;
/** A concrete library version as XAE writes it (`3.3.75.0`). */
const LIBRARY_VERSION = /^\d{1,9}(?:\.\d{1,9}){0,3}$/;
/** A pack file's name (`<Lib>.stlib`, `<Lib>.docs.json`): one path component, never `.` or `..`. */
const PACK_FILE = /^(?!\.\.?$)[A-Za-z0-9._-]+$/;

/**
 * Whether the bundled compiler reads the pack of this index entry; an entry that names no format is of format 1.
 * @param {{stlibFormatVersion?: unknown}|null|undefined} entry
 * @returns {boolean}
 */
function readablePack(entry) {
    return !!entry && STLIB_FORMATS.some((format) => format === (entry.stlibFormatVersion ?? 1));
}

/**
 * Whether `value` is one safe path component: the allowed characters, and not `.` or `..`.
 * @param {unknown} value
 * @returns {boolean}
 */
function safeComponent(value) {
    return PACK_FILE.test(String(value || ''));
}

/** The default cache folder, shared by the extension, the MCP server and any later CLI. */
function defaultCacheDir() {
    return path.join(os.homedir(), '.tc-toolkit', 'library-stubs');
}

/**
 * The library names a `.plcproj` references, upper-cased: each reference's Include name, the library name at
 * the head of its default resolution (`Tc2_MC2, * (Beckhoff Automation GmbH)`) and of the project's own one, and
 * its namespaces.
 * @param {string} plcprojPath
 * @returns {Set<string>}
 */
function referencedLibraries(plcprojPath) {
    const names = new Set();
    let xml;
    try {
        xml = fs.readFileSync(plcprojPath, 'utf8');
    } catch {
        return names;
    }
    for (const block of parseLibraryReferences(xml)) {
        const candidates = [block.include, String(block.resolution || '').split(',')[0], String(block.override || '').split(',')[0], ...block.namespaces];
        for (const c of candidates) {
            const name = String(c || '').trim();
            if (name) names.add(name.toUpperCase());
        }
    }
    return names;
}

/**
 * The library version a pack describes, from its index entry's optional `libraryVersion`.
 * @param {any} entry
 * @returns {string} '' when the index does not say (an older index, or a pack made from the documentation).
 */
function stubLibraryVersion(entry) {
    const version = entry && typeof entry.libraryVersion === 'string' ? entry.libraryVersion.trim() : '';
    return LIBRARY_VERSION.test(version) ? version : '';
}

/**
 * How the version a project uses relates to the one its stub describes. Only two concrete versions are compared
 * (`3.3.75` is `3.3.75.0`).
 * @param {string} projectVersion As the project writes it.
 * @param {string} stubVersion
 * @returns {'same'|'other'|'latest'|'unknown'} `latest`: the project takes whatever is installed; `unknown`: one
 *   of the two is missing or not a plain version (`3.3.40.0-rc1`).
 */
function stubVersionRelation(projectVersion, stubVersion) {
    const [a, b] = [projectVersion, stubVersion].map((v) => String(v || '').trim());
    if (!LIBRARY_VERSION.test(b)) return 'unknown';
    if (/^(?:\*|newest)$/i.test(a)) return 'latest';
    if (!LIBRARY_VERSION.test(a)) return 'unknown';
    const [pa, pb] = [a, b].map((v) => v.split('.').map(Number));
    return [0, 1, 2, 3].some((i) => (pa[i] || 0) !== (pb[i] || 0)) ? 'other' : 'same';
}

/**
 * The version a project uses of each library it references, by the library's own name: a reference found by the
 * placeholder's name or the namespace only may be of another library than the one the project resolves it to.
 * @param {string} plcprojPath
 * @returns {Array<[string, string]>} Upper-cased title and the version as the project writes it (`*`: the latest
 *   installed), one of each reference.
 */
function projectVersions(plcprojPath) {
    /** @type {Array<[string, string]>} */
    const versions = [];
    let xml;
    try {
        xml = fs.readFileSync(plcprojPath, 'utf8').replace(/^\uFEFF/, '');
    } catch {
        return versions;
    }
    for (const block of parseLibraryReferences(maskXmlComments(xml))) {
        try {
            const reference = referencedVersion(xml, { kind: block.kind, include: block.include });
            versions.push([reference.title.trim().toUpperCase(), reference.version]);
        } catch {
            continue; // written in a form we do not read: nothing to compare
        }
    }
    return versions;
}

/**
 * The versions several projects (or references) agree on. A library they use in different versions is left out: what
 * they share, such as the Libraries view, then shows the newest.
 * @param {Iterable<[string, string]>} pairs Library name and version.
 * @returns {Map<string, string>} Upper-cased name → version.
 */
function agreedVersions(pairs) {
    /** @type {Map<string, string>} */
    const versions = new Map();
    /** @type {Set<string>} */
    const differing = new Set();
    for (const [name, version] of pairs) {
        const key = String(name || '').trim().toUpperCase();
        const other = versions.get(key);
        if (other !== undefined && other !== version && stubVersionRelation(other, version) !== 'same') differing.add(key);
        else if (key && other === undefined) versions.set(key, version);
    }
    for (const key of differing) versions.delete(key);
    return versions;
}

/**
 * The versions a project uses on this machine: for a reference to the newest version (`*`), the newest installed.
 * @param {Map<string, string>} versions Upper-cased library title → the version as the project writes it.
 * @param {Array<{title?: string, version?: string, company?: string}>} installed The installed libraries, of every format.
 * @returns {Map<string, string>} `*` stays where the library is not installed, or two companies have one of its name.
 */
function versionsInUse(versions, installed) {
    const out = new Map(versions);
    for (const [title, version] of versions) {
        if (!/^(?:\*|newest)$/i.test(version)) continue;
        const found = installed.filter((l) => l && String(l.title || '').trim().toUpperCase() === title && LIBRARY_VERSION.test(String(l.version || '')));
        if (found.length === 0 || new Set(found.map((l) => String(l.company || '').trim().toUpperCase())).size > 1) continue;
        out.set(title, found.map((l) => String(l.version)).sort(compareVersions)[0]);
    }
    return out;
}

/**
 * The index as one project needs it: where the project pins an older version of a library that has a pack of its
 * own (`olderVersions`), that pack's entry stands in the place of the newest version's. An older pack is not used
 * beside a pack of its `conflictsWith`, which is compiled with declarations of the newest version that the older one
 * has otherwise: the compiler refuses the two together.
 * @param {any} index
 * @param {Iterable<string>} names The libraries the project references (any case).
 * @param {Map<string, string>} versions Upper-cased library name → the version the project uses.
 * @param {Set<string>} [without] Libraries whose newest pack is taken all the same.
 * @returns {any} `index` itself when nothing changes.
 */
function indexForVersions(index, names, versions, without = new Set()) {
    const libraries = (index && index.libraries) || {};
    const byUpper = new Map(Object.keys(libraries).map((name) => [name.toUpperCase(), name]));
    /** @type {Map<string, any>} */
    const chosen = new Map();
    for (const [title, version] of versions) {
        const name = byUpper.get(title.toUpperCase());
        const entry = name && libraries[name];
        if (!name || !entry || without.has(name) || !Array.isArray(entry.olderVersions) || stubVersionRelation(version, stubLibraryVersion(entry)) === 'same') continue;
        const older = entry.olderVersions.find((/** @type {any} */ o) => stubVersionRelation(version, stubLibraryVersion(o)) === 'same' && readablePack(o));
        if (older) chosen.set(name, { ...older, ...(entry.category ? { category: entry.category } : {}), olderVersion: true });
    }
    const start = [...Object.keys(libraries).filter((name) => VIRTUAL_PACK.test(name)), ...[...names].map((n) => byUpper.get(String(n).toUpperCase()) || '')];
    for (;;) {
        if (chosen.size === 0) return index;
        /** @type {Set<string>} what is loaded, with the entries chosen so far */
        const loaded = new Set();
        const queue = start.filter(Boolean);
        for (let name = queue.pop(); name; name = queue.pop()) {
            if (loaded.has(name)) continue;
            loaded.add(name);
            const { dependencies } = chosen.get(name) || libraries[name] || {};
            for (const dep of Array.isArray(dependencies) ? dependencies : []) queue.push(byUpper.get(String(dep).toUpperCase()) || '');
        }
        const refused = [...chosen].filter(([, o]) => Array.isArray(o.conflictsWith) && o.conflictsWith.some((/** @type {any} */ n) => loaded.has(byUpper.get(String(n).toUpperCase()) || '')));
        if (refused.length === 0) return { ...index, libraries: { ...libraries, ...Object.fromEntries(chosen) } };
        for (const [name] of refused) chosen.delete(name);
    }
}

/**
 * One note for the libraries a project pins to another version than the used stubs describe.
 * @param {string} plcprojPath
 * @param {string[]} used Pack names.
 * @param {Map<string, string>} versions Upper-cased pack name → the version it describes.
 * @returns {string[]} Empty when there is none.
 */
function versionNotes(plcprojPath, used, versions) {
    if (versions.size === 0) return [];
    /** @type {Set<string>} */
    const differing = new Set();
    for (const [title, version] of projectVersions(plcprojPath)) {
        const name = used.find((u) => u.toUpperCase() === title);
        const stub = name && versions.get(title);
        if (stub && stubVersionRelation(version, stub) === 'other') differing.add(`${name} (stub ${stub}, project ${version})`);
    }
    if (differing.size === 0) return [];
    return [`Library stubs of another version than the project uses: ${[...differing].join(', ')}. Declarations that changed between them may not match.`];
}

/** @param {any} index @returns {string} '' when the index is usable, else why not. */
function indexProblem(index) {
    if (!index || typeof index !== 'object' || !index.libraries || typeof index.libraries !== 'object') return 'the pack index is not valid';
    if (index.formatVersion !== 1) return `the pack index has format ${index.formatVersion}; this TC Toolkit reads format 1`;
    // The packs are for TwinCAT 3 only; an index of another platform is never used (an index without the field
    // predates it and is TwinCAT's).
    if (index.platform !== undefined && index.platform !== 'twincat3') return `the pack index is for ${index.platform}, not TwinCAT 3`;
    return '';
}

/**
 * Fetch `url` as bytes. `fetchImpl` defaults to the runtime's fetch.
 * @param {string} url
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<Buffer>}
 */
async function fetchBytes(url, fetchImpl) {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'follow' });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return Buffer.from(await response.arrayBuffer());
}

/** Write `data` to `file` through a temporary name, so a reader never sees half a file. */
function writeAtomic(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
}

/**
 * The pack index: the cached copy when it is younger than a day, else a fresh fetch, else the cached copy
 * whatever its age. Returns `{index, note}`; `index` is undefined when there is none.
 * @param {() => void} [onFetch] Called just before the index is fetched from the network.
 * @param {boolean} [force] Fetch even when the cached copy is still fresh (the cached copy is kept when
 *   the refresh fails).
 */
async function loadIndex(cacheDir, indexUrl, fetchImpl, now, onFetch, force = false) {
    const file = path.join(cacheDir, 'index.json');
    let cached;
    try {
        cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        cached = undefined;
    }
    const fresh = !force && cached && cached.indexUrl === indexUrl && typeof cached.fetchedAt === 'number' && now - cached.fetchedAt < INDEX_MAX_AGE_MS;
    if (fresh) return { index: cached.index, note: '' };
    if (typeof onFetch === 'function') onFetch();
    try {
        const index = JSON.parse((await fetchBytes(indexUrl, fetchImpl)).toString('utf8'));
        const problem = indexProblem(index);
        if (problem) throw new Error(problem);
        writeAtomic(file, JSON.stringify({ indexUrl, fetchedAt: now, index }, null, 2));
        return { index, note: '' };
    } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        if (cached && cached.index) return { index: cached.index, note: `Library stubs: could not refresh the pack index (${why}); using the cached one.` };
        return { index: undefined, note: `Library stubs: could not fetch the pack index (${why}); running without library stubs.` };
    }
}

/**
 * The folder one pack is cached in (`<cacheDir>/<packVersion>/<name>`, `…/<name>@<libraryVersion>` for the pack of an
 * older version, see indexForVersions), refusing a name or version that is not a plain path component.
 * @param {any} index
 * @param {string} name The index's spelling.
 * @param {string} cacheDir
 * @returns {string}
 */
function packFolder(index, name, cacheDir) {
    const version = String(index.packVersion || '0');
    if (!PACK_NAME.test(name) || !safeComponent(version)) throw new Error(`unexpected pack name ${String(name)} or version ${version}`);
    const entry = index.libraries && index.libraries[name];
    const older = entry && entry.olderVersion ? stubLibraryVersion(entry) : '';
    return path.join(cacheDir, version, older ? `${name}@${older}` : name);
}

/** Whether the cached pack of `name` exists and matches the index's SHA-256. */
function packCached(index, name, entry, cacheDir) {
    try {
        const file = path.join(packFolder(index, name, cacheDir), `${name}.stlib`);
        const sha = String(entry.sha256 || '').toLowerCase();
        return fs.existsSync(file) && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sha;
    } catch {
        return false;
    }
}

/**
 * The cached pack file of `name`, downloaded and checked first when it is missing.
 * @param {() => void} [onFetch] Called just before the pack is fetched from the network.
 * @returns {Promise<string>} The pack's folder.
 */
async function ensurePack(index, name, entry, cacheDir, indexUrl, fetchImpl, onFetch) {
    const dir = packFolder(index, name, cacheDir);
    const file = path.join(dir, `${name}.stlib`);
    const sha = String(entry.sha256 || '').toLowerCase();
    const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');
    if (fs.existsSync(file) && digest(fs.readFileSync(file)) === sha) return dir;
    if (typeof onFetch === 'function') onFetch();
    const url = new URL(String(entry.file || `${name}.stlib`), indexUrl).toString();
    const data = await fetchBytes(url, fetchImpl);
    if (digest(data) !== sha) throw new Error(`${name}.stlib does not match the pack index (SHA-256)`);
    writeAtomic(file, data);
    return dir;
}

/**
 * The cached docs file (`<Lib>.docs.json`, format 1) of one pack entry, downloaded and checked first
 * when it is missing. Older packs have no `docs`, so this returns `''` and the callers work from the
 * `.stlib` alone. The docs file lives in the pack's own folder; it is a separate, much smaller fetch,
 * so the library tools can read descriptions without downloading every `.stlib`.
 *
 * A failure here is the caller's to turn into a note: docs are an enrichment, never a pack's validity.
 * @param {any} index
 * @param {string} name The index's spelling.
 * @param {any} entry
 * @param {string} cacheDir
 * @param {string} indexUrl
 * @param {typeof fetch} fetchImpl
 * @param {{allowFetch?: boolean}} [options] `allowFetch` false verifies a cached file without any
 *   network access (the library tools' `off` mode); a missing or mismatching file then yields ''.
 * @returns {Promise<string>} The docs file's path, or `''` when the entry has none (or no digest, or no
 *   cached file while fetching is disallowed).
 */
async function ensureDocs(index, name, entry, cacheDir, indexUrl, fetchImpl, options = {}) {
    if (!entry || !entry.docs || typeof entry.docs !== 'object') return '';
    const file = path.basename(String(entry.docs.file || `${name}.docs.json`));
    if (!safeComponent(file)) throw new Error(`unexpected docs file name ${file}`);
    const sha = String(entry.docs.sha256 || '').toLowerCase();
    if (!sha) return '';
    const target = path.join(packFolder(index, name, cacheDir), file);
    const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');
    if (fs.existsSync(target) && digest(fs.readFileSync(target)) === sha) return target;
    if (options.allowFetch === false) return '';
    const url = new URL(String(entry.docs.file || `${name}.docs.json`), indexUrl).toString();
    const data = await fetchBytes(url, fetchImpl);
    if (digest(data) !== sha) throw new Error(`${file} does not match the pack index (SHA-256)`);
    writeAtomic(target, data);
    return target;
}

/**
 * The cached pack index, with no network access at all (the library tools' `off` mode: only what a
 * previous run downloaded is used).
 * @param {string} cacheDir
 * @param {string} indexUrl
 * @returns {{index: any, note: string}} `index` is undefined when no usable cached copy exists.
 */
function readCachedIndex(cacheDir, indexUrl) {
    const file = path.join(cacheDir, 'index.json');
    let cached;
    try {
        cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        cached = undefined;
    }
    if (cached && cached.indexUrl === indexUrl && cached.index) return { index: cached.index, note: '' };
    const why = cached ? `the cached pack index is for ${cached.indexUrl}` : `no pack index is cached under ${cacheDir}`;
    return { index: undefined, note: `Library stubs: ${why}; library stubs are off, so no index is fetched.` };
}

/**
 * The stub packs for a set of library names: each name that has a pack, plus that pack's dependencies.
 * @param {Set<string>} names Upper-cased library names (Include, resolution head or namespace).
 * @param {{mode?: string, folder?: string, cacheDir?: string, indexUrl?: string, fetchImpl?: typeof fetch,
 *   now?: number, complete?: boolean, localStubs?: Object, versions?: Map<string, string>,
 *   onProgress?: (event: {phase: 'index'|'pack'|'local', name?: string, current?: number, total?: number}) => void}} [options]
 *   `versions`: upper-cased library name → the version the project uses; an older one with a pack of its own gets it.
 *   `complete`: leave out a library that needs a pack that is missing. `mode`: `download` (default) or `off`.
 *   `folder`: a folder of `.stlib` files to use instead of downloading (all of them are passed). `onProgress`:
 *   called before each network fetch (the index, each pack) and before a local stub is prepared; a listener's
 *   error is ignored so a cosmetic indicator can never break a download.
 * @returns {Promise<{dirs: string[], used: string[], notes: string[], files: Map<string, string>, versions: Map<string, string>}>}
 *   `dirs` for `-L`; `used` the pack names, packs of older versions first, else in dependency order; `files` upper-cased pack name → its `.stlib`
 *   path; `versions` upper-cased pack name → the library version it describes, where the index says (never for
 *   a custom folder).
 */
async function stubPacksFor(names, options = {}) {
    /** @type {Set<string>} */
    const without = new Set();
    /** @type {string[]} */
    const said = [];
    for (;;) {
        const { older, ...loaded } = await loadPacks(names, options, without);
        // Only now is it known what is loaded: a local pack brings its own dependencies, and a pack may be missing.
        const refused = older.filter(({ name, conflictsWith, problem }) => !without.has(name) && (problem
            || (loaded.files.has(name.toUpperCase()) && conflictsWith.some((/** @type {any} */ n) => loaded.files.has(String(n).toUpperCase())))));
        if (refused.length === 0) return { ...loaded, notes: [...said, ...loaded.notes] };
        for (const { name, problem } of refused) {
            without.add(name);
            if (problem) said.push(`Library stubs: the pack of the version of ${name} the project uses is not available (${problem}).`);
        }
    }
}

/**
 * One attempt of stubPacksFor, with the newest pack of the libraries in `without`.
 * @param {Set<string>} names
 * @param {Parameters<typeof stubPacksFor>[1]} options
 * @param {Set<string>} without
 * @returns {Promise<{dirs: string[], used: string[], notes: string[], files: Map<string, string>, versions: Map<string, string>,
 *   older: Array<{name: string, conflictsWith: any[], problem?: string}>}>} `older`: the packs of older versions it took;
 *   `problem`: why one could not be fetched.
 */
async function loadPacks(names, options = {}, without = new Set()) {
    /** @type {Array<{name: string, conflictsWith: any[], problem?: string}>} */
    const older = [];
    /** @type {string[]} */
    const notes = [];
    /** @type {Map<string, string>} */
    const files = new Map();
    /** @type {Map<string, string>} */
    const versions = new Map();
    const mode = String(options.mode || 'download');
    if (mode === 'off') return { dirs: [], used: [], notes, files, versions, older };
    const folder = String(options.folder || '').trim();
    if (folder) {
        if (!fs.existsSync(folder)) return { dirs: [], used: [], notes: [`Library stubs: the folder ${folder} does not exist.`], files, versions, older };
        const used = fs.readdirSync(folder).filter((f) => /\.stlib$/i.test(f)).map((f) => f.replace(/\.stlib$/i, ''));
        for (const name of used) files.set(name.toUpperCase(), path.join(folder, `${name}.stlib`));
        return { dirs: [folder], used, notes, files, versions, older };
    }
    const cacheDir = options.cacheDir || defaultCacheDir();
    const indexUrl = options.indexUrl || DEFAULT_INDEX_URL;
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const notify = (event) => {
        if (!onProgress) return;
        try {
            onProgress(event);
        } catch {
            // A progress listener is cosmetic: its failure must never fail a download.
        }
    };
    const { index: liveIndex, note } = await loadIndex(cacheDir, indexUrl, fetchImpl, options.now ?? Date.now(), () => notify({ phase: 'index' }));
    if (note) notes.push(note);
    const index = indexForVersions(liveIndex || { formatVersion: 1, libraries: {} }, names, options.versions || new Map(), without);
    /** @type {Map<string, string>} upper-cased name → the index's spelling */
    const byUpper = new Map(Object.keys(index.libraries).map((name) => [name.toUpperCase(), name]));
    const wanted = [];
    const seen = new Set(); // marked before recursing, so a dependency cycle in the index cannot loop
    /** @type {(name: string) => string[]} the index's spelling of each library `name` needs */
    const needs = (name) => {
        const entry = index.libraries[name];
        return entry && Array.isArray(entry.dependencies)
            ? entry.dependencies.map((dep) => byUpper.get(String(dep).toUpperCase()) || '').filter(Boolean)
            : [];
    };
    const add = (name) => {
        if (seen.has(name)) return;
        seen.add(name);
        const entry = index.libraries[name];
        if (!entry) return;
        if (!readablePack(entry)) {
            notes.push(`Library stubs: ${name} is not used, because this version of TC Toolkit does not read its pack's format.`);
            return;
        }
        for (const dep of needs(name)) add(dep);
        wanted.push(name);
    };
    // The virtual family first, so their folders keep a stable `-L` order ahead of the referenced ones. They
    // are passed regardless of what the project references — a `.plcproj` never names one. Their declarations
    // name types of ordinary libraries (Tc2_System, …), so their dependency packs come with them, and a run
    // that cannot get one leaves the virtual pack out too (`complete` below).
    for (const name of Object.keys(index.libraries)) {
        if (VIRTUAL_PACK.test(name)) add(name);
    }
    for (const ref of names) {
        const name = byUpper.get(String(ref).toUpperCase());
        if (name) add(name);
    }
    const dirs = [];
    const used = [];
    const fetched = new Set();
    const fetchWanted = async () => {
        const batch = wanted.filter((name) => !fetched.has(name));
        const missing = batch.filter((name) => !packCached(index, name, index.libraries[name], cacheDir));
        let downloaded = 0;
        for (const name of batch) {
            if (fetched.has(name)) continue;
            fetched.add(name);
            const entry = index.libraries[name];
            const chosen = entry.olderVersion ? { name, conflictsWith: Array.isArray(entry.conflictsWith) ? entry.conflictsWith : [], problem: undefined } : null;
            if (chosen) older.push(chosen);
            try {
                const dir = await ensurePack(index, name, index.libraries[name], cacheDir, indexUrl, fetchImpl, () => {
                    downloaded++;
                    notify({ phase: 'pack', name, current: downloaded, total: missing.length });
                });
                dirs.push(dir);
                used.push(name);
                files.set(name.toUpperCase(), path.join(dir, `${name}.stlib`));
                const version = stubLibraryVersion(index.libraries[name]);
                if (version) versions.set(name.toUpperCase(), version);
            } catch (e) {
                const why = e instanceof Error ? e.message : String(e);
                if (chosen) chosen.problem = why;
                else notes.push(`Library stubs: ${name} is not available (${why}).`);
            }
        }
    };
    await fetchWanted();
    // stubPacksFor starts again with the newest pack then. A local pack made now would lose what needs that library.
    const again = () => older.some((o) => o.problem && !without.has(o.name));
    if (again()) return { dirs, used, notes, files, versions, older };
    // Referenced libraries that the public index does not carry: a local pack generated from the installed
    // `.library` archive (the local stubs library, `<cacheDir>/local/<name>/`) is used, or made first when the
    // caller supplied the `localStubs` options (compiler, library store settings).
    const localNames = scanLocalStubs(cacheDir);
    const locals = new Map(); // upper-cased name → {name, dir, file}
    const localQueue = [...names].map(String);
    for (let qi = 0; qi < localQueue.length; qi++) {
        const ref = localQueue[qi];
        const upper = String(ref).toUpperCase();
        if (byUpper.has(upper) || locals.has(upper)) continue;
        let local = localNames.get(upper);
        const packDirs = () => [...new Set([...dirs, ...[...locals.values()].map((l) => l.dir)])];
        if (local && options.localStubs && typeof options.localStubs === 'object') {
            // The packs it needs come first: it is made again when one of them has changed
            for (const dep of localDependencies(local.file)) {
                const known = byUpper.get(dep.toUpperCase());
                if (known) add(known);
            }
            await fetchWanted();
            if (again()) return { dirs, used, notes, files, versions, older };
        }
        if (local && options.localStubs && typeof options.localStubs === 'object' && localStubStale(local.name, cacheDir, packDirs())) {
            const res = await ensureLocalStub(local.name, {
                cacheDir,
                ...options.localStubs,
                dependencyDirs: packDirs(),
                onBuild: (built) => notify({ phase: 'local', name: built })
            });
            if (res.ok) local = { name: path.basename(res.file, '.stlib'), dir: path.dirname(res.file), file: res.file };
            else if (res.note) notes.push(`Library stubs: local stub for ${local.name} is out of date and was not made again (${res.note}).`);
        }
        if (!local && options.localStubs && typeof options.localStubs === 'object') {
            const res = await ensureLocalStub(ref, {
                cacheDir,
                ...options.localStubs,
                dependencyDirs: packDirs(),
                onBuild: (built) => notify({ phase: 'local', name: built })
            });
            if (res.ok) local = { name: path.basename(res.file, '.stlib'), dir: path.dirname(res.file), file: res.file };
            else if (res.note) notes.push(`Library stubs: local stub for ${ref} was not created (${res.note}).`);
        }
        if (!local) continue;
        locals.set(local.name.toUpperCase(), local);
        for (const dep of localDependencies(local.file)) {
            const depUpper = dep.toUpperCase();
            if (byUpper.has(depUpper)) add(byUpper.get(depUpper));
            else if (localNames.has(depUpper) && !locals.has(depUpper)) localQueue.push(localNames.get(depUpper).name);
            else if (!locals.has(depUpper) && depUpper !== local.name.toUpperCase()) localQueue.push(dep);
        }
    }
    await fetchWanted();
    for (const local of locals.values()) {
        if (used.includes(local.name)) continue;
        dirs.push(local.dir);
        used.push(local.name);
        files.set(local.name.toUpperCase(), local.file);
    }
    const localByName = new Map([...locals.values()].map((l) => [l.name, l]));
    const needsFor = (name) => {
        if (index.libraries[name]) return needs(name);
        const local = localByName.get(name);
        if (!local) return [];
        return localDependencies(local.file).map((dep) => {
            const up = dep.toUpperCase();
            if (byUpper.has(up)) return byUpper.get(up);
            const dl = [...locals.values()].find((l) => l.name.toUpperCase() === up);
            return dl ? dl.name : '';
        }).filter(Boolean);
    };
    // In a test run, a library without a pack it needs would fail the compile: it is left out too, and so is what needs it.
    for (let i = 0; options.complete && i < used.length; i++) {
        const name = used[i];
        const missing = needsFor(name).find((dep) => !used.includes(dep));
        if (!missing) continue;
        notes.push(`Library stubs: ${name} is not used, because it needs ${missing}.`);
        used.splice(i, 1);
        dirs.splice(i, 1);
        files.delete(name.toUpperCase());
        versions.delete(name.toUpperCase());
        i = -1;
    }
    // Of two declarations with one name the compiler takes the first pack's: a pack of the version the project pins comes
    // before the newest packs, which may hold the newest version's of the same name.
    const isOlder = new Set(older.map((o) => o.name));
    const order = [...used.keys()].sort((a, b) => Number(isOlder.has(used[b])) - Number(isOlder.has(used[a])));
    return { dirs: order.map((i) => dirs[i]), used: order.map((i) => used[i]), notes, files, versions, older };
}
/**
 * The library stub folders for one project's test run (see stubPacksFor for `options`).
 * @param {string} plcprojPath
 * @param {Parameters<typeof stubPacksFor>[1]} [options]
 * @returns {Promise<{dirs: string[], used: string[], notes: string[], files: Map<string, string>, referenced: Set<string>}>}
 *   `files` as of stubPacksFor; `referenced`: the upper-cased library names the project references.
 */
async function stubPackDirs(plcprojPath, options = {}) {
    const mode = String(options.mode || 'download');
    const names = mode === 'off' || String(options.folder || '').trim() ? new Set() : referencedLibraries(plcprojPath);
    const { dirs, used, notes, versions, files } = await stubPacksFor(names, { ...options, versions: agreedVersions(projectVersions(plcprojPath)), complete: true });
    return { dirs, used, notes: [...notes, ...versionNotes(plcprojPath, used, versions)], files, referenced: names };
}

module.exports = {
    stubPackDirs, stubPacksFor, referencedLibraries, defaultCacheDir, DEFAULT_INDEX_URL, STLIB_FORMATS, readablePack,
    stubLibraryVersion, stubVersionRelation, projectVersions, agreedVersions, versionsInUse, indexForVersions, loadIndex, packFolder, ensurePack, ensureDocs, readCachedIndex
};
