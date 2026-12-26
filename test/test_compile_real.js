/**
 * @file test_compile_real.js
 * @description The REAL-compiler gate of Compile Project: runs an external IEC 61131-3 compiler over
 * the committed sample, through the same code the command uses (`src/compileCheck.js`).
 *
 * It runs the compiler that ships with the extension (`resources/compiler/compiler.cjs`), or the one
 * `TWINCAT_COMPILER_BUNDLE` names instead (an override, like the `tcToolkit.compiler.path` setting).
 * It needs a Node >= 22, found as the command finds one (`TWINCAT_COMPILER_NODE`, else `node` on
 * PATH, the usual install locations, then this process's own runtime); without one it SKIPS and
 * says so. It stays optional in test/run.js (CI's Node 16/20 legs skip it) — it is listed in the run
 * summary as ran or skipped, and never makes a run REDUCED.
 *
 * Asserted:
 *   - the bundled IEC standard libraries are found (TON, R_TRIG, LIMIT resolve; an unknown FB does not);
 *   - every PLC project under sample/ (two today: TcToolkitSample, 3.1.4026 layout, and
 *     TcToolkitSample2, 3.1.4024 layout) is checked on its own, as the command checks one project per
 *     run;
 *   - each is a CORRECT TwinCAT project, so the compiler reports ZERO errors on it (a ratchet,
 *     like the diagnostics baseline — an error here is a bug in the unit, the dialect profile or the
 *     compiler, and must not be answered by suppressing it);
 *   - the only warnings filtered are the pragma-skipped ones, and nothing else is left;
 *   - an error planted in one method is reported on that file, component, pane and line;
 *   - an error planted in a declaration pane and in a GVL land there too;
 *   - in the second sample, calling a method only the first sample's same-named FB_Cylinder has is an
 *     error there — the projects are never compiled together;
 *   - library declarations (R3.4, src/libraryDecls.js), on a project that calls a SYNTHETIC library
 *     through a synthetic signatures dump, `.tmc` and archive (test/_synthLibProject.js): correct
 *     calls give zero errors (and many without the declarations); a wrong argument type and an
 *     unknown parameter on a library call ARE reported; a library name with no declaration is
 *     filtered; a user typo is still reported; without the dump the correct project stays at zero.
 *     The sample runs go through the same library preparation as the command;
 *   - init arguments of a library block (`fb : FB_X(nSize := 8)`): accepted when the dump gives its FB_init, a
 *     wrong name or type then still an error; not reported when nothing gives it; an error on a project's own
 *     block without FB_init;
 *   - compiler defines, on a temporary copy of the second sample whose MAIN has `{IF defined(X)}` and
 *     `{IF hasvalue(X, 'v')}` blocks and whose .plcproj carries `<CompilerDefines>`: read through the
 *     command's own reader (src/compilerDefines.js), the defines select the branches (no defines →
 *     the ELSE branches' planted errors; the right defines → 0 errors; wrong case or value → ELSE
 *     again); a malformed entry is skipped; a numeric value is passed exactly, so `hasvalue(X, '4')`
 *     holds and declares no global constant (a `VAR_GLOBAL CONSTANT` of the same name still compiles); a
 *     Debug-conditioned property group's define selects its branch, a Release-only one does not;
 *   - per-object compiler defines (`<CompilerDefines>` in a `<Compile>` item), passed with `--file-define`
 *     on that object's unit: they select a branch in that POU only, never in another POU using the same
 *     `{IF}`, and a per-object value wins over the project's for `hasvalue`;
 *   - R12 parity of the built-in LSP: each conditional-pragma fixture is compiled with no define, each
 *     define it names, and all of them; if the compiler accepts it under at least one set, the LSP must
 *     give 0 diagnostics. A fixture rejected under every set is only printed (advisory).
 */

const fs = require('fs');
const path = require('path');
const { reportCoverage } = require('./_coverage');
const { parseTwinCatXml } = require('../src/xmlParser');
const { createProjectMap } = require('../src/lsp/projectMap');
const cc = require('../src/compileCheck');
const { prepareLibraryCheck } = require('../src/libraryDecls');
const { buildSynthLibProject, withFbInit, pouXml } = require('./_synthLibProject');
const { projectDefineArgs, fileDefineArgs } = require('../src/compilerDefines');

const GATE = 'compile-real';
const bundle = process.env.TWINCAT_COMPILER_BUNDLE || '';
const sampleDir = path.join(__dirname, '..', 'sample');
const dialectFile = path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json');

/** Errors allowed on the sample. It is a correct project: zero, with no slack. */
const SAMPLE_ERROR_BASELINE = 0;
/** Warnings allowed on the sample after the pragma filter. */
const SAMPLE_WARNING_BASELINE = 0;

function skip(reason) {
    console.log(`[SKIP] real-compiler gate: ${reason}`);
    reportCoverage(GATE, 'skipped', reason);
    process.exit(0);
}

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

(async () => {
    if (!fs.existsSync(sampleDir)) skip('sample/ is absent');
    const setup = await cc.checkSetup({ compilerPath: bundle, nodePath: process.env.TWINCAT_COMPILER_NODE || '' });
    if (!setup.ok) skip(setup.problems.map(p => p.message).join(' '));
    console.log(`    compiler: ${setup.compilerBundled ? 'bundled' : 'override'} ${setup.compilerPath}; Node ${setup.nodeVersion} (${setup.nodeLabel})`);
    if (!bundle) assert(setup.compilerBundled && setup.compilerPath === cc.bundledCompilerPath(), 'with no override, the gate runs the bundled compiler');

    // ── The bundled libraries: IEC standard FBs and functions resolve, anything else does not ──
    {
        const pou = (decl, impl) => cc.buildCheckInputs([{ filePath: path.join(sampleDir, 'P_Libs.TcPOU'), text:
            `<?xml version="1.0" encoding="utf-8"?>\r\n<TcPlcObject Version="1.1.0.1">\r\n  <POU Name="P_Libs" Id="{00000000-0000-0000-0000-000000000001}" SpecialFunc="None">\r\n` +
            `    <Declaration><![CDATA[${decl}]]></Declaration>\r\n    <Implementation><ST><![CDATA[${impl}]]></ST></Implementation>\r\n  </POU>\r\n</TcPlcObject>` }], parseTwinCatXml).inputs;
        const ok = await cc.runCheck({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile,
            inputs: pou('PROGRAM P_Libs\r\nVAR\r\n\tt : TON;\r\n\tr : R_TRIG;\r\n\tc : CTU;\r\n\tx : INT;\r\nEND_VAR', 't(IN := TRUE, PT := T#1S);\r\nx := LIMIT(0, x, 5);') });
        assert(ok.status === 'done' && ok.errors === 0, `LIBS: TON, R_TRIG, CTU and LIMIT resolve from the bundled libraries (${ok.status} ${ok.message} ${ok.errors} error(s))`);
        // Fork 762ca6e9: the blocks and string functions of the dialect's own library, with TwinCAT's names and types
        const checkText = (/** @type {string} */ decl, /** @type {string} */ impl) => cc.runCheck({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile, inputs: pou(decl, impl) });
        const std = await checkText('PROGRAM P_Libs\r\nVAR\r\n\tt : TON;\r\n\tc : CTU;\r\n\tw : WORD;\r\n\tn : INT;\r\n\ts : STRING;\r\n\tws : WSTRING;\r\n\ta, b : ARRAY [0..3] OF BYTE;\r\nEND_VAR',
            't(IN := TRUE, PT := T#1S);\r\nc(CU := t.Q, RESET := FALSE, PV := 3);\r\nw := c.CV;\r\nn := LEN(STR := s);\r\ns := CONCAT(STR1 := s, STR2 := s);\r\nn := WLEN(ws);\r\nMEMCPY(destAddr := ADR(a), srcAddr := ADR(b), n := SIZEOF(a));');
        assert(std.status === 'done' && std.errors === 0 && std.warnings === 0,
            `LIBS: CTU, LEN, CONCAT, WLEN and MEMCPY take TwinCAT's parameters (${std.status} ${std.message} ${std.diagnostics.map(d => d.message).join('; ')})`);
        const iec = await checkText('PROGRAM P_Libs\r\nVAR\r\n\tn : INT;\r\n\ts : STRING;\r\nEND_VAR', 'n := LEN(IN := s);\r\ns := CONCAT(s, s, s);');
        assert(iec.status === 'done' && iec.errors === 2, `LIBS: the IEC parameter name of LEN and a third text of CONCAT are errors, as in TwinCAT (${iec.errors})`);
        // Fork 755534ba: an assignment inside an expression, a POINTER TO ARRAY as an address, a shifted constant into any integer
        const forms = await checkText('PROGRAM P_Libs\r\nVAR\r\n\ta, b, n : INT;\r\n\tbyX : BYTE;\r\n\tarr : ARRAY [0..3] OF BYTE;\r\n\tpArr : POINTER TO ARRAY [0..3] OF BYTE;\r\nEND_VAR',
            'IF (a := b) = 0 THEN\r\n\tn := 1;\r\nEND_IF\r\npArr := ADR(arr);\r\nMEMCPY(destAddr := pArr, srcAddr := ADR(arr), n := SIZEOF(arr));\r\nbyX := SHL(1, n);');
        assert(forms.status === 'done' && forms.errors === 0,
            `LIBS: an assignment in an expression, a pointer to an array and a shifted constant give no error (${forms.status} ${forms.diagnostics.map(d => d.message).join('; ')})`);
        const wrong = await checkText('PROGRAM P_Libs\r\nVAR\r\n\tn : INT;\r\nEND_VAR', 'n := LEN(n);');
        assert(wrong.errors === 1 && /'LEN'/.test(wrong.diagnostics[0].message) && /'STR'/.test(wrong.diagnostics[0].message),
            `LIBS: a wrong argument is reported with the function and its parameter (${wrong.diagnostics.map(d => d.message).join('; ')})`);
        const bad = await cc.runCheck({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile,
            inputs: pou('PROGRAM P_Libs\r\nVAR\r\n\tp : PID;\r\nEND_VAR', '') });
        assert(bad.status === 'done' && bad.errors === 1, `LIBS: a function block from a library that is NOT shipped (PID) is an error (${bad.errors})`);
    }

    const projectMap = createProjectMap([sampleDir]);
    const projects = [...projectMap.projects.values()].sort((a, b) => a.dir.localeCompare(b.dir));
    assert(projects.length >= 2, `sample/ holds every sample PLC project (${projects.map(p => p.name).join(', ')})`);
    const filesOf = (project) => [...project.objectFiles.values()].sort();
    const read = (filePaths, edit) => filePaths.map(filePath => {
        const text = fs.readFileSync(filePath, 'utf8');
        return { filePath, text: edit ? edit(filePath, text) : text };
    });
    // As the command runs it: the library preparation first (projectDir/roots), then the check.
    const checkFiles = async (filePaths, edit, libraryOptions, defineArgs) => {
        const built = cc.buildCheckInputs(read(filePaths, edit), parseTwinCatXml);
        const lib = libraryOptions === null ? null
            : prepareLibraryCheck({ projectDir: (libraryOptions && libraryOptions.projectDir) || path.dirname(filePaths[0]),
                roots: (libraryOptions && libraryOptions.roots) || [sampleDir], inputs: built.inputs, compilerPath: setup.compilerPath,
                strictLibraryTypes: !!(libraryOptions && libraryOptions.strictLibraryTypes),
                installedLibraries: (libraryOptions && libraryOptions.installedLibraries) || null,
                readArchiveRecords: libraryOptions ? libraryOptions.readArchiveRecords : undefined });
        const result = await cc.runCheck({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile,
            inputs: lib ? lib.inputs : built.inputs, extraFiles: lib ? lib.extraFiles : [], libraryFilter: lib ? lib.filter : undefined,
            libraryReclassify: lib ? lib.reclassify : undefined,
            defineArgs: typeof defineArgs === 'function' ? defineArgs(lib ? lib.inputs : built.inputs) : defineArgs });
        return { built, result, lib };
    };
    const show = (d) => `${path.basename(d.filePath || '?')} ${d.componentId || ''} ${d.pane || ''}:${d.line}:${d.column} ${d.severity}: ${d.message}`;

    // ── The ratchet: zero errors on every sample project ────────────────────────────────────────
    for (const project of projects) {
        const filePaths = filesOf(project);
        const started = Date.now();
        const clean = await checkFiles(filePaths, null, { projectDir: project.dir, roots: [sampleDir] });
        const tag = project.name;
        assert(clean.result.status === 'done', `${tag}: the check ran (${clean.result.status}${clean.result.message ? ': ' + clean.result.message : ''})`);
        assert(clean.built.inputs.length === filePaths.length && clean.built.unparsed.length === 0,
            `${tag}: all ${filePaths.length} objects became check units`);
        for (const d of [...clean.result.diagnostics, ...clean.result.general]) console.log(`    ${show(d)}`);
        assert(clean.result.errors <= SAMPLE_ERROR_BASELINE,
            `${tag}: ${clean.result.errors} error(s) against a baseline of ${SAMPLE_ERROR_BASELINE} — every error on the sample is a bug`);
        assert(clean.result.warnings <= SAMPLE_WARNING_BASELINE,
            `${tag}: ${clean.result.warnings} warning(s) after the filter, against a baseline of ${SAMPLE_WARNING_BASELINE}`);
        console.log(`    ${tag}: filtered pragma warnings: ${clean.result.filteredPragmaWarnings}; library: ${clean.lib.extraFiles.length} declaration(s), ` +
            `${clean.result.filteredLibraryDiagnostics} filtered, preparation ${clean.lib.stats.ms} ms; check ${clean.result.durationMs} ms; total ${Date.now() - started} ms`);
        assert(clean.result.filteredLibraryDiagnostics === 0 && clean.result.libraryMessages.length === 0,
            `${tag}: the library filter drops nothing on the sample, and no generated declaration draws a message`);
        assert(clean.result.general.length === 0, `${tag}: no diagnostic is left without a file`);
    }

    // The planted errors below are written against the FIRST sample's objects.
    const first = projects.find(p => /[\\/]TcToolkitSample[\\/]/i.test(p.dir + path.sep)) || projects[0];
    const check = (edit) => checkFiles(filesOf(first), edit, { projectDir: first.dir, roots: [sampleDir] });

    // ── A planted error in a method body ────────────────────────────────────────────────────────
    const plantIn = (basename, from, to) => (filePath, text) => {
        if (path.basename(filePath) !== basename) return text;
        if (!text.includes(from)) throw new Error(`fixture drift: ${basename} no longer contains ${JSON.stringify(from)}`);
        return text.replace(from, to);
    };
    let planted = await check(plantIn('FB_Cylinder.TcPOU', 'refExtendOut := TRUE;', 'refExtendOut := TRUE;\r\nnNotDeclared := 5;'));
    let errs = planted.result.diagnostics.filter(d => d.severity === 'error');
    for (const d of errs) console.log(`    ${show(d)}`);
    assert(planted.result.status === 'done' && errs.length === 1, `PLANT: one planted error gives exactly one error (${errs.length})`);
    const e = errs[0] || {};
    assert(path.basename(e.filePath || '') === 'FB_Cylinder.TcPOU' && e.componentId === 'method_Extend' && e.pane === 'impl' && e.line === 2 && e.exact === true,
        `PLANT: it is reported in FB_Cylinder.TcPOU, method Extend, implementation pane, line 2 (${show(e)})`);
    assert(/nnotdeclared/i.test(e.message || ''), `PLANT: the message names the undeclared variable (${e.message})`);

    // ── A planted error in a declaration pane ───────────────────────────────────────────────────
    planted = await check(plantIn('FB_Cylinder.TcPOU', 'METHOD Extend : BOOL\r\nVAR\r\n', 'METHOD Extend : BOOL\r\nVAR\r\n\tx : T_NoSuchType;\r\n'));
    errs = planted.result.diagnostics.filter(d => d.severity === 'error');
    for (const d of errs) console.log(`    ${show(d)}`);
    assert(errs.length >= 1 && errs.every(d => path.basename(d.filePath) === 'FB_Cylinder.TcPOU') &&
        errs.some(d => d.componentId === 'method_Extend' && d.pane === 'decl' && d.line === 3),
        'PLANT: an unknown type in a method declaration is reported in that declaration pane, line 3');

    // ── A planted error in a global variable list ───────────────────────────────────────────────
    planted = await check(plantIn('GVL_Hmi.TcGVL', '\tbEnable\t\t: BOOL;', '\tbEnable\t\t: BOOL_NOPE;'));
    errs = planted.result.diagnostics.filter(d => d.severity === 'error');
    for (const d of errs) console.log(`    ${show(d)}`);
    assert(errs.length >= 1 && errs.some(d => path.basename(d.filePath) === 'GVL_Hmi.TcGVL' && d.componentId === 'root' && d.pane === 'decl' && d.line === 4),
        'PLANT: an unknown type in a GVL is reported in that GVL, declaration pane, line 4');

    // ── A planted error in the SECOND sample, naming a member only the FIRST sample's FB_Cylinder has ──
    // Each project is its own compilation unit: Retract() exists on the other project's FB_Cylinder
    // only, so it must be reported, and in the second sample's MAIN.
    const second = projects.find(p => p !== first);
    if (second) {
        planted = await checkFiles(filesOf(second), plantIn('MAIN.TcPOU', 'nStroke := fbCylinder.Stroke();', 'nStroke := fbCylinder.Stroke();\r\nfbCylinder.Retract();'));
        errs = planted.result.diagnostics.filter(d => d.severity === 'error');
        for (const d of errs) console.log(`    ${show(d)}`);
        assert(errs.length >= 1 && errs.every(d => d.filePath.startsWith(second.dir)) &&
            errs.some(d => path.basename(d.filePath) === 'MAIN.TcPOU' && d.componentId === 'root' && d.pane === 'impl' && d.line === 11),
            `PLANT (${second.name}): a method of the OTHER project's FB_Cylinder is an error in this project's MAIN, implementation line 11`);
    }

    // ── Compiler defines: a temp copy of the second sample with {IF} blocks and <CompilerDefines> ──
    // The defines come from the copy's .plcproj through the command's own reader (compilerDefines.js);
    // the branch they select decides whether the planted undeclared name is compiled at all.
    if (second) {
        const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tc_compile_defines_'));
        try {
            const copyDir = path.join(tmp, path.basename(second.dir));
            fs.cpSync(second.dir, copyDir, { recursive: true });
            const mainPath = path.join(copyDir, 'POUs', 'MAIN.TcPOU');
            const anchorLine = 'nStroke := fbCylinder.Stroke();';
            const mainText = fs.readFileSync(mainPath, 'utf8');
            if (!mainText.includes(anchorLine)) throw new Error(`fixture drift: MAIN.TcPOU no longer contains ${anchorLine}`);
            fs.writeFileSync(mainPath, mainText.replace(anchorLine, anchorLine + [
                '', '{IF defined(TkSim)}', 'nStroke := 1;', '{ELSE}', 'nSimOff := 1;', '{END_IF}',
                "{IF hasvalue(TkMode, 'fast')}", 'nStroke := 2;', '{ELSE}', 'nModeOff := 1;', '{END_IF}'].join('\r\n')));
            const plcprojPath = fs.readdirSync(copyDir).filter(f => /\.plcproj$/i.test(f)).map(f => path.join(copyDir, f))[0];
            const plcprojText = fs.readFileSync(plcprojPath, 'utf8');
            const runWith = async (definesXml, groupsXml = '') => {
                const withDefines = definesXml === null ? plcprojText
                    : plcprojText.replace('</PropertyGroup>', `  <CompilerDefines>${definesXml}</CompilerDefines>\r\n  </PropertyGroup>`);
                fs.writeFileSync(plcprojPath, groupsXml ? withDefines.replace('</PropertyGroup>', `</PropertyGroup>\r\n${groupsXml}`) : withDefines);
                const map = createProjectMap([tmp]);
                const proj = [...map.projects.values()][0];
                const defines = projectDefineArgs(proj.plcprojPath);
                const r = await checkFiles([...proj.objectFiles.values()].sort(), null, { projectDir: proj.dir, roots: [tmp] },
                    (inputs) => [...defines.args, ...fileDefineArgs(defines.objects, inputs, proj.plcprojPath).args]);
                // Upper-cased: the compiler names a variable as declared from fork 0ca7eec on (upper-case before).
                const names = r.result.diagnostics.filter(d => d.severity === 'error' && /^Undeclared variable\b/i.test(d.message))
                    .map(d => ((/'(\w+)'/.exec(d.message) || [])[1] || d.message).toUpperCase());
                const missing = (r.result.missingDefines || []).map(m => m.name.toUpperCase());
                return { r, defines, names, missing };
            };
            let d = await runWith(null);
            assert(d.r.result.status === 'done' && d.defines.args.length === 0 && d.names.join() === 'NSIMOFF' && d.missing.join() === 'TKMODE' &&
                d.r.result.suppressedUndeclared === 1 && !d.r.result.diagnostics.some(x => /'nModeOff'/i.test(x.message)),
                `DEFINES: with no <CompilerDefines> the undefined hasvalue define gives one hint and replaces its ELSE branch's undeclared cascade; the other ELSE branch's error stays (${d.names.join(', ')}; missing ${d.missing.join(', ')})`);
            const simLine = d.r.result.diagnostics.find(x => /NSIMOFF/i.test(x.message));
            assert(!!simLine && path.basename(simLine.filePath) === 'MAIN.TcPOU' && simLine.pane === 'impl' && simLine.line === 14,
                `DEFINES: the error is placed on its line in MAIN's implementation pane (${simLine ? show(simLine) : 'none'})`);
            assert(!!simLine && simLine.message.includes("'nSimOff'"),
                `DEFINES: the message spells the name as the source declares it (${simLine ? simLine.message : 'none'})`);
            d = await runWith("TkSim, TkMode := 'fast'");
            assert(d.r.result.status === 'done' && d.defines.args.join(' ') === '--pragma-define TkSim --pragma-define TkMode=fast' && d.r.result.errors === 0,
                `DEFINES: with "TkSim, TkMode := 'fast'" in the .plcproj both IF branches compile: 0 errors (${d.defines.args.join(' ')}; ${d.names.join(', ')})`);
            d = await runWith("TKSIM, TkMode := 'slow'");
            assert(d.r.result.status === 'done' && d.names.join() === 'NSIMOFF,NMODEOFF',
                `DEFINES: names are case-sensitive and hasvalue compares the value: TKSIM / 'slow' select the ELSE branches (${d.names.join(', ')})`);
            d = await runWith("TkSim, TkMode := 'fast', 9bad");
            assert(d.r.result.status === 'done' && d.r.result.errors === 0 && d.defines.notes.length === 1 && /"9bad" skipped/.test(d.defines.notes[0]),
                'DEFINES: a malformed entry is skipped with a note; the run still uses the others');
            // TwinCAT: a define is never a variable. As a pragma define, `nSimOff := '3'` declares no global
            // constant: the ELSE branch's `nSimOff := 1` stays an undeclared name, not "Cannot assign to CONSTANT".
            d = await runWith("nSimOff := '3'");
            const simMsg = (d.r.result.diagnostics.find(x => x.severity === 'error' && /NSIMOFF/i.test(x.message)) || { message: '' }).message;
            assert(d.r.result.status === 'done' && d.defines.args.join(' ') === '--pragma-define nSimOff=3' && d.defines.notes.length === 0 &&
                d.names.join() === 'NSIMOFF' && d.missing.join() === 'TKMODE' && /Undeclared variable/i.test(simMsg) && !/CONSTANT/i.test(simMsg),
                `DEFINES: a numeric value is passed exactly and declares no global constant (${d.defines.args.join(' ')}; ${simMsg})`);
            // Conditions are evaluated for Debug | TwinCAT RT (x64): a Debug group selects the IF branch, a Release one does not.
            d = await runWith(null, "  <PropertyGroup Condition=\" '$(Configuration)|$(Platform)' == 'Debug|TwinCAT RT (x64)' \">\r\n" +
                '    <CompilerDefines>TkSim</CompilerDefines>\r\n  </PropertyGroup>\r\n' +
                "  <PropertyGroup Condition=\" '$(Configuration)' == 'Release' \">\r\n    <CompilerDefines>$(CompilerDefines), TkMode := 'fast'</CompilerDefines>\r\n  </PropertyGroup>");
            assert(d.r.result.status === 'done' && d.defines.args.join(' ') === '--pragma-define TkSim' && d.defines.notes.length === 0 &&
                d.names.length === 0 && d.missing.join() === 'TKMODE',
                `DEFINES: a Debug-conditioned define selects its IF branch, a Release-only one does not, and neither gives a note; the still-missing hasvalue define is one hint (${d.defines.args.join(' ')}; ${d.names.join(', ')}; missing ${d.missing.join(', ')})`);
            // System Manager / variant defines in the solution's _Config/PLC/*.xti: the active variant's
            // <Defines> selects the same branches, without any <CompilerDefines> in the .plcproj.
            const xtiDir = path.join(tmp, '_Config', 'PLC');
            fs.mkdirSync(xtiDir, { recursive: true });
            const xtiPath = path.join(xtiDir, `${path.basename(plcprojPath, '.plcproj')}.xti`);
            const relPrj = path.relative(xtiDir, plcprojPath).replace(/\//g, '\\');
            const writeXti = (active, defines) => fs.writeFileSync(xtiPath, [
                '<?xml version="1.0"?>',
                `<TcSmItem TcSmVersion="1.0" ClassName="CNestedPlcProjDef" TcProjectVariant="${active}">`,
                `  <Project GUID="{g}" Name="${second.name}" PrjFilePath="${relPrj}" CompilerDefines="TkNoSuch">`,
                '    <ProjectVariant PvUseDefine="true">',
                `      <Variant><Name>Venice</Name><Defines>${defines}</Defines></Variant>`,
                '      <Variant><Name>HPR40</Name><Defines>TkNoSuch</Defines></Variant>',
                '    </ProjectVariant>',
                '  </Project>',
                '</TcSmItem>'].join('\r\n'));
            writeXti('Venice', "TkSim, TkMode := 'fast'");
            d = await runWith(null);
            assert(d.r.result.status === 'done' && d.r.result.errors === 0 &&
                d.defines.args.join(' ') === '--pragma-define TkSim --pragma-define TkMode=fast' && d.defines.notes.length === 0,
                `XTI DEFINES: the active Venice variant's <Defines> in _Config/PLC/*.xti selects both branches: 0 errors (${d.defines.args.join(' ')}; ${d.names.join(', ')})`);
            writeXti('HPR40', "TkSim, TkMode := 'fast'");
            d = await runWith(null);
            assert(d.r.result.status === 'done' && d.defines.args.join(' ') === '--pragma-define TkNoSuch' && d.names.join() === 'NSIMOFF' &&
                d.missing.join() === 'TKMODE' && d.r.result.suppressedUndeclared === 1,
                `XTI DEFINES: switching TcProjectVariant to HPR40 reads that variant's <Defines>, not the default or Venice; the define it lacks gets one hint instead of the cascade (${d.defines.args.join(' ')}; ${d.names.join(', ')}; missing ${d.missing.join(', ')})`);
            fs.rmSync(path.join(tmp, '_Config'), { recursive: true, force: true });
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }

    // ── Numeric project values and per-object defines: a temp copy of the second sample ─────────
    // FB_Valve and FB_Cylinder carry the same {IF defined(TkLocal)}; only FB_Valve's item defines it. A
    // name compiled only in a branch that must NOT be taken is undeclared, so a wrong branch is an error.
    // FB_Valve also checks project_defined(TkLevel): true for a .plcproj define, false for a per-object one.
    if (second) {
        const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tc_compile_filedefs_'));
        try {
            const copyDir = path.join(tmp, path.basename(second.dir));
            fs.cpSync(second.dir, copyDir, { recursive: true });
            const prependBody = (rel, lines) => {
                const file = path.join(copyDir, ...rel.split('/'));
                const text = fs.readFileSync(file, 'utf8');
                const at = '<ST><![CDATA[';
                if (!text.includes(at)) throw new Error(`fixture drift: ${rel} has no implementation`);
                fs.writeFileSync(file, text.replace(at, at + lines.join('\r\n') + '\r\n'));
            };
            prependBody('POUs/FB_Valve.TcPOU', ["{IF hasvalue(TkLevel, '4')}", '_nTicks := 4;', '{ELSE}', 'nValveLevelOff := 1;', '{END_IF}',
                '{IF defined(TkLocal)}', '_nTicks := 5;', '{ELSE}', 'nValveLocalOff := 1;', '{END_IF}',
                '{IF project_defined(TkLevel)}', '_nTicks := 6;', '{ELSE}', 'nValveProjOff := 1;', '{END_IF}']);
            prependBody('POUs/FB_Cylinder.TcPOU', ["{IF hasvalue(TkLevel, '4')}", '_nTicks := 4;', '{ELSE}', 'nCylLevelOff := 1;', '{END_IF}',
                '{IF defined(TkLocal)}', 'nCylLocalOn := 1;', '{END_IF}']);
            // A global constant named like the project define: TwinCAT keeps the two apart.
            const gvlPath = path.join(copyDir, 'GVLs', 'GVL_Main.TcGVL');
            const gvlText = fs.readFileSync(gvlPath, 'utf8');
            if (!gvlText.includes('END_VAR\r\n]]>') && !gvlText.includes('END_VAR\n]]>')) throw new Error('fixture drift: GVL_Main.TcGVL');
            fs.writeFileSync(gvlPath, gvlText.replace(/END_VAR(\r?\n)\]\]>/, 'END_VAR$1VAR_GLOBAL CONSTANT$1\tTkLevel : INT := 4;$1END_VAR$1]]>'));
            const plcprojPath = fs.readdirSync(copyDir).filter(f => /\.plcproj$/i.test(f)).map(f => path.join(copyDir, f))[0];
            const plcprojText = fs.readFileSync(plcprojPath, 'utf8');
            const item = (name) => new RegExp(`(<Compile Include="POUs\\\\${name}\\.TcPOU">)`);
            if (!item('FB_Valve').test(plcprojText) || !item('FB_Cylinder').test(plcprojText)) throw new Error('fixture drift: .plcproj items');
            const runWith = async (projectXml, valveXml, cylinderXml) => {
                let text = plcprojText.replace('</PropertyGroup>', `  <CompilerDefines>${projectXml}</CompilerDefines>\r\n  </PropertyGroup>`);
                if (valveXml) text = text.replace(item('FB_Valve'), `$1\r\n      <CompilerDefines>${valveXml}</CompilerDefines>`);
                if (cylinderXml) text = text.replace(item('FB_Cylinder'), `$1\r\n      <CompilerDefines>${cylinderXml}</CompilerDefines>`);
                fs.writeFileSync(plcprojPath, text);
                const proj = [...createProjectMap([tmp]).projects.values()][0];
                const defines = projectDefineArgs(proj.plcprojPath);
                /** @type {any} */
                let fileArgs = null;
                const r = await checkFiles([...proj.objectFiles.values()].sort(), null, { projectDir: proj.dir, roots: [tmp] }, (inputs) => {
                    fileArgs = fileDefineArgs(defines.objects, inputs, proj.plcprojPath);
                    return [...defines.args, ...fileArgs.args];
                });
                const names = r.result.diagnostics.filter(x => x.severity === 'error' && /^Undeclared variable\b/i.test(x.message))
                    .map(x => ((/'(\w+)'/.exec(x.message) || [])[1] || x.message).toUpperCase()).sort();
                const missing = (r.result.missingDefines || []).map(m => m.name.toUpperCase()).sort();
                return { r, defines, fileArgs, names, missing };
            };
            let d = await runWith("TkLevel := '4'", 'TkLocal', null);
            const valveUnit = (d.r.lib ? d.r.lib.inputs : d.r.built.inputs).find(i => path.basename(i.filePath) === 'FB_Valve.TcPOU');
            assert(d.r.result.status === 'done' && d.r.result.errors === 0 && d.defines.args.join(' ') === '--pragma-define TkLevel=4' &&
                !!valveUnit && d.fileArgs.args.join(' ') === `--file-define ${valveUnit.name}=TkLocal` && d.fileArgs.notes.length === 0,
                `FILE DEFINES: hasvalue(TkLevel, '4') holds from the .plcproj value '4' next to a VAR_GLOBAL CONSTANT TkLevel, and FB_Valve's own TkLocal ` +
                `selects its branch there but not in FB_Cylinder's same {IF}: 0 errors (${d.defines.args.join(' ')} ${d.fileArgs.args.join(' ')}; ${d.names.join(', ')}; ` +
                `${d.r.result.general.map(g => g.message).join('; ')})`);
            d = await runWith("TkLevel := '4'", null, null);
            assert(d.r.result.status === 'done' && d.names.join() === 'NVALVELOCALOFF' && d.fileArgs.args.length === 0,
                `FILE DEFINES: without FB_Valve's item define its ELSE branch compiles (${d.names.join(', ')})`);
            d = await runWith("TkLevel := '4'", 'TkLocal', "TkLevel := '5'");
            assert(d.r.result.status === 'done' && d.names.join() === 'NCYLLEVELOFF',
                `FILE DEFINES: a per-object value wins over the project's for hasvalue, in that object only (${d.names.join(', ')})`);
            d = await runWith('TkOther', 'TkLocal', null);
            assert(d.r.result.status === 'done' && d.names.join() === 'NVALVEPROJOFF' && d.missing.join() === 'TKLEVEL' &&
                d.r.result.suppressedUndeclared === 2 && !d.r.result.diagnostics.some(x => /'n(?:CylLevelOff|ValveLevelOff)'/i.test(x.message)),
                `FILE DEFINES: without the project value the missing TkLevel gives one hint in place of both hasvalue ELSE branches, project_defined still takes ELSE, and the GVL constant does not make it defined (${d.names.join(', ')}; missing ${d.missing.join(', ')})`);
            d = await runWith('TkOther', "TkLocal, TkLevel := '4'", null);
            assert(d.r.result.status === 'done' && d.names.join() === 'NVALVEPROJOFF' && d.missing.join() === 'TKLEVEL' &&
                d.r.result.suppressedUndeclared === 1 &&
                d.fileArgs.args.join(' ') === `--file-define ${valveUnit ? valveUnit.name : '?'}=TkLocal --file-define ${valveUnit ? valveUnit.name : '?'}=TkLevel=4`,
                `FILE DEFINES: a per-object TkLevel satisfies hasvalue in FB_Valve but project_defined() does not see it; FB_Cylinder's missing one is one hint (${d.fileArgs.args.join(' ')}; ${d.names.join(', ')}; missing ${d.missing.join(', ')})`);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }

    // ── R12: conditional pragmas — compiler parity of the built-in LSP ───────────────────────────
    // Each fixture is compiled under several define sets. If the compiler accepts it under at least one,
    // the LSP (which never evaluates a condition) must give 0 diagnostics on it. A fixture the compiler
    // rejects under every set is only reported (advisory), never gated.
    {
        const { clearWorkspaceIndex, getWorkspaceSymbolIndex } = require('../src/lsp/parser');
        const { indexXmlObject } = require('../src/lsp/xmlIndexer');
        const { provideDiagnostics } = require('../src/lsp/features');
        const { assembleSt } = require('../src/livePath');
        const { syncDocument } = require('./_baseline');
        const cr = (s) => s.replace(/\r?\n/g, '\r\n');
        const xmlOf = (decl, impl) => `<?xml version="1.0" encoding="utf-8"?>\r\n<TcPlcObject Version="1.1.0.1">\r\n` +
            `  <POU Name="P_Cond" Id="{00000000-0000-0000-0000-000000001212}" SpecialFunc="None">\r\n` +
            `    <Declaration><![CDATA[${cr(decl)}]]></Declaration>\r\n    <Implementation><ST><![CDATA[${cr(impl)}]]></ST></Implementation>\r\n  </POU>\r\n</TcPlcObject>`;
        const VARS = 'PROGRAM P_Cond\nVAR\n\tx : INT;\n\ty : INT;\n\tc : BOOL;\nEND_VAR';
        const fixtures = {
            'E split IF head': [VARS, '{IF defined(SIM)}\nIF c THEN\n{ELSE}\nIF NOT c THEN\n{END_IF}\n\tx := 1;\nEND_IF'],
            'E with ELSIF': [VARS, '{IF defined(SIM)}\nIF c THEN\n{ELSIF defined(MODE)}\nIF NOT c THEN\n{ELSE}\nIF x > 0 THEN\n{END_IF}\n\tx := 1;\nEND_IF'],
            'nested groups': [VARS, '{IF defined(SIM)}\n{IF defined(MODE)}\nIF c THEN\n{ELSE}\nIF NOT c THEN\n{END_IF}\n{ELSE}\nIF x > 1 THEN\n{END_IF}\n\tx := 1;\nEND_IF'],
            'WHILE/FOR split': [VARS, '{IF defined(SIM)}\nWHILE c DO\n{ELSE}\nFOR x := 1 TO 2 DO\n{END_IF}\n\ty := 1;\n{IF defined(SIM)}\nEND_WHILE\n{ELSE}\nEND_FOR\n{END_IF}'],
            'IF/END_IF in two groups': [VARS, '{IF defined(SIM)}\nIF c THEN\n{END_IF}\n\tx := 1;\n{IF defined(SIM)}\nEND_IF\n{END_IF}'],
            'CASE split': [VARS, '{IF defined(SIM)}\nCASE x OF\n{ELSE}\nCASE y OF\n{END_IF}\n1: c := TRUE;\nEND_CASE'],
            'types differ per branch': ['PROGRAM P_Cond\nVAR\n{IF defined(SIM)}\n\ts : STRING;\n{ELSE}\n\ts : INT;\n{END_IF}\nEND_VAR', "{IF defined(SIM)}\ns := 'abc';\n{ELSE}\ns := 5;\n{END_IF}"],
            'name only in a branch': ['PROGRAM P_Cond\nVAR\n{IF defined(SIM)}\n\tsimOnly : INT;\n{END_IF}\nEND_VAR', '{IF defined(SIM)}\nsimOnly := 1;\n{END_IF}'],
            '{define}/{undefine}': [VARS, '{define LOCAL}\n{IF defined(LOCAL)}\nx := 1;\n{ELSE}\nnLocalOff := 1;\n{END_IF}\n{undefine LOCAL}'],
            // Negative control: invalid under every define set (each branch opens an IF nothing closes).
            'both branches open an unclosed IF': [VARS, '{IF defined(SIM)}\nIF c THEN\n{ELSE}\nIF NOT c THEN\n{END_IF}\n\tx := 1;']
        };
        for (const [title, [decl, impl]] of Object.entries(fixtures)) {
            const xml = xmlOf(decl, impl);
            // Define sets: none, each name the fixture tests on its own, and all of them together.
            const named = [...new Set([...(decl + impl).matchAll(/\bdefined\((\w+)\)/g)].map(m => m[1]).filter(n => n !== 'LOCAL'))];
            const defineSets = [[], ...named.map(n => [n]), ...(named.length > 1 ? [named] : [])];
            const inputs = cc.buildCheckInputs([{ filePath: path.join(sampleDir, 'P_Cond.TcPOU'), text: xml }], parseTwinCatXml).inputs;
            const accepted = [];
            for (const set of defineSets) {
                const r = await cc.runCheck({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile,
                    inputs, defineArgs: set.flatMap(n => ['--pragma-define', n]) });
                if (r.status === 'done' && r.errors === 0) accepted.push(set.join('+') || 'none');
            }
            clearWorkspaceIndex();
            const index = getWorkspaceSymbolIndex();
            const uri = 'file:///tmp/r12/P_Cond.TcPOU';
            indexXmlObject(index, xml, uri);
            const { stText } = assembleSt(xml, null);
            syncDocument(index, stText, uri);
            const lsp = provideDiagnostics(stText, index, uri);
            if (accepted.length) {
                assert(lsp.length === 0, `R12 PARITY: "${title}" compiles under {${accepted.join(', ')}}, and the LSP gives 0 diagnostics` +
                    `${lsp.length ? ` (got ${lsp.map(d => d.message).join('; ')})` : ''}`);
            } else {
                console.log(`    [ADVISORY] R12: "${title}" is rejected by the compiler under every define set; LSP: ${lsp.length} diagnostic(s)` +
                    `${lsp.length ? ` (${lsp.map(d => `L${d.range.start.line + 1} ${d.message}`).join('; ')})` : ''}`);
            }
        }
    }

    // ── Library declarations (R3.4) on a synthetic library ──────────────────────────────────────
    {
        const synth = (options) => buildSynthLibProject(options);
        const runSynth = async (options, withLibrary = true, libraryOptions = {}) => {
            const p = synth(options);
            try {
                const r = await checkFiles(p.files, null, withLibrary ? { projectDir: p.projectDir, roots: [p.ws], ...libraryOptions } : null);
                return { ...r, p };
            } finally { p.cleanup(); }
        };
        const plantMain = (extra) => ({ edit: (name, o) => (name === 'MAIN' ? { decl: o.decl, impl: `${o.impl}\r\n${extra}` } : o) });
        const libErrs = (r) => r.result.diagnostics.filter(d => d.severity === 'error');

        const before = await runSynth({}, false);
        assert(before.result.status === 'done' && before.result.errors >= 3,
            `LIB: without library declarations the correct project has errors (${before.result.errors})`);
        const ok = await runSynth({});
        for (const d of [...ok.result.diagnostics, ...ok.result.general]) console.log(`    ${show(d)}`);
        assert(ok.result.status === 'done' && ok.result.errors === 0 && ok.result.warnings === 0,
            `LIB: with them the correct calls give 0 errors (${ok.result.errors}), ${ok.lib.extraFiles.length} declaration(s), ${ok.result.filteredLibraryDiagnostics} filtered, ${ok.result.durationMs} ms`);
        assert(ok.result.filteredLibraryDiagnostics >= 2 && ok.result.libraryMessages.length === 0,
            `LIB: library names with no declaration are filtered (${ok.result.filteredLibraryDiagnostics}); every generated declaration compiles (${ok.result.libraryMessages.map(m => m.message).join('; ')})`);

        const { MAIN_IMPL } = require('./_synthLibProject');
        const plantLine = MAIN_IMPL.split('\r\n').length + 1;
        let r = await runSynth(plantMain('fDist := F_SynDistance(stFrom := stLimits, stTo := stPos);'));
        let le = libErrs(r);
        for (const d of le) console.log(`    ${show(d)}`);
        assert(le.length === 1 && path.basename(le[0].filePath) === 'MAIN.TcPOU' && le[0].pane === 'impl' && le[0].line === plantLine && /ST_SYNLIMITS/i.test(le[0].message),
            'LIB: a wrong argument type on a library function call IS reported, in MAIN\'s implementation pane');
        r = await runSynth(plantMain('nSum := F_SynAdd(nA := 1, nC := 2);'));
        le = libErrs(r);
        assert(le.length === 1 && le[0].line === plantLine && /\bnC\b/i.test(le[0].message), 'LIB: an unknown parameter on a library call IS reported');
        r = await runSynth(plantMain('nSum := SynMotion.F_SynAdd(nA := 1, nB := 2) + F_SynArchiveOnly(3);'));
        le = libErrs(r);
        assert(le.length === 0 && r.result.filteredLibraryDiagnostics > ok.result.filteredLibraryDiagnostics,
            `LIB: a library name known only from an archive (no declaration) is filtered; the qualified call checks (${le.length} error(s))`);
        r = await runSynth(plantMain('nSumm := 1;'));
        le = libErrs(r);
        assert(le.length === 1 && le[0].line === plantLine && le[0].column === 1 && /'nSumm'/.test(le[0].message), 'LIB: a user typo is still reported, at its line and column, spelled as written');
        r = await runSynth(plantMain('fbAxis.ActSynHomeX();'));
        le = libErrs(r);
        assert(le.length === 1 && /ActSynHomeX/i.test(le[0].message), 'LIB: a typo in a member of a library function block is still reported');
        const qualified = 'nSum := SynMotion.F_SynNope(1);';
        r = await runSynth(plantMain(qualified));
        le = libErrs(r);
        const qInfo = r.result.diagnostics.filter(d => d.severity === 'information');
        for (const d of [...le, ...qInfo]) console.log(`    ${show(d)}`);
        // R30 D: the qualifier is known, but nothing here verifies F_SynNope, so the name is
        // Information (never an error by default) at its column in the pane.
        assert(le.length === 0 && qInfo.length === 1 && qInfo[0].line === plantLine &&
            qInfo[0].column === qualified.indexOf('F_SynNope') + 1 && /'F_SynNope'/.test(qInfo[0].message),
            'LIB: an unknown name behind a known library qualifier is Information, at its column in the pane (the qualifier is blanked, not removed)');
        r = await runSynth(plantMain(qualified), true, { strictLibraryTypes: true });
        le = libErrs(r);
        assert(le.length === 1 && le[0].line === plantLine && le[0].column === qualified.indexOf('F_SynNope') + 1 && /'F_SynNope'/.test(le[0].message),
            'LIB: strictLibraryTypes makes that unknown library name an error again');
        // TwinCAT's virtual GLOBAL namespace (automatic since build 4026): `GLOBAL.T_SynGlobal` is
        // correct code. The qualifier is blanked, so the bare type reaches the compiler and the
        // library filter drops it; the project's own symbols are unchanged.
        const editMain = (declLine, implLine) => ({ edit: (name, o) => (name === 'MAIN' ? {
            decl: o.decl.replace(/\r\nEND_VAR$/, `\r\n${declLine}\r\nEND_VAR`),
            impl: implLine ? `${o.impl}\r\n${implLine}` : o.impl
        } : o) });
        let g = await runSynth(editMain('\tstGlobal : GLOBAL.T_SynGlobal;', ''));
        for (const d of [...g.result.diagnostics, ...g.result.general]) console.log(`    ${show(d)}`);
        le = libErrs(g);
        assert(g.result.status === 'done' && le.length === 0 && g.result.filteredLibraryDiagnostics > ok.result.filteredLibraryDiagnostics,
            `GLOBAL: the virtual namespace qualifier is blanked and its bare type filtered (${le.length} error(s), ` +
            `${g.result.filteredLibraryDiagnostics} filtered against ${ok.result.filteredLibraryDiagnostics})`);
        // The guard: a variable the unit declares itself is not a namespace head, so it is not
        // blanked. bMine is declared only by the project (neither the dump nor the .tmc has it), so an
        // over-strip would leave `bMine := TRUE;` and no library filter could mask that error.
        g = await runSynth(editMain('\tglobal : FB_UserOwnName;', 'global.bMine := TRUE;'));
        for (const d of [...g.result.diagnostics, ...g.result.general]) console.log(`    ${show(d)}`);
        le = libErrs(g);
        assert(g.result.status === 'done' && le.length === 0 && g.result.filteredLibraryDiagnostics === ok.result.filteredLibraryDiagnostics,
            `GLOBAL: a local variable named global is left alone — no over-strip (${le.length} error(s), ` +
            `${g.result.filteredLibraryDiagnostics} filtered against ${ok.result.filteredLibraryDiagnostics})`);
        // A range's second dot is not a member access: a qualified constant in an ARRAY bound is
        // blanked, and the compiler's bound error (the bare constant is not one) is filtered.
        g = await runSynth(editMain('\taGlobalBuf : ARRAY [0..GLOBAL.cSynMax] OF INT;', ''));
        for (const d of [...g.result.diagnostics, ...g.result.general]) console.log(`    ${show(d)}`);
        le = libErrs(g);
        assert(g.result.status === 'done' && le.length === 0,
            `GLOBAL: a qualified constant in an ARRAY bound is blanked and its bound error filtered (${le.length} error(s))`);
        // ── A library's function under the name of one of the dialect's (fork 762ca6e9) ──────────
        // The compiler checks the call against its own function. No known library has one but Tc2_Standard, whose own these are.
        {
            const fn = (/** @type {string} */ name, /** @type {Array<[string, string]>} */ params, /** @type {string} */ ret) => `<TypeSignature type="Function"><Name>${name}</Name><Inputs>${params
                .map(([n, t]) => `<Input><Name>${n}</Name><DataType>${t}</DataType></Input>`).join('')}</Inputs><Outputs><Output><Name>${name}</Name><DataType>${ret}</DataType></Output></Outputs></TypeSignature>`;
            const own = {
                CONCAT: fn('CONCAT', [['a', 'STRING'], ['b', 'STRING'], ['c', 'STRING'], ['d', 'STRING']], 'STRING'),
                FIND: fn('FIND', [['a', 'INT'], ['b', 'INT']], 'INT')
            };
            const stdLen = fn('LEN', [['STR', 'STRING(255)']], 'INT');
            const DECL = '\tsX : STRING;\r\n\twsX : WSTRING;\r\n\tnX : INT;\r\n\thX : UDINT;';
            const cases = /** @type {Array<[string, string, number]>} */ ([
                [own.CONCAT, 'sX := SynMotion.CONCAT(sX, sX, sX, sX);', 0],
                [own.CONCAT, 'nX := nX;\r\nnX := SynMotion.CONCAT(sX, sX, sX, sX);', 1],
                [own.FIND, 'nX := SynMotion.FIND(nX, nX);', 0], // fork 755534ba names the function and the parameter
                [stdLen, 'nX := LEN(nX);', 1],
                [stdLen, 'nX := LEN(wsX);', 1],
                [stdLen, 'nX := LEN(sX, sX);', 1],
                [stdLen, 'nX := LEN(IN := sX);', 1]
            ]);
            for (const defaults of [true, false]) for (const [entry, line, want] of cases) {
                const run = await runSynth({ ...editMain(DECL, line), signatures: (/** @type {string} */ xml) => {
                    const without = xml.replace(/<TypeSignature type="Function"><Name>CONCAT<\/Name>[\s\S]*?<\/TypeSignature>/, '').replace('<TypeSignature type="Function"><Name>F_SynAdd</Name>', `${entry}$&`);
                    return defaults ? without.replace(/<TypeSignatures>/g, '<TcToolkitDefaults/>$&') : without;
                } });
                const found = libErrs(run);
                assert(run.result.status === 'done' && (want === 0 ? found.length === 0 : found.length >= want), `OWN NAME: ${line.replace(/\s+/g, ' ')} ${want ? 'is reported' : 'gives no error'}, defaults ${defaults ? 'known' : 'unknown'} (${found.map(d => `${d.line}:${d.column} ${d.message}`).join('; ') || 'none'})`);
            }
        }
        // ── Init arguments of a library block's declaration ───────────────────────────────────────
        const initRun = async (/** @type {string} */ line, /** @type {any} */ options = { signatures: withFbInit }) => {
            const run = await runSynth({ ...editMain(`\t${line}`, ''), ...options });
            for (const d of [...run.result.diagnostics, ...run.result.general]) console.log(`    ${show(d)}`);
            return { errors: libErrs(run), result: run.result, extra: run.result.filteredLibraryDiagnostics - ok.result.filteredLibraryDiagnostics };
        };
        let i = await initRun('fbSized : FB_SynSized(nSize := 8);');
        assert(i.result.status === 'done' && i.result.errors === 0 && i.extra === 0 && i.result.libraryMessages.length === 0,
            `FB_INIT: init arguments the dump's FB_init has give no error, with nothing filtered (${i.result.errors}, ${i.extra})`);
        i = await initRun('fbSized : FB_SynSized(nSize := 8, itfSink := 0);');
        assert(i.result.errors === 0 && i.extra === 1, `FB_INIT: an argument of a type with no declaration is filtered (${i.result.errors}, ${i.extra})`);
        i = await initRun('fbAxis3 : SynMotion.FB_SynAxis(nAxisId := 3);');
        assert(i.result.errors === 0 && i.extra === 0, `FB_INIT: a block the .tmc declares too takes them, with nothing filtered (${i.result.errors}, ${i.extra})`);
        i = await initRun('fbSized : FB_SynSized(nSice := 8);');
        assert(i.errors.length === 1 && /nSice/i.test(i.errors[0].message) && i.errors[0].pane === 'decl', 'FB_INIT: a wrong argument name IS reported, in the declaration pane');
        i = await initRun("fbSized : FB_SynSized(nSize := 'eight');");
        assert(i.errors.length === 1 && /STRING/.test(i.errors[0].message), 'FB_INIT: a wrong argument type IS reported');
        i = await initRun('fbLog2 : FB_SynLogger(nAny := 8);');
        assert(i.result.errors === 0 && i.extra === 1, `FB_INIT: on a library block whose FB_init nothing gives, nothing is reported (${i.result.errors}, ${i.extra})`);
        i = await initRun('fbSized : FB_SynSized(nSize := 8);', { signatures: (/** @type {string} */ xml) => withFbInit(xml).replace(/<TcToolkitFbInit>.*?<\/TcToolkitFbInit>/g, '') });
        assert(i.result.errors === 0 && i.extra === 1, `FB_INIT: nor with a dump written before it carried FB_init (${i.result.errors}, ${i.extra})`);
        i = await initRun('oOpaque : T_SynOpaque(nAny := 8);');
        assert(i.result.errors === 0 && i.extra === 2, `FB_INIT: nor on a library type with no declaration: its undefined type and the arguments are filtered (${i.result.errors}, ${i.extra})`);
        i = await initRun('fbMine : FB_UserOwnName(nAny := 8);');
        assert(i.errors.length === 1 && /FB_UserOwnName/.test(i.errors[0].message), "FB_INIT: on a project's own block without FB_init it IS reported");
        const ownInit = (/** @type {string} */ line) => initRun('', { signatures: withFbInit, edit: (/** @type {string} */ name, /** @type {any} */ o) => {
            if (name === 'MAIN') return { decl: o.decl.replace(/\r\nEND_VAR$/, `\r\n\t${line}\r\nEND_VAR`), impl: o.impl };
            if (name !== 'FB_UserOwnName') return o;
            return { decl: `${o.decl.replace('FB_UserOwnName', 'FB_UserOwnName EXTENDS FB_SynLogger')}\r\nMETHOD FB_init : BOOL\r\nVAR_INPUT\r\n\tbInitRetains : BOOL;\r\n\tbInCopyCode : BOOL;\r\n\tnMine : INT;\r\nEND_VAR\r\nEND_METHOD`, impl: '' };
        } });
        i = await ownInit('fbMine : FB_UserOwnName(nMine := 1);');
        assert(i.result.errors === 0 && i.extra === 0, `FB_INIT: a project block's own FB_init takes its argument, whatever its library base has (${i.result.errors}, ${i.extra})`);
        i = await ownInit('fbMine : FB_UserOwnName(nMien := 1);');
        assert(i.errors.length === 1 && /nMien/i.test(i.errors[0].message), 'FB_INIT: a wrong argument name of it IS reported');

        // ── What a library's sources say, as the compiler takes it ───────────────────────────────
        const libRun = async (/** @type {string} */ decl, /** @type {string} */ impl, /** @type {any} */ options = {}) => {
            const run = await runSynth({ ...editMain(decl, impl), ...options });
            for (const d of [...run.result.diagnostics, ...run.result.general, ...run.result.libraryMessages]) console.log(`    ${show(d)}`);
            return { errors: libErrs(run), result: run.result, extra: run.result.filteredLibraryDiagnostics - ok.result.filteredLibraryDiagnostics };
        };
        const clean = (/** @type {any} */ run, /** @type {number} */ filtered, /** @type {string} */ what) => assert(run.result.status === 'done' && run.result.errors === 0 && run.extra === filtered && run.result.libraryMessages.length === 0,
            `LIB: ${what} (${run.result.errors} error(s), ${run.extra} filtered of ${filtered}, ${run.result.libraryMessages.length} on declarations)`);
        const reports = (/** @type {any} */ run, /** @type {RegExp} */ message, /** @type {string} */ what) => assert(run.errors.length === 1 && message.test(run.errors[0].message), `LIB: ${what} IS reported (${run.errors.map((/** @type {any} */ d) => d.message).join(' | ')})`);
        const addTypes = (/** @type {string} */ types) => (/** @type {string} */ xml) => xml.replace('</DataTypes>', `${types}</DataTypes>`);
        const member = (/** @type {string} */ name, /** @type {string} */ type, attrs = '', rest = '') => `<SubItem><Name>${name}</Name><Type${attrs}>${type}</Type><BitSize>64</BitSize>${rest}</SubItem>`;
        const value = (/** @type {string} */ v) => `<Default><Value>${v}</Value></Default>`;
        const holder = { tmc: addTypes('<DataType><Name Namespace="SynMotion">ST_SynHolder</Name><BitSize>64</BitSize>'
            + member('pp', 'BYTE', ' PointerTo="2"') + member('rp', 'BYTE', ' ReferenceTo="true" PointerTo="1"') + member('p1', 'BYTE', ' PointerTo="1"', value('0')) + member('r1', 'BYTE', ' ReferenceTo="true"', value('0'))
            + member('nRange', 'INT (2..100)', '', value('5')) + member('nHex', 'UINT (1..16#7FFF)') + member('idObject', 'OTCID') + member('eState', 'E_SynState', '', value('1'))
            + '</DataType><DataType><Name Namespace="SynMotion">FB_SynResults</Name><BitSize>64</BitSize><Method><Name>GetRef</Name><ReturnType ReferenceTo="true">DINT</ReturnType></Method>'
            + '<Method><Name>GetRange</Name><ReturnType>INT (0..5)</ReturnType></Method><Method><Name>__getpName</Name><ReturnType PointerTo="1">STRING(80)</ReturnType></Method>'
            + '<Properties><Property><Name>PouType</Name><Value>FunctionBlock</Value></Property></Properties></DataType>') };
        const holderDecl = '\tstHolder : ST_SynHolder;\r\n\tfbResults : FB_SynResults;\r\n\tnByte : BYTE;\r\n\tpByte : POINTER TO BYTE;\r\n\tppByte : POINTER TO POINTER TO BYTE;\r\n\tpName : POINTER TO STRING(80);';
        clean(await libRun(holderDecl, 'pByte := ADR(nByte);\r\nstHolder.p1 := pByte;\r\nppByte := stHolder.pp;\r\nstHolder.pp := ADR(pByte);\r\npByte := stHolder.pp^;\r\nstHolder.nRange := 7;\r\nstHolder.nHex := 5;\r\n'
            + 'stHolder.idObject := 16#01010010;\r\npName := fbResults.pName;\r\nnSum := fbResults.GetRef();\r\nnSum := fbResults.GetRange();', holder), 0, 'pointer levels, subranges, OTCID and initial values of the .tmc compile');
        // An integer is taken as an address, with a warning, as TwinCAT does (integer_into_pointer); a REAL is not
        reports(await libRun(holderDecl, 'stHolder.pp := 1.5;', holder), /not an address/, 'a wrong value for a pointer to a pointer');
        const intoPointer = await libRun(holderDecl, 'stHolder.pp := 5;', holder);
        clean(intoPointer, 0, 'an integer stored into a pointer is accepted');
        assert([...intoPointer.result.diagnostics, ...intoPointer.result.general].some((d) => d.severity === 'warning' && /stored as an address/.test(d.message)),
            'LIB: an integer stored into a pointer is a warning');

        // A list marked qualified_only: its variables take the list's name, as in TwinCAT
        const only = { tmc: addTypes('<DataType><Name Namespace="SynMotion">GVL_SynOnly</Name><SubItem><Name Static="true">nSynOnly</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem>'
            + '<SubItem><Name Static="true">cSynOnly</Name><Type>DINT</Type><BitSize>32</BitSize><Default><Value>3</Value></Default></SubItem>'
            + '<Properties><Property><Name>qualified_only</Name></Property></Properties></DataType>'),
            signatures: (/** @type {string} */ xml) => xml.replace('<TypeSignature type="VarGlobal"><Name>GVL_SynConst</Name>', '<TypeSignature type="VarGlobal"><Name>GVL_SynOnly</Name><Constants><Constant><Name>cSynOnly</Name><DataType>DINT</DataType></Constant></Constants></TypeSignature>\n      <TypeSignature type="VarGlobal"><Name>GVL_SynConst</Name>') };
        clean(await libRun('', 'nSum := GVL_SynOnly.nSynOnly + GVL_SynOnly.cSynOnly;', only), 0, 'a variable of a qualified-only library list, with the list name');
        // Without the list name it is an error, and the message says what to write
        for (const name of ['nSynOnly', 'cSynOnly']) {
            const bare = await libRun('', `nSum := ${name};`, only);
            assert(bare.extra === 0, `LIB: ${name} without the list name is not hidden by the filter (${bare.extra} filtered)`);
            reports(bare, new RegExp(`write GVL_SynOnly\\.${name}\\b`), `${name} without the list name`);
        }
        // The hint has the list's own spelling of the variable
        reports(await libRun('', 'nSum := nsynonly;', only), /write GVL_SynOnly\.nSynOnly$/, 'a bare use in another spelling');
        // A variable a block inherits from a library block, which the declaration leaves out, is not the list's of that name
        const onlyWithSpan = { tmc: addTypes('<DataType><Name Namespace="SynMotion">GVL_SynOnly</Name><SubItem><Name Static="true">nSynOnly</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem>'
            + '<SubItem><Name Static="true">tSynSpan</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem><Properties><Property><Name>qualified_only</Name></Property></Properties></DataType>'),
            edit: (/** @type {string} */ name, /** @type {any} */ x) => (name === 'FB_UserOwnName' ? { decl: x.decl.replace('FB_UserOwnName', 'FB_UserOwnName EXTENDS FB_SynAxis'), impl: 'tSynSpan := tSynSpan;' }
                : name === 'MAIN' ? { decl: x.decl.replace(/\r\nEND_VAR$/, '\r\n\tfbMine : FB_UserOwnName;\r\nEND_VAR'), impl: `${x.impl}\r\nfbMine();` } : x) };
        const inheritedSpan = await libRun('', '', onlyWithSpan);
        assert(inheritedSpan.result.errors === 0 && inheritedSpan.extra === 2, `LIB: an inherited variable named like one of a qualified-only list stays filtered (${inheritedSpan.result.errors} error(s), ${inheritedSpan.extra} filtered)`);
        // A name no library has stays the compiler's own message
        reports(await libRun('', 'nSum := nSynNowhere;', only), /^Undeclared variable 'nSynNowhere'$/i, 'a name no list declares');

        // A library installed as a `.library` archive: a project block that extends its block uses the block's own variables
        const { archiveStore } = require('./_synthLibProject');
        const extendingArchive = (/** @type {string} */ body, main = '') => ({
            edit: (/** @type {string} */ name, /** @type {any} */ x) => (name === 'FB_UserOwnName' ? { decl: x.decl.replace('FB_UserOwnName', 'FB_UserOwnName EXTENDS FB_SynModule'), impl: body }
                : name === 'MAIN' ? { decl: x.decl.replace(/\r\nEND_VAR$/, '\r\n\tfbMine : FB_UserOwnName;\r\n\tiStep : I_SynStep;\r\nEND_VAR'), impl: `${x.impl}\r\nfbMine();\r\niStep := fbMine;${main}` } : x) });
        const own = '_synState := E_SynPhase.eSynOn;\r\n_synSlots[2] := cSynSlots;\r\nIF _synParent <> 0 THEN _synParent.SynStep(nBy := 2); END_IF\r\nSynInner();';
        let arch = await runSynth(extendingArchive(own), true, archiveStore());
        assert(arch.result.status === 'done' && arch.result.errors === 0, `LIB: a block that extends an archive's block uses its variables, members and interfaces (${libErrs(arch).map(show).join(' | ')})`);
        assert(!arch.result.libraryMessages.some(m => m.severity === 'error'), `LIB: every declaration from the archive compiles (${arch.result.libraryMessages.filter(m => m.severity === 'error').map(m => m.message).join('; ')})`);
        arch = await runSynth(extendingArchive('_synState := 1.5;'), true, archiveStore());
        assert(arch.result.errors === 1 && /MAIN|FB_UserOwnName/.test(path.basename(libErrs(arch)[0].filePath)), `LIB: a wrong value for such a variable IS reported (${libErrs(arch).map(show).join(' | ')})`);
        arch = await runSynth(extendingArchive('', '\r\nfbMine.SynInner();'), true, archiveStore());
        assert(arch.result.errors === 1 && /PROTECTED/.test(libErrs(arch)[0].message), `LIB: a protected method called from outside IS reported (${libErrs(arch).map(show).join(' | ')})`);

        // An interface of the .tmc: a block that implements it is assigned to it, and it is compared with 0
        const itfTypes = addTypes('<DataType><Name Namespace="SynMotion">I_SynSource</Name><ExtendsType>PVOID</ExtendsType><Method><Name>SynOpen</Name><ReturnType>BOOL</ReturnType></Method>'
            + '<Method><Name>SynShut</Name><ReturnType>BOOL</ReturnType></Method></DataType>'
            + '<DataType><Name Namespace="SynMotion">FB_SynSource</Name><Implements Namespace="SynMotion">I_SynSource</Implements><Method><Name>SynOpen</Name><ReturnType>BOOL</ReturnType></Method>'
            + '<Properties><Property><Name>PouType</Name></Property></Properties></DataType>'
            + '<DataType><Name Namespace="SynMotion">ST_SynWords</Name><SubItem><Name>nPlain</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem><SubItem><Name>Protected</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem></DataType>');
        const itfVars = '\tfbSource : FB_SynSource;\r\n\tiSource : I_SynSource;\r\n\tfbOther : FB_SynAxis;\r\n\tstWords : ST_SynWords;';
        const itf = await libRun(itfVars, 'iSource := fbSource;\r\nIF iSource <> 0 THEN iSource.SynOpen(); END_IF\r\nstWords.nPlain := 1;', { tmc: itfTypes });
        assert(itf.result.errors === 0, `LIB: a .tmc interface takes a block that implements it, and compares with 0 (${libErrs(itf).map(show).join(' | ')})`);
        assert(!itf.result.libraryMessages.some(m => m.severity === 'error'), `LIB: its declarations compile, so the C++ can be generated (${itf.result.libraryMessages.filter(m => m.severity === 'error').map(m => m.message).join('; ')})`);
        const undecided = await libRun(itfVars, 'iSource := fbOther;', { tmc: itfTypes });
        assert(undecided.result.errors === 0, `LIB: whether a .tmc block implements an interface it does not name is not decided (${libErrs(undecided).map(show).join(' | ')})`);
        // The .tmc may be older than the installed library, so a project block is not held to its interface's members
        const implementing = await runSynth({ tmc: itfTypes, edit: (/** @type {string} */ name, /** @type {any} */ x) => (name === 'FB_UserOwnName' ? { decl: x.decl.replace('FB_UserOwnName', 'FB_UserOwnName IMPLEMENTS I_SynSource'), impl: '' }
            : name === 'MAIN' ? { decl: x.decl.replace(/\r\nEND_VAR$/, '\r\n\tfbMine : FB_UserOwnName;\r\nEND_VAR'), impl: `${x.impl}\r\nfbMine();` } : x) });
        assert(implementing.result.errors === 0, `LIB: a project block that lacks a .tmc interface's member is not an error (${libErrs(implementing).map(show).join(' | ')})`);

        // A block's own variables are names in its own blocks only
        const callsOnMain = (/** @type {string} */ decl, /** @type {string} */ impl) => editMain(decl, impl);
        const reports2 = (/** @type {any} */ run, /** @type {RegExp} */ message, /** @type {string} */ what) => assert(run.result.errors === 1 && message.test(libErrs(run)[0].message), `LIB: ${what} IS reported (${libErrs(run).map(show).join(' | ')})`);
        reports2(await runSynth(callsOnMain('', '_synState := 1;'), true, archiveStore()), /^Undeclared variable '_synState'/i, 'a library block\'s variable used outside any block of it');
        arch = await runSynth(extendingArchive('_synForeign.Go();'), true, archiveStore());
        assert(arch.result.errors === 0, `LIB: a base's variable of an unknown type is filtered in the block that extends it (${libErrs(arch).map(show).join(' | ')})`);
        arch = await runSynth(callsOnMain('\tfbLib : FB_SynModule;', 'nSum := fbLib._synSlots[0];'), true, archiveStore());
        assert(arch.result.errors === 0, `LIB: a library block's variable read from outside is not decided here (${libErrs(arch).map(show).join(' | ')})`);
        // A block that is not from an archive may implement an interface its entry does not name
        arch = await runSynth(callsOnMain('\tiStep : I_SynStep;', 'iStep := fbAxis;'), true, archiveStore());
        assert(arch.result.errors === 0, `LIB: a dump's block assigned to an archive's interface is filtered (${libErrs(arch).map(show).join(' | ')})`);
        reports2(await runSynth(callsOnMain('\tfbPart : FB_SynSizedPart(nSize := 1);\r\n\tiStep : I_SynStep;', 'iStep := fbPart;'), true, archiveStore()), /^Cannot assign FB_SynSizedPart to I_SynStep/i, 'an archive\'s block that does not implement the interface');
        // An interface whose base no declaration can have
        arch = await runSynth(callsOnMain('\tiStep : I_SynStep;\r\n\tiLimits : I_SynLimits;', 'iStep.TcAddRef();\r\niLimits.TcSynBaseOnly();'), true, archiveStore());
        assert(arch.result.errors === 0, `LIB: a member of an interface's undeclared base is filtered (${libErrs(arch).map(show).join(' | ')})`);
        reports2(await runSynth(callsOnMain('\tiNamed : I_SynNamed;', 'iNamed.TcSynBaseOnly();'), true, archiveStore()), /has no method 'TCSYNBASEONLY'/i, 'a member an interface with known bases does not have');

        reports2(await runSynth(callsOnMain('\tiStep : I_SynStep;', 'iStep.TcSynBaseOnly();'), true, archiveStore()), /has no method 'TCSYNBASEONLY'/i, 'a member neither an interface nor __SYSTEM.IQueryInterface has');
        // The project's own interfaces
        reports2(await runSynth({ interfaces: { I_Mine: 'INTERFACE I_Mine EXTENDS __SYSTEM.IQueryInterface' }, ...callsOnMain('\tiMine : I_Mine;', 'iMine.TcAddRef();\r\niMine.SynRange();') }, true, archiveStore()), /has no method 'SYNRANGE'/i, 'a member a project interface on __SYSTEM.IQueryInterface does not have');
        const mine = { interfaces: { I_Mine: 'INTERFACE I_Mine EXTENDS I_SynStep, I_SynLimits' } };
        arch = await runSynth({ ...mine, ...callsOnMain('\tiMine : I_Mine;', 'iMine.SynStep(nBy := 1);\r\niMine.SynRange();\r\niMine.TcSynBaseOnly();') }, true, archiveStore());
        assert(arch.result.errors === 0, `LIB: a project interface has the members of its library bases, declared or not (${libErrs(arch).map(show).join(' | ')})`);
        reports2(await runSynth({ interfaces: { I_Mine: 'INTERFACE I_Mine EXTENDS I_SynNamed' }, ...callsOnMain('\tiMine : I_Mine;', 'iMine.SynRange();') }, true, archiveStore()), /has no method 'SYNRANGE'/i, 'a member none of a project interface\'s bases has');
        reports2(await runSynth({ interfaces: { I_Mine: 'INTERFACE I_Mine' }, ...callsOnMain('\tiMine : I_Mine;', 'iMine := fbAxis;') }), /^Cannot assign FB_SynAxis to I_Mine/i, 'a library block assigned to an interface of the project');
        arch = await runSynth({ interfaces: { I_Mine: 'INTERFACE I_Mine EXTENDS I_SynSource' }, tmc: itfTypes, edit: (/** @type {string} */ name, /** @type {any} */ x) => (name === 'FB_UserOwnName' ? { decl: x.decl.replace('FB_UserOwnName', 'FB_UserOwnName IMPLEMENTS I_Mine'), impl: '' }
            : name === 'MAIN' ? { decl: x.decl.replace(/\r\nEND_VAR$/, '\r\n\tfbMine : FB_UserOwnName;\r\nEND_VAR'), impl: `${x.impl}\r\nfbMine();` } : x) });
        assert(arch.result.errors === 0, `LIB: what a project interface has from a .tmc interface is not asked of a block (${libErrs(arch).map(show).join(' | ')})`);

        // A project block may inherit a member that the .tmc and the dump leave out; an archive leaves out only what cannot be declared
        const callsOn = (/** @type {string} */ base, /** @type {string} */ call) => ({ edit: (/** @type {string} */ name, /** @type {any} */ x) => (name === 'FB_UserOwnName' ? { decl: x.decl.replace('FB_UserOwnName', `FB_UserOwnName EXTENDS ${base}`), impl: '' }
            : name === 'MAIN' ? { decl: x.decl.replace(/\r\nEND_VAR$/, '\r\n\tfbMine : FB_UserOwnName;\r\nEND_VAR'), impl: `${x.impl}\r\nfbMine.${call}();` } : x) });
        let inh = await runSynth(callsOn('FB_SynAxis', 'F_SynArchiveOnly'));
        assert(inh.result.errors === 0, `LIB: a known library name called on a project block with a partly known library base is filtered (${libErrs(inh).map(show).join(' | ')})`);
        inh = await runSynth(callsOn('FB_SynAxis', 'NoSuchMember'));
        assert(inh.result.errors === 1, `LIB: an unknown name called on it IS reported (${libErrs(inh).map(show).join(' | ')})`);
        inh = await runSynth(callsOn('FB_SynModule', 'SynLost'), true, archiveStore());
        assert(inh.result.errors === 0, `LIB: a method the archive's block has, but no declaration can have, is filtered (${libErrs(inh).map(show).join(' | ')})`);
        inh = await runSynth(callsOn('FB_SynModule', 'F_SynArchiveOnly'), true, archiveStore());
        assert(inh.result.errors === 1, `LIB: with an archive's base, a member the block does not have IS reported (${libErrs(inh).map(show).join(' | ')})`);

        const list = { tmc: addTypes('<DataType><Name Namespace="SynMotion">GVL_SynMore</Name><SubItem><Name Static="true">cSynGain</Name><Type>LREAL</Type><BitSize>64</BitSize></SubItem></DataType>') };
        clean(await libRun('', 'fDist := GVL_SynMore.cSynGain;', list), 1, 'a name that two library lists declare is filtered');

        const libFn = (/** @type {string} */ name, /** @type {Array<[string, string, string?]>} */ inputs, /** @type {string} */ ret) => `<TypeSignature type="Function"><Name>${name}</Name><Inputs>${inputs
            .map(([n, t, d]) => `<Input><Name>${n}</Name><DataType>${t}</DataType>${d === undefined ? '' : d ? `<Default>${d}</Default>` : '<Default/>'}</Input>`).join('')}</Inputs><Outputs><Output><Name>${name}</Name><DataType>${ret}</DataType></Output></Outputs></TypeSignature>`;
        const before1 = (/** @type {string} */ anchor, /** @type {string} */ entries) => (/** @type {string} */ xml) => xml.replace(`<TypeSignature type="Function"><Name>${anchor}</Name>`, `${entries}$&`);
        // A subrange in every position a call or an assignment binds a variable of the base type to
        const io = (/** @type {string} */ name, /** @type {string} */ type, /** @type {string} */ item, attrs = '') => member(name, type, attrs, `<Properties><Property><Name>ItemType</Name><Value>${item}</Value></Property></Properties>`);
        const parameter = (/** @type {string} */ name, /** @type {string} */ type, attrs = '', item = '') => `<Parameter><Name>${name}</Name><Type${attrs}>${type}</Type><BitSize>32</BitSize>${item ? `<Properties><Property><Name>ItemType</Name><Value>${item}</Value></Property></Properties>` : ''}</Parameter>`;
        const ranges = { tmc: addTypes('<DataType><Name Namespace="SynMotion">ST_SynRanges</Name><BitSize>64</BitSize>' + member('rSub', 'USINT (1..16)', ' ReferenceTo="true"') + member('pSub', 'INT (0..10)', ' PointerTo="1"') + member('nSub', 'INT (0..10)')
            + '</DataType><DataType><Name Namespace="SynMotion">FB_SynRanges</Name><BitSize>64</BitSize>' + io('nIn', 'INT (0..10)', 'Input') + io('rIn', 'INT (0..10)', 'Input', ' ReferenceTo="true"') + io('pIn', 'INT (0..10)', 'Input', ' PointerTo="1"')
            + io('nOut', 'UINT (0..10)', 'Output') + io('nIo', 'DINT (0..10)', 'InOut') + io('pIo', 'INT (0..10)', 'InOut', ' PointerTo="1"')
            + '<Method><Name>MRanges</Name><ReturnType>BOOL</ReturnType>' + parameter('rP', 'INT (0..10)', ' ReferenceTo="true"') + parameter('nPio', 'DINT (0..10)', '', 'InOut') + '</Method>'
            + '<Properties><Property><Name>PouType</Name><Value>FunctionBlock</Value></Property></Properties></DataType>'),
        signatures: (/** @type {string} */ xml) => before1('F_SynAdd', libFn('F_SynRange', [['nA', 'INT (0..10)'], ['rA', 'REFERENCE TO INT (0..10)'], ['pA', 'POINTER TO INT (0..10)']], 'INT (0..10)').replace('</TypeSignature>', '<InOuts><InOut><Name>nFio</Name><DataType>DINT (0..10)</DataType></InOut></InOuts></TypeSignature>'))(xml) };
        const rangesDecl = '\tstRanges : ST_SynRanges;\r\n\tfbRanges : FB_SynRanges;\r\n\tnI : INT;\r\n\tnU : UINT;\r\n\tnUs : USINT;\r\n\tnD : DINT;\r\n\tpI : POINTER TO INT;';
        for (const [what, body] of [['a REFERENCE TO member', 'stRanges.rSub REF= nUs;'], ['a POINTER TO member', 'stRanges.pSub := ADR(nI);\r\nstRanges.pSub := pI;\r\npI := stRanges.pSub;\r\nnI := stRanges.pSub^;'], ['a member', 'stRanges.nSub := nI;\r\nnI := stRanges.nSub + 1;'],
            ['the inputs and outputs of a block', 'fbRanges(nIn := nI, rIn := nI, pIn := ADR(nI), nIo := nD, pIo := pI, nOut => nU);\r\nfbRanges.rIn REF= nI;\r\nfbRanges.pIn := pI;'],
            ['the parameters of a method', 'IF fbRanges.MRanges(rP := nI, nPio := nD) THEN nI := 1; END_IF'], ['the parameters of a function', 'nI := F_SynRange(nA := nI, rA := nI, pA := pI, nFio := nD);']]) {
            const run = await libRun(rangesDecl, body, ranges);
            clean(run, 0, `a subrange as ${what} takes a variable of its base type`);
            assert(run.result.warnings === 0, `LIB: with no warning (${run.result.warnings})`);
        }

        // A constant and a literal for a library's in-out: neither the .tmc nor the dump says which ones are VAR_IN_OUT CONSTANT
        const keyed = { tmc: addTypes('<DataType><Name Namespace="SynMotion">FB_SynKeyed</Name><BitSize>64</BitSize>' + io('nIo', 'DINT', 'InOut')
            + '<Method><Name>AddText</Name><ReturnType>BOOL</ReturnType>' + parameter('sText', 'STRING(80)', '', 'InOut') + '</Method>'
            + '<Properties><Property><Name>PouType</Name><Value>FunctionBlock</Value></Property></Properties></DataType>'),
        signatures: (/** @type {string} */ xml) => before1('F_SynAdd', libFn('F_SynKeyed', [['nA', 'INT']], 'INT').replace('</TypeSignature>', '<InOuts><InOut><Name>nFio</Name><DataType>DINT</DataType></InOut></InOuts></TypeSignature>')
            + libFn('F_SynPointed', [['nA', 'INT']], 'INT').replace('</TypeSignature>', '<InOuts><InOut><Name>pFio</Name><DataType>POINTER TO INT</DataType></InOut></InOuts></TypeSignature>')
            + '<TypeSignature type="FunctionBlock"><Name>FB_SynDumped</Name><Inputs/><Outputs/><InOuts><InOut><Name>nDio</Name><DataType>DINT</DataType></InOut></InOuts></TypeSignature>')(xml) };
        const keyedDecl = '\tfbKeyed : FB_SynKeyed;\r\n\tfbDumped : FB_SynDumped;\r\n\tnKeyed : INT;\r\nEND_VAR\r\nVAR CONSTANT\r\n\tcText : STRING(80) := \'x\';\r\n\tcNum : DINT := 3;';
        clean(await libRun(keyedDecl, 'fbKeyed.AddText(cText);\r\nfbKeyed.AddText(sText := \'y\');', keyed), 0, 'a constant and a literal for a library method\'s in-out');
        clean(await libRun(keyedDecl, 'nKeyed := F_SynKeyed(nA := 1, nFio := cNum);\r\nnKeyed := F_SynKeyed(nA := 1, nFio := 4);', keyed), 0, 'the same for a library function\'s');
        const pointed = `${keyedDecl}\r\nEND_VAR\r\nVAR\r\n\tpKeyed : POINTER TO INT;\r\n\tpWrong : POINTER TO DINT;`;
        clean(await libRun(pointed, 'nKeyed := F_SynPointed(nA := 1, pFio := pKeyed);', keyed), 0, 'a pointer for a library function\'s in-out');
        reports(await libRun(pointed, 'nKeyed := F_SynPointed(nA := 1, pFio := pWrong);', keyed), /VAR_IN_OUT 'pFio' of type POINTER TO INT cannot be bound/i, 'a pointer to another type for it');
        let kept = await libRun(keyedDecl, 'fbKeyed(nIo := cNum);\r\nfbDumped(nDio := cNum);\r\nfbDumped(nDio := 4);', keyed);
        assert(kept.result.errors === 0, `LIB: the same for a library block's own is not reported (${kept.result.errors} error(s), ${kept.extra} filtered)`);
        kept = await libRun('', '', { edit: (/** @type {string} */ name, /** @type {any} */ o) => (name === 'FB_UserOwnName' ? { decl: `${o.decl}\r\nEND_FUNCTION_BLOCK\r\nFUNCTION F_UserOwn : BOOL\r\nVAR_IN_OUT\r\n\ta : DINT;\r\nEND_VAR\r\nEND_FUNCTION\r\nFUNCTION_BLOCK FB_UserLast`, impl: '' } : name === 'MAIN' ? { decl: o.decl.replace(/\r\nEND_VAR$/, '\r\nEND_VAR\r\nVAR CONSTANT\r\n\tcNum : DINT := 3;\r\nEND_VAR'), impl: `${o.impl}\r\nF_UserOwn(a := cNum);` } : o) });
        reports(kept, /VAR_IN_OUT 'A' must be bound to a variable, not the constant/i, 'a constant for a plain in-out of the project\'s own function');

        // PI in Tc2_System and in a visualization library's CommonConstants, whose reference is a system library's or not
        for (const system of [true, false]) {
            const visuList = (/** @type {string} */ title, /** @type {string} */ name) => `<Library><LibraryName>${title}</LibraryName><Version>1.0.0.0</Version><Distributor>Synthetic Co</Distributor><TypeSignatures><TypeSignature type="VarGlobal"><Name>${name}</Name><Constants><Constant><Name>PI</Name><DataType>LREAL</DataType></Constant></Constants></TypeSignature></TypeSignatures></Library>`;
            const p = synth({ ...editMain('\tfPi : LREAL;', 'fPi := PI * 2.0;'), references: [['Tc2_System', 'Tc2_System'], ['Syn Visu', 'SynVisu']],
                signatures: (/** @type {string} */ xml) => xml.replace('</LibrarySignatures>', visuList('Tc2_System', 'Global_Variables') + visuList('Syn Visu', 'CommonConstants') + '</LibrarySignatures>') });
            try {
                const plcproj = path.join(p.projectDir, 'SynProj_PLC.plcproj');
                if (system) fs.writeFileSync(plcproj, fs.readFileSync(plcproj, 'utf8').replace('<Namespace>SynVisu</Namespace>', '$&\n      <SystemLibrary>true</SystemLibrary>'));
                const run = await checkFiles(p.files, null, { projectDir: p.projectDir, roots: [p.ws] });
                const extra = run.result.filteredLibraryDiagnostics - ok.result.filteredLibraryDiagnostics;
                assert(run.result.status === 'done' && run.result.errors === 0 && extra === (system ? 0 : 1),
                    `LIB: PI in Tc2_System and in a visualization library's CommonConstants, ${system ? 'a system library: it is checked, not ambiguous' : 'an ordinary library: the ambiguity is filtered'} (${run.result.errors} error(s), ${extra} filtered)`);
            } finally { p.cleanup(); }
        }

        const rounds = { signatures: before1('F_SynAdd', libFn('ROUND', [['fIn', 'REAL'], ['nDigits', 'INT']], 'REAL') + libFn('DAY_OF_WEEK', [['dtIn', 'DATE']], 'INT')) };
        clean(await libRun('\tfR : REAL;\r\n\tnDay : INT;', 'fR := ROUND(fR, 2);\r\nfR := ROUND(fIn := fR, nDigits := 2);\r\nfR := SynMotion.ROUND(fR, 2);\r\nnDay := DAY_OF_WEEK(dtIn := D#2020-1-1);', rounds), 5,
            'calls of a library function named like one of the compiler\'s are filtered');
        reports(await libRun('\tfR : REAL;', 'fR := ROUND(fR, 2, 3);', rounds), /'ROUND' requires 1/, 'a call that fits neither');
        const marked = { signatures: (/** @type {string} */ xml) => rounds.signatures(xml).replace(/<TypeSignatures>/g, '<TcToolkitDefaults/>$&') };
        clean(await libRun('\tfR : REAL;', 'fR := ROUND(fIn := fR, nDigits := 2);\r\nfR := ROUND(\r\n\tfIn := fR,\r\n\tnDigits := 2);\r\nfR := ROUND(fIn := ABS(fR), nDigits := 2);\r\nfR := ROUND(fR, 2);\r\nfR := ROUND(ROUND(fR, 1), 2);', marked), 9, 'right calls stay filtered when the defaults are known, over several lines and with a call inside too');
        // OSCAT's ROUND(in, N): the second input is one the compiler's own function does not have
        const roundN = { signatures: before1('F_SynAdd', libFn('ROUND', [['in', 'REAL'], ['N', 'INT']], 'REAL')) };
        clean(await libRun('\tfR : REAL;', 'fR := ROUND(in := fR, N := 2);\r\nfR := ROUND(fR, N := 2);\r\nfR := ROUND(fR, 2);', roundN), 3, 'ROUND with its named input N is accepted');
        reports(await libRun('\tfR : REAL;', 'fR := ROUND(in := fR, N := 2);'), /'ROUND'/, 'the same without the library');
        reports(await libRun('\tfR : REAL;', 'fR := ROUND(nDigits := 2);', marked), /'ROUND' has no parameter named 'nDigits'/i, 'a call that leaves out an input the library function requires');
        clean(await libRun('\tfR : REAL;', 'fR := ROUND(\r\n\tnDigits := 2);', marked), 1, 'the same over two lines, which is not read, is filtered');
        clean(await libRun('\tfR : REAL;', 'fR := ROUND(nDigits := 2);', rounds), 1, 'the same while the defaults are not known is filtered');
        reports(await libRun('\tfR : REAL;', 'fR := ROUND();', marked), /'ROUND' requires 1 argument\(s\), got 0/, 'a call with no argument to a function whose inputs have no default');
        clean(await libRun('\tfR : REAL;', 'fR := ROUND();', rounds), 1, 'the same while the defaults are not known is filtered');
        clean(await libRun('\tfR : REAL;', 'fR := ROUND(fR);', marked), 0, 'not checked: one argument for the library\'s two, which the compiler takes as its own function\'s');
        reports(await libRun('\tfR : REAL;', 'fR := ABS(fR, 2);', rounds), /'ABS' requires 1/, 'a wrong call of another compiler function');
        reports(await libRun('\tfR : REAL;', 'fR := ROUND(fR, 2);'), /'ROUND' requires 1/, 'the same call without such a library');

        clean(await libRun('', 'nSum := F_SynAdd(nA := 1);'), 1, 'a missing input of a library function is filtered when the dump gives no defaults');
        const defaults = (/** @type {string|undefined} */ d) => ({ signatures: (/** @type {string} */ xml) => before1('F_SynAdd', libFn('F_SynScale', [['nIn', 'DINT'], ['nGain', 'DINT', d]], 'DINT'))(xml).replace(/<TypeSignatures>/g, '<TcToolkitDefaults/>$&') });
        clean(await libRun('', 'nSum := F_SynScale(1);\r\nnSum := F_SynScale(nIn := 1);', defaults('5')), 0, 'one with a default the dump gives needs no filter');
        clean(await libRun('', 'nSum := F_SynScale(1);', defaults('')), 1, 'one whose default the dump could not write is filtered');
        reports(await libRun('', 'nSum := F_SynScale(1);', defaults(undefined)), /missing required input: NGAIN/i, 'one the dump knows to have no default');
        const ownFunction = { signatures: undefined, edit: (/** @type {string} */ name, /** @type {any} */ o) => (name === 'FB_UserOwnName' ? { decl: `${o.decl}\r\nEND_FUNCTION_BLOCK\r\nFUNCTION F_UserOwn : DINT\r\nVAR_INPUT\r\n\ta : DINT;\r\n\tb : DINT;\r\nEND_VAR\r\nF_UserOwn := a + b;\r\nEND_FUNCTION\r\nFUNCTION_BLOCK FB_UserLast`, impl: '' }
            : name === 'MAIN' ? { decl: o.decl, impl: `${o.impl}\r\nnSum := F_UserOwn(a := 1);` } : o) };
        reports(await libRun('', '', ownFunction), /missing required input: B/i, 'a missing input of the project\'s own function');

        const likeNamed = before1('F_SynOtherOnly', '<TypeSignature type="FunctionBlock"><Name>FB_SynAxis</Name><Inputs><Input><Name>nLevel</Name><DataType>INT</DataType></Input></Inputs></TypeSignature>');
        clean(await libRun('', '', { signatures: likeNamed }), 0, 'a like-named block of a library the project does not reference changes nothing of a .tmc block');
        clean(await libRun('', '', { signatures: (/** @type {string} */ xml) => `<LibrarySignatures>${(likeNamed(xml).match(/<Library>[\s\S]*?<\/Library>/g) || []).reverse().join('')}</LibrarySignatures>` }), 0, 'nor when the dump lists that library first');

        const twoLibraries = { references: [['Synthetic Other Library', 'SynOther']], signatures: before1('F_SynOtherOnly', libFn('F_SynAdd', [['fX', 'LREAL']], 'LREAL')
            + '<TypeSignature type="FunctionBlock"><Name>FB_SynLogger</Name><Inputs><Input><Name>nLevel</Name><DataType>INT</DataType></Input></Inputs></TypeSignature>') };
        const extending = (/** @type {string} */ body) => ({ ...twoLibraries, edit: (/** @type {string} */ name, /** @type {any} */ o) => (name === 'FB_UserOwnName' ? { decl: o.decl.replace('FB_UserOwnName', 'FB_UserOwnName EXTENDS FB_SynLogger'), impl: body }
            : name === 'MAIN' ? { decl: o.decl.replace(/\r\nEND_VAR$/, '\r\n\tfbMine : FB_UserOwnName;\r\nEND_VAR'), impl: `${o.impl}\r\nfDist := SynOther.F_SynAdd(fX := 1.5);\r\nfbMine(bMine := TRUE, nLevel := 3);` } : o) });
        let two = await libRun('', '', extending('nLevel := 3;\r\nsMessage := \'x\';'));
        assert(two.result.errors === 0 && two.extra === 7 && two.result.libraryMessages.length === 0, `LIB: a function and a block two referenced libraries declare differently give no error (${two.result.errors}, ${two.extra} filtered of 7)`);
        two = await libRun('', '', extending('nLevle := 3;'));
        reports(two, /nLevle/, 'a typo in a block that extends such a block');
        reports(await libRun('', 'fDist := F_SynDistance(stFrom := stLimits, stTo := stPos);', twoLibraries), /ST_SYNLIMITS/i, 'a wrong argument of another library function beside them');

        // ── R30 D/C: an unverified namespace-qualified type is Information, never green ───────────
        g = await runSynth(editMain('\tstUnknown : GLOBAL.T_SynUnknown;', ''));
        for (const d of [...g.result.diagnostics, ...g.result.general]) console.log(`    ${show(d)}`);
        assert(g.result.status === 'done' && g.result.errors === 0 &&
            g.result.diagnostics.some(d => d.severity === 'information' && /T_SynUnknown/.test(d.message) && /could not be verified here/.test(d.message)),
            `R30 D: a known head (GLOBAL) with an unverified type is 0 errors and 1 Information (${g.result.errors} error(s))`);
        g = await runSynth(editMain('\tstUnknown : GLOBAL.T_SynUnknown;', ''), true, { strictLibraryTypes: true });
        for (const d of [...g.result.diagnostics, ...g.result.general]) console.log(`    ${show(d)}`);
        le = libErrs(g);
        assert(g.result.errors === 1 && le.length === 1 && /T_SynUnknown/.test(le[0].message),
            'R30 D: strictLibraryTypes keeps the same name an error');
        // C: the fixture's signature dump is complete evidence, so a nonsense head is proved wrong
        // and stays an error (a .tmc alone is deliberately not evidence — see the tmcOnly case).
        g = await runSynth(editMain('\tstNonsense : Nonsense.Typo;', ''));
        for (const d of [...g.result.diagnostics, ...g.result.general]) console.log(`    ${show(d)}`);
        le = libErrs(g);
        assert(g.result.errors === 1 && le.length === 1 && /Nonsense|Typo/.test(le[0].message),
            'R30 C: a nonsense head with complete evidence stays an error');
        // The no-XAE rule: no .tmc, no dump, no _Libraries — nothing red, even for a nonsense head
        // and for a qualified expression (`nX := Nonsense.x;`).
        {
            const noXaeRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tc_noxae_'));
            const noXaeDir = path.join(noXaeRoot, 'NoXae_PLC');
            fs.mkdirSync(noXaeDir, { recursive: true });
            const noXaeFile = path.join(noXaeDir, 'P_NoXae.TcPOU');
            fs.writeFileSync(noXaeFile, pouXml('P_NoXae',
                'PROGRAM P_NoXae\r\nVAR\r\n\tstX : Nonsense.Typo;\r\n\tnX : DINT;\r\nEND_VAR', 'nX := Nonsense.x;'));
            const nr = await checkFiles([noXaeFile], null, { projectDir: noXaeDir, roots: [noXaeRoot] });
            for (const d of [...nr.result.diagnostics, ...nr.result.general]) console.log(`    ${show(d)}`);
            assert(nr.result.status === 'done' && nr.result.errors === 0 &&
                nr.result.diagnostics.some(d => d.severity === 'information' && /Nonsense|Typo/.test(d.message)),
                `R30 D: a machine with no namespace list (no XAE) reports the nonsense head as Information, nothing red (${nr.result.errors} error(s))`);
            assert(nr.result.diagnostics.some(d => d.severity === 'information' && /'Nonsense'/.test(d.message)),
                'R30 D: a qualified expression head with no evidence is Information too');
            fs.rmSync(noXaeRoot, { recursive: true, force: true });
        }
        // R31: the expression-head set is per file. A `FooHead.bar` in one object must not soften
        // another object's bare `Undeclared variable 'FooHead'`; with a complete dump both are errors.
        {
            const headsRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tc_r31_heads_'));
            const headsDir = path.join(headsRoot, 'Heads_PLC');
            fs.mkdirSync(headsDir, { recursive: true });
            const headAFile = path.join(headsDir, 'P_HeadA.TcPOU');
            const headBFile = path.join(headsDir, 'P_HeadB.TcPOU');
            fs.writeFileSync(headAFile, pouXml('P_HeadA',
                'PROGRAM P_HeadA\r\nVAR\r\n\tnX : DINT;\r\nEND_VAR', 'nX := FooHead.bar;'));
            fs.writeFileSync(headBFile, pouXml('P_HeadB',
                'PROGRAM P_HeadB\r\nVAR\r\n\tnY : DINT;\r\nEND_VAR', 'nY := FooHead;'));
            const both = await checkFiles([headAFile, headBFile], null, { projectDir: headsDir, roots: [headsRoot] });
            for (const d of [...both.result.diagnostics, ...both.result.general]) console.log(`    ${show(d)}`);
            const headA = both.result.diagnostics.find(d => path.basename(d.filePath) === 'P_HeadA.TcPOU' && /FooHead/i.test(d.message));
            const headB = both.result.diagnostics.find(d => path.basename(d.filePath) === 'P_HeadB.TcPOU' && /FooHead/i.test(d.message));
            assert(both.result.status === 'done' && !!headA && headA.severity === 'information' && !!headB && headB.severity === 'error',
                `R31: without evidence, FooHead.bar is Information in its own file while the bare FooHead in another file stays an error ` +
                `(A ${headA ? headA.severity : 'none'}, B ${headB ? headB.severity : 'none'})`);
            fs.writeFileSync(path.join(headsRoot, 'library-signatures.xml'),
                '<?xml version="1.0"?><LibrarySignatures></LibrarySignatures>');
            const proved = await checkFiles([headAFile, headBFile], null, { projectDir: headsDir, roots: [headsRoot] });
            for (const d of [...proved.result.diagnostics, ...proved.result.general]) console.log(`    ${show(d)}`);
            const provedA = proved.result.diagnostics.find(d => path.basename(d.filePath) === 'P_HeadA.TcPOU' && /FooHead/i.test(d.message));
            const provedB = proved.result.diagnostics.find(d => path.basename(d.filePath) === 'P_HeadB.TcPOU' && /FooHead/i.test(d.message));
            assert(proved.result.status === 'done' && !!provedA && provedA.severity === 'error' && !!provedB && provedB.severity === 'error',
                `R31: with a complete dump both the qualified and the bare head stay errors ` +
                `(A ${provedA ? provedA.severity : 'none'}, B ${provedB ? provedB.severity : 'none'})`);
            fs.rmSync(headsRoot, { recursive: true, force: true });
        }
        // A `.tmc` alone is not complete evidence (amended 2026-12-15).
        let tmcOnly = await runSynth({ withDump: false, edit: (name, o) => (name === 'MAIN' ? {
            decl: o.decl.replace('\r\nEND_VAR', '\r\n\tstTmcOnly : Nonsense.Typo;\r\nEND_VAR'), impl: o.impl
        } : o) });
        for (const d of [...tmcOnly.result.diagnostics, ...tmcOnly.result.general]) console.log(`    ${show(d)}`);
        assert(tmcOnly.result.status === 'done' && !tmcOnly.lib.hasSignatures && tmcOnly.result.errors === 0 &&
            tmcOnly.result.diagnostics.some(d => d.severity === 'information' && /Nonsense|Typo/.test(d.message)),
            `R30 C: a .tmc alone does not prove an unknown head wrong (${tmcOnly.result.errors} error(s))`);
        // With the dump, the same expression head is proved wrong and stays an error.
        const expr = await runSynth(plantMain('nSum := Nonsense.F_Syn(1);'));
        for (const d of [...expr.result.diagnostics, ...expr.result.general]) console.log(`    ${show(d)}`);
        le = libErrs(expr);
        assert(expr.result.errors === 1 && le.length === 1 && /Nonsense/i.test(le[0].message),
            'R30 C: a qualified expression head proved wrong by the dump stays an error');
        const noDump = await runSynth({ withDump: false });
        for (const d of [...noDump.result.diagnostics, ...noDump.result.general]) console.log(`    ${show(d)}`);
        assert(noDump.result.status === 'done' && noDump.result.errors === 0 && !noDump.lib.hasSignatures,
            `LIB: without the dump the correct project stays at 0 errors (${noDump.result.errors}; ${noDump.result.filteredLibraryDiagnostics} filtered)`);
    }

    reportCoverage(GATE, 'ran');
    if (errors > 0) {
        console.error(`\n${errors} real-compiler assertion(s) failed.`);
        process.exit(1);
    }
    console.log('\nAll real-compiler assertions passed.');
})().catch((err) => { console.error(err); process.exit(1); });
