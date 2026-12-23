/**
 * @file test_pragma_defines.js
 * @description src/pragmaDefines.js + the missing-define hint in src/compileCheck.js:
 * `{IF hasvalue(X, …)}` tests of an undefined define are reported once (at the pragma's pane line),
 * the undeclared-variable cascade of that conditional group is replaced by the hint (unrelated
 * errors and errors outside the group stay), a harmless missing test is a warning, and project /
 * per-object / local defines satisfy the test.
 */

'use strict';

const path = require('path');
const { parseTwinCatXml } = require('../src/xmlParser');
const cc = require('../src/compileCheck');
const { scanPragmas, analyzeUnit, defineArgsByUnit, effectiveDefineValues, effectiveDefineNames } = require('../src/pragmaDefines');
const { checkNotes } = require('../src/core/compile');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

const cr = (s) => s.replace(/\r?\n/g, '\r\n');
function inputsOf(impl, decl = 'PROGRAM P\nVAR\n\tn : INT;\nEND_VAR', fileName = 'P.TcPOU') {
    const xml = `<?xml version="1.0" encoding="utf-8"?>\r\n<TcPlcObject Version="1.1.0.1">\r\n` +
        `  <POU Name="P" Id="{00000000-0000-0000-0000-000000000001}" SpecialFunc="None">\r\n` +
        `    <Declaration><![CDATA[${cr(decl)}]]></Declaration>\r\n` +
        `    <Implementation><ST><![CDATA[${cr(impl)}]]></ST></Implementation>\r\n` +
        `  </POU>\r\n</TcPlcObject>`;
    return cc.buildCheckInputs([{ filePath: path.join('C:', 'p', fileName), text: xml }], parseTwinCatXml).inputs;
}
const lineOf = (input, part) => input.unit.lines.findIndex(l => l.includes(part)) + 1;
const raw = (input, part, message, severity = 'error') => ({ file: input.name, line: lineOf(input, part), column: 1, severity, message });

// ── Scanner and arguments ──────────────────────────────────────────────────────────────────────
{
    const text = "// {IF hasvalue(LineComment, '1')}\n(* {IF hasvalue(Block, '1')} (* nested *) *)\n" +
        "s := '{IF hasvalue(Quote, ''1'')}';\n{IF hasvalue(Real, '1')}\nx := 1;\n{END_IF}\n";
    const spans = scanPragmas(text);
    const tested = spans.filter(s => /hasvalue/i.test(s.body));
    assert(tested.length === 1 && tested[0].body.trim() === "IF hasvalue(Real, '1')" && tested[0].line === 4 && tested[0].column === 1 &&
        spans.some(s => s.body.trim() === 'END_IF' && s.line === 6),
        `SCAN: comments and strings are skipped; the real pragma reports line 4, column 1 (${JSON.stringify(spans)})`);
    const multi = analyzeUnit(inputsOf("{IF hasvalue(\nMultiLine,\n'1')}\nnMissing := 1;\n{END_IF}")[0].unit, new Set());
    assert(multi.missing.length === 1 && multi.missing[0].name === 'MultiLine' && multi.spans.length === 1,
        'SCAN: a multi-line conditional pragma is scanned to its closing brace');
    const args = defineArgsByUnit(['--pragma-define', 'A=1', '--pragma-define', 'B',
        '--file-define', '2.st=C=x=y', '--file-define', '1.st=D']);
    assert(args.project.has('A') && args.project.has('B') && !args.project.has('C') &&
        args.project.get('A') === '1' && args.project.get('B') === '' &&
        effectiveDefineValues(args, '2.st').get('C') === 'x=y' && effectiveDefineValues(args, '2.st').get('A') === '1' &&
        !effectiveDefineNames(args, '1.st').has('C') && effectiveDefineNames(args, '1.st').has('D'),
        'ARGS: project and per-unit define names and values are split; values with = stay values; a bare define is ""');
}

// ── Missing hasvalue: one hint replaces the branch's undeclared cascade ───────────────────────
{
    const inputs = inputsOf("VAR_TEMP\n\tt : INT;\nEND_VAR\n{IF hasvalue(MissingMode, '1')}\nn := 1;\n{ELSE}\nnMissingA := 1;\nnMissingB := 2;\n{END_IF}\nnOutside := 3;");
    const input = inputs[0];
    const rawDiags = [
        raw(input, 'nMissingA := 1;', "Undeclared variable 'nMissingA'"),
        raw(input, 'nMissingB := 2;', "Undeclared variable 'nMissingB'"),
        raw(input, 'nOutside := 3;', "Undeclared variable 'nOutside'"),
        raw(input, 'n := 1;', "Cannot assign BOOL to INT")
    ];
    const mapped = cc.mapCheckDiagnostics(rawDiags, inputs);
    assert(mapped.missingDefines.length === 1 && mapped.missingDefines[0].name === 'MissingMode' &&
        mapped.missingDefines[0].severity === 'error' && mapped.missingDefines[0].replaced === 2 && mapped.suppressedUndeclared === 2,
        `HINT: one error hint for MissingMode replaces the two undeclared errors inside its group (${JSON.stringify(mapped.missingDefines)}; suppressed ${mapped.suppressedUndeclared})`);
    const hint = mapped.diagnostics.find(diag => /Compiler define 'MissingMode'/.test(diag.message));
    assert(!!hint && hint.componentId === 'root' && hint.pane === 'impl' && hint.line === 4 &&
        hint.severity === 'error' && hint.exact && /2 undeclared-variable error\(s\) were replaced/.test(hint.message),
        `HINT: placed on the {IF hasvalue} line in the implementation pane (${hint ? `${hint.pane}:${hint.line} ${hint.message}` : 'none'})`);
    assert(mapped.diagnostics.some(diag => /'nOutside'/.test(diag.message)) && mapped.diagnostics.some(diag => /Cannot assign/.test(diag.message)) &&
        !mapped.diagnostics.some(diag => /'nMissing[AB]'/.test(diag.message)),
        `HINT: undeclared errors outside the group and other errors stay (${mapped.diagnostics.map(diag => diag.message).join(' | ')})`);
    const harmless = cc.mapCheckDiagnostics([], inputsOf("{IF hasvalue(Optional, '1')}\nn := 1;\n{END_IF}"));
    assert(harmless.missingDefines.length === 1 && harmless.missingDefines[0].severity === 'warning' && harmless.suppressedUndeclared === 0 &&
        harmless.diagnostics.length === 1 && harmless.diagnostics[0].severity === 'warning',
        `HINT: a missing define with no cascade is a warning, not an error (${JSON.stringify(harmless.missingDefines)})`);
    const bothInputs = inputsOf("{IF hasvalue(Harmless, '1')}\nn := 1;\n{END_IF}\n{IF hasvalue(Cascade, '1')}\nnMissing := 1;\n{END_IF}");
    const both = cc.mapCheckDiagnostics([raw(bothInputs[0], 'nMissing := 1;', "Undeclared variable 'nMissing'")], bothInputs);
    const hHarmless = both.missingDefines.find(m => m.name === 'Harmless');
    const hCascade = both.missingDefines.find(m => m.name === 'Cascade');
    assert(!!hHarmless && hHarmless.severity === 'warning' && hHarmless.replaced === 0 &&
        !!hCascade && hCascade.severity === 'error' && hCascade.replaced === 1 && both.suppressedUndeclared === 1 &&
        both.diagnostics.some(diag => /Compiler define 'Harmless'/.test(diag.message) && !/were replaced/.test(diag.message)) &&
        both.diagnostics.some(diag => /Compiler define 'Cascade'/.test(diag.message) && /1 undeclared-variable error\(s\) were replaced/.test(diag.message)),
        `SEVERITY: a harmless missing name in the same unit stays a warning with 0 replaced; only the cascading name is an error with its own count (${JSON.stringify(both.missingDefines)})`);
}

// ── A missing hasvalue in a declaration pane: the body's undeclared cascade is replaced too ────
{
    const decl = "PROGRAM P\nVAR\n{IF hasvalue(DeclMode, '1')}\n\tnDecl : INT;\n\t(* nCommented : INT; *)\n{END_IF}\n\tn : INT;\nEND_VAR";
    const inputs = inputsOf("nDecl := 1;\nnCommented := 2;\nnOther := 3;\nn := 'bad';", decl);
    const input = inputs[0];
    const rawDiags = [
        raw(input, 'nDecl := 1;', "Undeclared variable 'nDecl'"),
        raw(input, 'nCommented := 2;', "Undeclared variable 'nCommented'"),
        raw(input, 'nOther := 3;', "Undeclared variable 'nOther'"),
        raw(input, "n := 'bad';", "Cannot assign STRING to INT", 'error')
    ];
    const mapped = cc.mapCheckDiagnostics(rawDiags, inputs);
    assert(mapped.missingDefines.length === 1 && mapped.missingDefines[0].name === 'DeclMode' &&
        mapped.missingDefines[0].pane === 'decl' && mapped.missingDefines[0].severity === 'error' && mapped.missingDefines[0].replaced === 1 &&
        mapped.suppressedUndeclared === 1 && mapped.diagnostics.some(diag => /Compiler define 'DeclMode'/.test(diag.message)) &&
        mapped.diagnostics.some(diag => /Cannot assign STRING/.test(diag.message)) &&
        mapped.diagnostics.some(diag => /'nCommented'/.test(diag.message)) && mapped.diagnostics.some(diag => /'nOther'/.test(diag.message)) &&
        !mapped.diagnostics.some(diag => /'nDecl'/.test(diag.message)),
        `DECL: a missing hasvalue define in the declaration pane replaces the name its branch declared (not a commented-out one); unrelated errors stay (${mapped.diagnostics.map(diag => diag.message).join(' | ')})`);
    // An implementation assignment `x := 1;` inside a span is not a declaration and must not
    // suppress a later `Undeclared variable 'x'` outside the span, even with a decl-pane hint too.
    const decl2 = "PROGRAM P\nVAR\n{IF hasvalue(DeclMissing, '1')}\n\tnDecl : INT;\n{END_IF}\n\tn : INT;\nEND_VAR";
    const impl2 = "{IF hasvalue(ImplMissing, '1')}\nx := 1;\n{END_IF}\nx := 2;\nnDecl := 1;";
    const in2 = inputsOf(impl2, decl2);
    const input2 = in2[0];
    const m2 = cc.mapCheckDiagnostics([
        raw(input2, 'x := 1;', "Undeclared variable 'x'"),
        raw(input2, 'x := 2;', "Undeclared variable 'x'"),
        raw(input2, 'nDecl := 1;', "Undeclared variable 'nDecl'")
    ], in2);
    const dMissing = m2.missingDefines.find(m => m.name === 'DeclMissing');
    const iMissing = m2.missingDefines.find(m => m.name === 'ImplMissing');
    assert(!!dMissing && dMissing.severity === 'error' && dMissing.replaced === 1 &&
        !!iMissing && iMissing.severity === 'error' && iMissing.replaced === 1 && m2.suppressedUndeclared === 2 &&
        m2.diagnostics.filter(diag => /'x'/.test(diag.message)).length === 1 && !m2.diagnostics.some(diag => /'nDecl'/.test(diag.message)),
        `DECL/IMPL: an assignment inside a group is not a declaration; only x inside the group and the declared name are replaced, x outside stays (${m2.diagnostics.map(diag => diag.message).join(' | ')})`);
}

// ── Defined elsewhere / locally: no hint ──────────────────────────────────────────────────────
{
    const impl = "{IF hasvalue(Mode, '1')}\nn := 1;\n{ELSE}\nnMissing := 1;\n{END_IF}";
    const inputs = inputsOf(impl);
    const input = inputs[0];
    const rawMissing = [raw(input, 'nMissing := 1;', "Undeclared variable 'nMissing'")];
    for (const [label, args, expectedMissing] of [
        ['project define', ['--pragma-define', 'Mode=1'], false],
        ['per-unit define', ['--file-define', '1.st=Mode=1'], false],
        ['per-unit define for another unit', ['--file-define', '2.st=Mode=1'], true],
        ['another define only', ['--pragma-define', 'Other=1'], true]
    ]) {
        const m = cc.mapCheckDiagnostics(rawMissing, inputs, { defineArgs: args });
        assert((m.missingDefines.length === 0) === !expectedMissing && (expectedMissing ? m.suppressedUndeclared === 1 : m.suppressedUndeclared === 0),
            `DEFINED: ${label} → ${expectedMissing ? 'still missing' : `satisfies hasvalue (${args.join(' ')})`} (${m.missingDefines.length} hint(s))`);
    }
    const local = cc.mapCheckDiagnostics([], inputsOf("{define LocalMode}\n{IF hasvalue(LocalMode, '1')}\nn := 1;\n{END_IF}"));
    assert(local.missingDefines.length === 0, 'DEFINED: a local {define} before the test satisfies hasvalue');
    const undefinedAgain = cc.mapCheckDiagnostics([], inputsOf("{define LocalMode}\n{undefine LocalMode}\n{IF hasvalue(LocalMode, '1')}\nn := 1;\n{END_IF}"));
    assert(undefinedAgain.missingDefines.length === 1 && undefinedAgain.missingDefines[0].name === 'LocalMode',
        'DEFINED: {undefine} makes the name missing again');
    const declDefine = inputsOf("{IF hasvalue(DeclOnly, '1')}\nn := 1;\n{END_IF}", "PROGRAM P\nVAR\n{define DeclOnly '1'}\n\tn : INT;\nEND_VAR");
    const mDecl = cc.mapCheckDiagnostics([], declDefine);
    assert(mDecl.missingDefines.length === 0,
        'DEFINED: a local {define} in the declaration stays visible in the implementation later in the unit (the compiler keeps one sourceDefines map per file)');
    // The compiler applies {define}/{undefine} only in active branches, top-down across the unit.
    const undefineInactive = inputsOf("{define LOCAL '1'}\n{IF defined(SIM)}\n{undefine LOCAL}\n{END_IF}\n{IF hasvalue(LOCAL,'1')}\nnBad := 1;\n{END_IF}");
    const inUndef = undefineInactive[0];
    const mUndef = cc.mapCheckDiagnostics([raw(inUndef, 'nBad := 1;', "Undeclared variable 'nBad'")], undefineInactive);
    assert(mUndef.missingDefines.length === 0 && mUndef.suppressedUndeclared === 0 && mUndef.diagnostics.some(d => /'nBad'/.test(d.message)),
        `ACTIVE: an {undefine} in an inactive branch is ignored, so LOCAL stays defined and the real undeclared error is kept (${mUndef.diagnostics.map(d => d.message).join(' | ')})`);
    const defineInactive = inputsOf("{IF defined(SIM)}\n{define LATE '1'}\n{END_IF}\n{IF hasvalue(LATE,'1')}\nn := 1;\n{ELSE}\nnMissing := 1;\n{END_IF}");
    const inDef = defineInactive[0];
    const mDef = cc.mapCheckDiagnostics([raw(inDef, 'nMissing := 1;', "Undeclared variable 'nMissing'")], defineInactive);
    assert(mDef.missingDefines.length === 1 && mDef.missingDefines[0].name === 'LATE' && mDef.suppressedUndeclared === 1 &&
        !mDef.diagnostics.some(d => /'nMissing'/.test(d.message)),
        `ACTIVE: a {define} in an inactive branch is ignored, so LATE is missing and its ELSE cascade is replaced (${mDef.diagnostics.map(d => d.message).join(' | ')})`);
    const inactiveTest = inputsOf("{IF defined(SIM)}\n{IF hasvalue(InsideMissing,'1')}\nn := 1;\n{END_IF}\n{END_IF}");
    assert(cc.mapCheckDiagnostics([], inactiveTest).missingDefines.length === 0,
        'ACTIVE: a hasvalue test inside an inactive branch is not reported');
    // A local {define} overrides the project/per-object value for hasvalue (compiler precedence).
    const localOver = cc.mapCheckDiagnostics([], inputsOf("{define X '2'}\n{IF hasvalue(X,'2')}\n{IF hasvalue(Y,'1')}\nn := 1;\n{END_IF}\n{END_IF}"),
        { defineArgs: ['--pragma-define', 'X=1'] });
    assert(localOver.missingDefines.length === 1 && localOver.missingDefines[0].name === 'Y',
        `VALUE: a local {define X '2'} overrides project X=1, so hasvalue(X,'2') selects the branch that tests Y (${localOver.missingDefines.map(m => m.name).join(', ')})`);
    const localOverFalse = cc.mapCheckDiagnostics([], inputsOf("{define X '2'}\n{IF hasvalue(X,'1')}\n{IF hasvalue(Y,'1')}\nn := 1;\n{END_IF}\n{END_IF}"),
        { defineArgs: ['--pragma-define', 'X=1'] });
    assert(localOverFalse.missingDefines.length === 0,
        'VALUE: the overridden project value hasvalue(X,"1") is false, so the inner test is not evaluated and not reported');
    // A bare define has the value '' in the compiler (both project and local).
    const bareProject = cc.mapCheckDiagnostics([], inputsOf("{IF hasvalue(MODE,'')}\n{IF hasvalue(Y,'1')}\nn := 1;\n{END_IF}\n{END_IF}"),
        { defineArgs: ['--pragma-define', 'MODE'] });
    assert(bareProject.missingDefines.length === 1 && bareProject.missingDefines[0].name === 'Y',
        'VALUE: a bare --pragma-define MODE has value "" and satisfies hasvalue(MODE, "")');
    const bareLocal = cc.mapCheckDiagnostics([], inputsOf("{define MODE}\n{IF hasvalue(MODE,'')}\n{IF hasvalue(Y,'1')}\nn := 1;\n{END_IF}\n{END_IF}"));
    assert(bareLocal.missingDefines.length === 1 && bareLocal.missingDefines[0].name === 'Y',
        'VALUE: a bare local {define MODE} has value "" and satisfies hasvalue(MODE, "")');
    // A maybe-active {define} that would change an existing local value makes later hasvalue uncertain.
    const maybeOverrideInputs = inputsOf("{define X '1'}\n{IF defined(variable: foo) OR defined(SIM)}\n{define X '2'}\n{END_IF}\n" +
        "{IF hasvalue(X,'1')}\n{IF hasvalue(Y,'1')}\nnDecl := 1;\n{END_IF}\n{END_IF}");
    const inMaybeOverride = maybeOverrideInputs[0];
    const mOverrideUncertain = cc.mapCheckDiagnostics([raw(inMaybeOverride, 'nDecl := 1;', "Undeclared variable 'nDecl'")], maybeOverrideInputs);
    assert(mOverrideUncertain.missingDefines.length === 0 && mOverrideUncertain.suppressedUndeclared === 0 &&
        mOverrideUncertain.diagnostics.some(diag => /'nDecl'/.test(diag.message)),
        `UNCERTAIN: a conditional {define} that may change a local value leaves hasvalue uncertain, so no stale-value hint or suppression (${mOverrideUncertain.diagnostics.map(diag => diag.message).join(' | ')})`);
    // An undecidable operator in the condition discards candidate missing names: no hint, no replacement.
    for (const expr of ["defined(variable: x) OR hasvalue(Y,'1')", "defined(variable: x) AND hasvalue(Y,'1')"]) {
        const uncertainInputs = inputsOf(`{IF ${expr}}\nn := 1;\n{ELSE}\nnMissing := 1;\n{END_IF}`);
        const inUncertain = uncertainInputs[0];
        const mappedU = cc.mapCheckDiagnostics([raw(inUncertain, 'nMissing := 1;', "Undeclared variable 'nMissing'")], uncertainInputs);
        assert(mappedU.missingDefines.length === 0 && mappedU.suppressedUndeclared === 0 &&
            mappedU.diagnostics.some(d => /'nMissing'/.test(d.message)),
            `UNCERTAIN: ${expr} has an undecidable operator, so no hint and no suppression (${mappedU.diagnostics.map(d => d.message).join(' | ')})`);
    }
    const definedForm = cc.mapCheckDiagnostics([], inputsOf("{IF defined(SomeSwitch)}\nn := 1;\n{END_IF}"));
    assert(definedForm.missingDefines.length === 0, 'FORM: defined(X) alone is not flagged, only hasvalue(X, …)');
    const commented = cc.mapCheckDiagnostics([], inputsOf(
        "// {IF hasvalue(CommentOnly, '1')}\n(* {IF hasvalue(BlockOnly, '1')} *)\ns := '{IF hasvalue(QuoteOnly, ''1'')}';\nn := 1;"));
    assert(commented.missingDefines.length === 0, 'FORM: pragma-looking text in comments and strings is not a test');
}

// ── Nested groups: only the group with the missing test replaces its cascade ───────────────────
{
    const impl = "{IF NOT defined(Outer)}\n{IF hasvalue(Inner, '1')}\nnInner := 1;\n{ELSE}\nnInnerElse := 2;\n{END_IF}\nnOuter := 3;\n{END_IF}";
    const inputs = inputsOf(impl);
    const input = inputs[0];
    const rawDiags = [
        raw(input, 'nInner := 1;', "Undeclared variable 'nInner'"),
        raw(input, 'nInnerElse := 2;', "Undeclared variable 'nInnerElse'"),
        raw(input, 'nOuter := 3;', "Undeclared variable 'nOuter'")
    ];
    const mapped = cc.mapCheckDiagnostics(rawDiags, inputs);
    assert(mapped.missingDefines.length === 1 && mapped.missingDefines[0].name === 'Inner' && mapped.suppressedUndeclared === 2 &&
        mapped.diagnostics.some(d => /'nOuter'/.test(d.message)) && !mapped.diagnostics.some(d => /'nInner/.test(d.message)),
        `NEST: the inner group's two errors are replaced; the outer group's own error stays (${mapped.diagnostics.map(d => d.message).join(' | ')})`);
}

// ── The same missing name in two groups of one unit: both groups' cascades are replaced ────────
{
    const impl = "{IF hasvalue(Repeated, '1')}\nnOne := 1;\n{END_IF}\n{IF hasvalue(Repeated, '2')}\nnTwo := 2;\n{ELSE}\nnThree := 3;\n{END_IF}";
    const inputs = inputsOf(impl);
    const input = inputs[0];
    const mapped = cc.mapCheckDiagnostics([
        raw(input, 'nOne := 1;', "Undeclared variable 'nOne'"),
        raw(input, 'nTwo := 2;', "Undeclared variable 'nTwo'"),
        raw(input, 'nThree := 3;', "Undeclared variable 'nThree'")
    ], inputs);
    assert(mapped.missingDefines.length === 1 && mapped.missingDefines[0].name === 'Repeated' &&
        mapped.missingDefines[0].replaced === 3 && mapped.suppressedUndeclared === 3 &&
        mapped.diagnostics.some(d => /3 undeclared-variable error\(s\) were replaced/.test(d.message)) &&
        !mapped.diagnostics.some(d => /'n(?:One|Two|Three)'/.test(d.message)),
        `REPEATED: a missing name tested in two groups gives one hint with its total replaced count and replaces both groups' cascades (${mapped.diagnostics.map(d => d.message).join(' | ')})`);
}

// ── One hint per missing name across files; both files' cascades are replaced ──────────────────
{
    const impl = "{IF hasvalue(SharedMissing, '1')}\nnMissing := 1;\n{END_IF}";
    const inputs = [...inputsOf(impl, undefined, 'A.TcPOU'), ...inputsOf(impl, undefined, 'B.TcPOU')];
    // Re-number the second input as 2.st (as buildCheckInputs does in one project).
    inputs[1].name = '2.st';
    const rawDiags = [
        raw(inputs[0], 'nMissing := 1;', "Undeclared variable 'nMissing'"),
        raw(inputs[1], 'nMissing := 1;', "Undeclared variable 'nMissing'")
    ];
    const mapped = cc.mapCheckDiagnostics(rawDiags, inputs);
    assert(mapped.missingDefines.length === 1 && mapped.missingDefines[0].name === 'SharedMissing' && mapped.suppressedUndeclared === 2 &&
        mapped.missingDefines[0].replaced === 2 && mapped.missingDefines[0].filePath === inputs[0].filePath &&
        mapped.missingDefines[0].severity === 'error' && mapped.diagnostics.some(d => /2 undeclared-variable error\(s\) were replaced/.test(d.message)),
        `ACROSS FILES: one hint for the shared name with both files' replaced count, and both files' errors are replaced (${mapped.missingDefines.length} hint(s), ${mapped.suppressedUndeclared} replaced)`);
}

// ── analyzeUnit: spans and positions; unclosed group reports to the end of the unit ────────────
{
    const inputs = inputsOf("{IF hasvalue(Open, '1')}\nn := 1;");
    const a = analyzeUnit(inputs[0].unit, new Set());
    assert(a.missing.length === 1 && a.missing[0].name === 'Open' && a.spans.length === 1 &&
        a.spans[0].startLine === lineOf(inputs[0], "hasvalue(Open") && a.spans[0].endLine === inputs[0].unit.lines.length,
        `SPAN: an unclosed conditional group covers the rest of the unit (${JSON.stringify(a.spans)})`);
}

// ── Summary note ──────────────────────────────────────────────────────────────────────────────
{
    const notes = checkNotes({
        result: {
            general: [], filteredLibraryDiagnostics: 0, libraryMessages: [], information: 0,
            missingDefines: [{ name: 'Mode' }, { name: 'Mode' }], suppressedUndeclared: 12
        },
        built: { unparsed: [], skipped: [] }, unreadable: [], defines: null, library: null
    }, { definesWhere: 'the "TC Toolkit Compile" output' });
    assert(notes.some(n => /^Compiler define not set: Mode \(12 undeclared-variable error\(s\) replaced by the hint\)\.$/.test(n)),
        `SUMMARY: the note names the missing define once and the replaced count (${notes.join(' | ')})`);
}

if (errors > 0) {
    console.error(`\n${errors} pragma-define assertion(s) failed.`);
    process.exit(1);
}
console.log('\nAll pragma-define assertions passed.');
