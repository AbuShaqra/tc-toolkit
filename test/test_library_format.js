/**
 * @file test_library_format.js
 * @description The public `.library` extractor (src/core/libraryFormat.js): it reads `.library` source
 * archives (ZIP + shared string/schema tables + ST declarations in each object's Interface field) and must
 * stay standalone — no private compiled-library extractor code, keys, model or format names.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const lf = require('../src/core/libraryFormat');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { errors++; console.error(`[FAIL] ${msg}`); }
}

const source = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'core', 'libraryFormat.js'), 'utf8');
for (const forbidden of [
    'from-archives', "require('crypto')", 'FORMAT_KEY', 'STREAM_MAGIC', 'NODE_NAMES', 'PRIMITIVES',
    'decryptModelStream', 'decryptArchiveEntry', 'readModelStream', 'readArchive',
    'recordsLegacy', 'recordsModel2', 'M2_POU_DECL', 'compiled-library-ge33', 'compiled-library'
]) {
    assert(!source.includes(forbidden), `libraryFormat.js does not mention ${forbidden}`);
}
for (const name of ['readLibrary', 'recordsLibrary', 'contents', 'contentsTree', 'externalTypes',
    'findLibraryArchive', 'StDeclarationParser', 'stTokens', 'renderStTokens', 'IRReader',
    'readZipEntries', 'parseStringTable', 'parseSchemaTable', 'compareVersions']) {
    assert(lf[name] !== undefined, `libraryFormat exports ${name}`);
}

const vint = (n) => {
    const out = [];
    while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
    out.push(n);
    return Buffer.from(out);
};
const irReader = (bytes, entries = []) => new lf.IRReader(bytes, new Map(entries), new Map());
assert(irReader(vint(150000)).count() === 150000, 'reads a collection count above the old 100,000 cap');
let rejected = false;
try { irReader(vint(5000001)).count(); } catch (e) { rejected = /collection exceeds limit/.test(e.message); }
assert(rejected, 'rejects a count beyond the cap');
const namedScalar = (ref) => Buffer.concat([Buffer.from([128]), vint(ref)]);
assert(irReader(namedScalar(0), [[0, '2026-12-20T00:00:00Z']]).value(128, 'System.DateTime')
    === '2026-12-20T00:00:00Z', 'decodes a System.DateTime named scalar');
let namedRejected = false;
try { irReader(namedScalar(0), [[0, 'x']]).value(128, 'System.TimeSpan'); } catch (e) {
    namedRejected = /unsupported named scalar type/.test(e.message);
}
assert(namedRejected, 'rejects an unknown named scalar type');

const decl = new lf.StDeclarationParser('(* Doc. *)\nFUNCTION_BLOCK FB_A\nVAR_INPUT\n  x : BOOL;\nEND_VAR\n').parseDeclaration();
assert(decl.kind === 'FUNCTION_BLOCK' && decl.name === 'FB_A' && decl.doc === 'Doc.', 'parses a function block with its comment');
assert(decl.sections.inputs.length === 1 && decl.sections.inputs[0].name === 'x' && decl.sections.inputs[0].type === 'BOOL',
    'parses its VAR_INPUT section');

const lib = {
    nodes: new Map([['t1', {
        guid: 't1',
        meta: { Guid: 't1', ParentGuid: '00000000-0000-0000-0000-000000000000', TypeGuid: '2db5746d-d284-4425-9f7f-2663a34b0ebc', Name: 'E_A' },
        object: { fields: { Interface: { fields: { TextDocument: { fields: { TextBlobForSerialisation: 'TYPE E_A : ( A := 0, B ) UINT; END_TYPE' } } } } } }
    }]])
};
lib.nodes.set('t2', {
    guid: 't2',
    meta: { Guid: 't2', ParentGuid: '00000000-0000-0000-0000-000000000000', TypeGuid: '2db5746d-d284-4425-9f7f-2663a34b0ebc', Name: 'ST_HiddenField' },
    object: { fields: { Interface: { fields: { TextDocument: { fields: { TextBlobForSerialisation: "TYPE ST_HiddenField :\nSTRUCT\n  a : INT;\n  {attribute 'hide'}\n  _reserved : UINT;\nEND_STRUCT\nEND_TYPE" } } } } } }
});
const rec = lf.recordsLibrary(lib);
assert(rec.entries.get('E_A').record.values.length === 2 && rec.entries.get('E_A').record.values[1].value === '1',
    'builds records for an enum with implicit values');
assert(rec.entries.get('ST_HIDDENFIELD').record.fields.length === 1 && rec.entries.get('ST_HIDDENFIELD').record.fields[0].name === 'a',
    'leaves out a field marked hide');

// What a block that extends an archive's block can use of it (`derivable`), beside the public signature
const NO_PARENT = '00000000-0000-0000-0000-000000000000';
const node = (guid, parent, typeGuid, text) => [guid, {
    guid, meta: { Guid: guid, ParentGuid: parent, TypeGuid: typeGuid, Name: guid },
    object: { fields: { Interface: { fields: { TextDocument: { fields: { TextBlobForSerialisation: text } } } } } }
}];
const METHOD_TYPE = 'f8a58466-d7f6-439f-bbb8-d4600e41d099';
const baseLib = {
    nodes: new Map([
        node('b1', NO_PARENT, '6f9dac99-8de1-4efc-8465-68ac443b7d08', "FUNCTION_BLOCK FB_Base\nVAR_INPUT\n  bRun : BOOL;\nEND_VAR\nVAR\n  _count : INT;\n  {attribute 'hide'}\n  _mode : BOOL;\nEND_VAR\nVAR CONSTANT\n  cMax : INT := 3;\nEND_VAR"),
        node('m1', 'b1', METHOD_TYPE, 'METHOD FB_init : BOOL\nVAR_INPUT\n  bInitRetains : BOOL;\n  bInCopyCode : BOOL;\n  Name : STRING;\nEND_VAR'),
        node('m2', 'b1', METHOD_TYPE, 'METHOD PROTECTED Step : BOOL'),
        node('m3', 'b1', METHOD_TYPE, 'METHOD PRIVATE Secret : BOOL'),
        node('m4', 'b1', METHOD_TYPE, "{attribute 'hide'}\nMETHOD Quiet : BOOL")
    ])
};
const publicBase = lf.recordsLibrary(baseLib).entries.get('FB_BASE').record;
assert(publicBase.methods.length === 0 && publicBase.locals === undefined, 'the public signature has no FB_init, protected or hidden method and no VAR');
const derivedBase = lf.recordsLibrary(baseLib, { derivable: true }).entries.get('FB_BASE').record;
assert(derivedBase.methods.map((m) => `${m.visibility || ''}${m.name}`).join(',') === 'FB_init,PROTECTEDStep,Quiet',
    `derivable adds FB_init, protected and hidden methods, never private ones (${derivedBase.methods.map((m) => m.name)})`);
assert(derivedBase.locals.map((l) => l.name).join(',') === '_count,_mode', `derivable adds the VAR rows, hidden ones too (${derivedBase.locals.map((l) => l.name)})`);

const STORE = 'C:\\ProgramData\\Beckhoff\\TwinCAT\\PlcEngineering\\Managed Libraries';
const speech = path.join(STORE, 'Beckhoff Automation GmbH', 'Tc3_Speech', '1.0.8.0', 'Tc3_Speech.library');
if (fs.existsSync(speech)) {
    const found = lf.findLibraryArchive(STORE, 'Tc3_Speech');
    assert(found && found.file.toLowerCase().endsWith('.library'), 'findLibraryArchive finds the installed .library file');
    const lib2 = lf.readLibrary(found.file);
    const records = lf.recordsLibrary(lib2, { docs: true });
    const fb = records.entries.get('FB_TEXTTOSPEECH').record;
    assert(fb.kind === 'FUNCTION_BLOCK' && fb.doc === 'Text to speech function block.', 'reads declarations and comments from the archive');
    assert(lf.contents(lib2).map((f) => f.name).join(',') === 'Data Types,TcSpeech,Version', 'builds the contents tree');
} else {
    console.log('[SKIP] no installed .library archive to read (store absent)');
}

if (errors > 0) {
    console.error(`\n${errors} library-format assertion(s) failed.`);
    process.exit(1);
}
console.log('\nAll library-format assertions passed.');
