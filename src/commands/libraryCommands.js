/**
 * @file libraryCommands.js
 * @description Registers the "PLC Libraries" view commands: refresh, regenerate the library
 * signatures from installed .library archives (or by driving a TwinCAT XAE shell for libraries that
 * need it), copy a namespace / qualified name, and insert a library symbol (name-only or with its full
 * parameter list) at the caret. The XAE drive is the one place the extension touches TwinCAT — see
 * src/xaeShell.js — and only when the user asks for it.
 */

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { findTwinCatShells, runSignatureGenerator } = require('../xaeShell');
const { insertTextForNode, formattedDefinitionForNode } = require('../libraryTreeProvider');
const { librarySignaturesFromArchives, mergeSignatureXml } = require('../core/libraryArchiveSignatures');

/**
 * Registers the PLC Libraries view commands.
 * @param {vscode.ExtensionContext} context The extension context.
 * @param {object} deps Injected collaborators owned by extension.js.
 * @param {any} deps.libraryProvider The library tree data provider.
 * @param {any} deps.provider The custom editor provider (for insert-at-caret routing).
 * @param {() => any} deps.getClient Returns the live LSP client, or undefined before start.
 * @param {import('../indexInputs').OwnWriteGate} deps.ownIndexWrites Suppresses the host's
 *   `.tmc`/signatures watcher while this command writes the dump and re-indexes on its own.
 * @param {() => void} [deps.refreshOpenDiagnostics] Asks the open custom-editor panes to re-request
 *   diagnostics; called after the definitions reindex so the fresh dump is seen without a reload.
 */
function registerLibraryCommands(context, { libraryProvider, provider, getClient, ownIndexWrites, refreshOpenDiagnostics }) {
    /**
     * Tells the user where the insert commands actually live. Both need the tree node the context
     * menu was opened on, so from the Command Palette they have nothing to act on.
     * @returns {void}
     */
    function insertNeedsANode() {
        vscode.window.showInformationMessage(
            'Right-click a library, type or member in the PLC Libraries view (or an object in PLC Objects) to insert it at the cursor.'
        );
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('twincat.refreshLibraries', () => libraryProvider.refresh()),
        // Regenerate library-signatures.xml by driving TwinCAT (see scripts/generate-library-signatures.ps1).
        // The dump carries what neither the archives nor the project's .tmc can give us — function
        // signatures, I/O of FBs the project has not adopted yet, and global constants — for every
        // referenced library. Once written, the normal reindex path picks it up offline.
        vscode.commands.registerCommand('twincat.updateLibraryDefinitions', async () => {
            const folders = vscode.workspace.workspaceFolders || [];
            if (folders.length === 0) {
                vscode.window.showErrorMessage('Open a TwinCAT project folder before updating library definitions.');
                return;
            }

            const workspaceFolder = folders[0].uri.fsPath;

            // Installed .library archives carry their declarations: when they cover every referenced
            // library, the dump is written from them with no XAE; the XAE driver below stays for the
            // compiled-library archives and other libraries it still has to export.
            const librariesConfig = vscode.workspace.getConfiguration('tcToolkit.libraries');
            let archive = { xml: '', covered: [], missing: [], references: [], notes: [] };
            try {
                archive = await librarySignaturesFromArchives(workspaceFolder, {
                    managedLibrariesPath: String(librariesConfig.get('managedLibrariesPath', '') || '').trim(),
                    repositoryFolders: librariesConfig.get('repositoryFolders', [])
                });
            } catch (e) {
                archive.notes = [`Installed .library archives could not be read: ${e instanceof Error ? e.message : String(e)}`];
            }
            if (archive.references.length > 0 && archive.missing.length === 0 && archive.covered.length > 0) {
                const output = vscode.window.createOutputChannel('TC Toolkit Library Definitions');
                output.clear();
                output.show(true);
                for (const line of archive.notes) output.appendLine(line);
                output.appendLine(`Using installed .library archives for ${archive.covered.length} referenced librar${archive.covered.length === 1 ? 'y' : 'ies'}.`);
                const code = await ownIndexWrites.run(async () => {
                    const exit = await vscode.window.withProgress({
                        location: vscode.ProgressLocation.Notification,
                        title: 'Updating library definitions',
                        cancellable: false
                    }, async (progress) => {
                        progress.report({ message: `Writing library definitions from ${archive.covered.length} installed .library archive(s)...` });
                        const dumpPath = path.join(workspaceFolder, 'library-signatures.xml');
                        try {
                            fs.writeFileSync(dumpPath, archive.xml, 'utf8');
                            output.appendLine(`Wrote ${archive.xml.length} characters to ${dumpPath}`);
                            return 0;
                        } catch (e) {
                            const message = e instanceof Error ? e.message : String(e);
                            output.appendLine(`Failed to write ${dumpPath}: ${message}`);
                            vscode.window.showErrorMessage(`Failed to update library definitions: ${message}`);
                            return 1;
                        }
                    });
                    if (exit !== 0) return exit;
                    const client = getClient();
                    if (client) {
                        try {
                            await client.sendRequest('custom/reindex', { folders: folders.map(f => f.uri.toString()) });
                            if (typeof refreshOpenDiagnostics === 'function') refreshOpenDiagnostics();
                        } catch (e) {
                            console.error('Failed to re-index after updating library definitions:', e);
                        }
                    }
                    return exit;
                });
                if (code !== 0) return;
                libraryProvider.refresh();
                vscode.window.showInformationMessage(`Library definitions updated from ${archive.covered.length} installed .library archive${archive.covered.length === 1 ? '' : 's'}.`);
                return;
            }

            // A path set in tcToolkit.xaeShell.* (and present on disk) wins over discovery for its shell.
            const xaeConfig = vscode.workspace.getConfiguration('tcToolkit.xaeShell');
            const shells = findTwinCatShells({ path4024: xaeConfig.get('path4024', ''), path4026: xaeConfig.get('path4026', '') });
            if (shells.length === 0) {
                const missing = archive.missing.map((r) => r.title).filter(Boolean);
                vscode.window.showErrorMessage(
                    'Updating library definitions requires a TwinCAT XAE installation (TcXaeShell) on this machine, ' +
                    'because only TwinCAT itself can export library signatures for compiled libraries and libraries not installed as .library archives' +
                    (missing.length ? ` (needs XAE: ${missing.join(', ')})` : '') + '.'
                    + (archive.notes.length ? ` ${archive.notes.join(' ')}` : '')
                    + ' The extension works fully offline without it — you will just miss signatures for libraries the project does not already use.'
                );
                return;
            }

            const scriptPath = path.join(context.extensionPath, 'scripts', 'generate-library-signatures.ps1');
            if (!fs.existsSync(scriptPath)) {
                vscode.window.showErrorMessage(`Generator script not found: ${scriptPath}`);
                return;
            }

            // Which shell dumps the signatures is a real decision, not a detail: the same library can
            // produce different signatures from the 32-bit and the 64-bit shell (visualisation libraries
            // are the known case). So confirm — with one shell installed the pick is a confirmation,
            // with two it is a choice — and treat a cancelled pick as "do nothing".
            //
            // `tcToolkit.libraryDefinitions.shell` skips the prompt for people who always use the same
            // one. A configured shell that is NOT installed falls back to asking rather than to the
            // other bitness: silently producing the signatures the user configured *against* is the one
            // outcome this whole setting exists to prevent.
            const configured = vscode.workspace.getConfiguration('tcToolkit').get('libraryDefinitions.shell', 'ask');
            const preferred = configured !== 'ask' ? shells.find(s => s.id === configured) : null;

            let shell = preferred;
            if (!shell) {
                if (configured !== 'ask') {
                    vscode.window.showWarningMessage(
                        `tcToolkit.libraryDefinitions.shell is set to "${configured}", but that XAE Shell is not ` +
                        'installed. Choose one instead.'
                    );
                }
                const picked = await vscode.window.showQuickPick(
                    shells.map(s => ({
                        label: s.label,
                        description: s.exePath,
                        detail: `${s.progId} — signatures can differ between the 32-bit and the 64-bit shell ` +
                                '(visualisation libraries especially), so pick the one this project is built with.',
                        shell: s
                    })),
                    {
                        title: 'Update Library Definitions',
                        placeHolder: shells.length > 1
                            ? 'Which TwinCAT XAE Shell should generate the library signatures?'
                            : 'Confirm the TwinCAT XAE Shell that will generate the library signatures',
                        ignoreFocusOut: true
                    }
                );
                if (!picked) return;  // cancelled — nothing has been started yet, so nothing to undo
                shell = picked.shell;
            }

            const output = vscode.window.createOutputChannel('TC Toolkit Library Definitions');
            output.clear();
            output.show(true);
            for (const line of archive.notes) output.appendLine(line);

            // The dump write and our own re-index run inside the gate, so the watcher does not answer the
            // write with a second full scan.
            const code = await ownIndexWrites.run(async () => {
                const exit = await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Updating TwinCAT library definitions',
                    cancellable: false
                }, async (progress) => {
                    progress.report({ message: `Starting ${shell.label} (this can take a minute)...` });
                    return runSignatureGenerator(scriptPath, workspaceFolder, shell, output, (line) => {
                        // The script's own progress lines are already user-facing prose — surface them as-is.
                        progress.report({ message: line });
                    });
                });

                if (exit !== 0) {
                    vscode.window.showErrorMessage(
                        'Failed to update library definitions. See the "TC Toolkit Library Definitions" output channel for details.'
                    );
                    return exit;
                }
                // Keep the archive-derived definitions for installed .library libraries covered above.
                if (archive.covered.length > 0 && archive.xml) {
                    const dumpPath = path.join(workspaceFolder, 'library-signatures.xml');
                    try {
                        const merged = mergeSignatureXml(fs.readFileSync(dumpPath, 'utf8'), archive.xml);
                        fs.writeFileSync(dumpPath, merged, 'utf8');
                        output.appendLine(`Wrote library definitions from ${archive.covered.length} installed .library archive(s) into the dump.`);
                    } catch (e) {
                        output.appendLine(`Could not merge .library definitions: ${e instanceof Error ? e.message : String(e)}`);
                    }
                }

                // The dump is only data on disk until the LSP re-reads it: custom/reindex is what runs
                // indexLibrarySignatures and merges it into the type registry. Refresh the view afterwards so
                // the two can never disagree about what is indexed (same order as the .plcproj watcher).
                const client = getClient();
                if (client) {
                    try {
                        await client.sendRequest('custom/reindex', { folders: folders.map(f => f.uri.toString()) });
                        // The index now holds the dump, but an open pane still shows the diagnostics from
                        // before it (the webview only re-requests them on an edit or this message), so a
                        // type the dump now verifies kept its "could not be verified" note until a reload.
                        if (typeof refreshOpenDiagnostics === 'function') refreshOpenDiagnostics();
                    } catch (e) {
                        console.error('Failed to re-index after updating library definitions:', e);
                    }
                }
                return exit;
            });
            if (code !== 0) return;

            libraryProvider.refresh();
            vscode.window.showInformationMessage('TwinCAT library definitions updated.');
        }),
        vscode.commands.registerCommand('twincat.copyLibraryNamespace', async (node) => {
            if (!node || !node.entry) return;
            await vscode.env.clipboard.writeText(node.entry.namespace);
            vscode.window.setStatusBarMessage(`Copied "${node.entry.namespace}"`, 3000);
        }),
        vscode.commands.registerCommand('twincat.copyQualifiedName', async (node) => {
            if (!node || !node.type) return;
            const qualified = `${node.namespace}.${node.type.name}`;
            await vscode.env.clipboard.writeText(qualified);
            vscode.window.setStatusBarMessage(`Copied "${qualified}"`, 3000);
        }),
        // Insert at the caret. A TwinCAT file is a webview, not a text editor, so the insert has to be
        // posted to the panel; only a loose .st file goes through the normal editor API.
        // (`insertNeedsANode` is hoisted below — a function declaration, so it exists by the time a
        // command actually runs.)
        vscode.commands.registerCommand('twincat.insertAtCursor', async (node) => {
            // No node = invoked from the Command Palette. Returning silently reads as "broken" to
            // someone who went looking for the feature, which is exactly how it gets reported.
            if (!node) { insertNeedsANode(); return; }
            const text = insertTextForNode(node);
            if (!text) return;
            // A library inserts `Namespace.` — the caret then sits exactly where namespace-qualified
            // completion fires, so open the list for the user.
            const triggerSuggest = node.kind === 'library';

            if (provider.insertTextIntoActivePanel(text, triggerSuggest)) return;

            const editor = vscode.window.activeTextEditor;
            if (editor) {
                await editor.edit(b => b.insert(editor.selection.active, text));
                return;
            }
            vscode.window.showWarningMessage('Open a TwinCAT file and place the cursor where you want to insert.');
        }),
        // Same insertion path, but with the type's full parameter list laid out — the bare name is no
        // use for an FB with a dozen inputs you would then have to look up one by one.
        vscode.commands.registerCommand('twincat.insertDefinitionAtCursor', async (node) => {
            if (!node) { insertNeedsANode(); return; }
            const text = formattedDefinitionForNode(node);
            if (!text) return;

            if (provider.insertTextIntoActivePanel(text, false)) return;

            const editor = vscode.window.activeTextEditor;
            if (editor) {
                await editor.edit(b => b.insert(editor.selection.active, text));
                return;
            }
            vscode.window.showWarningMessage('Open a TwinCAT file and place the cursor where you want to insert.');
        })
    );
}

module.exports = { registerLibraryCommands };
