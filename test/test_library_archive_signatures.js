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
        ['n9', node('n9', LIB_POU, 'FB_Internal', 'INTERNAL FUNCTION_BLOCK FB_Internal\nEND_FUNCTION_BLOCK')]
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
