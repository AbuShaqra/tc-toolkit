/**
 * @file stubDownloadStatus.js
 * @description Status-bar indicator while library stub packs are downloaded (or local stubs
 * prepared). Stub packs are fetched quietly in the background by the extension host when the
 * language server asks for definitions, the "PLC Libraries" view fills its types, or a test run
 * starts. On a cold cache that can take a while; this shows what is being fetched and hides when
 * the run finishes.
 *
 * `vscode` is required lazily inside createStubDownloadStatus(), like projectStatusBar.js, so the
 * pure `progressText` helper stays unit-testable under plain Node.
 */

'use strict';

/** Shown on hover while the indicator is visible. */
const TOOLTIP = 'TC Toolkit is downloading the library stub packs used for definitions and unit tests. Each pack is cached after the first download.';

/**
 * The visible text for one `stubPacksFor` progress event.
 * @param {{phase?: string, name?: string, current?: number, total?: number}|null|undefined} event
 * @returns {string} '' for an event with nothing to show.
 */
function progressText(event) {
    if (!event || typeof event !== 'object') return '';
    if (event.phase === 'index') return 'TC Toolkit: downloading library stub index…';
    if (event.phase === 'pack') {
        const current = Number(event.current);
        const total = Number(event.total);
        const step = current > 0 && total > 0 ? ` (${current}/${total})` : '';
        const name = String(event.name || '').trim();
        return `TC Toolkit: downloading library stubs${step}${name ? `: ${name}` : ''}…`;
    }
    if (event.phase === 'local') {
        const name = String(event.name || '').trim();
        return `TC Toolkit: preparing local library stub${name ? `: ${name}` : ''}…`;
    }
    return '';
}

/**
 * Creates the status-bar item and returns a factory for one stub-download scope. A scope shows the
 * item on its first progress event and hides it in end() once no other scope is active; a cached
 * run that reports no progress never shows anything.
 * @param {vscode.ExtensionContext} context Extension context (the item is registered for disposal).
 * @returns {{scope: () => {progress: (event: any) => void, end: () => void}}}
 */
function createStubDownloadStatus(context) {
    const vscode = require('vscode');
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 96);
    item.name = 'TC Toolkit: library stubs';
    item.tooltip = TOOLTIP;
    context.subscriptions.push(item);
    /** Scope id → its latest text; the most recently updated active scope is shown. */
    const active = new Map();
    let currentId = null;
    let nextId = 0;
    const render = () => {
        if (active.size === 0) {
            item.hide();
            return;
        }
        if (!active.has(currentId)) currentId = [...active.keys()].pop();
        item.text = `$(sync~spin) ${active.get(currentId)}`;
        item.show();
    };

    return {
        scope() {
            let id = null;
            let ended = false;
            return {
                progress(event) {
                    if (ended) return;
                    const text = progressText(event);
                    if (!text) return;
                    if (id === null) id = ++nextId;
                    active.set(id, text);
                    currentId = id;
                    render();
                },
                end() {
                    if (ended) return;
                    ended = true;
                    if (id === null) return;
                    active.delete(id);
                    if (currentId === id) currentId = null;
                    render();
                }
            };
        }
    };
}

module.exports = { progressText, createStubDownloadStatus, TOOLTIP };
