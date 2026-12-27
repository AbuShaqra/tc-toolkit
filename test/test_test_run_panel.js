/**
 * @file test_test_run_panel.js
 * @description R21: a Test Explorer run records its text in the run itself, so VS Code's Test
 * Results panel no longer says "The test run did not record any output". Drives the real run
 * handler of src/commands/testCommands.js under a stubbed `vscode` against the sample project's
 * sidecar tests (the bundled compiler and g++; skips without g++).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const { resolveGpp, thisMachine } = require('../src/gpp');
const { createProjectMap } = require('../src/lsp/projectMap');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

const REPO = path.join(__dirname, '..');
const ORIGINAL = path.join(REPO, 'sample', 'TcToolkitSample');
if (!fs.existsSync(ORIGINAL) || resolveGpp({ configured: '', ...thisMachine() }).ok !== true) {
    console.log('[SKIP] needs the sample project and g++');
    process.exit(0);
}
// A copy of the sample with a pragma the compiler does not know, so the run has a compiler warning to carry.
const SAMPLE = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'tctk-run-panel-')), 'TcToolkitSample');
fs.cpSync(ORIGINAL, SAMPLE, { recursive: true });
process.on('exit', () => { try { fs.rmSync(path.dirname(SAMPLE), { recursive: true, force: true }); } catch { /* best effort */ } });
const GVL = path.join(SAMPLE, 'TcToolkitSample_PLC', 'GVLs', 'GVL_Hmi.TcGVL');
const gvlText = fs.readFileSync(GVL, 'utf8');
if (!gvlText.includes("{attribute 'qualified_only'}")) throw new Error('GVL_Hmi no longer starts with the qualified_only pragma');
fs.writeFileSync(GVL, gvlText.replace("{attribute 'qualified_only'}", "{attribute 'qualified_only'}\r\n{attribute 'tc_toolkit_unknown_pragma'}"));

/** A TestItemCollection over a Map. */
function collection() {
    const map = new Map();
    return {
        add: (item) => map.set(item.id, item),
        replace: (items) => { map.clear(); for (const item of items) map.set(item.id, item); },
        forEach: (fn) => map.forEach((item) => fn(item)),
        get size() { return map.size; }
    };
}

const recorded = [];
const results = [];
let profileHandler;
let ended = false;
const disposable = { dispose() {} };
const vscodeStub = {
    Uri: { file: (p) => ({ scheme: 'file', fsPath: p }) },
    Range: class { constructor(...a) { this.a = a; } },
    Position: class { constructor(l, c) { this.line = l; this.character = c; } },
    Location: class { constructor(u, r) { this.uri = u; this.range = r; } },
    Diagnostic: class { constructor(r, m, s) { this.range = r; this.message = m; this.severity = s; } },
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    TestMessage: class { constructor(m) { this.message = m; } },
    TestRunProfileKind: { Run: 1 },
    TestRunRequest: class { constructor(include, exclude, profile) { this.include = include; this.exclude = exclude; this.profile = profile; } },
    window: {
        createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
        showInformationMessage: () => undefined,
        activeTextEditor: undefined
    },
    languages: { createDiagnosticCollection: () => ({ clear() {}, set() {}, dispose() {} }) },
    workspace: {
        // The default limit is for a user's machine; what a slow one shows here must not depend on it
        getConfiguration: () => ({ get: (key, fallback) => (key === 'timeoutMs' ? 600000 : fallback) }),
        findFiles: async () => [],
        createFileSystemWatcher: () => ({ onDidCreate() {}, onDidChange() {}, onDidDelete() {}, dispose() {} }),
        onDidSaveTextDocument: () => disposable,
        onDidChangeConfiguration: () => disposable
    },
    commands: { registerCommand: () => disposable, executeCommand: async () => undefined },
    tests: {
        createTestController: () => ({
            items: collection(),
            createTestItem: (id, label, uri) => ({ id, label, uri, children: collection() }),
            createRunProfile: (label, kind, handler) => { profileHandler = handler; return disposable; },
            createTestRun: () => ({
                token: { onCancellationRequested: () => disposable },
                appendOutput: (text, location, item) => recorded.push({ text, item }),
                passed: (item) => results.push(['passed', item.label]),
                failed: (item) => results.push(['failed', item.label]),
                errored: (item, m) => results.push(['errored', item.label, m && m.message]),
                skipped: (item) => results.push(['skipped', item.label]),
                end: () => { ended = true; }
            }),
            dispose() {}
        })
    }
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.call(this, request, ...rest);
};

const { registerTestCommands } = require('../src/commands/testCommands');
const state = new Map();
const context = {
    extensionPath: REPO,
    subscriptions: [],
    workspaceState: { get: (k) => state.get(k), update: async (k, v) => { state.set(k, v); } }
};
const projectMap = createProjectMap([SAMPLE]);
registerTestCommands(context, { getProjectMap: () => projectMap });

(async () => {
    await profileHandler(new vscodeStub.TestRunRequest(undefined, undefined, undefined));
    const text = recorded.map((r) => r.text).join('');
    assert(ended, 'the run ended');
    assert(results.length === 18 && results.every((r) => r[0] === 'passed'),
        `the sample's 18 tests passed (${results.filter((r) => r[0] === 'passed').length}/${results.length})`);
    assert(recorded.length > 0, 'the run recorded output for the Test Results panel');
    assert(!/[^\r]\n/.test(text), 'every recorded line ends in CRLF');
    assert(recorded.filter((r) => /^PASSED {2}/.test(r.text) && r.item).length === 18,
        'one PASSED line per test, attached to its test item');
    assert(/^18 passed, 0 failed, 0 skipped\r\n$/m.test(text), 'the run closes with its summary');
    assert(/Compiled \d+ of the project's \d+ objects/.test(text), 'what the run says about itself reaches the panel, not only the output channel');
    if (errors > 0) {
        console.error(`\n${errors} test-run panel assertion(s) failed.`);
        process.exit(1);
    }
    console.log('\nAll test-run panel assertions passed.');
})().catch((e) => { console.error(e); process.exit(1); });
