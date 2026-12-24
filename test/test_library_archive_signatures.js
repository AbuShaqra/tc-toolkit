/**
 * @file test_library_archive_signatures.js
 * @description Signatures for Update Library Definitions from installed `.library` archives
 * (src/core/libraryArchiveSignatures.js): record -> XML mapping, workspace reference resolution,
 * installed-archive matching, merging with an XAE dump, and the installed archive when present.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const lf = require('../src/core/libraryFormat');
const { parseLibrarySignaturesXml, toRegistryTypes } = require('../src/lsp/librarySignatures');
const {
    workspaceLibraryReferences, matchLibraryArchives, signatureXmlForRecords, mergeSignatureXml, librarySignaturesFromArchives
} = require('../src/core/libraryArchiveSignatures');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { errors++; console.error(`[FAIL] ${msg}`); }
}

const resXmlRoot = (xml) => /^<\?xml version="1\.0"\?>\s*<LibrarySignatures>[\s\S]*<\/LibrarySignatures>\s*$/.test(xml);
const ZERO = '00000000-0000-0000-0000-000000000000';
const LIB_POU = '6f9dac99-8de1-4efc-8465-68ac443b7d08';
const LIB_INTERFACE = '6654496c-404d-479a-aad2-8551054e5f1e';
const LIB_DUT = '2db5746d-d284-4425-9f7f-2663a34b0ebc';
const LIB_GVL = 'ffbfa93a-b94d-45fc-a329-229860183b1d';
const node = (guid, typeGuid, name, text) => ({
    guid,
    meta: { Guid: guid, ParentGuid: ZERO, TypeGuid: typeGuid, Name: name },
    object: { fields: { Interface: { fields: { TextDocument: { fields: { TextBlobForSerialisation: text } } } } } }
});
const FLAGS = 'bInitRetains : BOOL; bInCopyCode : BOOL;';
const method = (guid, parent, text) => {
    const n = node(guid, 'f8a58466-d7f6-439f-bbb8-d4600e41d099', guid, text);
    n.meta.ParentGuid = parent;
    return n;
};
const library = {
    nodes: new Map([
        ['n1', node('n1', LIB_POU, 'FB_Text', '(* vendor comment must not be copied *)\nFUNCTION_BLOCK FB_Text\nVAR_INPUT\n bGo : BOOL;\nEND_VAR\nVAR_OUTPUT\n nOut : UINT;\nEND_VAR\nVAR_IN_OUT\n s : STRING;\nEND_VAR\nMETHOD Secret : INT\nEND_METHOD')],
        ['n2', node('n2', LIB_POU, 'F_Add', 'FUNCTION F_Add : DINT\nVAR_INPUT\n a : INT;\n b : INT;\nEND_VAR\nVAR_OUTPUT\n bOk : BOOL;\nEND_VAR')],
        ['n3', node('n3', LIB_DUT, 'E_Mode', 'TYPE E_Mode : ( Idle := 0, Run ) BYTE; END_TYPE')],
        ['n4', node('n4', LIB_DUT, 'ST_Point', 'TYPE ST_Point : STRUCT x : LREAL; END_STRUCT END_TYPE')],
        ['n5', node('n5', LIB_INTERFACE, 'I_Thing', 'INTERFACE I_Thing\nMETHOD Get : BOOL\nEND_METHOD\nEND_INTERFACE')],
        ['n6', node('n6', LIB_GVL, 'GVL_Data', 'VAR_GLOBAL CONSTANT cMax : INT := 5; nPlain : DINT; END_VAR')],
        ['n7', node('n7', LIB_POU, 'FB_Hidden', "{attribute 'hide'}\nFUNCTION_BLOCK FB_Hidden\nEND_FUNCTION_BLOCK")],
        ['n8', node('n8', LIB_POU, 'MAIN', 'PROGRAM MAIN\nEND_PROGRAM')],
        ['n9', node('n9', LIB_POU, 'FB_Internal', 'INTERNAL FUNCTION_BLOCK FB_Internal\nEND_FUNCTION_BLOCK')],
        ['p1', node('p1', LIB_POU, 'FB_Sized', 'FUNCTION_BLOCK FB_Sized')],
        ['p1i', method('p1i', 'p1', `METHOD FB_init : BOOL\nVAR_INPUT\n ${FLAGS}\n nSize : UDINT;\n itfSink : I_Thing;\nEND_VAR`)],
        ['p1m', method('p1m', 'p1', 'METHOD Start : BOOL\nVAR_INPUT\n nSpeed : INT;\nEND_VAR')],
        ['p2', node('p2', LIB_POU, 'FB_InOutInit', 'FUNCTION_BLOCK FB_InOutInit')],
        ['p2i', method('p2i', 'p2', `METHOD FB_init : BOOL\nVAR_INPUT\n ${FLAGS}\n nSize : UDINT;\nEND_VAR\nVAR_IN_OUT\n aData : BYTE;\nEND_VAR`)]
    ])
};
const records = lf.recordsLibrary(library);
const xml = signatureXmlForRecords('LibA', '1.2.3.4', 'Acme', records);
const parsed = parseLibrarySignaturesXml(xml).libraries[0];

assert(parsed.name === 'LibA' && parsed.version === '1.2.3.4' && parsed.distributor === 'Acme', 'carries the library name, version and distributor');
const fb = parsed.functionBlocks.find((x) => x.name === 'FB_Text');
const fn = parsed.functions.find((x) => x.name === 'F_Add');
assert(fb && fb.inputs.map((r) => r.name + ':' + r.type).join() === 'bGo:BOOL'
    && fb.outputs.map((r) => r.name + ':' + r.type).join() === 'nOut:UINT'
    && fb.inouts.map((r) => r.name + ':' + r.type).join() === 's:STRING', 'writes function block inputs, outputs and in-outs');
assert(fn && fn.inputs.map((r) => r.name + ':' + r.type).join() === 'a:INT,b:INT'
    && fn.outputs.map((r) => r.name + ':' + r.type).join() === 'F_Add:DINT,bOk:BOOL' && fn.returnType === 'DINT',
    'writes a function with its return value as the first like-named output and its extra outputs');
assert(parsed.types.includes('ST_Point') && parsed.types.includes('MAIN') && parsed.interfaces.includes('I_Thing'),
    'writes structs, programs (as type names) and interfaces');
assert(!parsed.types.includes('FB_Hidden') && !xml.includes('vendor comment') && !xml.includes('Comment'),
    'leaves out hidden entries and vendor comment text');
assert(parsed.functionBlocks.some((x) => x.name === 'FB_Internal'),
    'keeps internal entries, as the XAE signature export does');
// FB_init: what `fb : FB_Sized(nSize := 8)` is checked against. Only FB_init is written, in an element of our own.
const sized = parsed.functionBlocks.find((x) => x.name === 'FB_Sized');
assert(sized && sized.fbInit && sized.fbInit.map((r) => `${r.name}:${r.type}:${r.scope}`).join()
    === 'bInitRetains:BOOL:VAR_INPUT,bInCopyCode:BOOL:VAR_INPUT,nSize:UDINT:VAR_INPUT,itfSink:I_Thing:VAR_INPUT',
`carries the inputs of an FB_init that takes arguments (${sized && JSON.stringify(sized.fbInit)})`);
assert(!xml.includes('nSpeed') && !xml.includes('Start'), 'writes no other method');
assert(fb.fbInit === undefined && parsed.functionBlocks.find((x) => x.name === 'FB_InOutInit').fbInit === undefined,
    'a block without FB_init, or with one that is not inputs only, says nothing about it');
assert(sized.inputs.length === 0 && sized.outputs.length === 0 && sized.inouts.length === 0,
    'the FB_init inputs are not read as inputs of the block');
assert(!/<(?:Inputs|Input|Methods?)>/.test((/<Name>FB_Sized<\/Name>([\s\S]*?)<\/TypeSignature>/.exec(xml) || ['', '<Input>'])[1]),
    'the FB_init element holds none of the elements an older reader looks for');
// Default values: an input with one may be left out of a call, so the dump says which have one
const row = (name, type, def = '') => ({ name, type, default: def });
const defaultsXml = signatureXmlForRecords('LibA', '1.0', 'Acme', { globals: [], entries: new Map([
    ['F_SCALE', { name: 'F_Scale', record: { name: 'F_Scale', kind: 'FUNCTION', returns: 'REAL', outputs: [], in_out: [], inputs: [
        row('nIn', 'DWORD'), row('nSign', 'BYTE', '255'), row('fHigh', 'REAL', '10.'), row('tWait', 'TIME', 'T#5S'), row('nMask', 'WORD', '16#FF'),
        row('nCount', 'INT', 'cSynMax'), row('sText', 'STRING', "'vendor text'"), row('rVal', 'REFERENCE TO INT', '0')] } }],
    ['FB_WAIT', { name: 'FB_Wait', record: { name: 'FB_Wait', kind: 'FUNCTION_BLOCK', outputs: [], in_out: [], inputs: [row('bRun', 'BOOL', 'TRUE')],
        methods: [{ name: 'FB_init', inputs: [row('bInitRetains', 'BOOL'), row('bInCopyCode', 'BOOL'), row('nSize', 'UDINT', '8')], outputs: [], in_out: [], returns: 'BOOL' }] } }]
]) });
const defaults = parseLibrarySignaturesXml(defaultsXml).libraries[0];
const defaultsOf = (rows) => rows.map((r) => `${r.name}=${r.default === undefined ? '-' : r.default}`).join();
assert(defaults.defaultsKnown === true && defaultsOf(defaults.functions[0].inputs) === 'nIn=-,nSign=255,fHigh=10.0,tWait=T#5S,nMask=16#FF,nCount=,sText=,rVal=',
    `writes a literal default, marks one it cannot write, says nothing of an input without one (${defaultsOf(defaults.functions[0].inputs)})`);
assert(!defaultsXml.includes('vendor text') && !defaultsXml.includes('cSynMax'), 'copies no string or expression of the library');
assert(defaultsOf(defaults.functionBlocks[0].inputs) === 'bRun=TRUE' && defaultsOf(defaults.functionBlocks[0].fbInit) === 'bInitRetains=-,bInCopyCode=-,nSize=8',
    'a block\'s inputs and its FB_init\'s carry theirs');
assert(defaultsOf(defaults.functions[0].outputs) === 'F_Scale=-' && defaults.functions[0].returnType === 'REAL', 'a return value has none');
// Alias base types and constant values: what a declaration needs to name an alias type or a bound
const aliasXml = signatureXmlForRecords('LibA', '1.0', 'Acme', { entries: new Map([
    ['T_SIZE', { name: 'T_Size', record: { name: 'T_Size', kind: 'alias', base: 'DINT(GVL_Limits.cMin..GVL_Limits.cMax)' } }],
    ['T_POINT', { name: 'T_Point', record: { name: 'T_Point', kind: 'alias', base: 'ST_Point' } }],
    ['T_BARE', { name: 'T_Bare', record: { name: 'T_Bare', kind: 'alias', base: '' } }],
    ['ST_POINT', { name: 'ST_Point', record: { name: 'ST_Point', kind: 'struct', fields: [{ name: 'x', type: 'INT' }] } }]
]), globals: [
    { name: 'cMin', type: 'DINT', value: '0', constant: true, list: 'GVL_Limits' },
    { name: 'cMax', type: 'DINT', value: '100', constant: true, list: 'GVL_Limits' },
    { name: 'cText', type: 'STRING', value: "'vendor text'", constant: true, list: 'GVL_Limits' },
    { name: 'cSum', type: 'INT', value: 'cMax + 1', constant: true, list: 'GVL_Limits' },
    { name: 'nVar', type: 'INT', value: '5', constant: false, list: 'GVL_Limits' },
    { name: 'cNone', type: 'INT', constant: true, list: 'GVL_Limits' }
] });
const aliasLib = parseLibrarySignaturesXml(aliasXml).libraries[0];
assert(JSON.stringify(aliasLib.aliases) === JSON.stringify([{ name: 'T_Size', baseType: 'DINT(GVL_Limits.cMin..GVL_Limits.cMax)' }, { name: 'T_Point', baseType: 'ST_Point' }]),
    `an alias carries its base type; one without a base, a struct says nothing (${JSON.stringify(aliasLib.aliases)})`);
assert(['T_Size', 'T_Point', 'T_Bare', 'ST_Point'].every((n) => aliasLib.types.includes(n)), 'an alias is still a type name, as an older reader takes it');
const valuesOf = (rows) => rows.map((r) => `${r.name}=${r.value === undefined ? '-' : r.value}`).join();
assert(valuesOf(aliasLib.globals[0].constants) === 'cMin=0,cMax=100,cText=-,cSum=-,nVar=-,cNone=-',
    `a constant carries a literal value; a string, an expression and a variable's initial value are not written (${valuesOf(aliasLib.globals[0].constants)})`);
assert(!aliasXml.includes('vendor text') && !aliasXml.includes('cMax + 1') && !/<Default/.test(aliasXml), 'copies no string or expression of the library, and a value is no default');
assert(parseLibrarySignaturesXml('<Library><LibraryName>X</LibraryName><TypeSignature type="Type"><Name>T_Old</Name></TypeSignature></Library>').libraries[0].aliases.length === 0,
    'a dump without the element has no aliases');
const initXmlOf = signatureXmlForRecords('LibA', '1.0', 'Acme', { globals: [], entries: new Map([
    ['T_NAME', { name: 'T_Name', record: { name: 'T_Name', kind: 'alias', base: "STRING(20) := 'vendor text'" } }],
    ['T_LIST', { name: 'T_List', record: { name: 'T_List', kind: 'alias', base: 'ARRAY [0..3] OF POINTER TO BYTE' } }]]) });
const initLib = parseLibrarySignaturesXml(initXmlOf).libraries[0];
assert(!initXmlOf.includes('vendor text') && JSON.stringify(initLib.aliases.map((a) => a.baseType)) === '["STRING(20)","ARRAY [0..3] OF POINTER TO BYTE"]',
    `an alias's initial value is not part of its base type (${JSON.stringify(initLib.aliases)})`);
const escaped = signatureXmlForRecords('Lib&<', '1&2', 'A <B>', { entries: new Map(), globals: [] });
assert(escaped.includes('<LibraryName>Lib&amp;&lt;</LibraryName>') && escaped.includes('<Version>1&amp;2</Version>')
    && escaped.includes('<Distributor>A &lt;B&gt;</Distributor>') && !escaped.includes('<LibraryName>Lib&<'),
    'XML-escapes names, versions and distributors');
assert(parsed.globals.some((g) => g.name === 'E_Mode' && g.constants.length === 2)
    && parsed.globals.some((g) => g.name === 'GVL_Data' && g.constants.length === 2),
    'writes an enumeration as a self-typed list and the global list rows');
const registry = toRegistryTypes({ libraries: [parsed] });
assert(registry.types.some((t) => t.name === 'E_Mode' && t.kind === 'enum' && t.members.length === 2)
    && registry.types.some((t) => t.name === 'GVL_Data' && t.kind === 'gvl' && t.members.length === 2),
    'the signatures parser reads the enumeration and global list as registry types');

// Workspace references: resolution, override, pinned Include and deduplication.
(async () => {
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tctk-archive-sigs-'));
try {
    const ws = path.join(tmp, 'ws');
    fs.mkdirSync(path.join(ws, 'PLC'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'PLC', 'PLC.plcproj'), `<?xml version="1.0"?><Project>
  <ItemGroup>
    <PlaceholderReference Include="LibA_P"><DefaultResolution>LibA, 1.0.0.0 (Acme)</DefaultResolution><Namespace>LibA</Namespace></PlaceholderReference>
    <PlaceholderReference Include="LibB_P"><DefaultResolution>LibB, newest (Other)</DefaultResolution><Namespace>LibB</Namespace></PlaceholderReference>
    <LibraryReference Include="LibC,2.0.0,Other"><Namespace>LibC</Namespace></LibraryReference>
    <PlaceholderReference Include="LibD_P"><DefaultResolution>LibD, 1.0.0.0 (Other)</DefaultResolution><Namespace>LibD</Namespace></PlaceholderReference>
  </ItemGroup>
  <ItemGroup>
    <PlaceholderResolution Include="LibD_P"><Resolution>LibE, 3.0.0.0 (Other)</Resolution></PlaceholderResolution>
  </ItemGroup>
</Project>
`);
    const refs = workspaceLibraryReferences(ws);
    assert(refs.length === 4 && refs[0].title === 'LibA' && refs[0].version === '1.0.0.0' && refs[0].company === 'Acme'
        && refs[1].version === '*' && refs[2].title === 'LibC' && refs[2].version === '2.0.0'
        && refs[3].title === 'LibE' && refs[3].version === '3.0.0.0',
        'resolves .plcproj references with resolution, override and include; non-numeric versions become *');

    const installed = [
        { title: 'LibA', placeholder: 'LibA_P', namespace: 'LibA', company: 'Acme', version: '1.1.0.0', file: 'a-1.1.library' },
        { title: 'LibA', placeholder: 'LibA_P', namespace: 'LibA', company: 'Acme', version: '1.0.0.0', file: 'a-1.0.library' },
        { title: 'LibB', placeholder: 'LibB_P', namespace: 'LibB', company: 'Other', version: '2.0.0', file: 'b.compiled-library-ge33' },
        { title: 'LibE', placeholder: 'LibE_P', namespace: 'LibE', company: 'Other', version: '3.0.0.0', file: 'e.library' }
    ];
    const { covered, missing } = matchLibraryArchives(refs, installed);
    assert(covered.length === 2 && covered[0].archive.file === 'a-1.0.library'
        && covered[1].archive.file === 'e.library', 'matches pinned and unpinned references to installed .library archives only');
    assert(missing.map((r) => r.title).join() === 'LibB,LibC', 'compiled archives and uninstalled references stay for XAE');
    const twins = [{ title: 'Syn Extras', namespace: 'Syn', company: 'Acme', version: '2.0', file: 'extras.library' }, { title: 'Syn', namespace: 'Syn', company: 'Acme', version: '1.0', file: 'syn.library' }];
    assert(matchLibraryArchives([{ title: 'Syn', version: '*', company: 'Acme', include: 'Syn', namespace: 'Syn' }], twins).covered[0].archive.file === 'syn.library',
        'a library with the reference\'s title comes before another one with the same namespace');
    const other = matchLibraryArchives([{ title: 'Syn', version: '*', company: 'Acme', include: 'Syn', namespace: 'Syn' }], [twins[0], { ...twins[1], file: 'syn.compiled-library-v3' }]);
    assert(other.covered.length === 0 && other.missing.length === 1, 'another library with the same namespace does not stand for one installed as a compiled library');
    const wrongCompany = matchLibraryArchives(
        [{ title: 'LibA', version: '1.0.0.0', company: 'Other', include: 'LibA', namespace: 'LibA' }], installed);
    assert(wrongCompany.covered.length === 0 && wrongCompany.missing.length === 1,
        'a reference naming another company does not resolve to that archive');
    const unknownCompany = matchLibraryArchives(
        [{ title: 'LibA', version: '1.0.0.0', company: '', include: 'LibA', namespace: 'LibA' }], installed);
    assert(unknownCompany.covered.length === 1 && unknownCompany.covered[0].archive.file === 'a-1.0.library',
        'an archive whose company is unknown is still a match');

    const ambWs = path.join(tmp, 'amb');
    fs.mkdirSync(path.join(ambWs, 'PLC'), { recursive: true });
    fs.writeFileSync(path.join(ambWs, 'PLC', 'PLC.plcproj'), `<Project><PlaceholderReference Include="AmbP"><DefaultResolution>Amb, 1.0.0.0 (Acme)</DefaultResolution><Namespace>Amb</Namespace></PlaceholderReference>
<PlaceholderResolution Include="AmbP"><Resolution>Amb, 1.0.0.0 (Acme)</Resolution></PlaceholderResolution>
<PlaceholderResolution Include="AmbP"><Resolution>Amb, 2.0.0.0 (Acme)</Resolution></PlaceholderResolution></Project>`);
    const ambRefs = workspaceLibraryReferences(ambWs);
    const ambMatch = matchLibraryArchives(ambRefs, [
        { title: 'Amb', placeholder: 'AmbP', namespace: 'Amb', company: 'Acme', version: '1.0.0.0', file: 'amb.library' }
    ]);
    assert(ambRefs.length === 1 && ambRefs[0].ambiguousOverride === true && ambMatch.missing.length === 1,
        'a conflicting PlaceholderResolution is left for XAE instead of silently using DefaultResolution');

    const merged = mergeSignatureXml(
        '<?xml version="1.0"?>\n<LibrarySignatures>'
        + '<Library><LibraryName>LibA</LibraryName><Version>old</Version><TypeSignatures/></Library>'
        + '<Library><LibraryName>LibB</LibraryName><Version>2.0</Version><TypeSignatures/></Library>'
        + '</LibrarySignatures>\n',
        '<?xml version="1.0"?>\n<LibrarySignatures>'
        + '<Library><LibraryName>LibA</LibraryName><Version>1.2.3.4</Version><TypeSignatures/></Library>'
        + '<Library><LibraryName>LibE</LibraryName><Version>3.0</Version><TypeSignatures/></Library>'
        + '</LibrarySignatures>\n');
    const mergedLibs = parseLibrarySignaturesXml(merged).libraries;
    assert(merged.trim().endsWith('</LibrarySignatures>') && merged.indexOf('<LibraryName>LibE</LibraryName>') < merged.lastIndexOf('</LibrarySignatures>')
        && mergedLibs.length === 3 && mergedLibs.find((l) => l.name === 'LibA').version === '1.2.3.4'
        && mergedLibs.find((l) => l.name === 'LibB').version === '2.0' && mergedLibs.some((l) => l.name === 'LibE'),
        'merges archive blocks over XAE blocks of the same library and appends missing ones inside the root');

    const mixed = parseLibrarySignaturesXml(mergeSignatureXml(
        '<?xml version="1.0"?>\n<LibrarySignatures><Library><LibraryName>LibA</LibraryName><Version>1</Version><TypeSignatures>'
        + '<TypeSignature type="FunctionBlock"><Name>FB_Sized</Name></TypeSignature></TypeSignatures></Library></LibrarySignatures>\n',
        `<LibrarySignatures>${xml}</LibrarySignatures>`)).libraries;
    assert(mixed.length === 1 && (mixed[0].functionBlocks.find((x) => x.name === 'FB_Sized').fbInit || []).length === 4,
        'FB_init survives the replacement of an XAE block by the archive one');

    const speech = path.join('C:\\ProgramData\\Beckhoff\\TwinCAT\\PlcEngineering\\Managed Libraries',
        'Beckhoff Automation GmbH', 'Tc3_Speech', '1.0.8.0', 'Tc3_Speech.library');
    if (fs.existsSync(speech)) {
        const speechWs = path.join(tmp, 'speech-ws');
        fs.mkdirSync(path.join(speechWs, 'PLC'), { recursive: true });
        fs.writeFileSync(path.join(speechWs, 'PLC', 'PLC.plcproj'),
            '<PlaceholderReference Include="Tc3_Speech"><DefaultResolution>Tc3_Speech, * (Beckhoff Automation GmbH)</DefaultResolution><Namespace>TcSpeech</Namespace></PlaceholderReference>');
        const res = await librarySignaturesFromArchives(speechWs, { installedLibraries: [
            { title: 'Tc3_Speech', placeholder: 'Tc3_Speech', namespace: 'TcSpeech', company: 'Beckhoff Automation GmbH', version: '1.0.8.0', file: speech }
        ] });
        const resLib = parseLibrarySignaturesXml(res.xml).libraries[0];
        assert(res.missing.length === 0 && res.covered.length === 1 && resXmlRoot(res.xml)
            && resLib.functionBlocks.some((f) => f.name === 'FB_TextToSpeech')
            && resLib.globals.some((g) => g.name === 'Global_Version'),
            'generates the signatures XML for an installed .library archive without XAE');
        const multiWs = path.join(tmp, 'multi-ws');
        fs.mkdirSync(path.join(multiWs, 'PLC1'), { recursive: true });
        fs.mkdirSync(path.join(multiWs, 'PLC2'), { recursive: true });
        fs.writeFileSync(path.join(multiWs, 'PLC1', 'PLC1.plcproj'),
            '<PlaceholderReference Include="Tc3_Speech"><DefaultResolution>Tc3_Speech, 1.0.8.0 (Beckhoff Automation GmbH)</DefaultResolution><Namespace>TcSpeech</Namespace></PlaceholderReference>');
        fs.writeFileSync(path.join(multiWs, 'PLC2', 'PLC2.plcproj'),
            '<PlaceholderReference Include="Tc3_Speech"><DefaultResolution>Tc3_Speech, 2.0.0.0 (Beckhoff Automation GmbH)</DefaultResolution><Namespace>TcSpeech</Namespace></PlaceholderReference>');
        const multi = await librarySignaturesFromArchives(multiWs, { installedLibraries: [
            { title: 'Tc3_Speech', placeholder: 'Tc3_Speech', namespace: 'TcSpeech', company: 'Beckhoff Automation GmbH', version: '1.0.8.0', file: speech },
            { title: 'Tc3_Speech', placeholder: 'Tc3_Speech', namespace: 'TcSpeech', company: 'Beckhoff Automation GmbH', version: '2.0.0.0', file: speech }
        ] });
        const multiLibs = parseLibrarySignaturesXml(multi.xml).libraries;
        assert(multi.covered.length === 2 && multiLibs.length === 2
            && multiLibs.map((l) => l.version).sort().join() === '1.0.8.0,2.0.0.0',
            'two references pinning different versions of one title both get their block');
    } else {
        console.log('[SKIP] no installed Tc3_Speech .library archive (installed-archive check)');
    }
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

if (errors > 0) {
    console.error(`\n${errors} library-archive signature assertion(s) failed.`);
    process.exit(1);
}
console.log('\nAll library-archive signature assertions passed.');
})().catch((e) => { console.error(e); process.exit(1); });
