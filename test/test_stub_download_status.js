/**
 * @file test_stub_download_status.js
 * @description The status-bar indicator shown while library stub packs are downloaded
 * (src/stubDownloadStatus.js): the text for each progress event, showing only when a network
 * fetch or local stub build actually starts, updating per pack, and hiding when the last
 * concurrent stub run ends. Runs under a stubbed `vscode` — no VS Code host needed.
 */

'use strict';

const Module = require('module');

let errors = 0;
function assert(cond, msg) {
    if (cond) {
        console.log(`[PASS] ${msg}`);
        return;
    }
    console.error(`[FAIL] ${msg}`);
    errors++;
}

const created = [];
const vscodeStub = {
    StatusBarAlignment: { Left: 1, Right: 2 },
    window: {
        createStatusBarItem(alignment, priority) {
            const item = {
                alignment, priority, text: '', tooltip: '', name: '', visible: false,
                show() { this.visible = true; },
                hide() { this.visible = false; },
                dispose() {}
            };
            created.push(item);
            return item;
        }
    }
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return originalLoad.apply(this, arguments);
};

const { progressText, createStubDownloadStatus, TOOLTIP } = require('../src/stubDownloadStatus');

assert(progressText({ phase: 'index' }) === 'TC Toolkit: downloading library stub index…', 'the index fetch has its own message');
assert(progressText({ phase: 'pack', name: 'Tc2_MC2', current: 2, total: 5 }) === 'TC Toolkit: downloading library stubs (2/5): Tc2_MC2…',
    'a pack fetch names the pack and its step');
assert(progressText({ phase: 'pack', name: 'Tc2_MC2' }) === 'TC Toolkit: downloading library stubs: Tc2_MC2…',
    'a pack fetch without a step still names the pack');
assert(progressText({ phase: 'local', name: 'Tc2_Foo' }) === 'TC Toolkit: preparing local library stub: Tc2_Foo…',
    'a local stub build has its own message');
assert(progressText(null) === '' && progressText({ phase: 'other' }) === '', 'an unknown event shows nothing');

const context = { subscriptions: [] };
const status = createStubDownloadStatus(context);
assert(created.length === 1 && created[0].tooltip === TOOLTIP && context.subscriptions.includes(created[0]),
    'one status-bar item is created, with a tooltip, and registered for disposal');
const item = created[0];

const cached = status.scope();
cached.end();
assert(item.visible === false, 'a scope that never fetches never shows the indicator');

const first = status.scope();
first.progress({ phase: 'index' });
assert(item.visible && item.text === '$(sync~spin) TC Toolkit: downloading library stub index…',
    'the first progress event shows the spinner in the status bar');
first.progress({ phase: 'pack', name: 'Tc2_MC2', current: 1, total: 3 });
assert(item.text === '$(sync~spin) TC Toolkit: downloading library stubs (1/3): Tc2_MC2…',
    'the text follows each pack fetched');

const second = status.scope();
second.progress({ phase: 'local', name: 'Tc2_Foo' });
assert(item.visible && item.text.includes('Tc2_Foo'), 'a second concurrent stub run updates the indicator');
second.end();
assert(item.visible && item.text === '$(sync~spin) TC Toolkit: downloading library stubs (1/3): Tc2_MC2…',
    'when the newer scope ends, the older active scope\'s text is shown again');
first.end();
assert(item.visible === false, 'the indicator hides when the last stub run ends');
first.progress({ phase: 'pack', name: 'Ignored', current: 1, total: 1 });
assert(!item.text.includes('Ignored'), 'a progress event after end() is ignored');
first.end();
assert(item.visible === false, 'end() twice is harmless');

if (errors > 0) {
    console.error(`\n${errors} assertion(s) failed.`);
    process.exit(1);
}
console.log('\nAll stub download status assertions passed.');
