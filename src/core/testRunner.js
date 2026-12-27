/**
 * @file core/testRunner.js
 * @description R18's vscode-free half: find a project's sidecar test files, export the project's
 * objects as ST into a temporary directory, and run the bundled compiler's `--test --json` or
 * `--list-tests --json`. Test files are never added to the `.plcproj`; XAE never compiles them.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { parseTwinCatXml } = require('../xmlParser');
const { buildCheckUnit } = require('../checkUnit');
const os = require('os');
const { runChild } = require('../compileCheck');
const { projectDefineArgs, fileDefineArgs } = require('../compilerDefines');
const { stubPackDirs, defaultCacheDir } = require('./stubPacks');
const { libraryParameters, packsWithParameters } = require('./libraryParameters');
const { readLibraryReferences } = require('../lsp/plcprojRefs');
const { neededPacks } = require('./stubSelection');
const { neededObjects } = require('./objectSelection');

const TEST_FILE = /\.test\.st$/i;

/** Test files under `projectDir`, outside generated output and node_modules. */
function discoverTestFiles(projectDir) {
    const found = [];
    const walk = (dir) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === 'node_modules' || entry.name === 'ST_Files' || entry.name === '.git') continue;
                walk(full);
            } else if (TEST_FILE.test(entry.name)) {
                found.push(full);
            }
        }
    };
    walk(projectDir);
    return found.sort();
}

/**
 * Check units by object file, guarded by `(size, mtime)` like the other parse caches: a test run
 * or listing re-exports only the objects that changed since the last one.
 * @type {Map<string, {size: number, mtimeMs: number, unit: any}>}
 */
const unitCache = new Map();
const UNIT_CACHE_LIMIT = 5000;

/**
 * The compiler-check unit of one object file (members before the body, the layout the compiler
 * parses), or undefined when the file is missing, unreadable or holds no object.
 * @param {string} filePath
 */
async function checkUnitOf(filePath) {
    let stat;
    try {
        stat = await fs.promises.stat(filePath);
    } catch {
        unitCache.delete(filePath);
        return undefined; // A missing object cannot be tested; the compiler reports what remains.
    }
    const cached = unitCache.get(filePath);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.unit ?? undefined;
    let unit;
    try {
        const parsed = parseTwinCatXml(await fs.promises.readFile(filePath, 'utf8'));
        unit = (parsed && buildCheckUnit(parsed)) || null;
    } catch {
        unit = null; // An unreadable or unparsable object is skipped until it changes.
    }
    if (unitCache.size >= UNIT_CACHE_LIMIT) unitCache.clear();
    unitCache.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, unit });
    return unit ?? undefined;
}

/**
 * Write every object of `project` as ST into `tempDir`; returns the source files to compile.
 * `project.objectFiles` maps normalized keys to the real file paths.
 * The files have short numbered names: Windows takes 32,767 characters of command line, and a project can have
 * thousands of objects. `inputs[].shown` is the name a message shows for one.
 */
async function exportProjectSources(project, tempDir) {
    const entries = [];
    for (const filePath of project.objectFiles.values()) {
        const unit = await checkUnitOf(filePath);
        if (unit !== undefined) entries.push({ filePath, unit });
    }
    const sources = [];
    const globalLists = [];
    /** The exported unit → the project object it came from, for per-object defines. */
    const inputs = [];
    /** The names in use, so that no two files are shown under one. */
    const taken = new Set();
    /** The lists' names. Two that are really the same stay so: the compiler explains that error. */
    const listNames = new Set(entries.filter(({ unit }) => unit.rootType === 'GVL').map(({ unit }) => String(unit.rootName).toUpperCase()));
    const free = (/** @type {string} */ name, /** @type {Set<string>} */ used) => {
        let out = name;
        for (let n = 2; used.has(out.toUpperCase()); n++) out = `${name}_${n}`;
        used.add(out.toUpperCase());
        return out;
    };
    for (const { filePath, unit } of entries) {
        const plain = String(unit.rootName).replace(/[^A-Za-z0-9_]/g, '_');
        const safe = free(plain, taken);
        const out = path.join(tempDir, `${sources.length + 1}.st`);
        await fs.promises.writeFile(out, unit.stText, 'utf8');
        sources.push(out);
        inputs.push({ filePath, name: out, shown: path.join(tempDir, `${safe}.st`), unit });
        // `--global-list` names must be identifiers
        if (unit.rootType === 'GVL') globalLists.push({ file: out, name: /^[A-Za-z_]\w*$/.test(unit.rootName) ? unit.rootName : free(/^[0-9]/.test(plain) ? `_${plain}` : plain, listNames) });
    }
    return { sources, globalLists, inputs };
}

/**
 * One compiler run. Resolves `{exitCode, report, stderr, outcome}`; `signal` cancels and
 * `timeoutMs` stops a hung run. With `workDir` the compiler runs there and is given the files in it by
 * their names alone, which keeps the command line short; its report has them as given. `runChild` stops the whole process tree (the compiler's g++,
 * cc1plus and as included) and resolves immediately, so cleanup cannot race an orphan.
 */
async function runCompiler(options, mode, control = {}) {
    const { workDir } = options;
    const given = (/** @type {string} */ file) => (workDir && path.dirname(file) === workDir ? path.basename(file) : file);
    const folder = (/** @type {string} */ dir) => (workDir ? path.resolve(dir) : dir);
    const args = [
        ...mode,
        '--dialect-file', options.dialectFile,
        ...(options.cxxFlags ? ['--cxx-flags', options.cxxFlags] : []),
        ...(options.defineArgs ?? []),
        ...(options.gppPath ? ['--gpp', /[\\/]/.test(options.gppPath) ? folder(options.gppPath) : options.gppPath] : []),
        ...(options.globalLists ?? []).flatMap((g) => ['--global-list', `${given(g.file)}=${g.name}`]),
        ...(options.libraryDirs ?? []).flatMap((d) => ['-L', folder(d)]),
        ...options.sources.map(given),
        ...options.testFiles.flatMap((f) => ['--test', given(f)]),
        '--json'
    ];
    const signal = control.signal;
    const run = await runChild(
        childProcess.spawn,
        options.nodePath || process.execPath,
        [folder(options.compilerPath), ...args],
        {
            cwd: workDir,
            timeoutMs: control.timeoutMs ?? 300000,
            killTree: true,
            env: { ...process.env, ...(options.nodeEnv ?? {}) },
            onCancel: signal === undefined
                ? undefined
                : (cancel) => {
                    if (signal.aborted) cancel();
                    else signal.addEventListener('abort', cancel, { once: true });
                }
        }
    );
    let report;
    try {
        report = JSON.parse(run.stdout || '{}');
    } catch {
        report = undefined;
    }
    const note = run.outcome === 'timeout'
        ? 'The test run timed out.'
        : run.outcome === 'cancelled' ? 'The test run was cancelled.' : run.error;
    const stderr = [run.stderr, note].filter(Boolean).join('\n');
    const exitCode = run.outcome === 'exit' ? (run.code ?? -1) : -1;
    return { exitCode, report, stderr, outcome: run.outcome };
}

/**
 * A run's result with the names a user knows in place of the short ones the compiler was given, in its messages too.
 * @param {Awaited<ReturnType<typeof runCompiler>>} result
 * @param {Map<string, string>} names Short name → the name to show.
 */
function withShownNames(result, names) {
    const file = (/** @type {any} */ given) => names.get(String(given)) ?? given;
    const text = (/** @type {any} */ said) => (typeof said === 'string' ? said.replace(/(?<![\w.\\/-])t?\d+\.st\b/g, (name) => names.get(name) ?? name) : said);
    const { report } = result;
    const shown = report && {
        ...report,
        ...(Array.isArray(report.files) ? { files: report.files.map((/** @type {any} */ f) => ({ ...f, path: file(f.path) })) } : {}),
        ...(Array.isArray(report.diagnostics) ? { diagnostics: report.diagnostics.map((/** @type {any} */ d) => (d ? { ...d, file: file(d.file), message: text(d.message) } : d)) } : {})
    };
    return { ...result, report: shown, stderr: text(result.stderr) };
}

/** Whether a run ended before its tests (or their list): the sources, the tests or the C++ did not compile, or it gave no report. */
function stoppedBeforeTests({ exitCode, report, outcome }) {
    return outcome === 'exit' && exitCode !== 0 && !(report && Array.isArray(report.files) && report.files.length > 0);
}

/**
 * The stub packs the run needs (core/stubSelection.js), of those `stubs` has.
 * @param {Awaited<ReturnType<typeof stubPackDirs>>} stubs
 * @param {string[]} files The exported sources and the test files.
 * @returns {Promise<{dirs: string[], used: string[]}>}
 */
async function neededStubs(stubs, files) {
    const texts = await Promise.all(files.map((file) => fs.promises.readFile(file, 'utf8').catch(() => '')));
    const needed = new Set(neededPacks(stubs.files, stubs.referenced, texts));
    const kept = [...stubs.used.keys()].filter((i) => needed.has(stubs.used[i].toUpperCase()));
    return { dirs: kept.map((i) => stubs.dirs[i]), used: kept.map((i) => stubs.used[i]) };
}

/** The `--file-define <file>=NAME` arguments of these files. */
function definesOf(/** @type {string[]} */ args, /** @type {string[]} */ files) {
    const names = new Set(files.map((file) => path.basename(file)));
    return args.filter((_, i) => names.has(args[i - (i % 2) + 1].split('=')[0]));
}

/**
 * A report with the errors of these files alone; the whole report when none of them has one.
 * @param {any} report
 * @param {Set<string>} files
 * @returns {{report: any, others: number}} `others`: the errors left out.
 */
function errorsOf(report, files) {
    const all = report && Array.isArray(report.diagnostics) ? report.diagnostics.filter(Boolean) : [];
    const isError = (/** @type {any} */ d) => d.severity !== 'warning';
    // One without a file is of the whole run
    const mine = all.filter((/** @type {any} */ d) => !d.file || files.has(d.file));
    if (!mine.some(isError)) return { report, others: 0 };
    return { report: { ...report, diagnostics: mine }, others: all.filter(isError).length - mine.filter(isError).length };
}

/** Why a run did not get to its tests, to follow "A second run …". */
function whyStopped(/** @type {any} */ run) {
    if (run.outcome === 'timeout') return 'timed out.';
    if (run.outcome === 'cancelled') return 'was cancelled.';
    const first = (run.report?.diagnostics || []).find((/** @type {any} */ d) => d && d.severity !== 'warning');
    const why = String(first?.message || run.stderr || '').trim().split(/\r?\n/)[0];
    return `did not compile either${why ? `: ${why}` : '.'}`;
}

/** Warnings shown of one run: a project can have hundreds. */
const MAX_WARNINGS = 20;

/**
 * What the compiler says of a run. Its report lists warnings with the errors, also of a run that passes: only an
 * error is a reason why tests did not run.
 * @param {{diagnostics?: Array<{file?: string, line?: number, severity?: string, message?: string}>}|undefined|null} report
 * @param {{ignoredPragmas?: boolean}} [show] `ignoredPragmas`: also the notes on pragmas the compiler ignores.
 * @returns {{errors: any[], warnings: any[], errorLines: string[], warningLines: string[]}} `warningLines`: at most MAX_WARNINGS and how many more there are.
 */
function reportMessages(report, { ignoredPragmas = false } = {}) {
    const all = (report && Array.isArray(report.diagnostics) ? report.diagnostics : []).filter(Boolean);
    const errors = all.filter((d) => d.severity !== 'warning');
    const ofPragma = (/** @type {any} */ d) => /^Pragma ignored:/.test(String(d.message));
    const said = all.filter((d) => d.severity === 'warning');
    const warnings = [...said.filter((d) => !ofPragma(d)), ...(ignoredPragmas ? said.filter(ofPragma) : [])];
    const line = (/** @type {any} */ d) => `${d.file ?? ''}:${d.line ?? 0}: ${d.severity === 'warning' ? 'warning: ' : ''}${d.message}`;
    const warningLines = warnings.slice(0, MAX_WARNINGS).map(line);
    if (warnings.length > MAX_WARNINGS) warningLines.push(`… and ${warnings.length - MAX_WARNINGS} more warnings`);
    return { errors, warnings, errorLines: errors.map(line), warningLines };
}

const SUMMARY_KEYS = ['passed', 'failed', 'faulted', 'skipped'];

/**
 * The run's counts: the report's own `summary` when it has all four numbers, else counted from each
 * test's `status` (a report can come without a summary, and reading it then threw).
 * @param {{summary?: Object, files?: Array<{tests?: Array<{status?: string}>}>}|undefined} report
 * @returns {{passed: number, failed: number, faulted: number, skipped: number}}
 */
function reportSummary(report) {
    const summary = report && report.summary;
    if (summary && SUMMARY_KEYS.every((key) => Number.isFinite(summary[key]))) {
        return { passed: summary.passed, failed: summary.failed, faulted: summary.faulted, skipped: summary.skipped };
    }
    const counts = { passed: 0, failed: 0, faulted: 0, skipped: 0 };
    for (const file of (report && Array.isArray(report.files)) ? report.files : []) {
        for (const test of Array.isArray(file.tests) ? file.tests : []) {
            const status = typeof test.status === 'string' ? test.status : '';
            if (SUMMARY_KEYS.includes(status)) counts[/** @type {'passed'} */ (status)]++;
        }
    }
    return counts;
}

/**
 * One project's test run, shared by the Test Explorer and MCP `run_tests`: export the project's
 * objects to a temporary directory, pass the project's and each object's conditional-pragma
 * defines (as Compile Project does), run the compiler's `--test --json`, and delete the directory.
 * @param {{dir: string, plcprojPath: string, objectFiles: Map<string, string>}} project
 * @param {string[]} testFiles Absolute sidecar paths of this project.
 * @param {{extensionRoot: string, compilerPath: string, nodePath?: string, nodeEnv?: Object,
 *   gppPath?: string, signal?: AbortSignal, timeoutMs?: number, tempPrefix?: string,
 *   mode?: string[], libraryStubs?: Parameters<typeof stubPackDirs>[1],
 *   stubProgressScope?: () => {progress: (event: any) => void, end: () => void}}} options
 *   `mode: ['--list-tests']` lists the cases (no g++, no run). `libraryStubs`: the stub packs of the libraries
 *   the `.plcproj` references (core/stubPacks.js) are passed with `-L`, those the code names (core/stubSelection.js),
 *   and all of them in a second run when the first stops before the tests; omitted or `{mode: 'off'}` passes none.
 *   `stubProgressScope`: one scope per project, ended as soon as the stubs are resolved (never held through
 *   the compiler run) — the extension's status-bar indicator.
 * @returns {Promise<{result: {exitCode: number, report: any, stderr: string, outcome: string},
 *   inputs: {filePath: string, name: string}[], notes: string[]}>} `inputs` name the exported
 *   (temporary, already deleted) files, so their diagnostics can be told apart.
 */
async function runProjectTests(project, testFiles, options) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), options.tempPrefix || 'tctoolkit-tests-'));
    try {
        const { sources, globalLists, inputs } = await exportProjectSources(project, temp);
        // The tests too: a large project has many
        const tests = await Promise.all(testFiles.map(async (file, i) => {
            const copy = path.join(temp, `t${i + 1}.st`);
            // One that cannot be read is the compiler's to report, under its own path
            return fs.promises.copyFile(file, copy).then(() => copy, () => path.resolve(file));
        }));
        const names = new Map([...inputs.map((i) => /** @type {[string, string]} */ ([path.basename(i.name), i.shown])),
            ...testFiles.map((file, i) => /** @type {[string, string]} */ ([path.basename(tests[i]), file]))]);
        // A local pack is made, or made again, with the compiler of this run
        const wanted = options.libraryStubs;
        const localStubs = wanted && wanted.mode !== 'off' ? {
            compilerPath: options.compilerPath, nodeCommand: options.nodePath || process.execPath, nodeEnv: options.nodeEnv,
            extensionRoot: options.extensionRoot, ...(wanted.localStubs || {})
        } : undefined;
        // Callers opt in (the Test Explorer and MCP pass the user's setting); a bare call passes no stubs.
        const stubScope = typeof options.stubProgressScope === 'function' ? options.stubProgressScope() : null;
        let stubs;
        try {
            stubs = await stubPackDirs(project.plcprojPath, {
                ...(wanted ?? { mode: 'off' }),
                ...(localStubs ? { localStubs } : {}),
                ...(stubScope ? { onProgress: stubScope.progress } : {})
            });
        } finally {
            if (stubScope) stubScope.end();
        }
        const projectDefines = projectDefineArgs(project.plcprojPath);
        const objectDefines = fileDefineArgs(projectDefines.objects, inputs.map((i) => ({ ...i, name: path.basename(i.name) })), project.plcprojPath);
        const ownFolder = String(wanted?.folder || '').trim();
        const noObject = path.join(temp, '0.st');
        await fs.promises.writeFile(noObject, '\n');
        const compile = async (/** @type {string[]} */ objects, /** @type {string[]} */ libraryDirs) => withShownNames(await runCompiler(
            {
                workDir: temp,
                compilerPath: options.compilerPath,
                nodePath: options.nodePath,
                nodeEnv: options.nodeEnv,
                dialectFile: path.join(options.extensionRoot, 'resources', 'dialects', 'twincat3.json'),
                // MinGW's COFF assembler stops at 32k sections when a test build includes many library stub packs;
                // -mbig-obj raises the limit (GNU as on PE targets only).
                cxxFlags: `-I "${path.join(options.extensionRoot, 'resources', 'compiler', 'include')}"${process.platform === 'win32' ? ' -Wa,-mbig-obj' : ''}`,
                defineArgs: [...projectDefines.args, ...definesOf(objectDefines.args, objects)],
                gppPath: options.gppPath,
                // The compiler wants a source, also for tests that need none of the project's objects
                sources: objects.length ? objects : [noObject],
                globalLists: globalLists.filter((g) => objects.includes(g.file)),
                libraryDirs,
                testFiles: tests
            },
            options.mode ?? [],
            { signal: options.signal, timeoutMs: options.timeoutMs }
        ), names);
        // A folder of the user's own packs is one directory of all of them: passed as it is.
        const parameters = libraryParameters(readLibraryReferences(project.plcprojPath) || []);
        /** @type {Set<string>} */
        const parameterNotes = new Set();
        /** The packs with the values the project gives their library parameters; the user's own folder stays as it is. */
        const withValues = async (/** @type {{dirs: string[], used: string[]}} */ packs) => {
            const { notes, ...made } = await packsWithParameters(packs, parameters, {
                cacheDir: wanted?.cacheDir || defaultCacheDir(), compilerPath: options.compilerPath, dialectFile: path.join(options.extensionRoot, 'resources', 'dialects', 'twincat3.json'),
                nodeCommand: options.nodePath || process.execPath, nodeEnv: options.nodeEnv, signal: options.signal
            });
            for (const note of notes) parameterNotes.add(note);
            return made;
        };
        let passed = ownFolder ? stubs : await withValues(await neededStubs(stubs, [...sources, ...tests]));
        let result = await compile(sources, passed.dirs);
        /** @type {string[]} */
        const repeated = [];
        const stopped = () => stoppedBeforeTests(result) && !options.signal?.aborted;
        // The packs were chosen by name: what stopped the run may be one that was left out.
        if (passed.dirs.length < stubs.dirs.length && stopped()) {
            passed = await withValues(stubs);
            repeated.push('The run did not compile with the library stubs the code names: it ran again with every library stub of the project.');
            result = await compile(sources, passed.dirs);
        }
        // An object does not compile: those the tests need may. Not for a failure of g++, which the smaller run would hide
        const objects = new Set(inputs.map((i) => i.shown));
        const inObject = (result.report?.diagnostics || []).some((/** @type {any} */ d) => d && d.severity !== 'warning' && objects.has(d.file));
        if (stopped() && inObject) {
            const testTexts = await Promise.all(tests.map((file) => fs.promises.readFile(file, 'utf8').catch(() => '')));
            const chosen = neededObjects(inputs.map((i) => i.unit), testTexts).map((i) => sources[i]);
            const fewer = ownFolder ? stubs : await withValues(await neededStubs(stubs, [...chosen, ...tests]));
            const again = chosen.length < sources.length ? await compile(chosen, fewer.dirs) : undefined;
            if (again && again.outcome === 'exit' && !stoppedBeforeTests(again)) {
                passed = fewer;
                repeated.push(`The project does not compile, so the tests ran with only the ${chosen.length} of its ${sources.length} objects they need. Start-up code in the others, such as FB_init of a global instance, did not run. Build Project shows the errors.`);
                result = again;
            } else {
                // The errors of the whole project's run: the smaller one can miss an object
                const own = new Set([...inputs.filter((i) => chosen.includes(i.name)).map((i) => i.shown), ...testFiles, ...tests]);
                const { report, others } = errorsOf(result.report, own);
                if (others) repeated.push(`${others} more error${others > 1 ? 's' : ''} in objects the tests do not need. Build Project shows them.`);
                if (again) repeated.push(`A second run with only the ${chosen.length} objects the tests need ${whyStopped(again)}`);
                result = { ...result, report };
            }
        }
        const stubNote = passed.used.length ? [`Library stubs: ${passed.used.join(', ')}.`] : [];
        return { result, inputs: inputs.map(({ filePath, shown }) => ({ filePath, name: shown })), notes: [...stubs.notes, ...parameterNotes, ...repeated, ...stubNote, ...projectDefines.notes, ...objectDefines.notes] };
    } finally {
        // A compiler that was stopped can hold its folder a moment longer on Windows; the result counts, not the folder
        await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
}

module.exports = { discoverTestFiles, exportProjectSources, reportMessages, reportSummary, runCompiler, runProjectTests, TEST_FILE };
