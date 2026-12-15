/**
 * @file test_lsp_features.js
 * @description Automated test script for testing LSP feature provider implementations: completions, definitions, references, diagnostics.
 */

const fs = require('fs');
const path = require('path');
const { parseAndIndexDocument, clearWorkspaceIndex, getWorkspaceSymbolIndex } = require('../src/lsp/parser');
const { provideCompletions, provideDefinition, provideReferences, provideDiagnostics, setDiagnosticsConfig } = require('../src/lsp/features');
const { indexLibrarySignatures, indexTypeSystem, clearLibrarySymbols } = require('../src/lsp/libsymbols');
const { clearLibraryNamespaces } = require('../src/lsp/libraries');

const TEST_DIR = path.join(__dirname, 'test_project');
if (!fs.existsSync(TEST_DIR)) {
    fs.mkdirSync(TEST_DIR, { recursive: true });
}

// 1. Define files and contents
const files = {
    'GVL_Global.st': `GVL GVL_Global
VAR_GLOBAL
    g_bRunning : BOOL;
    g_nCounter : INT;
END_VAR
`,
    'FB_Power.st': `FUNCTION_BLOCK FB_Power
VAR_INPUT
    bEnable : BOOL;
END_VAR
VAR_OUTPUT
    bActive : BOOL;
END_VAR
`,
    'FB_Automatic.st': `FUNCTION_BLOCK FB_Automatic
VAR
    bStart : BOOL;
    nState : INT := 0;
    fbMyPower : FB_Power;
END_VAR

IF bStart THEN
    nState := 10;
    g_bRunning := TRUE;
    fbMyPower.bEnable := TRUE;
    fbMyPower(bEnable := TRUE, bActive => bStart);
END_IF

METHOD M_Reset : BOOL
VAR_INPUT
    bForce : BOOL;
END_VAR
VAR
    eQRScanState : (NONE, RESET_ERROR_0, INIT, READY) := INIT;
END_VAR
nState := 0;
eQRScanState := READY;
END_METHOD
`
};

// Write files to disk and index them
clearWorkspaceIndex();
console.log("Writing temporary test files to disk:");
for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(TEST_DIR, name);
    fs.writeFileSync(filePath, content, 'utf8');
    const fileUri = 'file:///' + filePath.replace(/\\/g, '/').replace(/^\//, '');
    console.log(`  Writing & Indexing: ${name} -> ${fileUri}`);
    parseAndIndexDocument(content, fileUri);
}

const index = getWorkspaceSymbolIndex();
console.log("Workspace symbols indexed:", Object.keys(index));

let errors = 0;
function assert(condition, message) {
    if (condition) {
        console.log(`[PASS] ${message}`);
    } else {
        console.error(`[FAIL] ${message}`);
        errors++;
    }
}

// ----------------------------------------------------
// TEST 1: diagnostics
// ----------------------------------------------------
console.log("\n--- TEST 1: Diagnostics ---");
const automaticPath = path.join(TEST_DIR, 'FB_Automatic.st');
const automaticUri = 'file:///' + automaticPath.replace(/\\/g, '/').replace(/^\//, '');
const automaticContent = files['FB_Automatic.st'];

// Test diagnostics on valid content
const diagsValid = provideDiagnostics(automaticContent, index, automaticUri);
assert(diagsValid.length === 0, `Valid file should have 0 diagnostics errors. Found: ${JSON.stringify(diagsValid)}`);

// Test diagnostics on unmatched block (IF without END_IF)
const invalidIfContent = `FUNCTION_BLOCK FB_Automatic
VAR
    bStart : BOOL;
END_VAR
IF bStart THEN
    bStart := FALSE;
`;
const diagsInvalidIf = provideDiagnostics(invalidIfContent, index, automaticUri);
assert(diagsInvalidIf.length > 0, "Should detect unmatched IF block");
assert(diagsInvalidIf.some(d => d.message.includes('Unterminated block')), "Diagnostic should report 'Unterminated block'");

// Test diagnostics on undeclared variable
const undeclaredContent = `FUNCTION_BLOCK FB_Automatic
VAR
    bStart : BOOL;
END_VAR
bStart := bStartVarX;
`;
const diagsUndeclared = provideDiagnostics(undeclaredContent, index, automaticUri);
assert(diagsUndeclared.length > 0, "Should detect undeclared variable 'bStartVarX'");
assert(diagsUndeclared.some(d => d.message.includes('bStartVarX') && d.message.includes('not declared')), "Diagnostic should report 'bStartVarX' not declared");

// TwinCAT's virtual global-types namespace (automatic since build 4026): a GLOBAL-qualified type
// is correct code and the namespace head is never "undeclared". The snippet is indexed under its
// own uri so the result is the unit's own, not another file's names.
const globalContent = `PROGRAM P_G
VAR
\ts : GLOBAL.SOME_LIB_TYPE;
END_VAR
`;
const globalTypeUri = 'file:///' + path.join(TEST_DIR, 'P_G.st').replace(/\\/g, '/').replace(/^\//, '');
parseAndIndexDocument(globalContent, globalTypeUri);
const diagsGlobal = provideDiagnostics(globalContent, index, globalTypeUri);
// R30 D: the GLOBAL head is known, but nothing on this machine verifies SOME_LIB_TYPE, so it is an
// Information note with the remedy — never an error (the old R29 expectation of 0 diagnostics is
// deliberately superseded).
assert(diagsGlobal.length === 1 && diagsGlobal[0].severity === 3 && /SOME_LIB_TYPE/.test(diagsGlobal[0].message) &&
    /could not be verified here/.test(diagsGlobal[0].message),
    `A GLOBAL-qualified unverified type is Information, not an error. Found: ${diagsGlobal.map(d => `${d.severity}:${d.message}`).join('; ')}`);
// Negative control — an unknown namespace head in the same position is still reported, so the
// assertion above is not vacuous. With no evidence on this harness (no .tmc, no dump), C's
// absence-of-evidence rule makes it Information too, never the old undeclared error.
const otherContent = `PROGRAM P_Other
VAR
\ts : OTHER_NS.SOME_LIB_TYPE;
END_VAR
`;
const otherUri = 'file:///' + path.join(TEST_DIR, 'P_Other.st').replace(/\\/g, '/').replace(/^\//, '');
parseAndIndexDocument(otherContent, otherUri);
const diagsOther = provideDiagnostics(otherContent, index, otherUri);
assert(diagsOther.some(d => /OTHER_NS/.test(d.message) && d.severity === 3),
    `An unknown namespace head with no evidence is Information (non-vacuous). Found: ${diagsOther.map(d => `${d.severity}:${d.message}`).join('; ')}`);
// R30 review blocker: an initializer is not part of the type, and the diagnostic lands on the
// namespace head, not on the declaration's first token.
{
    const initContent = `PROGRAM P_Init
VAR
\ts : OTHER_NS.SOME_TYPE := 5;
END_VAR
`;
    const initUri = 'file:///' + path.join(TEST_DIR, 'P_Init.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(initContent, initUri);
    const diagsInit = provideDiagnostics(initContent, index, initUri);
    const found = diagsInit.find(d => /OTHER_NS/.test(d.message));
    const headCol = initContent.split('\n')[2].indexOf('OTHER_NS');
    assert(!!found && found.severity === 3 && found.range.start.line === 2 && found.range.start.character === headCol,
        `An initializer does not hide the type, and the note is on the head (${diagsInit.map(d => `${d.severity}@${d.range.start.line}:${d.range.start.character}`).join('; ')})`);
}
// Combined/repeated modifiers and strict mode: the type is still recognized, and it is an error at
// the head (multi-line ARRAY included).
{
    setDiagnosticsConfig({ strictLibraryTypes: true });
    const arrContent = `PROGRAM P_Arr
VAR
\ta : ARRAY [0..3] OF
\t\tREFERENCE TO GLOBAL.T;
END_VAR
`;
    const arrUri = 'file:///' + path.join(TEST_DIR, 'P_Arr.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(arrContent, arrUri);
    const diagsArr = provideDiagnostics(arrContent, index, arrUri);
    const found = diagsArr.find(d => /SOME|GLOBAL\.T/.test(d.message) || /GLOBAL/.test(d.message));
    const headCol = arrContent.split('\n')[3].indexOf('GLOBAL');
    assert(!!found && found.severity === 1 && found.range.start.line === 3 && found.range.start.character === headCol,
        `A multi-line REFERENCE TO under strict is an error on the head (${diagsArr.map(d => `${d.severity}@${d.range.start.line}:${d.range.start.character}:${d.message}`).join('; ')})`);
    const initStrict = `PROGRAM P_GInit
VAR
\ts : GLOBAL.T := 5;
END_VAR
`;
    const initStrictUri = 'file:///' + path.join(TEST_DIR, 'P_GInit.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(initStrict, initStrictUri);
    const diagsGInit = provideDiagnostics(initStrict, index, initStrictUri);
    const gHeadCol = initStrict.split('\n')[2].indexOf('GLOBAL');
    assert(diagsGInit.some(d => /GLOBAL/.test(d.message) && d.severity === 1 && d.range.start.line === 2 && d.range.start.character === gHeadCol),
        `GLOBAL.T := 5 under strict is an error on the head (${diagsGInit.map(d => `${d.severity}@${d.range.start.line}:${d.range.start.character}:${d.message}`).join('; ')})`);
    setDiagnosticsConfig({ strictLibraryTypes: false });
}
// Evidence present (a signature dump was indexed — a `.tmc` is deliberately NOT complete evidence):
// the same unknown head is now proved wrong and stays an error. Cleaned up afterwards.
{
    const dumpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tc_lsp_dump_'));
    fs.writeFileSync(path.join(dumpDir, 'library-signatures.xml'),
        '<?xml version="1.0"?><LibrarySignatures><Library><LibraryName>Synthetic Evidence Library</LibraryName>'
        + '<Version>1.0.0.0</Version><Distributor>Synthetic Co</Distributor><TypeSignatures>'
        + '<TypeSignature type="Type"><Name>T_SyntheticEvidence</Name></TypeSignature>'
        + '</TypeSignatures></Library></LibrarySignatures>');
    indexLibrarySignatures(dumpDir, index);
    const diagsProved = provideDiagnostics(otherContent, index, otherUri);
    assert(diagsProved.some(d => /OTHER_NS/.test(d.message) && d.severity === 1),
        `With complete evidence a nonsense head stays an error. Found: ${diagsProved.map(d => `${d.severity}:${d.message}`).join('; ')}`);
    // A `.tmc` alone is not evidence (R30 amended): index one and confirm the head is Information again.
    fs.writeFileSync(path.join(dumpDir, 'Evidence.tmc'),
        '<TcModuleClass><DataTypes><DataType><Name>E_SynEvidence</Name><EnumInfo><Text>eSynEvidence</Text><Enum>0</Enum></EnumInfo></DataType></DataTypes></TcModuleClass>');
    clearLibrarySymbols(index);
    clearLibraryNamespaces(index);
    indexTypeSystem(dumpDir, index);
    const diagsTmcOnly = provideDiagnostics(otherContent, index, otherUri);
    assert(diagsTmcOnly.some(d => /OTHER_NS/.test(d.message) && d.severity === 3),
        `A .tmc alone does not prove a head wrong. Found: ${diagsTmcOnly.map(d => `${d.severity}:${d.message}`).join('; ')}`);
    clearLibrarySymbols(index);
    clearLibraryNamespaces(index);
    fs.rmSync(dumpDir, { recursive: true, force: true });
}
// strictLibraryTypes makes a known head's unverified type an error again (R30 D).
{
    setDiagnosticsConfig({ strictLibraryTypes: true });
    const strictContent = `PROGRAM P_GStrict
VAR
\ts : GLOBAL.SOME_LIB_TYPE;
END_VAR
`;
    const strictUri = 'file:///' + path.join(TEST_DIR, 'P_GStrict.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(strictContent, strictUri);
    const diagsStrict = provideDiagnostics(strictContent, index, strictUri);
    setDiagnosticsConfig({ strictLibraryTypes: false });
    assert(diagsStrict.some(d => /SOME_LIB_TYPE/.test(d.message) && d.severity === 1),
        `strictLibraryTypes turns the known-head unverified type back into an error. Found: ${diagsStrict.map(d => `${d.severity}:${d.message}`).join('; ')}`);
}
// D applies to declaration type positions only: an expression chain rooted at an unknown identifier
// still reports as before.
{
    const chainContent = `FUNCTION_BLOCK FB_Chain
VAR
\tb : BOOL;
END_VAR
unknownVar.b := TRUE;
`;
    const chainUri = 'file:///' + path.join(TEST_DIR, 'FB_Chain.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(chainContent, chainUri);
    const diagsChain = provideDiagnostics(chainContent, index, chainUri);
    assert(diagsChain.some(d => /unknownVar/.test(d.message) && d.severity === 1),
        `An expression chain rooted at an unknown identifier still reports an error. Found: ${diagsChain.map(d => `${d.severity}:${d.message}`).join('; ')}`);
}
// R31: a pragma between `:` and the type is metadata, not the type. The parser's type range starts at
// the first non-pragma token, so the note lands on the namespace head, never on the `{`.
{
    const pragmaContent = `PROGRAM P_PragmaType
VAR
\ts : {attribute 'pack_mode'} GLOBAL.SOME_LIB_TYPE;
END_VAR
`;
    const pragmaUri = 'file:///' + path.join(TEST_DIR, 'P_PragmaType.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(pragmaContent, pragmaUri);
    const diagsPragma = provideDiagnostics(pragmaContent, index, pragmaUri);
    const pragmaHeadCol = pragmaContent.split('\n')[2].indexOf('GLOBAL');
    assert(diagsPragma.some(d => d.severity === 3 && /SOME_LIB_TYPE/.test(d.message) &&
        d.range.start.line === 2 && d.range.start.character === pragmaHeadCol),
        `A pragma before a single-line type leaves the note on GLOBAL. Found: ${diagsPragma.map(d => `${d.severity}@${d.range.start.line}:${d.range.start.character}`).join('; ')}`);
    // A pragma before a multi-line ARRAY/POINTER chain — on its own line, where a pre-R31 type range
    // anchored on the pragma would put the note on the pragma's line instead of the head's. The range
    // starts at ARRAY, and the offset of GLOBAL is mapped through the newlines.
    const chainContent = `PROGRAM P_PragmaChain
VAR
\tc :
\t\t{attribute 'pack_mode'}
\t\tARRAY [0..3] OF
\t\t\tGLOBAL.SOME_LIB_TYPE;
END_VAR
`;
    const chainUri = 'file:///' + path.join(TEST_DIR, 'P_PragmaChain.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(chainContent, chainUri);
    const diagsChainPragma = provideDiagnostics(chainContent, index, chainUri);
    const chainLines = chainContent.split('\n');
    const chainHeadLine = chainLines.findIndex(l => l.includes('GLOBAL'));
    const chainHeadCol = chainLines[chainHeadLine].indexOf('GLOBAL');
    assert(diagsChainPragma.some(d => d.severity === 3 && /SOME_LIB_TYPE/.test(d.message) &&
        d.range.start.line === chainHeadLine && d.range.start.character === chainHeadCol),
        `A pragma on its own line before a multi-line ARRAY type leaves the note on GLOBAL. Found: ${diagsChainPragma.map(d => `${d.severity}@${d.range.start.line}:${d.range.start.character}`).join('; ')}`);
    // A pragma INSIDE the type (between `OF` and the head) is skipped but keeps its width as spaces,
    // so every offset after it — and the head's column — stays exact.
    const midContent = `PROGRAM P_PragmaMid
VAR
\ta : ARRAY [0..3] OF {attribute 'pack_mode'} GLOBAL.SOME_LIB_TYPE;
END_VAR
`;
    const midUri = 'file:///' + path.join(TEST_DIR, 'P_PragmaMid.st').replace(/\\/g, '/').replace(/^\//, '');
    parseAndIndexDocument(midContent, midUri);
    const diagsMid = provideDiagnostics(midContent, index, midUri);
    const midHeadCol = midContent.split('\n')[2].indexOf('GLOBAL');
    assert(diagsMid.some(d => d.severity === 3 && /SOME_LIB_TYPE/.test(d.message) &&
        d.range.start.line === 2 && d.range.start.character === midHeadCol),
        `A mid-type pragma keeps the note's column exact (expected GLOBAL at 2:${midHeadCol}). Found: ${diagsMid.map(d => `${d.severity}@${d.range.start.line}:${d.range.start.character}`).join('; ')}`);
    // The same position under strictLibraryTypes, where the known-head note becomes an error.
    setDiagnosticsConfig({ strictLibraryTypes: true });
    const diagsChainStrict = provideDiagnostics(chainContent, index, chainUri);
    setDiagnosticsConfig({ strictLibraryTypes: false });
    assert(diagsChainStrict.some(d => d.severity === 1 && /SOME_LIB_TYPE/.test(d.message) &&
        d.range.start.line === chainHeadLine && d.range.start.character === chainHeadCol),
        `Under strictLibraryTypes the pragma case is an error on GLOBAL. Found: ${diagsChainStrict.map(d => `${d.severity}@${d.range.start.line}:${d.range.start.character}`).join('; ')}`);
}


// ----------------------------------------------------
// TEST 2: Completions
// ----------------------------------------------------
console.log("\n--- TEST 2: Auto-Completions ---");

// Test dot completions: typing "fbMyPower." in the IF block inside FB_Automatic
// Line 10 index is: "    fbMyPower.bEnable := TRUE;"
// Position of dot is line: 10, char: 14 ("    fbMyPower.")
const completionsDot = provideCompletions(automaticContent, { line: 10, character: 14 }, index, automaticUri);
const labelsDot = completionsDot.map(c => c.label);
console.log("Completions for 'fbMyPower.':", labelsDot);
assert(labelsDot.includes('bEnable') && labelsDot.includes('bActive'), "Dot completions on fbMyPower should return bEnable and bActive");

// Test standard completions
const completionsStd = provideCompletions(automaticContent, { line: 12, character: 0 }, index, automaticUri);
const labelsStd = completionsStd.map(c => c.label);
assert(labelsStd.includes('bStart') && labelsStd.includes('nState'), "Standard completions should suggest local variables");
assert(labelsStd.includes('g_bRunning'), "Standard completions should suggest global variables");
assert(labelsStd.includes('FB_Power'), "Standard completions should suggest types like FB_Power");
assert(labelsStd.includes('IF') && labelsStd.includes('VAR_INPUT'), "Standard completions should suggest keywords");


// ----------------------------------------------------
// TEST 3: Definition
// ----------------------------------------------------
console.log("\n--- TEST 3: Go to Definition ---");

// Definition of 'fbMyPower' on line 10 (char 5)
const defMyPower = provideDefinition(automaticContent, { line: 10, character: 5 }, index, automaticUri);
console.log("Definition result for 'fbMyPower':", defMyPower);
assert(defMyPower !== null, "Should find definition for 'fbMyPower'");
assert(defMyPower && defMyPower.uri === automaticUri, "Definition should point to active file URI");

// Definition of 'bEnable' in 'fbMyPower.bEnable' on line 10 (char 15)
const defEnable = provideDefinition(automaticContent, { line: 10, character: 15 }, index, automaticUri);
console.log("Definition result for 'bEnable':", defEnable);
const powerUri = 'file:///' + path.join(TEST_DIR, 'FB_Power.st').replace(/\\/g, '/').replace(/^\//, '');
assert(defEnable !== null, "Should find definition for member 'bEnable'");
assert(defEnable && defEnable.uri === powerUri, "Definition should point to FB_Power.st");

// Definition of 'g_bRunning' on line 9 (char 5)
const defGlobal = provideDefinition(automaticContent, { line: 9, character: 5 }, index, automaticUri);
console.log("Definition result for 'g_bRunning':", defGlobal);
const globalUri = 'file:///' + path.join(TEST_DIR, 'GVL_Global.st').replace(/\\/g, '/').replace(/^\//, '');
assert(defGlobal !== null, "Should find definition for global 'g_bRunning'");
assert(defGlobal && defGlobal.uri === globalUri, "Definition should point to GVL_Global.st");
assert(defGlobal && defGlobal.componentId === 'root', "Definition of GVL variable should have componentId 'root'");
assert(defGlobal && defGlobal.targetWord === 'g_bRunning', "Definition of GVL variable should match targetWord");

// Definition of 'bEnable' in 'fbMyPower(bEnable := TRUE, ...)' on line 11 (char 14)
const defCallEnable = provideDefinition(automaticContent, { line: 11, character: 14 }, index, automaticUri);
console.log("Definition result for 'fbMyPower(bEnable...':", defCallEnable);
assert(defCallEnable !== null, "Should find definition for call parameter 'bEnable'");
assert(defCallEnable && defCallEnable.uri === powerUri, "Call parameter definition should point to FB_Power.st");
assert(defCallEnable && defCallEnable.componentId === 'root', "Call parameter definition should have componentId 'root'");
assert(defCallEnable && defCallEnable.targetWord === 'bEnable', "Call parameter definition targetWord should be 'bEnable'");

// Definition of 'bActive' in 'fbMyPower(..., bActive => ...)' on line 11 (char 31)
const defCallActive = provideDefinition(automaticContent, { line: 11, character: 31 }, index, automaticUri);
console.log("Definition result for 'fbMyPower(...bActive...':", defCallActive);
assert(defCallActive !== null, "Should find definition for call parameter 'bActive'");
assert(defCallActive && defCallActive.uri === powerUri, "Call parameter definition should point to FB_Power.st");
assert(defCallActive && defCallActive.componentId === 'root', "Call parameter definition should have componentId 'root'");
assert(defCallActive && defCallActive.targetWord === 'bActive', "Call parameter definition targetWord should be 'bActive'");


// ----------------------------------------------------
// TEST 4: Find References
// ----------------------------------------------------
console.log("\n--- TEST 4: Find References ---");

// Find references of 'bEnable' inside FB_Automatic
const refs = provideReferences(automaticContent, { line: 10, character: 15 }, index, automaticUri);
console.log("References found for 'bEnable':", refs.length);
assert(refs.length >= 2, "Should find at least 2 references of bEnable (declaration and assignment)");
assert(refs.some(r => r.uri.endsWith('FB_Power.st')), "Should find reference in FB_Power.st");
assert(refs.some(r => r.uri.endsWith('FB_Automatic.st')), "Should find reference in FB_Automatic.st");


// Clean up files
console.log("\nCleaning up temporary files...");
for (const name of Object.keys(files)) {
    try {
        fs.unlinkSync(path.join(TEST_DIR, name));
    } catch { /* best-effort cleanup: a file the run never created is fine to miss */ }
}
try {
    fs.rmdirSync(TEST_DIR);
} catch { /* best-effort cleanup: leaving a temp dir behind must not fail the suite */ }

console.log(`\n--- LSP FEATURES TESTS COMPLETE with ${errors} errors ---`);
process.exit(errors > 0 ? 1 : 0);
