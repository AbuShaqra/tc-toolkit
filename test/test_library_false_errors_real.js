/**
 * @file test_library_false_errors_real.js
 * @description Right code against library declarations that a source gives wrong, in part or of another version, through
 * the whole of Compile Project's library side (a `.plcproj`, a `.tmc`, cached stub packs) and the bundled compiler: none
 * of it is reported. Beside each stands a real mistake of the same kind, which still is. Every library is SYNTHETIC.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cc = require('../src/compileCheck');
const { prepareLibraryCheck } = require('../src/libraryDecls');

const dialectFile = path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json');
let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'tc_false_errors_'));
let made = 0;

/**
 * @typedef {{name: string, st: string, version?: string}} Pack `version`: the library version the pack describes.
 * @typedef {{packs?: Pack[], tmc?: string, parameters?: Record<string, string>, project?: string, packVersion?: string,
 *   uses?: string, severity?: string}} Setup `parameters`: `List.KEY` → value, set in the `.plcproj` on every reference.
 *   `project`: the project's own list `GVL`. `uses`: the version the project pins.
 */

(async () => {
    const setup = await cc.checkSetup({ compilerPath: process.env.TWINCAT_COMPILER_BUNDLE || '', nodePath: process.env.TWINCAT_COMPILER_NODE || '' });
    if (!setup.ok) {
        console.log(`[SKIP] library false errors with the real compiler: ${setup.problems.map((p) => p.message).join(' ')}`);
        return;
    }
    /** As the compiler lists a pack's enumerations. */
    const enumsOf = (/** @type {string} */ st) => [...st.matchAll(/TYPE (\w+) :\n\(([^)]*)\)/g)].map(([, name, values]) => ({ name, kind: 'enum', members: values.split(',').map((v) => ({ name: v.split(':=')[0].trim() })) }));
    /** The messages Compile Project shows for `st`. */
    const check = async (/** @type {string} */ st, /** @type {Setup} */ o) => {
        const dir = path.join(SCRATCH, `p${++made}`);
        const cache = path.join(dir, 'cache');
        const plc = path.join(dir, 'Plc');
        fs.mkdirSync(plc, { recursive: true });
        const packs = o.packs || [];
        const packVersion = o.packVersion || '0.11.0';
        /** @type {Record<string, any>} */
        const libraries = {};
        for (const p of packs) {
            const at = path.join(cache, packVersion, p.name);
            fs.mkdirSync(at, { recursive: true });
            fs.writeFileSync(path.join(at, `${p.name}.stlib`), JSON.stringify({ manifest: { name: p.name, namespace: p.name, types: enumsOf(p.st) }, sources: [{ fileName: `${p.name}.st`, source: p.st }] }));
            libraries[p.name] = { libraryVersion: p.version || '1.0.0.0', dependencies: [] };
        }
        fs.mkdirSync(cache, { recursive: true });
        fs.writeFileSync(path.join(cache, 'index.json'), JSON.stringify({ index: { packVersion, libraries } }));
        const parameters = Object.entries(o.parameters || {}).map(([k, v]) => `<Parameter ListName="${k.split('.')[0]}"><Key>${k.split('.')[1]}</Key><Value>${v}</Value></Parameter>`).join('');
        fs.writeFileSync(path.join(plc, 'Plc.plcproj'), `<Project><ItemGroup>${(packs.length > 0 ? packs.map((p) => p.name) : ['Syn']).map((n) => `<PlaceholderReference Include="${n}"><DefaultResolution>${n}, ${o.uses || '1.0.0.0'} (Synthetic)</DefaultResolution><Namespace>${n}</Namespace>${parameters ? `<Parameters>${parameters}</Parameters>` : ''}</PlaceholderReference>`).join('')}</ItemGroup></Project>`);
        if (o.tmc) fs.writeFileSync(path.join(plc, 'Plc.tmc'), `<?xml version="1.0"?><TcModuleClass><DataTypes>${o.tmc}</DataTypes></TcModuleClass>`);
        const unit = (/** @type {string} */ name, /** @type {string} */ text, /** @type {string|null} */ list = null) => {
            const lines = text.split('\n');
            return { name, filePath: path.join(plc, name), unit: { stText: text, lines, origins: lines.map((_, n) => ({ componentId: 'x', pane: 'impl', line: n + 1 })), rootName: list || '', rootType: list ? 'GVL' : 'POU', globalListName: list } };
        };
        const inputs = [unit('u0.st', st), ...(o.project ? [unit('u1.st', o.project, 'GVL')] : [])];
        const lib = prepareLibraryCheck({ projectDir: plc, roots: [plc], inputs, compilerPath: setup.compilerPath, stubCacheDir: cache });
        const r = await cc.runCheck({ nodeCommand: setup.nodeCommand, nodeEnv: setup.nodeEnv, compilerPath: setup.compilerPath, dialectFile, inputs: lib.inputs, extraFiles: lib.extraFiles, libraryFilter: lib.filter, libraryReclassify: lib.reclassify });
        if (process.env.SHOW_DECLS) console.log(lib.extraFiles.map((f) => f.text).join('\n'));
        return r.status === 'done' ? [...r.diagnostics, ...r.general].filter((d) => (o.severity || 'error').split('|').includes(d.severity)).map((d) => `${d.line} ${d.message}`) : [`status ${r.status} ${r.message}`];
    };
    /** @type {Array<() => Promise<void>>} */
    const cases = [];
    const accepts = (/** @type {string} */ what, /** @type {Setup} */ o, /** @type {string} */ st) => cases.push(async () => {
        const got = await check(st, o);
        assert(got.length === 0, `${what}${got.length ? ` (${got.join(' | ')})` : ''}`);
    });
    const refuses = (/** @type {string} */ what, /** @type {RegExp} */ want, /** @type {Setup} */ o, /** @type {string} */ st) => cases.push(async () => {
        const got = await check(st, o);
        assert(got.length === 1 && want.test(got[0]), `REPORTED: ${what}${got.length === 1 && want.test(got[0]) ? '' : ` (${got.join(' | ')})`}`);
    });
    const main = (/** @type {string} */ vars, /** @type {string} */ body) => `PROGRAM Main\nVAR ${vars} END_VAR\n${body}\nEND_PROGRAM\n`;
    const fb = (/** @type {string} */ head, /** @type {string[]} */ ...body) => ['FUNCTION_BLOCK ' + head, ...body, 'END_FUNCTION_BLOCK', ''].join('\n');
    const vars = (/** @type {string} */ kind, /** @type {string} */ rows) => `${kind}\n${rows}\nEND_VAR`;
    const list = (/** @type {string} */ name, /** @type {string} */ rows) => `(* Global list: ${name} *)\nVAR_GLOBAL CONSTANT\n${rows}\nEND_VAR\n`;
    const type = (/** @type {string} */ name, /** @type {string} */ body, ns = 'Syn') => `<DataType><Name Namespace="${ns}">${name}</Name>${body}</DataType>`;

    // ── An array sized by a library parameter that the project sets ─────────────────────────────────────────────
    const sized = { packs: [{ name: 'Syn', st: list('Param', 'cMax : INT := 3;\ncFix : INT := 3;') + fb('FB_Syn', vars('VAR_OUTPUT', 'a : ARRAY[1..Param.cMax] OF INT;\nb : ARRAY[1..3] OF INT;\nc : ARRAY[1..Param.cFix] OF INT;'), 'METHOD M : INT\nEND_METHOD') }] };
    const raised = { ...sized, parameters: { 'PARAM.CMAX': '10' } };
    accepts('PARAMETER: an array of a library block, its size raised in the project', raised, main('f : FB_Syn; n : INT;', 'n := f.a[8];'));
    accepts('PARAMETER: an array of the project, sized by the parameter', raised, main('b : ARRAY[1..cMax] OF INT; q : ARRAY[1..Syn.Param.cMax] OF INT; n : INT;', 'n := b[8] + q[10];'));
    accepts('PARAMETER: a library array whose pack says a plain number, which may stand for a parameter', raised, main('f : FB_Syn; n : INT;', 'n := f.b[8];'));
    accepts('PARAMETER: through an array of blocks and THIS', raised, fb('FB_My', 'VAR f : ARRAY[0..1] OF FB_Syn; n : INT; END_VAR', 'n := THIS^.f[1].b[8];'));
    accepts('PARAMETER: an array a block of the project inherits', raised, fb('FB_My EXTENDS FB_Syn', 'VAR n : INT; END_VAR', 'n := b[8];'));
    refuses('past the raised size', /The index 11 is outside the bounds 1\.\.10/, raised, main('b : ARRAY[1..cMax] OF INT; n : INT;', 'n := b[11];'));
    refuses('an array of the project with a plain size, beside one of the library with its name', /The index 8 is outside the bounds 1\.\.3/, raised, main('b : ARRAY[1..3] OF INT; f : FB_Syn; n : INT;', 'n := b[8];'));
    refuses('a library array, where the project sets no parameter', /The index 8 is outside the bounds 1\.\.3/, sized, main('f : FB_Syn; n : INT;', 'n := f.a[8];'));

    const expression = { ...sized, parameters: { 'PARAM.CMAX': '2 * (3 + 2)' } };
    accepts('PARAMETER: a value that is an expression', expression, main('a : ARRAY[1..cMax] OF INT; f : FB_Syn; n : INT;', 'n := a[2] + a[10] + f.b[8];'));
    refuses('past the size an expression gives', /The index 11 is outside the bounds 1\.\.10/, expression, main('a : ARRAY[1..cMax] OF INT; n : INT;', 'n := a[11];'));
    accepts('PARAMETER: an expression that is not known', { ...sized, parameters: { 'PARAM.CMAX': 'cOther + 1' } }, main('a : ARRAY[1..cMax] OF INT; n : INT;', 'n := a[2];'));
    refuses('a library array, where the project sets only a BOOL', /The index 8 is outside the bounds 1\.\.3/, { ...sized, parameters: { 'PARAM.BON': 'TRUE' } }, main('f : FB_Syn; n : INT;', 'n := f.b[8];'));
    const alias = { packs: [{ name: 'Syn', st: list('Param', 'cMax : INT := 3;') + 'TYPE T_Arr : ARRAY[1..3] OF INT; END_TYPE\n' }], parameters: { 'PARAM.CMAX': '10' } };
    accepts('PARAMETER: a library array type in a structure of the project', alias, 'TYPE ST_My :\nSTRUCT\nt : T_Arr;\nEND_STRUCT\nEND_TYPE\n' + main('p : ST_My; n : INT;', 'n := p.t[8];'));
    refuses('an array of a structure of the project', /The index 8 is outside the bounds 1\.\.3/, alias, 'TYPE ST_My :\nSTRUCT\nt : ARRAY[1..3] OF INT;\nx : T_Arr;\nEND_STRUCT\nEND_TYPE\n' + main('p : ST_My; n : INT;', 'n := p.t[8];'));

    // ── A library function with the name of one of the compiler's ───────────────────────────────────────────────
    const round = { packs: [{ name: 'Syn', st: 'FUNCTION ROUND : REAL\nVAR_INPUT\nin : REAL;\nN : INT;\nEND_VAR\nEND_FUNCTION\n' }] };
    accepts('ROUND: named arguments', round, main('x : REAL;', 'x := ROUND(in := x, N := 2);'));
    accepts('ROUND: positional arguments', round, main('x : REAL;', 'x := ROUND(x, 2);'));
    accepts('ROUND: a call within a call, and with a qualifier', round, main('x : REAL;', 'x := ROUND(in := ROUND(in := x, N := 1), N := 2) + Syn.ROUND(ABS(x), 2);'));
    accepts('ROUND: over several lines', round, main('x : REAL;', 'x := ROUND(in := x,\n    N := 2);'));
    refuses('ROUND: a parameter neither has', /no parameter named 'digits'/i, round, main('x : REAL;', 'x := ROUND(in := x, digits := 2);'));

    // ── A list of the project with the name of a library's ──────────────────────────────────────────────────────
    const lists = { packs: [{ name: 'Syn', st: list('GVL', 'cInLib : INT := 5;') }], project: 'VAR_GLOBAL\n\tnMine : INT;\nEND_VAR\n' };
    accepts('LISTS: the library\'s list with the library\'s name before it', lists, main('n : INT;', 'n := Syn.GVL.cInLib + GVL.nMine + cInLib;'));
    accepts('LISTS: in an array bound', lists, main('a : ARRAY[0..Syn.GVL.cInLib] OF INT; n : INT;', 'n := a[5];'));
    refuses('LISTS: a library variable through the project\'s list', /'cInLib' is not a variable of global variable list 'GVL'/i, lists, main('n : INT;', 'n := GVL.cInLib;'));

    const two = { ...lists, packs: [{ name: 'Syn', st: list('GVL', 'cA : INT := 5;') }, { name: 'Oth', st: list('GVL', 'cB : INT := 6;') }] };
    accepts('LISTS: two libraries with a list of that name', two, main('n : INT;', 'n := Syn.GVL.cA + Oth.GVL.cB + GVL.nMine;'));

    // ── A literal for a library in-out of which no source says whether it is CONSTANT ───────────────────────────
    const inOut = fb('FB_Io', vars('VAR_IN_OUT', 's : STRING;'), 'METHOD Put : BOOL\nVAR_IN_OUT\ns : STRING;\nEND_VAR\nEND_METHOD');
    const mine = fb('FB_Mine', vars('VAR_IN_OUT', 's : STRING;'), 'METHOD Own : BOOL\nVAR_IN_OUT\ns : STRING;\nEND_VAR\nEND_METHOD');
    const old = { packs: [{ name: 'Syn', st: inOut }], packVersion: '0.9.0' };
    accepts('IN_OUT: a library block, beside a project block with an in-out of its name', old, mine + main('f : FB_Io; m : FB_Mine; t : STRING;', "f(s := 'x'); m(s := t);"));
    accepts('IN_OUT: a method of it', old, mine + main('f : FB_Io; t : STRING;', "f.Put(s := 'x'); f.Put('x');"));
    refuses('IN_OUT: a literal for the project\'s own block', /VAR_IN_OUT 's' must be bound/i, old, mine + main('f : FB_Io; m : FB_Mine; t : STRING;', "f(s := t); m(s := 'x');"));
    refuses('IN_OUT: a literal for the project\'s own method', /VAR_IN_OUT 's' must be bound/i, old, mine + main('m : FB_Mine;', "m.Own(s := 'x');"));
    accepts('IN_OUT: an array of library blocks', old, mine + main('f : ARRAY[0..1] OF FB_Io;', "f[1](s := 'x');"));
    const local = (/** @type {string} */ name, /** @type {string} */ of, /** @type {string} */ call) => `METHOD ${name} : BOOL\nVAR\nf : ${of};\nt : STRING;\nEND_VAR\n${call}\nEND_METHOD`;
    accepts('IN_OUT: a local of a name another method has too', old, mine + fb('FB_Two', local('A', 'FB_Mine', 'f(s := t);'), local('B', 'FB_Io', "f(s := 'x');")));
    refuses('IN_OUT: so for the project\'s own block', /VAR_IN_OUT 's' must be bound/i, old, mine + fb('FB_Two', local('A', 'FB_Io', 'f(s := t);'), local('B', 'FB_Mine', "f(s := 'x');")));
    const now = { packs: [{ name: 'Syn', st: fb('FB_Io', vars('VAR_IN_OUT', 's : STRING;'), vars('VAR_IN_OUT CONSTANT', 'k : STRING;')) }] };
    accepts('IN_OUT: a pack that says CONSTANT', now, main('f : FB_Io; t : STRING;', "f(s := t, k := 'x');"));
    refuses('IN_OUT: a literal for a plain one, in a pack that says which are CONSTANT', /VAR_IN_OUT 's' must be bound/i, now, main('f : FB_Io;', "f(s := 'x', k := 'x');"));

    // ── What a .tmc or a pack of another version says ───────────────────────────────────────────────────────────
    const enumTmc = type('E_Syn', ['eOne', 'eTwo'].map((n, i) => `<EnumInfo><Text>${n}</Text><Enum>${i}</Enum></EnumInfo>`).join('') .replace(/^/, '<BitSize>16</BitSize><BaseType>INT</BaseType>'));
    const newerEnum = { tmc: enumTmc, packs: [{ name: 'Syn', st: 'TYPE E_Syn :\n(eOne := 0, eTwo := 1, eNew := 2) INT;\nEND_TYPE\n', version: '2.0.0.0' }] };
    accepts('ENUM: a value of a newer library than the .tmc', newerEnum, main('e : E_Syn;', 'e := E_Syn.eNew; e := E_Syn.eTwo;'));
    refuses('ENUM: a value no source has', /'eTypo' is not a value of enumeration E_Syn/i, newerEnum, main('e : E_Syn;', 'e := E_Syn.eTypo;'));
    const changed = (/** @type {string} */ version) => ({ uses: '1.0.0.0', packs: [{ name: 'Syn', version, st: fb('FB_Arg', 'METHOD Put : BOOL\nVAR_INPUT\nv : INT;\nEND_VAR\nEND_METHOD', 'METHOD Get : INT\nEND_METHOD') }] });
    accepts('ARGUMENT: a method of a pack of another version', changed('2.0.0.0'), main("f : FB_Arg; s : STRING;", 'f.Put(s); f.Put(v := s);'));
    refuses('ARGUMENT: the same method, the pack of the project\'s version', /Cannot assign STRING to INT/i, changed('1.0.0.0'), main("f : FB_Arg; s : STRING;", 'f.Put(s);'));
    refuses('ARGUMENT: a wrong assignment beside such a call', /Cannot assign STRING to INT/i, changed('2.0.0.0'), main("f : FB_Arg; s : STRING; n : INT;", 'n := s; f.Put(n);'));

    const ownPut = fb('FB_Put', 'METHOD Put : BOOL\nVAR_INPUT\nv : INT;\nEND_VAR\nEND_METHOD');
    accepts('ARGUMENT: beside a method of the project of that name', changed('2.0.0.0'), ownPut + main('f : FB_Arg; s : STRING;', 'f.Put(s);'));
    accepts('ARGUMENT: an inherited method', changed('2.0.0.0'), fb('FB_My EXTENDS FB_Arg', 'VAR s : STRING; END_VAR', 'Put(s);'));
    const over = fb('FB_My EXTENDS FB_Arg', 'VAR s : STRING; n : INT; END_VAR', 'METHOD Put : BOOL\nVAR_INPUT\nv : INT;\nEND_VAR\nEND_METHOD', 'CALL');
    accepts('ARGUMENT: SUPER^ means the library\'s method', changed('2.0.0.0'), over.replace('CALL', 'SUPER^.Put(s);'));
    refuses('ARGUMENT: THIS^ the project\'s own', /Cannot assign STRING to INT/i, changed('2.0.0.0'), over.replace('CALL', 'THIS^.Put(s);'));
    refuses('ARGUMENT: a method of the project', /Cannot assign STRING to INT/i, changed('2.0.0.0'), ownPut + main('f : FB_Put; g : FB_Arg; s : STRING;', 'f.Put(s);'));

    // ── An array in-out in the .tmc ─────────────────────────────────────────────────────────────────────────────
    const bounds = '<ArrayInfo><LBound>1</LBound><Elements>4</Elements></ArrayInfo>';
    const byRef = { tmc: type('FB_Arr', `<SubItem><Name>a</Name><Type ReferenceTo="true">INT</Type>${bounds}<Properties><Property><Name>ItemType</Name><Value>InOut</Value></Property></Properties></SubItem><Properties><Property><Name>PouType</Name><Value>FunctionBlock</Value></Property></Properties>`) };
    accepts('ARRAY: an in-out the .tmc marks as a reference beside its bounds', byRef, main('f : FB_Arr; a : ARRAY[1..4] OF INT;', 'f(a := a);'));

    // ── Warnings on the access of a library member no source gives ──────────────────────────────────────────────
    const unmarked = { packs: [{ name: 'Syn', st: fb('FB_Base', 'METHOD Go : INT\nEND_METHOD') }], packVersion: '0.9.0', severity: 'error|warning' };
    accepts('ACCESS: PROTECTED over a method of unknown access, in a block no program uses', unmarked, fb('FB_My EXTENDS FB_Base', 'METHOD PROTECTED Go : INT\nEND_METHOD') + main('n : INT;', 'n := 1;'));
    accepts('ACCESS: PRIVATE over a method of unknown access', unmarked, fb('FB_My EXTENDS FB_Base', 'METHOD PRIVATE Go : INT\nEND_METHOD') + main('f : FB_My;', 'f();'));
    const ownBase = fb('FB_Own', 'METHOD Go : INT\nEND_METHOD');
    refuses('ACCESS: PROTECTED over a method of a project block', /give both the same access specifier/, unmarked, ownBase + fb('FB_My EXTENDS FB_Own', 'METHOD PROTECTED Go : INT\nEND_METHOD') + main('n : INT;', 'n := 1;'));

    // ── Init arguments, and one name in two libraries ───────────────────────────────────────────────────────────
    const init = { packs: [{ name: 'Syn', st: fb('FB_Init', 'METHOD FB_init : BOOL\nVAR_INPUT\nbInitRetains : BOOL;\nbInCopyCode : BOOL;\nnSize : INT;\nEND_VAR\nEND_METHOD') }] };
    accepts('INIT: arguments for a block of a pack', init, main('f : FB_Init(nSize := 3);', 'f();'));
    accepts('INIT: for a block the .tmc has and the pack too', { ...init, tmc: type('FB_Init', '<SubItem><Name>n</Name><Type>INT</Type></SubItem><Properties><Property><Name>PouType</Name><Value>FunctionBlock</Value></Property></Properties>') }, main('f : FB_Init(nSize := 3);', 'f();'));
    const twice = { packs: [{ name: 'SynA', st: 'FUNCTION CEIL : DINT\nVAR_INPUT\nx : REAL;\nEND_VAR\nEND_FUNCTION\n' }, { name: 'SynB', st: 'FUNCTION CEIL : LREAL\nVAR_INPUT\nfIn : LREAL;\nEND_VAR\nEND_FUNCTION\n' }] };
    accepts('TWICE: a function two libraries have', twice, main('d : DINT; r : REAL; l : LREAL;', 'd := SynA.CEIL(x := r); l := SynB.CEIL(fIn := l); d := SynA.CEIL(r);'));

    // Each case has a folder of its own: four at a time
    const queue = [...cases];
    await Promise.all(Array.from({ length: 4 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await next(); }));
    if (errors > 0) {
        console.error(`\n${errors} assertion(s) failed.`);
        process.exitCode = 1;
        return;
    }
    console.log('\nAll library false error tests passed.');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
