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

{
    const inOuts = new lf.StDeclarationParser('FUNCTION F_X : BOOL\nVAR_IN_OUT CONSTANT\n  sText : STRING;\nEND_VAR\nVAR_IN_OUT\n  nOut : INT;\nEND_VAR\nVAR_INPUT CONSTANT\n  nIn : INT;\nEND_VAR').parseDeclaration().sections;
    const placed = [...inOuts.in_out, ...inOuts.inputs].map((r) => r.at);
    assert(placed.join() === '0,1,2', `each parameter knows its place among all (${placed})`);
    assert(inOuts.in_out.map((r) => `${r.name}:${r.constant}`).join() === 'sText:true,nOut:false' && inOuts.inputs[0].constant === false, `a VAR_IN_OUT CONSTANT parameter keeps its mark (${JSON.stringify(inOuts.in_out)})`);
}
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
assert(publicBase.methods.map((m) => m.name).join(',') === 'FB_init' && publicBase.locals === undefined,
    `the public signature has the FB_init that takes an argument, no protected or hidden method and no VAR (${publicBase.methods.map((m) => m.name)})`);
const derivedBase = lf.recordsLibrary(baseLib, { derivable: true }).entries.get('FB_BASE').record;
assert(derivedBase.methods.map((m) => `${m.visibility || ''}${m.name}`).join(',') === 'FB_init,PROTECTEDStep,Quiet',
    `derivable adds FB_init, protected and hidden methods, never private ones (${derivedBase.methods.map((m) => m.name)})`);
assert(derivedBase.locals.map((l) => l.name).join(',') === '_count,_mode', `derivable adds the VAR rows, hidden ones too (${derivedBase.locals.map((l) => l.name)})`);

assert((derivedBase.constants || []).map((l) => `${l.name}:${l.type}:${l.default}`).join(',') === 'cMax:INT:3' && publicBase.constants === undefined,
    `derivable keeps the block's own constants apart, the public signature none (${JSON.stringify(derivedBase.constants)})`);

// The access modifiers (`access`)
{
    const PROPERTY_TYPE = '5a3b8626-d3e9-4f37-98b5-66420063d91e';
    const ACCESSOR_TYPE = '792f2eb6-721e-4e64-ba20-bc98351056db';
    const accessor = (guid, parent, isGet, text) => { const n = node(guid, parent, ACCESSOR_TYPE, text); n[1].object.fields.IsGet = isGet; return n; };
    const guarded = { nodes: new Map([
        node('g1', NO_PARENT, '6f9dac99-8de1-4efc-8465-68ac443b7d08', 'FUNCTION_BLOCK ABSTRACT FB_Guard'),
        node('g2', 'g1', METHOD_TYPE, 'METHOD PRIVATE Priv : BOOL'), node('g3', 'g1', METHOD_TYPE, 'METHOD PROTECTED ABSTRACT Prot : BOOL'),
        node('g4', 'g1', METHOD_TYPE, 'METHOD INTERNAL FINAL Int : BOOL'), node('g5', 'g1', METHOD_TYPE, 'METHOD PUBLIC Open : BOOL'),
        node('g6', 'g1', PROPERTY_TYPE, 'PROPERTY nVal : INT'), accessor('g7', 'g6', true, 'VAR\nEND_VAR'), accessor('g8', 'g6', false, 'PRIVATE\nVAR\nEND_VAR')
    ]) };
    const say = (list) => list.map((m) => [m.name, m.visibility, m.abstract && 'ABSTRACT', m.final && 'FINAL', m.getVisibility && `get:${m.getVisibility}`, m.setVisibility && `set:${m.setVisibility}`].filter(Boolean).join(' ')).join(',');
    const with_ = lf.recordsLibrary(guarded, { derivable: true, access: true }).entries.get('FB_GUARD').record;
    assert(say(with_.methods) === 'Priv PRIVATE,Prot PROTECTED ABSTRACT,Int INTERNAL FINAL,Open' && with_.abstract === true, `access: every member with its modifiers (${say(with_.methods)})`);
    assert(say(with_.properties) === 'nVal set:PRIVATE', `access: an accessor's own (${say(with_.properties)})`);
    const without = lf.recordsLibrary(guarded, { derivable: true }).entries.get('FB_GUARD').record;
    assert(say(without.methods) === 'Prot PROTECTED,Open' && say(without.properties) === 'nVal' && !('abstract' in without), `access: without the option the records stay as they were (${say(without.methods)})`);
}

// Every VAR_GLOBAL block of a list, an enumeration's mark, and a block's actions
const GVL_TYPE = 'ffbfa93a-b94d-45fc-a329-229860183b1d';
const wholeLib = { nodes: new Map([
    node('GVL_Two', NO_PARENT, GVL_TYPE, "{attribute 'qualified_only'}\nVAR_GLOBAL\n  nOne : INT;\nEND_VAR\nVAR_GLOBAL CONSTANT\n  cTwo : INT := 4;\nEND_VAR"),
    node('E_Marked', NO_PARENT, '2db5746d-d284-4425-9f7f-2663a34b0ebc', "{attribute 'qualified_only'}\nTYPE E_Marked : (eLow := 16#0_F, eNext); END_TYPE"),
    node('b2', NO_PARENT, '6f9dac99-8de1-4efc-8465-68ac443b7d08', 'FUNCTION_BLOCK FB_Acting'),
    ['ActHome', { guid: 'a1', meta: { Guid: 'a1', ParentGuid: 'b2', TypeGuid: '8ac092e5-3128-4e26-9e7e-11016c6684f2', Name: 'ActHome' }, object: { fields: {} } }]
]) };
const whole = lf.recordsLibrary(wholeLib, { derivable: true });
assert(whole.globals.map((g) => `${g.list}.${g.name}${g.constant ? ' constant' : ''}`).join(',') === 'GVL_Two.nOne,GVL_Two.cTwo constant',
    `a list has the variables of every VAR_GLOBAL block (${whole.globals.map((g) => g.name)})`);
assert(whole.entries.get('E_MARKED').qualified_only === true, 'an enumeration has its qualified_only mark');
assert(whole.entries.get('E_MARKED').record.values[1].value === '16', `the value after a based one with an underscore is the next (${whole.entries.get('E_MARKED').record.values[1].value})`);
assert((whole.entries.get('FB_ACTING').record.actions || []).join() === 'ActHome', 'derivable adds a block\'s actions');

// A list marked qualified_only: its variables are only ever written `GVL_X.n`
const listLib = {
    nodes: new Map([
        node('GVL_Q', NO_PARENT, 'ffbfa93a-b94d-45fc-a329-229860183b1d', "{attribute 'qualified_only'}\nVAR_GLOBAL CONSTANT\n  PI : REAL := 3.14;\nEND_VAR"),
        node('GVL_P', NO_PARENT, 'ffbfa93a-b94d-45fc-a329-229860183b1d', 'VAR_GLOBAL CONSTANT\n  PI : LREAL := 3.14;\nEND_VAR')
    ])
};
const flaggedLists = lf.recordsLibrary(listLib).lists;
assert(flaggedLists.get('GVL_Q').qualified_only === true && flaggedLists.get('GVL_P').qualified_only === false,
    `a list keeps its qualified_only mark (${JSON.stringify([...flaggedLists.values()])})`);

// `fb : FB_X(nSize := 8)` needs the block's FB_init when it takes an argument beside the two compiler flags
const BLOCK_TYPE = '6f9dac99-8de1-4efc-8465-68ac443b7d08';
const FLAGS = '  bInitRetains : BOOL;\n  bInCopyCode : BOOL;\n';
const withInputs = (name, rows) => `METHOD ${name} : BOOL\nVAR_INPUT\n${rows}END_VAR`;
const initLib = {
    nodes: new Map([
        node('p1', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_Sized'),
        node('p1i', 'p1', METHOD_TYPE, withInputs('FB_init', `${FLAGS}  nSize : UDINT;\n`)),
        node('p1x', 'p1', METHOD_TYPE, withInputs('FB_exit', '  bInCopyCode : BOOL;\n  nCode : INT;\n')),
        node('p1r', 'p1', METHOD_TYPE, withInputs('FB_reinit', '  nCode : INT;\n')),
        node('p1a', 'p1', METHOD_TYPE, withInputs('FB_AfterInit', '  nCode : INT;\n')),
        node('p2', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_Plain'),
        node('p2i', 'p2', METHOD_TYPE, withInputs('FB_init', FLAGS)),
        node('p3', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_Upper'),
        node('p3i', 'p3', METHOD_TYPE, withInputs('FB_INIT', FLAGS.toUpperCase())),
        node('p4', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_HiddenArgument'),
        node('p4i', 'p4', METHOD_TYPE, withInputs('FB_init', `${FLAGS}  {attribute 'hide'}\n  nSize : UDINT;\n`)),
        node('p5', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_HiddenInit'),
        node('p5i', 'p5', METHOD_TYPE, `{attribute 'hide'}\n${withInputs('FB_init', `${FLAGS}  nSize : UDINT;\n`)}`),
        node('p6', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_HiddenPlain'),
        node('p6i', 'p6', METHOD_TYPE, `{attribute 'hide'}\n${withInputs('FB_init', FLAGS)}`),
        node('p7', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_PrivateInit'),
        node('p7i', 'p7', METHOD_TYPE, withInputs('PRIVATE FB_init', `${FLAGS}  nSize : UDINT;\n`)),
        node('p8', NO_PARENT, BLOCK_TYPE, 'FUNCTION_BLOCK FB_InternalInit'),
        node('p8i', 'p8', METHOD_TYPE, withInputs('INTERNAL FB_init', `${FLAGS}  nSize : UDINT;\n`))
    ])
};
const methodsOf = (options) => {
    const { entries } = lf.recordsLibrary(initLib, options);
    return (name) => entries.get(name).record.methods.map((m) => `${m.name}(${m.inputs.map((r) => r.name).join(',')})`).join(';');
};
const publicMethods = methodsOf();
assert(publicMethods('FB_SIZED') === 'FB_init(bInitRetains,bInCopyCode,nSize)',
    `an FB_init with an argument is kept with all its inputs; FB_exit, FB_reinit and FB_AfterInit are not (${publicMethods('FB_SIZED')})`);
assert(publicMethods('FB_PLAIN') === '', `an FB_init with only the two flags is not kept (${publicMethods('FB_PLAIN')})`);
assert(publicMethods('FB_UPPER') === '', `the flag names compare without regard to case (${publicMethods('FB_UPPER')})`);
assert(publicMethods('FB_HIDDENARGUMENT') === 'FB_init(bInitRetains,bInCopyCode,nSize)',
    `an FB_init argument marked hide is kept, as a declaration can still pass it (${publicMethods('FB_HIDDENARGUMENT')})`);
assert(publicMethods('FB_HIDDENINIT') === 'FB_init(bInitRetains,bInCopyCode,nSize)' && publicMethods('FB_HIDDENPLAIN') === '',
    `an FB_init with an argument is kept when the method itself is marked hide (${publicMethods('FB_HIDDENINIT')};${publicMethods('FB_HIDDENPLAIN')})`);
assert(publicMethods('FB_PRIVATEINIT') === '' && publicMethods('FB_INTERNALINIT') === '',
    `a private or internal FB_init is not kept (${publicMethods('FB_PRIVATEINIT')};${publicMethods('FB_INTERNALINIT')})`);
const derivableMethods = methodsOf({ derivable: true });
assert(derivableMethods('FB_PLAIN') === 'FB_init(bInitRetains,bInCopyCode)' && derivableMethods('FB_UPPER') === 'FB_INIT(BINITRETAINS,BINCOPYCODE)',
    `derivable keeps an FB_init with only the flags too (${derivableMethods('FB_PLAIN')};${derivableMethods('FB_UPPER')})`);
assert(derivableMethods('FB_SIZED') === 'FB_init(bInitRetains,bInCopyCode,nSize)',
    `derivable leaves FB_exit, FB_reinit and FB_AfterInit out as well (${derivableMethods('FB_SIZED')})`);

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
