/**
 * @file compile.js
 * @description The compile check of one PLC project, VS Code-free (roadmap R16, phase 1): the setup
 * check, the check units of the project's objects, the library declarations, the project's and each
 * object's compiler defines, the bundled compiler's run through src/compileCheck.js, and the notes a
 * run's summary carries. ONE implementation, used by Build Project (src/commands/compileCommands.js)
 * and later by the MCP server.
 *
 * Nothing here reads a setting or shows anything: the compiler and Node paths come in as `settings`,
 * the text of each file through `readText` (the extension folds unsaved edits and Manual Sync's pending
 * edits into it; the server reads the disk), the `.plcproj` through `readPlcproj`. Each problem the
 * compiler reports comes back placed on its file, component, pane and pane line (compileCheck's
 * `CompileDiagnostic`).
 *
 * With `generateCpp`, compileProject also tries the C++ generation after a check with no errors and says
 * where it stops; the C++ is not kept. Writing it into the project and the g++ build (roadmap R13) stay
 * in the command file, which runs them from the `compilerRun` this module returns.
 */

'use strict';

const os = require('os');
const path = require('path');
const { parseTwinCatXml } = require('../xmlParser');
const { checkSetup, buildCheckInputs, runCheck, summarize } = require('../compileCheck');
const { mapUnitPosition } = require('../checkUnit');
const { runGenerate, libraryCoverage } = require('../cppGenerate');
const { prepareLibraryCheck } = require('../libraryDecls');
const { installedLibraryKnowledge } = require('./libraryReferences');
const { projectDefineArgs, fileDefineArgs } = require('../compilerDefines');

/**
 * The installed libraries' namespace/title list for a check (roadmap R30 B4): the pre-gather the
 * async callers do so `libraryDecls.js` can stay synchronous. Never throws: a failure simply leaves
 * the list out, and the check runs as before.
 * @param {Object} [options] Passed to libraryReferences.discoverInstalledLibraries.
 * @returns {Promise<{namespaces: string[], titles: string[], unknown?: boolean, partial?: boolean}|null>}
 */
async function readInstalledLibraries(options) {
    try { return await installedLibraryKnowledge(options || {}); } catch (e) { return null; }
}

/**
 * @typedef {Object} CompileProject The project a check runs on (a project map entry).
 * @property {string} dir The project's directory.
 * @property {string} plcprojPath Its `.plcproj`.
 * @property {Map<string, string>} objectFiles Normalized path → the object file's real path (src/lsp/projectMap.js).
 */

/**
 * @typedef {Object} CompileSettings What the extension reads from `tcToolkit.compiler.*`.
 * @property {string} compilerPath '' = the bundled compiler.
 * @property {string} nodePath '' = discovery.
 */

/**
 * @typedef {Object} CompileDefines The defines a run passes to the compiler.
 * @property {import('../compilerDefines').CompilerDefine[]} defines The project's defines.
 * @property {import('../compilerDefines').ObjectDefines[]} objects The per-object defines.
 * @property {string[]} args The compiler arguments (project and per object).
 * @property {string[]} notes What could not be used, and why.
 */

/**
 * @typedef {Object} CheckOutcome
 * @property {any} result runCheck's result; null when the project has nothing to check.
 * @property {ReturnType<typeof buildCheckInputs>} built
 * @property {string[]} unreadable Object files that could not be read.
 * @property {import('../libraryDecls').LibraryCheck|null} library
 * @property {CompileDefines|null} defines
 * @property {any} [compilerRun] The compiler run's options (without the library filter), for the
 *   C++ generation that may follow; absent when nothing was checked.
 */

/**
 * Checks everything a run needs before it starts (the compiler file, a Node new enough to run it).
 * @param {CompileSettings} settings
 * @param {{extensionRoot: string, spawn?: Function, nodeDiscovery?: import('../compileCheck').NodeDiscovery}} o
 * @returns {ReturnType<typeof checkSetup>}
 */
function checkCompileSetup(settings, { extensionRoot, spawn, nodeDiscovery }) {
    return checkSetup(settings, { ...(nodeDiscovery || {}), spawn: /** @type {any} */ (spawn), extensionRoot });
}

/**
 * Runs the compile check on one project.
 * @param {Object} o
 * @param {CompileProject} o.project
 * @param {Awaited<ReturnType<typeof checkSetup>>} o.setup A successful setup check.
 * @param {string} o.extensionRoot Where the dialect file is (`resources/dialects/twincat3.json`).
 * @param {string[]} [o.roots] The workspace roots the library files are looked for under.
 * @param {(filePath: string) => Promise<string>} o.readText An object file's current text; a throw
 *   counts the file as unreadable.
 * @param {(plcprojPath: string) => string} o.readPlcproj The `.plcproj` text (for its defines).
 * @param {Function} [o.spawn] Child-process factory, for tests.
 * @param {{namespaces: string[], titles: string[], unknown?: boolean, partial?: boolean}|null} [o.installedLibraries]
 *   The pre-gathered installed-store list (R30 B4); omitted, none is used.
 * @param {boolean} [o.strictLibraryTypes] Keep an unverified library type an error (R30 D).
 * @param {(cancel: () => void) => void} [o.onCancel] Registers the run's cancel.
 * @param {() => boolean} [o.isCancelled] Polled between files while they are read.
 * @param {(defines: CompileDefines) => void} [o.onDefines] Told the defines before the compiler runs.
 * @returns {Promise<CheckOutcome|null>} null when cancelled while the files were read.
 */
async function runProjectCheck(o) {
    const { project, setup } = o;
    /** @type {Array<{filePath: string, text: string}>} */
    const files = [];
    /** @type {string[]} */
    const unreadable = [];
    for (const filePath of project.objectFiles.values()) {
        if (o.isCancelled && o.isCancelled()) return null;
        try { files.push({ filePath, text: await o.readText(filePath) }); } catch (e) { unreadable.push(filePath); }
    }
    const built = buildCheckInputs(files, parseTwinCatXml);
    if (built.inputs.length === 0) {
        return { result: null, built, unreadable, library: null, defines: null };
    }
    // Library declarations, from this machine's own library files (libraryDecls.js); they exist only
    // inside runCheck's temporary directory.
    const library = prepareLibraryCheck({
        projectDir: project.dir,
        roots: o.roots || [],
        inputs: built.inputs,
        compilerPath: setup.compilerPath,
        installedLibraries: o.installedLibraries,
        strictLibraryTypes: o.strictLibraryTypes === true
    });
    // The project's compiler defines choose the branches of {IF defined(X)} pragmas; an object's own
    // defines apply to the unit built from that object only.
    const projectDefines = projectDefineArgs(project.plcprojPath, o.readPlcproj);
    const perObject = fileDefineArgs(projectDefines.objects, library.inputs, project.plcprojPath);
    /** @type {CompileDefines} */
    const defines = {
        defines: projectDefines.defines, objects: projectDefines.objects,
        args: [...projectDefines.args, ...perObject.args], notes: [...projectDefines.notes, ...perObject.notes]
    };
    if (o.onDefines) o.onDefines(defines);
    const compilerRun = {
        nodeCommand: setup.nodeCommand,
        defineArgs: defines.args,
        nodeEnv: setup.nodeEnv,
        compilerPath: setup.compilerPath,
        dialectFile: path.join(o.extensionRoot, 'resources', 'dialects', 'twincat3.json'),
        inputs: library.inputs,
        extraFiles: library.extraFiles,
        spawn: /** @type {any} */ (o.spawn),
        onCancel: o.onCancel
    };
    const result = await runCheck({ ...compilerRun, libraryFilter: library.filter, libraryReclassify: library.reclassify });
    return { result, built, unreadable, library, defines, compilerRun };
}

/**
 * Whether a run should suggest updating the library definitions: the project references libraries,
 * but no library signatures were found to check its calls into them.
 * @param {import('../libraryDecls').LibraryCheck|null} library
 * @returns {boolean}
 */
function needsLibraryDumpHint(library) {
    return !!(library && !library.hasSignatures && library.referencesLibraries);
}

/** The note that suggests updating the library definitions. */
const LIBRARY_DUMP_HINT = 'Run "TC Toolkit: Update Library Definitions" to check calls into libraries too.';

/**
 * What a finished check could not show as problems, as sentences for its summary: messages tied to
 * no object, files not compiled, filtered library errors, the compiler defines' notes.
 * @param {CheckOutcome} outcome A finished check (`result.status === 'done'`).
 * @param {{definesWhere: string, dumpHint?: boolean, dumpHintText?: string}} o `definesWhere`: where the defines' notes can
 *   be read (`the "…" output`); `dumpHint`: add the library-definitions hint (`dumpHintText`, default
 *   {@link LIBRARY_DUMP_HINT}: a caller that cannot run the command words it its own way).
 * @returns {string[]}
 */
function checkNotes(outcome, { definesWhere, dumpHint, dumpHintText }) {
    const { result, built, unreadable, defines, library } = outcome;
    /** @type {string[]} */
    const notes = [];
    // Diagnostics that name no object cannot be placed; they are shown, never dropped.
    if (result.general.length > 0) {
        notes.push(`${result.general.length} message(s) not tied to an object: ` +
            result.general.slice(0, 3).map((/** @type {{message: string}} */ g) => g.message).join('; ') + (result.general.length > 3 ? '; …' : '') + '.');
    }
    const left = unreadable.length + built.unparsed.length;
    if (left > 0) notes.push(`${left} file(s) could not be read as TwinCAT objects and were not compiled.`);
    if (built.skipped.length > 0) notes.push(`${built.skipped.length} SFC transition(s) were not compiled.`);
    if (result.filteredLibraryDiagnostics > 0) {
        // Name what was suppressed when the filter can say: "no errors" next to an unnamed suppressed
        // error reads like a failure, when it is the conservative library filter doing its job (R32).
        const names = library && typeof library.undeclaredUses === 'function'
            ? library.undeclaredUses(result.filteredLibrary).map((/** @type {{name: string}} */ u) => u.name).filter(Boolean)
            : [];
        const shown = names.slice(0, 3).join(', ');
        notes.push(`${result.filteredLibraryDiagnostics} error(s) on library symbols with no declaration available were not shown` +
            (shown ? `: ${shown}${names.length > 3 ? '; …' : ''}` : '') + '.');
    }
    if (result.information > 0) {
        notes.push(`${result.information} library name(s) could not be verified here and are shown as Information in the Problems panel, not as errors.`);
    }
    if (result.libraryMessages.length > 0) {
        notes.push(`${result.libraryMessages.length} message(s) about the generated library declarations (not your code) were not shown: ` +
            result.libraryMessages.slice(0, 2).map((/** @type {{message: string}} */ m) => m.message).join('; ') + (result.libraryMessages.length > 2 ? '; …' : '') + '.');
    }
    const missingDefines = Array.isArray(result.missingDefines) ? result.missingDefines : [];
    if (missingDefines.length > 0) {
        const names = [...new Set(missingDefines.map((/** @type {{name: string}} */ m) => m.name))];
        const replaced = Number(result.suppressedUndeclared) || 0;
        notes.push(`Compiler define${names.length === 1 ? '' : 's'} not set: ${names.join(', ')}` +
            (replaced > 0 ? ` (${replaced} undeclared-variable error(s) replaced by the hint)` : '') + '.');
    }
    if (defines && defines.notes.length > 0) {
        notes.push(`${defines.notes.length} note(s) on the project's compiler defines: see ${definesWhere}.`);
    }
    if (dumpHint) notes.push(dumpHintText || LIBRARY_DUMP_HINT);
    return notes;
}

/** A message without the path of the run's temporary folder. */
const withoutTempFolder = (/** @type {string} */ text) => text.split(os.tmpdir()).join('').replace(/[^\s'"`]*twincat-compile-\w+[\\/]?/g, '');

/**
 * The errors of a C++ generation, from what the compiler printed.
 * @param {string} log
 * @param {{inputs: import('../compileCheck').CheckInput[], extraFiles?: import('../compileCheck').ExtraInput[]}} run
 * @returns {{problems: import('../compileCheck').CompileDiagnostic[], other: string[]}} `problems`: on their file,
 *   component, pane and pane line. `other`: in a library's declaration, or without a place.
 */
function placeGenerateErrors(log, run) {
    const byName = new Map(run.inputs.map(i => [i.name.toLowerCase(), i]));
    const libraryFiles = new Map((run.extraFiles || []).map(f => [f.name.toLowerCase(), f]));
    /** @type {import('../compileCheck').CompileDiagnostic[]} */
    const problems = [];
    /** @type {string[]} */
    const other = [];
    const seen = new Set();
    for (const text of String(log || '').split(/\r?\n/)) {
        // `1.st:2:5: error: …`, `1.st: error: …`, `[library] error: …` or `error: …`; not an excerpt of the source (`  2 | …`)
        const found = /^\s*(?:(\[[^\]]+\])\s*)?(?:(.+?)(?::(\d+):(\d+))?:\s*)?error:\s*(\S.*)$/i.exec(/^\s*\d*\s*\||^[^']*?\bwarning:/i.test(text) ? '' : text);
        if (!found) continue;
        const m = ['', found[2] || '', found[3], found[4], `${found[1] ? `${found[1]} ` : ''}${withoutTempFolder(found[5])}`];
        const key = [path.basename(m[1]), m[2], m[3], m[4]].join(':');
        if (seen.has(key)) continue;
        seen.add(key);
        const name = path.basename(m[1] || '').toLowerCase();
        const input = byName.get(name);
        const library = libraryFiles.get(name);
        if (input) {
            const at = mapUnitPosition(input.unit, { line: Number(m[2]), column: Number(m[3]) });
            problems.push({ filePath: input.filePath, componentId: at.componentId, pane: at.pane, line: at.line, column: at.column, endLine: at.endLine, endColumn: at.endColumn, severity: 'error', message: m[4], exact: at.exact });
        } else if (library) {
            // A file may hold several declarations: the last that starts at or before the error
            const before = library.text.split('\n').slice(0, Number(m[2]) || 1).join('\n');
            const heads = [...before.matchAll(/^\s*(?:TYPE|FUNCTION_BLOCK|FUNCTION|INTERFACE)\s+(?:(?:PUBLIC|INTERNAL|ABSTRACT|FINAL)\s+)*(\w+)/gim)];
            const symbol = library.globalListName || (m[2] && heads.length > 0 ? heads[heads.length - 1][1] : '');
            other.push(`in the declaration of ${symbol ? `the library symbol ${symbol}` : 'a library symbol'}: ${m[4]}`);
        } else other.push(m[4]);
    }
    return { problems, other };
}

/**
 * @typedef {Object} CppTrial Whether the project's C++ can be generated.
 * @property {'skipped'|'done'|'failed'|'timeout'} status `skipped`: the check has errors.
 * @property {string} message Why not, when it failed.
 * @property {number} lines Of the generated `.cpp` and `.hpp`.
 * @property {import('../compileCheck').CompileDiagnostic[]} problems Where it stopped.
 * @property {string[]} other Errors in a library's declaration, or without a place.
 * @property {import('../cppGenerate').LibraryCoverage[]} libraries Library code the C++ does not contain.
 * @property {number} durationMs
 */

/**
 * Generates the C++ of a checked project and throws it away.
 * @param {CheckOutcome} outcome A finished check.
 * @returns {Promise<CppTrial|null>} null when cancelled.
 */
async function tryGenerateCpp({ result, library, compilerRun }) {
    /** @type {CppTrial} */
    const trial = { status: 'skipped', message: '', lines: 0, problems: [], other: [], libraries: [], durationMs: 0 };
    if (result.errors > 0 || !library) return trial;
    const libraries = libraryCoverage({
        declaredSymbols: library.declaredSymbols, compilerSubstitutes: library.compilerSubstitutes, undeclared: library.undeclaredUses(result.filteredLibrary)
    });
    const gen = await runGenerate({ ...compilerRun, stem: 'project' });
    if (gen.status === 'cancelled') return null;
    const lines = [gen.cppText, gen.hppText].reduce((n, t) => n + (t ? t.split('\n').length : 0), 0);
    return { ...trial, status: gen.status, message: withoutTempFolder(gen.message), lines, libraries, durationMs: gen.durationMs, ...(gen.status === 'failed' ? placeGenerateErrors(gen.log, compilerRun) : {}) };
}

/**
 * @typedef {Object} CompileProjectResult The whole check of one project, for a caller with no UI.
 * @property {boolean} ok True when the check ran to its end (its problems may include errors).
 * @property {'setup'|'empty'|'cancelled'|'failed'|'timeout'|string} [reason] Why not, when not ok.
 * @property {string} [message]
 * @property {number} [errors]
 * @property {number} [warnings]
 * @property {import('../compileCheck').CompileDiagnostic[]} [problems] Each on its file, component,
 *   pane and pane line.
 * @property {string[]} [notes]
 * @property {string} [summary] One paragraph: the counts, then the notes.
 * @property {CompileDefines|null} [defines]
 * @property {CppTrial} [cpp] With `generateCpp`.
 * @property {number} [durationMs]
 */

/**
 * Setup check, check, summary and, when asked, a trial of the C++ generation in one call: what a caller without VS Code runs.
 * @param {Object} o
 * @param {CompileProject} o.project
 * @param {string} o.projectName For the summary.
 * @param {CompileSettings} o.settings
 * @param {string} o.extensionRoot
 * @param {string[]} [o.roots]
 * @param {(filePath: string) => Promise<string>} o.readText
 * @param {(plcprojPath: string) => string} o.readPlcproj
 * @param {Function} [o.spawn]
 * @param {import('../compileCheck').NodeDiscovery} [o.nodeDiscovery]
 * @param {(cancel: () => void) => void} [o.onCancel]
 * @param {() => boolean} [o.isCancelled]
 * @param {boolean} [o.strictLibraryTypes] Keep an unverified library type an error (R30 D).
 * @param {{namespaces: string[], titles: string[], unknown?: boolean, partial?: boolean}|null} [o.installedLibraries]
 *   A pre-gathered installed-store list; omitted, one is gathered here (R30 B4).
 * @param {string} [o.definesWhere] Where the defines' notes go (default: the result's `defines`).
 * @param {string} [o.dumpHintText] The library-definitions hint in this caller's words (default
 *   {@link LIBRARY_DUMP_HINT}, which names the VS Code command).
 * @param {boolean} [o.generateCpp] Also try the C++ generation after a check with no errors.
 * @param {() => void} [o.onGenerate] Told when it starts.
 * @returns {Promise<CompileProjectResult>}
 */
async function compileProject(o) {
    const setup = await checkCompileSetup(o.settings, { extensionRoot: o.extensionRoot, spawn: o.spawn, nodeDiscovery: o.nodeDiscovery });
    if (!setup.ok) return { ok: false, reason: 'setup', message: setup.problems.map(p => p.message).join(' ') };
    // R30 B4: an installed-store list, gathered once per run (never per keystroke) and never fatal.
    const installedLibraries = o.installedLibraries !== undefined ? o.installedLibraries : await readInstalledLibraries();
    const outcome = await runProjectCheck({
        project: o.project, setup, extensionRoot: o.extensionRoot, roots: o.roots, readText: o.readText, readPlcproj: o.readPlcproj,
        spawn: o.spawn, onCancel: o.onCancel, isCancelled: o.isCancelled,
        installedLibraries, strictLibraryTypes: o.strictLibraryTypes === true
    });
    if (!outcome || (outcome.result && outcome.result.status === 'cancelled')) return { ok: false, reason: 'cancelled' };
    if (!outcome.result) return { ok: false, reason: 'empty', message: `${o.projectName} has no TwinCAT objects to compile.` };
    const { result } = outcome;
    if (result.status !== 'done') return { ok: false, reason: result.status, message: result.message };
    const notes = checkNotes(outcome, { definesWhere: o.definesWhere || 'the result\'s defines', dumpHint: needsLibraryDumpHint(outcome.library), dumpHintText: o.dumpHintText });
    if (o.generateCpp && result.errors === 0 && o.onGenerate) o.onGenerate();
    const cpp = o.generateCpp ? await tryGenerateCpp(outcome) : undefined;
    if (cpp === null) return { ok: false, reason: 'cancelled' };
    return {
        ok: true, errors: result.errors, warnings: result.warnings, problems: result.diagnostics.slice(), notes,
        summary: [summarize(result, o.projectName), ...notes].join(' '), defines: outcome.defines, durationMs: result.durationMs, ...(cpp ? { cpp } : {})
    };
}

module.exports = { checkCompileSetup, runProjectCheck, checkNotes, needsLibraryDumpHint, compileProject, placeGenerateErrors, readInstalledLibraries, LIBRARY_DUMP_HINT };
