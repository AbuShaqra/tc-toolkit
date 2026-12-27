/**
 * @file test_library_decls.js
 * @description Library declarations for Compile Project (R3.4, src/libraryDecls.js) — no compiler
 * runs here (test_compile_real.js runs the real one). Every library name and signature is
 * SYNTHETIC (test/_synthLibProject.js).
 *
 * Pinned:
 *   - the `.tmc` model: library-owned types only (the project's own and interfaces skipped), the
 *     kind of each, no comment or string text read;
 *   - gathering: dump + `.tmc` + archive names + namespaces, a dump library the project does not
 *     reference kept out of the top level, the no-dump case;
 *   - declarations: function, function block (methods, properties, actions), struct (EXTENDS),
 *     enumeration (values, base), alias, global list (constants with numeric values), the dump's
 *     enumeration; interface text only, no library comment or string;
 *   - conflicts: names the compiler provides (TON, CONCAT) and names the project declares are not
 *     redeclared; a declaration with a type that resolves to nothing is dropped;
 *   - qualifiers blanked with every column kept; members, comments, strings and user names untouched;
 *   - the filter, positive and negative (a user typo is still reported);
 *   - temp-dir lifetime: the declarations exist only inside the run's temporary directory, which
 *     is gone when the run ends, also when it fails; the project and workspace are untouched.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const ld = require('../src/libraryDecls');
const cc = require('../src/compileCheck');
const { parseTwinCatXml } = require('../src/xmlParser');
const { parseLibrarySignaturesXml } = require('../src/lsp/librarySignatures');
const { createFakeSpawn } = require('./_fakeChild');
const { archiveRecords, archiveStore, buildSynthLibProject, withFbInit, TMC, SIGNATURES, LEAK_MARKER } = require('./_synthLibProject');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'tc_libdecls_'));
const BUNDLED = path.join(__dirname, '..', 'resources', 'compiler', 'compiler.cjs');

/** Every file under a directory, relative, sorted. */
function listTree(dir) {
    const out = [];
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p); else out.push(path.relative(dir, p) + ':' + fs.statSync(p).size);
        }
    };
    if (fs.existsSync(dir)) walk(dir);
    return out.sort();
}

/** The check inputs of a fixture project. */
function inputsOf(project) {
    return cc.buildCheckInputs(project.files.map(f => ({ filePath: f, text: fs.readFileSync(f, 'utf8') })), parseTwinCatXml).inputs;
}

(async () => {
    // ── The .tmc model ─────────────────────────────────────────────────────────────────────────
    {
        const model = ld.parseTmcDeclarations(TMC);
        const by = new Map(model.decls.map(d => [d.name, d]));
        assert(by.get('ST_SynPos').kind === 'struct' && by.get('ST_SynPos').members.map(m => m.type).join() === 'LREAL,LREAL,ARRAY [0..3] OF BYTE',
            'TMC: a struct with its fields, an array field rebuilt from ArrayInfo');
        assert(by.get('ST_SynPose').extendsType === 'ST_SynPos', 'TMC: a struct base read with a Namespace attribute on ExtendsType');
        assert(by.get('E_SynState').kind === 'enum' && by.get('E_SynState').values.map(v => `${v.name}=${v.value}`).join() === 'eSynIdle=0,eSynMoving=1,eSynFault=9' && by.get('E_SynState').baseType === 'INT',
            'TMC: an enumeration with its values and base type');
        assert(by.get('T_SynName').kind === 'alias' && by.get('T_SynName').baseType === 'STRING(31)', 'TMC: an alias with its base type');
        const gvl = by.get('GVL_SynConst');
        assert(gvl.kind === 'gvl' && gvl.members.map(m => `${m.name}=${m.value}`).join() === 'cSynMax=15,cSynGain=2.5,sSynBanner=',
            'TMC: a global list with numeric initial values; a STRING value is not taken');
        const fb = by.get('FB_SynAxis');
        assert(fb.kind === 'fb' && fb.io.length === 6 && fb.io.every(m => m.scope) && fb.methods.map(m => m.name).join() === 'MSynReset' &&
            fb.properties.map(p => `${p.name}:${p.type}:${p.get}:${p.set}`).join() === 'nSynCount:DINT:true:false' && fb.actions.join() === 'ActSynHome',
            'TMC: a function block: parameters (ItemType), a method, a property from its __get accessor, an action; its local is not a parameter');
        // R30 B1: every top-level type name is known, unnamespaced ones included, and one that
        // carries structure is a declaration candidate. buildDeclarations' userNames conflict is what
        // keeps the project's own sources in charge (a referenced type-system-only type is declared).
        assert(by.get('ST_SynTypeSystemOnly') && by.get('ST_SynTypeSystemOnly').kind === 'struct' &&
            by.get('ST_SynTypeSystemOnly').namespace === '' && by.get('ST_SynTypeSystemOnly').topLevel === true,
            'TMC: an unnamespaced type-system-only type is a declaration candidate (R30 B1)');
        assert(model.namespaces.includes('SynMotion') && model.namespaces.includes('SynTmcOnly'),
            'TMC: every Namespace attribute is harvested, including one the .plcproj never references (R30 B1)');
        assert(model.names.includes('fX') && !model.names.includes('nValue') && !model.names.includes('nCount'),
            'TMC: a namespaced block keeps its member names; an unnamespaced block contributes only its type name (R30 review)');
        // A TcBaseType="true" block without a Namespace stays library-owned (the pre-R30 rule).
        const baseModel = ld.parseTmcDeclarations(
            '<TcModuleClass><DataTypes><DataType><Name TcBaseType="true">ST_SynBase</Name>'
            + '<SubItem><Name>nBaseField</Name><Type>INT</Type></SubItem></DataType>'
            + '<DataType><Name>ST_SynProjectOwn</Name><SubItem><Name>nProjectField</Name><Type>INT</Type></SubItem></DataType>'
            + '</DataTypes></TcModuleClass>');
        assert(baseModel.names.includes('ST_SynBase') && baseModel.names.includes('nBaseField'),
            'TMC: a TcBaseType system base type without a Namespace keeps its member names (library-owned)');
        assert(baseModel.names.includes('ST_SynProjectOwn') && !baseModel.names.includes('nProjectField'),
            'TMC: an unnamespaced project-own type still contributes only its top-level name');
        assert(!by.has('I_SynItf') && model.names.includes('I_SynItf'), 'TMC: an interface is not declared, but its name is known');
        assert(!JSON.stringify(model).includes(LEAK_MARKER), 'TMC: no comment or string text is read into the model');
    }

    // ── Types ──────────────────────────────────────────────────────────────────────────────────
    {
        const ns = new Set(['synmotion']);
        const t = (s) => { const r = ld.readType(s, ns); return r ? `${r.text}|${r.deps.join(',')}` : null; };
        assert(t('SynMotion.ST_SynPos') === 'ST_SynPos|st_synpos', 'TYPE: a namespace qualifier is stripped');
        assert(t('ARRAY [0 .. 9, 1..2] OF REFERENCE TO ST_SynPos') === 'ARRAY [0..9, 1..2] OF REFERENCE TO ST_SynPos|st_synpos', 'TYPE: arrays and references');
        assert(t('string[80]') === 'STRING(80)|' && t('WSTRING') === 'WSTRING|' && t('dint') === 'DINT|', 'TYPE: strings and elementary types');
        assert(t('ARRAY [0..cMax] OF INT') === null && t('STRING(MAX_LEN)') === null && t('Other.T_X') === null && t('') === null,
            'TYPE: a constant bound or length, a foreign qualifier, nothing — refused, never guessed');
        assert(t('LTIME') === 'LTIME|' && t('PVOID') === 'PVOID|', 'TYPE: the long time types and PVOID are elementary');
        assert(t('T_SynMissing') === 'T_SynMissing|t_synmissing', 'TYPE: a type the compiler lacks stays a dependency, which then resolves to nothing');
        // A library integer constant whose value the sources give is written as that value.
        const k = new Map([['csynmax', '15'], ['gvl_synconst.csynmax', '15'], ['clen', '40']]);
        const tk = (s) => { const r = ld.readType(s, ns, k); return r ? r.text : null; };
        assert(tk('ARRAY [0..cSynMax] OF INT') === 'ARRAY [0..15] OF INT' && tk('ARRAY [0..SynMotion.cSynMax, 1..2] OF INT') === 'ARRAY [0..15, 1..2] OF INT'
            && tk('ARRAY [0..GVL_SynConst.cSynMax] OF INT') === 'ARRAY [0..15] OF INT' && tk('STRING(cLen)') === 'STRING(40)',
        'TYPE: a bound or length that names a library constant with a known value is written as the value');
        assert(tk('ARRAY [0..cOther] OF INT') === null && tk('ARRAY [0..cSynMax-1] OF INT') === null && tk('ARRAY [0..Other.cSynMax] OF INT') === null
            && tk('ARRAY [0..GVL_Other.cSynMax] OF INT') === null,
        'TYPE: an unknown constant, an expression, a foreign qualifier or another list — still refused');
    }

    // ── The compiler's own names ───────────────────────────────────────────────────────────────
    {
        const names = ld.compilerProvidedNames(BUNDLED);
        assert(['TON', 'R_TRIG', 'CTU', 'CONCAT', 'LIMIT', 'DINT'].every(n => names.has(n)) && !names.has('F_SYNADD'),
            'COMPILER: the bundled libraries\' function blocks and functions are read from their manifests');
        // Without these, a library's own MEMCPY or WLEN would be declared over the compiler's.
        assert(['LTON', 'WLEN', 'WCONCAT', 'MEMCPY', 'MEMMOVE', 'MEMSET', 'MEMCMP'].every(n => names.has(n)),
            'COMPILER: also what the libraries of the dialect declare, the memory functions included, which have no file');
        const functions = ld.readCompilerManifests(BUNDLED).functions;
        const inputsOfFn = (/** @type {string} */ n) => ((functions.get(n) || {}).inputs || []).map((/** @type {any} */ p) => p.name).join();
        assert(inputsOfFn('LEN') === 'STR' && inputsOfFn('CONCAT') === 'STR1,STR2' && inputsOfFn('LIMIT') === 'MN,IN,MX',
            `COMPILER: where the dialect's library and the bundled one have a function, the dialect's inputs count (${inputsOfFn('LEN')}; ${inputsOfFn('CONCAT')}; ${inputsOfFn('LIMIT')})`);
        assert(inputsOfFn('MEMCPY').toUpperCase() === 'DESTADDR,SRCADDR,N' && inputsOfFn('MEMSET').toUpperCase() === 'DESTADDR,FILLBYTE,N',
            'COMPILER: the memory functions take what the compiler\'s own library says');
        const fallback = ld.compilerProvidedNames(path.join(SCRATCH, 'nowhere', 'c.cjs'));
        assert(fallback.has('TON') && fallback.has('CONCAT'), 'COMPILER: without readable manifests the IEC list is the fallback');
        assert(ld.isConversionName('INT_TO_REAL') && ld.isConversionName('TO_DINT') && ld.isConversionName('TRUNC_INT') && !ld.isConversionName('F_TO_X'),
            'COMPILER: conversion functions are the compiler\'s');
    }

    // ── Gathering and declarations, from the synthetic project ─────────────────────────────────
    const project = buildSynthLibProject({ root: SCRATCH });
    const inputs = inputsOf(project);
    {
        const method = '<Method><Name>MSynText</Name><ReturnType>BOOL</ReturnType><Parameter><Name>v</Name><Type>INT</Type><BitSize>16</BitSize></Parameter><Parameter><Name>sKey</Name><Type ReferenceTo="true">STRING(80)</Type><BitSize>64</BitSize><Properties><Property><Name>ItemType</Name><Value>InOut</Value></Property></Properties></Parameter></Method>';
        const d = ld.parseTmcDeclarations(TMC.replace('<Method><Name>MSynReset</Name>', method + '<Method><Name>MSynReset</Name>')).decls.find((/** @type {any} */ x) => x.name === 'FB_SynAxis');
        assert(JSON.stringify(d.methods[0].params) === JSON.stringify([{ name: 'v', type: 'INT', scope: 'VAR_INPUT' }, { name: 'sKey', type: 'STRING(80)', scope: 'VAR_IN_OUT', anyConstant: true }]),
            `TMC: an in-out parameter is of the type itself, and whether it is a constant one is not known (${JSON.stringify(d.methods[0].params)})`);
    }
    const knowledge = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws] });
    assert(knowledge.hasSignatures && knowledge.stats.archives === 1 && knowledge.stats.tmcFiles === 1 && knowledge.namespaces.has('synmotion'),
        'GATHER: the dump at the workspace root, the archive, the .tmc and the namespace are read');
    assert(['t_synopaque', 'i_synitf', 'f_synarchiveonly', 'f_synotheronly', 'esynforward', 'csynmax'].every(n => knowledge.knownNames.has(n)),
        'GATHER: names come from the dump (types, interfaces, constants), the archive and the .tmc');
    assert(knowledge.decls.get('f_synotheronly').topLevel === false && knowledge.decls.get('f_synadd').topLevel === true,
        'GATHER: a dump library the project does not reference is not top-level');
    assert(knowledge.decls.get('fb_synaxis').ioComplete === true && knowledge.decls.get('fb_synaxis').methods.length === 1,
        'GATHER: a function block merges the dump\'s parameters (complete) with the .tmc\'s methods');
    assert(knowledge.virtualNamespaces.has('global') && !knowledge.namespaces.has('global'),
        'GATHER: the virtual GLOBAL namespace is known separately, never as a .plcproj namespace (the Update Library Definitions hint must not fire)');
    assert(knowledge.knownNames.has('st_syntypesystemonly') && knowledge.virtualNamespaces.has('syntmconly'),
        'GATHER: the .tmc\'s unnamespaced type names and its own Namespace attributes are harvested (R30 B1)');
    assert(knowledge.virtualNamespaces.has('mc') && knowledge.knownNames.has('mc_synthing'),
        'GATHER: a Tc3_GlobalTypes_MC title yields the virtual MC namespace and its symbols (R30 B2)');
    assert(knowledge.evidenceComplete === true, 'GATHER: the signature dump is complete namespace evidence (R30 C; a .tmc is not)');

    // Attribution (R13: what the generated C++ does not cover is named by library, as the .plcproj references it).
    assert(knowledge.libraryOf('FB_SynAxis') === 'Synthetic Motion Library' && knowledge.libraryOf('f_synadd') === 'Synthetic Motion Library'
        && knowledge.libraryOf('F_SynArchiveOnly') === 'Synthetic Motion Library' && knowledge.libraryOf('SynMotion') === 'Synthetic Motion Library'
        && knowledge.libraryOf('F_SynOtherOnly') === 'Synthetic Other Library' && knowledge.libraryOf('F_Nowhere') === '',
    'ATTRIB: a .tmc type, a dump function, an archive-only name and the namespace map to the .plcproj\'s library name; an unreferenced dump library keeps its title; an unknown name has none');
    assert(knowledge.spellingOf('F_SYNARCHIVEONLY') === 'F_SynArchiveOnly' && knowledge.spellingOf('FB_SYNAXIS') === 'FB_SynAxis' && knowledge.spellingOf('NOPE') === 'NOPE',
        'ATTRIB: the library\'s own spelling of an upper-cased compiler name');
    const prep = ld.prepareLibraryCheck({ projectDir: project.projectDir, roots: [project.ws], inputs, compilerPath: BUNDLED });
    assert(prep.declaredSymbols.some(d => d.name === 'FB_SynAxis' && d.kind === 'fb' && d.library === 'Synthetic Motion Library')
        && prep.declaredSymbols.some(d => d.name === 'GVL_SynConst' && d.kind === 'gvl') && prep.declaredSymbols.length === prep.extraFiles.length
        && JSON.stringify(prep.compilerSubstitutes) === JSON.stringify([{ name: 'TON', library: 'Synthetic Motion Library' }]),
    `ATTRIB: the check lists what it declared and the qualified names the compiler provides (${JSON.stringify(prep.compilerSubstitutes)})`);
    const text = prep.extraFiles.map(f => f.text).join('\n');
    const fileOf = (head) => prep.extraFiles.find(f => f.text.startsWith(head));
    assert(!!fileOf('FUNCTION F_SynAdd : DINT\nVAR_INPUT\n\tnA : DINT;\n\tnB : DINT;\nEND_VAR\nEND_FUNCTION'), 'DECL: a function with its inputs and return type, no body');
    assert(!!fileOf('FUNCTION F_SynDistance : LREAL\nVAR_INPUT\n\tstFrom : ST_SynPos;\n\tstTo : ST_SynPos;\nEND_VAR\nVAR_OUTPUT\n\tbValid : BOOL;\nEND_VAR'),
        'DECL: a function\'s further output is a VAR_OUTPUT, and a qualified parameter type is stripped');
    const axis = fileOf('FUNCTION_BLOCK FB_SynAxis') || { text: '' };
    assert(/VAR_INPUT\n\tbExecute : BOOL;\n\tfTarget : LREAL;\n\tsAxisName : T_SynName;\nEND_VAR\nVAR_OUTPUT\n\tbDone : BOOL;\n\teState : E_SynState;\nEND_VAR\nVAR_IN_OUT\n\tstPos : ST_SynPos;\nEND_VAR/.test(axis.text) &&
        /METHOD MSynReset : BOOL\nVAR_INPUT\n\tbHard : BOOL;\nEND_VAR\nEND_METHOD/.test(axis.text) && /PROPERTY nSynCount : DINT\nGET\nEND_GET\nEND_PROPERTY/.test(axis.text) &&
        /ACTION ActSynHome\nEND_ACTION/.test(axis.text) && /END_VAR\nVAR\n\tnInternal : DINT;\nEND_VAR\nMETHOD/.test(axis.text) && !/tSynSpan/.test(axis.text),
        'DECL: a function block with its parameters, its own variables (a derived block may use them; one of an unknown type is left out), a method, a property and an action — no body');
    assert(!!fileOf('TYPE ST_SynPose EXTENDS ST_SynPos :\nSTRUCT\n\tfAngle : LREAL;\nEND_STRUCT\nEND_TYPE'), 'DECL: a struct with EXTENDS');
    assert(!!fileOf('TYPE E_SynState :\n(eSynIdle := 0, eSynMoving := 1, eSynFault := 9) INT;\nEND_TYPE'), 'DECL: an enumeration with values and base type');
    assert(!!fileOf('TYPE E_SynDir :\n(eSynForward, eSynBackward);\nEND_TYPE'), 'DECL: the dump\'s enumeration (a self-typed global list)');
    assert(!!fileOf('TYPE T_SynName : STRING(31);\nEND_TYPE'), 'DECL: an alias');
    const gvlFile = prep.extraFiles.find(f => f.globalListName === 'GVL_SynConst');
    assert(!!gvlFile && gvlFile.text === 'VAR_GLOBAL CONSTANT\n\tcSynMax : DINT := 15;\n\tcSynGain : LREAL := 2.5;\nEND_VAR\nVAR_GLOBAL\n\tsSynBanner : STRING(20);\nEND_VAR\n',
        'DECL: a global list, named by its own name: the dump\'s constants with the .tmc\'s numeric values; a string value is not copied');
    assert(!text.includes(LEAK_MARKER) && !/\(\*|\/\/|'/.test(text), 'DECL: no library comment, documentation or string text in any declaration');
    assert(!/FUNCTION_BLOCK TON|FUNCTION CONCAT/.test(text) && prep.stats.skippedCompiler >= 1, 'CONFLICT: TON and CONCAT are the compiler\'s own — not redeclared');
    assert(!/FB_UserOwnName/.test(text) && prep.stats.skippedUser >= 1, 'CONFLICT: a name the project declares is not redeclared — the user\'s own wins');
    assert(!/F_SynLongTime|T_SynOpaque|I_SynItf|F_SynOtherOnly/.test(text) && prep.stats.unresolved >= 1,
        'DECL: a parameter of an unknown type, an opaque type, an interface, an unreferenced library — nothing is guessed');
    assert(!!fileOf('FUNCTION F_SynBounded : BOOL\nVAR_INPUT\n\taData : ARRAY [0..15] OF INT;\nEND_VAR\nEND_FUNCTION'),
        'DECL: an array bound that is a library constant is written as the constant\'s value (.tmc), so the function is declared');
    {
        // Undeclared uses, named and attributed through their owner (R13: the run's summary names them).
        const uses = prep.undeclaredUses([
            { message: "Undeclared variable 'TSYNSPAN'" }, { message: "Undeclared function 'F_SYNLONGTIME'" },
            { message: "Function block 'FB_SYNAXIS' has no member 'NSYNCOUNT'" }, { message: "'NINTERNAL' is an internal variable of FUNCTION_BLOCK 'FB_SYNAXIS' and cannot be accessed from outside" },
            { message: "Undeclared variable 'TSYNSPAN'" }, { message: 'CASE selector must be an integer, bit, or enum type, got T_SYNOPAQUE' },
            { message: "Undefined type 'GLOBAL.T_SynGlobal' in PROGRAM 'P'" },
            { message: "Undeclared variable 'F_NOWHERE'" }].map(d => ({ severity: 'error', ...d })));
        const lib = 'Synthetic Motion Library';
        assert(JSON.stringify(uses) === JSON.stringify([{ name: 'FB_SynAxis.tSynSpan', library: lib }, { name: 'F_SynLongTime', library: lib },
            { name: 'FB_SynAxis.nSynCount', library: lib }, { name: 'FB_SynAxis.nInternal', library: lib }, { name: 'T_SynGlobal', library: '' }]),
        `ATTRIB: an undeclared use is named in the library's spelling, a member through its owner (an inherited one found by its name), a missed qualifier as its bare symbol, once; cascades and an error the filter keeps are left out (${JSON.stringify(uses)})`);
    }
    assert(prep.extraFiles.every(f => /^lib-\d+\.st$/.test(f.name)) && new Set(prep.extraFiles.map(f => f.name)).size === prep.extraFiles.length,
        'DECL: one file per declaration, named so no stem can be a project identifier');

    // Dependencies only: an unreferenced library's type is declared when a declared one needs it.
    {
        const k = { ...knowledge, decls: new Map(knowledge.decls) };
        k.decls.set('fb_synneedsother', { kind: 'fb', name: 'FB_SynNeedsOther', origin: 'sig', topLevel: true, ioComplete: true, io: [{ name: 'stO', type: 'ST_SynOtherOnly', scope: 'VAR_INPUT' }] });
        k.decls.set('st_synotheronly', { kind: 'struct', name: 'ST_SynOtherOnly', origin: 'sig', topLevel: false, members: [{ name: 'n', type: 'INT' }] });
        const set = ld.buildDeclarations(k, { texts: ['x : FB_SynNeedsOther; y : ST_SynOtherOnly;'], userNames: new Set(), compilerNames: ld.compilerProvidedNames(BUNDLED) });
        assert(set.declared.has('fb_synneedsother') && set.declared.has('st_synotheronly'), 'DECL: a type another declaration needs is declared with it');
        const alone = ld.buildDeclarations(k, { texts: ['y : ST_SynOtherOnly;'], userNames: new Set(), compilerNames: new Set() });
        assert(!alone.declared.has('st_synotheronly'), 'DECL: the same type, referenced on its own, is not (its library is not the project\'s)');
        const conflicted = ld.buildDeclarations(k, { texts: ['x : FB_SynNeedsOther;'], userNames: new Set(['st_synotheronly']), compilerNames: new Set() });
        assert(!conflicted.declared.has('fb_synneedsother'), 'CONFLICT: a declaration that needs a type the project redefines is dropped');
        // A FUNCTION named like a type (the standard library's LTIME() clock) is no type: a library
        // declaration of that type stays unwritten, while a manifest's types and FBs do resolve.
        const fakeCompiler = path.join(SCRATCH, 'fake-compiler', 'c.cjs');
        fs.mkdirSync(path.join(path.dirname(fakeCompiler), 'libs'), { recursive: true });
        fs.writeFileSync(path.join(path.dirname(fakeCompiler), 'libs', 'k.stlib'), JSON.stringify({ manifest: {
            functions: [{ name: 'T_SynMissing' }], functionBlocks: [{ name: 'FB_KFb' }], types: [{ name: 'T_KType' }], globals: [{ name: 'gK' }] } }));
        const kNames = ld.compilerProvidedNames(fakeCompiler);
        const kTypes = ld.compilerProvidedTypeNames(fakeCompiler);
        assert(kNames.has('T_SYNMISSING') && !kTypes.has('T_SYNMISSING') && !kTypes.has('GK') && kTypes.has('FB_KFB') && kTypes.has('T_KTYPE') && kTypes.has('DINT'),
            'COMPILER: a manifest FUNCTION or global is a compiler name but not a type; its types and FBs are both');
        assert(!ld.compilerProvidedTypeNames(BUNDLED).has('LEN') && ld.compilerProvidedTypeNames(BUNDLED).has('LTIME'), 'COMPILER: a bundled function is no type; LTIME is one');
        k.decls.set('f_synltimein', { kind: 'function', name: 'F_SynLtimeIn', origin: 'sig', topLevel: true, ioComplete: true, returnType: 'BOOL', io: [{ name: 'tIn', type: 'T_SynMissing', scope: 'VAR_INPUT' }] });
        k.decls.set('f_synktypein', { kind: 'function', name: 'F_SynKTypeIn', origin: 'sig', topLevel: true, ioComplete: true, returnType: 'BOOL', io: [{ name: 'k', type: 'T_KType', scope: 'VAR_INPUT' }] });
        const lt = ld.buildDeclarations(k, { texts: ['F_SynLtimeIn F_SynKTypeIn'], userNames: new Set(), compilerNames: kNames, compilerTypes: kTypes });
        assert(!lt.declared.has('f_synltimein') && lt.declared.has('f_synktypein'),
            'DECL: a FUNCTION does not make a library declaration typed with its name resolve; a manifest type does');
        const shadow = ld.buildDeclarations(knowledge, { texts: ['GVL_SynConst'], userNames: new Set(['csyngain']), compilerNames: new Set() });
        const list = shadow.files.find(f => f.globalListName === 'GVL_SynConst');
        assert(!!list && /cSynMax/.test(list.text) && !/cSynGain/.test(list.text), 'CONFLICT: a global the project declares itself is left out of a library list');
        // R30 B1: a referenced type-system-only type is declared (no .TcDUT exists for it).
        const ts = ld.buildDeclarations(knowledge, { texts: ['x : ST_SynTypeSystemOnly;'], userNames: new Set(), compilerNames: new Set() });
        const tsFile = ts.files.find(f => /TYPE ST_SynTypeSystemOnly/.test(f.text));
        assert(ts.declared.has('st_syntypesystemonly') && !!tsFile && /nValue : DINT;/.test(tsFile.text),
            'DECL: a referenced unnamespaced type-system-only type is declared (R30 B1)');
        const owned = ld.buildDeclarations(knowledge, { texts: ['x : ST_SynTypeSystemOnly;'], userNames: new Set(['st_syntypesystemonly']), compilerNames: new Set() });
        assert(!owned.declared.has('st_syntypesystemonly'), 'CONFLICT: a type the project\'s sources own is never redeclared from the .tmc');
    }

    // Many declarations: grouped so the command line stays short; every one still written.
    {
        const decls = new Map();
        const names = [];
        for (let i = 0; i < 700; i++) {
            const name = `ST_SynMany${i}`;
            names.push(name);
            decls.set(name.toLowerCase(), { kind: 'struct', name, origin: 'tmc', topLevel: true, members: [{ name: 'n', type: 'INT' }] });
        }
        const set = ld.buildDeclarations({ ...knowledge, decls }, { texts: [names.join(' ')], userNames: new Set(), compilerNames: new Set() });
        const all = set.files.map(f => f.text).join('\n');
        assert(set.files.length <= ld.MAX_DECLARATION_FILES && set.declared.size === 700 && names.every(n => all.includes(`TYPE ${n} :`)),
            `DECL: 700 declarations go into ${set.files.length} file(s) (at most ${ld.MAX_DECLARATION_FILES}), none lost`);
    }

    // ── Qualifiers ─────────────────────────────────────────────────────────────────────────────
    {
        const ns = new Set(['synmotion', 'tc2_standard']);
        const src = "a : SynMotion.FB_X; b := SynMotion . F_Y(1); c := s.SynMotion.z; (* SynMotion.T *) d := 'SynMotion.Q'; e : Tc2_Standard.TON; f := SynMotion..x;";
        const out = ld.stripQualifiers(src, ns, new Set());
        assert(out.text.length === src.length && out.count === 3, `QUAL: three qualifiers blanked, length kept (${out.count})`);
        assert(out.text.includes('a :           FB_X;') && out.text.includes('b :=             F_Y(1);') && out.text.includes('e :              TON;'),
            'QUAL: `Ns.X` becomes spaces + `X` — every column after it is unchanged');
        assert(out.text.includes('s.SynMotion.z') && out.text.includes('(* SynMotion.T *)') && out.text.includes("'SynMotion.Q'") && out.text.includes('SynMotion..x'),
            'QUAL: a member access, a comment, a string and a range are left alone');
        assert(ld.stripQualifiers(src, ns, new Set(['synmotion'])).text.includes('a : SynMotion.FB_X'), 'QUAL: a head the project declares itself is not a qualifier');
        assert(JSON.stringify(out.uses) === JSON.stringify([{ namespace: 'SynMotion', name: 'FB_X' }, { namespace: 'SynMotion', name: 'F_Y' }, { namespace: 'Tc2_Standard', name: 'TON' }]),
            `QUAL: each stripped qualifier is reported with the name it qualified (${JSON.stringify(out.uses)})`);
        const main = prep.inputs.find(i => /MAIN/.test(i.filePath));
        const orig = inputs.find(i => /MAIN/.test(i.filePath));
        assert(main.unit !== orig.unit && orig.unit.stText.includes('SynMotion.FB_SynAxis') && !main.unit.stText.includes('SynMotion.') &&
            main.unit.lines.length === orig.unit.lines.length && main.unit.lines.every((l, i) => l.length === orig.unit.lines[i].length),
            'QUAL: the run gets a blanked copy of the unit (same lines, same lengths); the original is unchanged');
        // Virtual namespaces (TwinCAT's GLOBAL) are stripped like a .plcproj namespace.
        const onlyVirtual = new Set(['global']);
        const gsrc = 'x : GLOBAL.T_SynGlobal; y := GLOBAL.F_Syn(1);';
        const gout = ld.stripQualifiers(gsrc, new Set(), new Set(), onlyVirtual);
        assert(gout.text.length === gsrc.length && gout.count === 2 && !gout.text.includes('GLOBAL.') &&
            gout.text.includes('T_SynGlobal') && gout.text.includes('F_Syn(1)') &&
            JSON.stringify(gout.uses) === JSON.stringify([{ namespace: 'GLOBAL', name: 'T_SynGlobal' }, { namespace: 'GLOBAL', name: 'F_Syn' }]),
            `QUAL: a virtual namespace qualifier is blanked, length kept, and reported like a library one (${JSON.stringify(gout.uses)})`);
        // The guard: a name the unit declares itself is a variable, never a qualifier.
        const shadowSrc = 'PROGRAM MAIN\r\nVAR\r\n\tglobal : ST_SynPos;\r\nEND_VAR\r\nglobal.fX := 1.0;';
        const shadow = ld.stripQualifiers(shadowSrc, new Set(), new Set(), onlyVirtual);
        assert(shadow.count === 0 && shadow.text === shadowSrc,
            'QUAL: a unit\'s own variable named global is not mistaken for the namespace (no over-strip)');
        const lowerSrc = 'var global : ST_SynPos;\r\nglobal.fX := 1.0;';
        const lower = ld.stripQualifiers(lowerSrc, new Set(), new Set(), onlyVirtual);
        assert(lower.count === 0 && lower.text === lowerSrc,
            'QUAL: a lowercase `var` keyword with the name on the same line still declares it');
        const extSrc = 'VAR_EXTERNAL global : ST_SynPos;\r\nglobal.fX := 1.0;';
        const ext = ld.stripQualifiers(extSrc, new Set(), new Set(), onlyVirtual);
        assert(ext.count === 0 && ext.text === extSrc,
            'QUAL: VAR_EXTERNAL declares the name too, so it is not blanked');
        // A range's second dot is not a member access: the head before `Name` is still a qualifier.
        const arrSrc = 'aBuf : ARRAY [0..GLOBAL.cSynMax] OF INT;';
        const arr = ld.stripQualifiers(arrSrc, new Set(), new Set(), onlyVirtual);
        assert(arr.count === 1 && arr.text.length === arrSrc.length && /ARRAY \[0\.\.\s+cSynMax\]/.test(arr.text),
            'QUAL: an ARRAY bound\'s `..GLOBAL.cX` is stripped, not read as a member access');
    }

    // ── The virtual GLOBAL namespace through a whole check ──────────────────────────────────────
    {
        const g = buildSynthLibProject({ root: SCRATCH, edit: (name, o) => (name === 'MAIN'
            ? { decl: o.decl.replace('\r\nEND_VAR', '\r\n\tstGlobal : GLOBAL.T_SynGlobal;\r\nEND_VAR'), impl: o.impl }
            : o) });
        const gInputs = inputsOf(g);
        const gp = ld.prepareLibraryCheck({ projectDir: g.projectDir, roots: [g.ws], inputs: gInputs, compilerPath: BUNDLED });
        const checked = gp.inputs.find(i => /MAIN/.test(i.filePath));
        const original = gInputs.find(i => /MAIN/.test(i.filePath));
        assert(!!checked && !/GLOBAL\./.test(checked.unit.stText) && /\bstGlobal :\s+T_SynGlobal;/.test(checked.unit.stText) &&
            checked.unit.stText.length === original.unit.stText.length && original.unit.stText.includes('GLOBAL.T_SynGlobal'),
            'QUAL: prepareLibraryCheck blanks GLOBAL in the checked copy, keeps every column, and leaves the original alone');
        g.cleanup();
    }

    // ── The filter ─────────────────────────────────────────────────────────────────────────────
    {
        const f = ld.createLibraryFilter({
            knownNames: new Set(['f_synadd', 't_synopaque', 'csynmax', 'nsyncount', 'ftarget', 'fb_userownname']),
            userNames: new Set(['fb_userownname']), owners: new Set(['fb_synaxis']), globalLists: new Set(['gvl_synconst']), partialIo: new Set(['fb_synaxis'])
        });
        const e = (message, severity = 'error') => ({ severity, message });
        const cases = [
            [e("Undeclared function 'F_SYNADD'"), true, 'an undeclared library function'],
            [e("Undeclared variable 'CSYNMAX'"), true, 'an undeclared library constant'],
            [e("Undefined type 'T_SYNOPAQUE' in PROGRAM 'P'"), true, 'an undefined library type'],
            [e("The bounds of an ARRAY must be integer constants: 'CSYNMAX' is not a constant"), true, 'a library constant with no value in an array bound'],
            [e("Function block 'FB_SYNAXIS' has no member 'NSYNCOUNT'"), true, 'a known member missing from a library FB declared partially'],
            [e("Function block 'FB_SYNAXIS' has no method 'NSYNCOUNT'"), true, 'a known method missing likewise'],
            [e('FB_SYNAXIS has no input or output named FTARGET'), true, 'a known parameter missing from a .tmc-only parameter list'],
            [e("'CSYNMAX' is not a variable of global variable list 'GVL_SynConst'"), true, 'a known global missing from a library list'],
            [e("'NSYNCOUNT' is an internal variable of FUNCTION_BLOCK 'FB_SYNAXIS' and cannot be accessed from outside"), true, 'a library FB\'s own variable read from outside'],
            [e("'NSYNCOUNT' is an internal variable of FUNCTION_BLOCK 'FB_USER' and cannot be accessed from outside"), false, 'a user FB\'s own variable read from outside'],
            [e("Undeclared variable 'NSUMM'"), false, 'a user typo (no library knows the name)'],
            [e("Undeclared function 'F_SYNADDD'"), false, 'a typo of a library function'],
            [e("Undefined type 'FB_USEROWNNAME' in PROGRAM 'P'"), false, 'a name the project declares, even if a library knows it'],
            [e("Undeclared variable 'CSYNMAX'", 'warning'), false, 'a warning'],
            [e("Function block 'FB_SYNAXIS' has no member 'BTYPO'"), false, 'an unknown member of a library FB'],
            [e("Function block 'FB_USER' has no member 'NSYNCOUNT'"), false, 'a member of a type this run did not declare'],
            [e("'CSYNMAX' is not a variable of global variable list 'GVL_User'"), false, 'a global of the user\'s list'],
            [e("Cannot assign ST_B to parameter 'A' of type ST_A"), false, 'a type error']
        ];
        const all = cases.map(c => c[0]);
        const dropped = f.select(all);
        for (const [d, want, label] of cases) assert(dropped.has(d) === want, `FILTER: ${want ? 'drops' : 'keeps'} ${label}`);
        const cascade = e('CASE selector must be an integer, bit, or enum type, got T_SYNOPAQUE');
        assert(f.select([cascade]).size === 0 && f.select([e("Undefined type 'T_SYNOPAQUE' in PROGRAM 'P'"), cascade]).has(cascade),
            'FILTER: a "got X" cascade is dropped only together with the dropped error it follows from');
    }

    // ── FB_init: the init arguments of a library block's declaration ─────────────────────────────
    {
        const user = [
            'FUNCTION_BLOCK FB_UserOwnName EXTENDS FB_SynLogger', 'FUNCTION_BLOCK FB_UserPlain', 'FUNCTION_BLOCK FB_UserChild EXTENDS FB_UserPlain',
            'FUNCTION_BLOCK FB_UserSized EXTENDS SynMotion.FB_SynSized', 'FUNCTION_BLOCK FB_UserGone EXTENDS FB_NoSuchBlock',
            'FUNCTION_BLOCK FB_UserInit EXTENDS FB_SynLogger\r\nMETHOD PUBLIC FB_init : BOOL\r\nVAR_INPUT\r\n\tnMine : INT;\r\nEND_VAR\r\nEND_METHOD',
            'FUNCTION_BLOCK FB_UserInitChild EXTENDS FB_UserInit',
            'FUNCTION_BLOCK FB_UserInitSized EXTENDS FB_SynSized\r\nMETHOD FB_init : BOOL\r\nVAR_INPUT\r\n\tnSize : UDINT;\r\nEND_VAR\r\nEND_METHOD',
            'FUNCTION_BLOCK FB_UserReset EXTENDS FB_SynLogger\r\n// METHOD FB_init\r\nMETHOD FB_initialise : BOOL\r\nEND_METHOD'
        ];
        const p = buildSynthLibProject({ root: SCRATCH, signatures: withFbInit, edit: (name, o) => {
            if (name === 'MAIN') return { decl: o.decl.replace('\r\nEND_VAR', '\r\n\tfbSized : FB_SynSized(nSize := 8, itfSink := 0);\r\nEND_VAR'), impl: o.impl };
            return name === 'FB_UserOwnName' ? { decl: user.join('\r\nEND_FUNCTION_BLOCK\r\n'), impl: '' } : o;
        } });
        const k = ld.gatherLibraryKnowledge({ projectDir: p.projectDir, roots: [p.ws] });
        const names = (/** @type {string} */ block) => k.decls.get(block).methods.map(m => `${m.name}(${m.params.map(x => x.name).join(',')})`).join(';');
        assert(names('fb_synsized') === 'FB_init(bInitRetains,bInCopyCode,nSize,itfSink)', `FB_INIT: the dump's FB_init is a method of the block (${names('fb_synsized')})`);
        assert(names('fb_synaxis') === 'MSynReset(bHard);FB_init(bInitRetains,bInCopyCode,nAxisId)', `FB_INIT: it joins the .tmc's methods (${names('fb_synaxis')})`);
        assert(names('fb_synlogger') === '', 'FB_INIT: a block the dump gives none for has none');
        const check = ld.prepareLibraryCheck({ projectDir: p.projectDir, roots: [p.ws], inputs: inputsOf(p), compilerPath: BUNDLED });
        const sized = (check.extraFiles.find(f => /FUNCTION_BLOCK FB_SynSized/.test(f.text)) || { text: '' }).text;
        assert(sized.includes('METHOD FB_init : BOOL\nVAR_INPUT\n\tbInitRetains : BOOL;\n\tbInCopyCode : BOOL;\n\tnSize : UDINT;\nEND_VAR\nEND_METHOD'),
            `FB_INIT: it is declared with the inputs whose types resolve; an interface input is left out, never guessed (${JSON.stringify(sized)})`);

        const none = (/** @type {string} */ b) => `'${b}' has no FB_init method to take init arguments`;
        const noInput = (/** @type {string} */ b, /** @type {string} */ i) => `'${b}' has no FB_init input '${i}'`;
        const cases = [
            [none('FB_SynLogger'), true, 'a library block whose FB_init nothing here gives'],
            [none('FB_UserOwnName'), true, 'a project block that extends such a block'],
            [none('FB_UserPlain'), false, 'a project block with no FB_init'],
            [none('FB_UserChild'), false, 'a project block that extends one'],
            [none('FB_UserGone'), true, 'a project block whose base is unknown (its own error stays)'],
            [none('FB_Nowhere'), false, 'a block no source knows'],
            [noInput('FB_SynSized', 'ITFSINK'), true, 'an input the dump gives but no declaration could be written for'],
            [noInput('FB_UserSized', 'ITFSINK'), true, 'the same input through a project block that extends it'],
            [noInput('FB_SynSized', 'NSICE'), false, 'a wrong argument name of a block whose FB_init is known'],
            [noInput('FB_UserSized', 'NSICE'), false, 'the same through a project block that extends it'],
            [noInput('FB_UserOwnName', 'NLIB'), true, 'an input that may be the unknown FB_init\'s of the library base'],
            [noInput('FB_UserPlain', 'NSICE'), false, 'a wrong argument name of a project block'],
            [noInput('FB_UserInit', 'NMIEN'), false, 'a wrong argument name of a project block with its own FB_init, whose library base has an unknown one'],
            [noInput('FB_UserInitChild', 'NMIEN'), false, 'the same through a project block that extends it'],
            [noInput('FB_UserInitSized', 'ITFSINK'), false, 'an input of the library base that the project block\'s own FB_init leaves out'],
            [none('FB_UserReset'), true, 'a project block with another method, and FB_init only in a comment'],
            ['Cannot assign STRING to UDINT', false, 'a wrong argument type'],
            ["Undefined type 'T_SynOpaque' in PROGRAM 'MAIN'", true, 'an undefined library type'],
            ["Init arguments need a FUNCTION_BLOCK instance, but 'fb' is of type 'T_SYNOPAQUE'", true, 'init arguments of that undefined type'],
            ["Init arguments need a FUNCTION_BLOCK instance, but 'fb' is of type 'ST_MINE'", false, 'init arguments of a type that is no block']
        ].map(([message, drop, what]) => ({ d: { severity: 'error', message }, drop, what }));
        const dropped = check.filter.select(cases.map(c => c.d));
        for (const c of cases) assert(dropped.has(c.d) === c.drop, `FB_INIT: ${c.drop ? 'filtered' : 'kept'} — ${c.what}`);
        const uses = check.undeclaredUses(cases.filter(c => c.drop && /FB_init/.test(String(c.d.message))).map(c => /** @type {{severity: string, message: string}} */ (c.d)));
        assert(uses.some(u => u.name === 'FB_SynLogger.FB_init' && u.library === 'Synthetic Motion Library') && uses.filter(u => u.name === 'FB_SynSized.FB_init').length === 1
            && !uses.some(u => /^FB_UserOwnName|^FB_UserSized/.test(u.name)),
        `FB_INIT: the summary names the library block's FB_init, once (${JSON.stringify(uses)})`);

        // An FB_init its base has too is declared again: its own inputs are what a declaration passes
        const derived = new Map(k.decls);
        derived.set('fb_synsizedmore', { kind: 'fb', name: 'FB_SynSizedMore', origin: 'tmc', topLevel: true, ioComplete: true, io: [], extendsType: 'FB_SynSized',
            methods: [{ name: 'FB_init', returnType: 'BOOL', params: [{ name: 'nMore', type: 'INT', scope: 'VAR_INPUT' }] }] });
        const more = ld.buildDeclarations({ ...k, decls: derived }, { texts: ['x : FB_SynSizedMore;'], userNames: new Set(), compilerNames: new Set() });
        assert(more.files.some(f => /FB_SynSizedMore EXTENDS FB_SynSized\nMETHOD FB_init : BOOL\nVAR_INPUT\n\tnMore : INT;/.test(f.text)), 'FB_INIT: a derived library block keeps its own FB_init');
        p.cleanup();

        // Two libraries with a block of one name: neither FB_init is known to be the one meant
        const twice = buildSynthLibProject({ root: SCRATCH, signatures: (xml) => withFbInit(xml).replace('<TypeSignature type="Function"><Name>F_SynOtherOnly</Name>',
            '<TypeSignature type="FunctionBlock"><Name>FB_SynSized</Name></TypeSignature>$&') });
        const both = ld.gatherLibraryKnowledge({ projectDir: twice.projectDir, roots: [twice.ws] });
        assert(both.decls.get('fb_synsized').methods.length === 0, 'FB_INIT: a block two libraries declare has no known FB_init');
        twice.cleanup();

        // Only an entry of the library the project references for the block says what its FB_init is
        const OTHER = '<TypeSignature type="Function"><Name>F_SynOtherOnly</Name>';
        const MOTION = /<Library>\s*<LibraryName>Synthetic Motion Library[\s\S]*?<\/Library>/;
        const foreign = (/** @type {string} */ block) => `<TypeSignature type="FunctionBlock"><Name>${block}</Name><TcToolkitFbInit><InitInput><Name>nOther</Name><DataType>INT</DataType></InitInput></TcToolkitFbInit></TypeSignature>`;
        const again = (/** @type {(library: string) => string} */ change) => (/** @type {string} */ xml) => withFbInit(xml).replace(MOTION, (lib) => lib + change(lib));
        const older = (/** @type {string} */ lib) => lib.replace('9.9.9.9', '1.0.0.0');
        const noSize = (/** @type {string} */ lib) => lib.replace(/<InitInput><Name>nSize<\/Name>.*?<\/InitInput>/, '');
        const noInit = (/** @type {string} */ lib) => lib.replace(/<TcToolkitFbInit>.*?<\/TcToolkitFbInit>/g, '');
        const initOf = (/** @type {(xml: string) => string} */ signatures, /** @type {string} */ block, version = '*') => {
            const q = buildSynthLibProject({ root: SCRATCH, signatures });
            try {
                const plcproj = path.join(q.projectDir, 'SynProj_PLC.plcproj');
                fs.writeFileSync(plcproj, fs.readFileSync(plcproj, 'utf8').replace('Library, * (', `Library, ${version} (`));
                const d = ld.gatherLibraryKnowledge({ projectDir: q.projectDir, roots: [q.ws] }).decls.get(block);
                const init = d && (d.methods || []).find(m => m.name === 'FB_init');
                return init ? init.params.map(x => x.name).slice(-2).join() : 'unknown';
            } finally { q.cleanup(); }
        };
        const firstForeign = (/** @type {string} */ xml) => { const x = withFbInit(xml).replace(OTHER, foreign('FB_SynAxis') + '$&'); const lib = (MOTION.exec(x) || [''])[0]; return x.replace(lib, '').replace('</LibrarySignatures>', lib + '</LibrarySignatures>'); };
        /** @type {Array<[(xml: string) => string, string, string, string, string?]>} */
        const attributed = [
            [xml => xml.replace(OTHER, foreign('FB_SynAxis') + '$&'), 'fb_synaxis', 'unknown', 'a .tmc block gets none from a library the project does not reference'],
            [xml => xml.replace(MOTION, '').replace(OTHER, foreign('FB_SynAxis') + '$&'), 'fb_synaxis', 'unknown', 'nor when its own library is not in the dump'],
            [xml => withFbInit(xml).replace(OTHER, foreign('FB_SynAxis') + '$&'), 'fb_synaxis', 'bInCopyCode,nAxisId', 'it keeps that of its own library beside such an entry'],
            [firstForeign, 'fb_synaxis', 'bInCopyCode,nAxisId', 'in either order'],
            [xml => xml.replace(OTHER, foreign('FB_SynElsewhere') + '$&'), 'fb_synelsewhere', 'unknown', 'a block only an unreferenced library has gets none'],
            [again(lib => older(noSize(lib))), 'fb_synsized', 'unknown', 'two versions whose FB_init differ leave it unknown'],
            [again(older), 'fb_synsized', 'nSize,itfSink', 'two versions with the same FB_init give it'],
            [again(lib => older(noInit(lib))), 'fb_synsized', 'unknown', 'two versions of which one gives none leave it unknown'],
            [again(noInit), 'fb_synsized', 'nSize,itfSink', 'an entry of the same version without it says nothing'],
            [again(lib => older(noSize(lib))), 'fb_synsized', 'nSize,itfSink', 'the version the project pins decides', '9.9.9.9'],
            [again(lib => older(noSize(lib))), 'fb_synsized', 'bInCopyCode,itfSink', 'whichever it is', '1.0.0.0'],
            [withFbInit, 'fb_synsized', 'unknown', 'a dump without the pinned version leaves it unknown', '2.0.0.0']
        ];
        for (const [signatures, block, want, what, version] of attributed) {
            const got = initOf(signatures, block, version);
            assert(got === want, `FB_INIT: ${what} (${got})`);
        }
    }

    // ── A project block's own mistake with a library interface ───────────────────────────────────────
    {
        const f2 = ld.createLibraryFilter({ knownNames: new Set(['i_synitf', 'p']), userNames: new Set(['fb_user']), owners: new Set(), globalLists: new Set(), olderInterface: () => true });
        const kept = { severity: 'error', message: "FUNCTION_BLOCK 'FB_User' implements 'I_SynItf' but its property 'P' is PRIVATE, an interface's is PUBLIC" };
        const lacks = { severity: 'error', message: "FUNCTION_BLOCK 'FB_User' implements 'I_SynItf' but does not provide property 'P'" };
        const inherits = { severity: 'error', message: "FUNCTION_BLOCK 'FB_User' implements 'I_SynItf' but does not provide method 'P': the one it inherits is PRIVATE, an interface's is PUBLIC" };
        const gone = f2.select([kept, lacks, inherits]);
        assert(!gone.has(kept) && !gone.has(inherits) && gone.has(lacks), 'FILTER: a property or method that is there but PRIVATE stays an error, one an older interface asks for does not');
    }

    // ── The filter's belt-and-braces split for a qualifier the stripper missed ───────────────────
    {
        const sf = ld.createLibraryFilter({
            knownNames: new Set(['t_synglobal', 'csynmax', 'f_synadd']), userNames: new Set(['fb_userownname']),
            owners: new Set(), globalLists: new Set(), namespaces: new Set(['global', 'synmotion'])
        });
        const e = (message) => ({ severity: 'error', message });
        const split = e("Undefined type 'GLOBAL.T_SynGlobal' in PROGRAM 'P'");
        const unknownHead = e("Undefined type 'Other.T_SynGlobal' in PROGRAM 'P'");
        const unknownTail = e("Undefined type 'GLOBAL.Typo' in PROGRAM 'P'");
        const userOwned = e("Undefined type 'GLOBAL.FB_UserOwnName' in PROGRAM 'P'");
        const dropped = sf.select([split, unknownHead, unknownTail, userOwned]);
        assert(dropped.has(split) && !dropped.has(unknownHead) && !dropped.has(unknownTail) && !dropped.has(userOwned),
            'FILTER: a GLOBAL-qualified name is dropped when its tail is a known library name; an unknown head, an unknown tail and a user name stay');
        const cascade = e('CASE selector must be an integer, bit, or enum type, got T_SYNGlobal');
        assert(sf.select([split, cascade]).has(cascade),
            'FILTER: a cascade after a split undefined-type matches the bare tail');
        assert(sf.select([e("The bounds of an ARRAY must be integer constants: 'GLOBAL.cSynMax' is not a constant"),
            e("Undeclared variable 'GLOBAL.cSynMax'")]).size === 2,
            'FILTER: a qualified known constant is dropped for both message shapes');
    }

    // ── R30 D/C: unverified is Information, a proved-wrong head is an error ──────────────────────
    {
        const dProject = buildSynthLibProject({ root: SCRATCH, edit: (name, o) => (name === 'MAIN' ? {
            decl: o.decl.replace('\r\nEND_VAR', '\r\n\tstUnknown : GLOBAL.T_SynUnknown;\r\nEND_VAR'), impl: o.impl
        } : o) });
        const dInputs = inputsOf(dProject);
        const dp = ld.prepareLibraryCheck({ projectDir: dProject.projectDir, roots: [dProject.ws], inputs: dInputs, compilerPath: BUNDLED });
        const info = [{ severity: 'error', message: "Undefined type 'T_SynUnknown' in PROGRAM 'P'" }];
        dp.reclassify(info);
        assert(info[0].severity === 'information' && /could not be verified here/.test(info[0].message) &&
            /stub pack|Update Library Definitions/.test(info[0].message),
            `D: a known head (GLOBAL) with an unverified type is Information, with the remedy in its message (${info[0].severity})`);
        const cascadeInfo = [
            { severity: 'error', message: "Undefined type 'T_SynUnknown' in PROGRAM 'P'" },
            { severity: 'error', message: 'CASE selector must be an integer, bit, or enum type, got T_SYNUNKNOWN' }
        ];
        dp.reclassify(cascadeInfo);
        assert(cascadeInfo.every(d => d.severity === 'information'),
            'D: a cascade after a softened type is Information too, not a second error');
        const strictP = ld.prepareLibraryCheck({
            projectDir: dProject.projectDir, roots: [dProject.ws], inputs: dInputs, compilerPath: BUNDLED, strictLibraryTypes: true
        });
        const strictInfo = [{ severity: 'error', message: "Undefined type 'T_SynUnknown' in PROGRAM 'P'" }];
        strictP.reclassify(strictInfo);
        assert(strictInfo[0].severity === 'error', 'D: strictLibraryTypes keeps the same name an error');
        // C: the signature dump (complete evidence) proves a nonsense head wrong, so it stays an error.
        const nonsense = [{ severity: 'error', message: "Undefined type 'Nonsense.Typo' in PROGRAM 'P'" }];
        dp.reclassify(nonsense);
        assert(nonsense[0].severity === 'error', 'C: a nonsense head with complete evidence stays an error');
        // An ordinary unqualified typo is never softened, and an expression member access is left alone.
        const typo = [{ severity: 'error', message: "Undeclared variable 'NSUMM'" }];
        dp.reclassify(typo);
        assert(typo[0].severity === 'error' && typo[0].message === "Undeclared variable 'NSUMM'",
            'D: an unqualified typo is never reclassified');
        // The no-XAE rule: no dump, no .tmc, no installed store — absence of evidence is not evidence
        // of absence, so even a nonsense head is Information, never an error.
        const bareKnowledge = {
            decls: new Map(), knownNames: new Set(), namespaces: new Set(), virtualNamespaces: new Set(['global']),
            hasSignatures: false, evidenceComplete: false, libraryOf: () => '', spellingOf: (n) => n,
            stats: { archives: 0, archiveNames: 0, signatureFiles: 0, tmcFiles: 0, ms: 0 }
        };
        const bareInput = {
            filePath: path.join(SCRATCH, 'NoXae.TcPOU'), name: '1.st',
            unit: { stText: 'PROGRAM P\r\nVAR\r\n\tstX : Nonsense.Typo;\r\nEND_VAR', lines: ['PROGRAM P', 'VAR', '\tstX : Nonsense.Typo;', 'END_VAR'], rootName: 'P', rootType: 'PROGRAM', globalListName: null },
            parsed: null
        };
        const np = ld.prepareLibraryCheck({ projectDir: SCRATCH, roots: [], inputs: [bareInput], compilerPath: BUNDLED, knowledge: bareKnowledge });
        const noEvidence = [{ severity: 'error', message: "Undefined type 'Nonsense.Typo' in PROGRAM 'P'" }];
        np.reclassify(noEvidence);
        assert(noEvidence[0].severity === 'information', 'D: no complete namespace list (no XAE) makes an unknown head Information, never an error');
        const strictNoEvidence = ld.prepareLibraryCheck({
            projectDir: SCRATCH, roots: [], inputs: [bareInput], compilerPath: BUNDLED, knowledge: bareKnowledge, strictLibraryTypes: true
        });
        const noEvidenceStrict = [{ severity: 'error', message: "Undefined type 'Nonsense.Typo' in PROGRAM 'P'" }];
        strictNoEvidence.reclassify(noEvidenceStrict);
        assert(noEvidenceStrict[0].severity === 'information', 'D: strict mode does not turn absence of evidence into an error either (no-XAE rule)');
        // A `.tmc` alone is NOT complete evidence (amended 2026-12-15): a type added after the last
        // XAE build must not become a false error.
        const tmcOnlyProject = buildSynthLibProject({ root: SCRATCH, withDump: false, edit: (name, o) => (name === 'MAIN' ? {
            decl: o.decl.replace('\r\nEND_VAR', '\r\n\tstTmcOnly : Nonsense.Typo;\r\nEND_VAR'), impl: o.impl
        } : o) });
        const tmcOnly = ld.prepareLibraryCheck({
            projectDir: tmcOnlyProject.projectDir, roots: [tmcOnlyProject.ws], inputs: inputsOf(tmcOnlyProject), compilerPath: BUNDLED
        });
        assert(tmcOnly.hasSignatures === false, 'D: the fixture has a .tmc but no signature dump');
        const tmcOnlyDiag = [{ severity: 'error', message: "Undefined type 'Nonsense.Typo' in PROGRAM 'P'" }];
        tmcOnly.reclassify(tmcOnlyDiag);
        assert(tmcOnlyDiag[0].severity === 'information', 'D: a .tmc alone does not prove an unknown head wrong');
        tmcOnlyProject.cleanup();

        // R30 review: a qualified EXPRESSION head is subject to the same no-XAE rule.
        const exprUnit = {
            filePath: path.join(SCRATCH, 'Expr.TcPOU'), name: '1.st',
            unit: {
                stText: 'PROGRAM P\r\nVAR\r\n\tnX : DINT;\r\nEND_VAR\r\nnX := Nonsense.F_Syn(1);',
                lines: ['PROGRAM P', 'VAR', '\tnX : DINT;', 'END_VAR', 'nX := Nonsense.F_Syn(1);'],
                rootName: 'P', rootType: 'PROGRAM', globalListName: null
            },
            parsed: null
        };
        const exprNoEvidence = ld.prepareLibraryCheck({ projectDir: SCRATCH, roots: [], inputs: [exprUnit], compilerPath: BUNDLED, knowledge: bareKnowledge });
        const exprInfo = [{ severity: 'error', message: "Undeclared function 'Nonsense'" }];
        exprNoEvidence.reclassify(exprInfo);
        assert(exprInfo[0].severity === 'information', 'D: a qualified expression head with no evidence is Information');
        const exprEvidence = ld.prepareLibraryCheck({
            projectDir: SCRATCH, roots: [], inputs: [exprUnit], compilerPath: BUNDLED,
            knowledge: { ...bareKnowledge, evidenceComplete: true }
        });
        const exprErr = [{ severity: 'error', message: "Undeclared variable 'Nonsense'" }];
        exprEvidence.reclassify(exprErr);
        assert(exprErr[0].severity === 'error', 'C: a qualified expression head proved wrong by complete evidence stays an error');
        // R31: the expression-head set is per input FILE. A `FooHead.bar` in one unit must not soften
        // another unit's bare `Undeclared variable 'FooHead'`; a diagnostic with no filePath keeps the
        // run-wide union as the fallback, because it cannot be attributed to a unit.
        const headUnit = (name, impl) => ({
            filePath: path.join(SCRATCH, `${name}.TcPOU`), name: `${name}.st`,
            unit: {
                stText: `PROGRAM ${name}\r\nVAR\r\n\tnX : DINT;\r\nEND_VAR\r\n${impl}`,
                lines: [`PROGRAM ${name}`, 'VAR', '\tnX : DINT;', 'END_VAR', impl],
                rootName: name, rootType: 'PROGRAM', globalListName: null
            },
            parsed: null
        });
        const headA = headUnit('P_HeadA', 'nX := FooHead.bar;');
        const headB = headUnit('P_HeadB', 'nX := FooHead;');
        const perFile = ld.prepareLibraryCheck({
            projectDir: SCRATCH, roots: [], inputs: [headA, headB], compilerPath: BUNDLED, knowledge: bareKnowledge
        });
        const diagA = { severity: 'error', message: "Undeclared variable 'FooHead'", filePath: headA.filePath };
        const diagB = { severity: 'error', message: "Undeclared variable 'FooHead'", filePath: headB.filePath };
        const diagGeneral = { severity: 'error', message: "Undeclared variable 'FooHead'" };
        perFile.reclassify([diagA, diagB, diagGeneral]);
        assert(diagA.severity === 'information' && diagB.severity === 'error',
            `R31: a qualified use softens only its own file's bare head (A ${diagA.severity}, B ${diagB.severity})`);
        assert(diagGeneral.severity === 'information',
            'R31: a diagnostic with no filePath keeps the run-wide union as the fallback');
        // B's path in another case maps to B (which has no heads), so it stays an error. The old
        // run-wide union — or a case-sensitive miss falling back to it — would soften it.
        const diagCased = { severity: 'error', message: "Undeclared variable 'FooHead'", filePath: headB.filePath.toUpperCase() };
        perFile.reclassify([diagCased]);
        assert(diagCased.severity === 'error', 'R31: the per-file lookup matches the path case-insensitively (B has no heads)');
        const perFileEvidence = ld.prepareLibraryCheck({
            projectDir: SCRATCH, roots: [], inputs: [headA, headB], compilerPath: BUNDLED,
            knowledge: { ...bareKnowledge, evidenceComplete: true }
        });
        const evA = { severity: 'error', message: "Undeclared variable 'FooHead'", filePath: headA.filePath };
        const evB = { severity: 'error', message: "Undeclared variable 'FooHead'", filePath: headB.filePath };
        perFileEvidence.reclassify([evA, evB]);
        assert(evA.severity === 'error' && evB.severity === 'error',
            'R31: with complete evidence both units keep the error');
        dProject.cleanup();
    }

    // ── Temp-dir lifetime: the declarations live only in the run's temporary directory ──────────
    {
        const tmpRoot = fs.mkdtempSync(path.join(SCRATCH, 'tmproot-'));
        const wsBefore = listTree(project.ws);
        const repoSample = path.join(__dirname, '..', 'sample');
        const sampleBefore = listTree(repoSample);
        /** @type {any} */
        let seen = null;
        const fake = createFakeSpawn((call) => {
            const dir = call.options.cwd;
            seen = { dir, files: fs.readdirSync(dir).sort(), libText: prep.extraFiles.map(x => fs.readFileSync(path.join(dir, x.name), 'utf8')) };
            return { stdout: JSON.stringify({ dialect: 'twincat3', files: [], diagnostics: [
                { file: '1.st', line: 1, column: 1, severity: 'error', message: "Undeclared function 'F_SYNLONGTIME'" },
                { file: 'lib-1.st', line: 1, column: 1, severity: 'error', message: 'a message about a generated declaration' }
            ], summary: {} }), code: 1 };
        });
        const r = await cc.runCheck({ nodeCommand: 'node', compilerPath: BUNDLED, dialectFile: 'd.json', inputs: prep.inputs, extraFiles: prep.extraFiles, libraryFilter: prep.filter, spawn: fake.spawn, tmpRoot });
        assert(!!seen && path.dirname(seen.dir) === tmpRoot && prep.extraFiles.every(x => seen.files.includes(x.name)) &&
            seen.libText.join('') === prep.extraFiles.map(x => x.text).join(''),
            'TEMP: while the compiler runs, the declarations are files inside the run\'s own temporary directory');
        const args = fake.calls[0].args;
        assert(args.indexOf('lib-1.st') > 0 && args.indexOf('lib-1.st') < args.indexOf('1.st') && args.join(' ').includes(`--global-list ${gvlFile && gvlFile.name}=GVL_SynConst`),
            'TEMP: they are passed before the units, a global list under its own name');
        assert(!fs.existsSync(seen.dir) && fs.readdirSync(tmpRoot).length === 0, 'TEMP: after the run the directory and everything in it is gone');
        assert(JSON.stringify(listTree(project.ws)) === JSON.stringify(wsBefore) && JSON.stringify(listTree(repoSample)) === JSON.stringify(sampleBefore),
            'TEMP: nothing was written into the project, the workspace or sample/');
        // R30 review: a project struct field must not enter knownNames, or the filter would hide it.
        const nvFilter = ld.createLibraryFilter({ knownNames: knowledge.knownNames, userNames: new Set(), owners: new Set(), globalLists: new Set() });
        assert(nvFilter.select([{ severity: 'error', message: "Undeclared variable 'nValue'" }]).size === 0,
            'FILTER: an unnamespaced .tmc type\'s member name is not known, so a genuine undeclared variable stays');
        assert(r.filteredLibraryDiagnostics === 1 && r.errors === 0 && r.libraryMessages.length === 1 && r.general.length === 0,
            'TEMP: a filtered error is counted, a message about a generated declaration is kept apart (not an error on the user\'s code)');
        const failing = createFakeSpawn((call) => { seen = { dir: call.options.cwd }; return { error: 'spawn failed' }; });
        const r2 = await cc.runCheck({ nodeCommand: 'node', compilerPath: BUNDLED, dialectFile: 'd.json', inputs: prep.inputs, extraFiles: prep.extraFiles, spawn: failing.spawn, tmpRoot });
        assert(r2.status === 'failed' && !fs.existsSync(seen.dir) && fs.readdirSync(tmpRoot).length === 0, 'TEMP: a failed run deletes them too');
    }

    // ── What a source says of pointers, subranges, initial values and lists ─────────────────────
    const dataType = (/** @type {string} */ name, /** @type {string} */ body, ns = 'SynMotion') => `<DataType><Name${ns ? ` Namespace="${ns}"` : ''}>${name}</Name><BitSize>64</BitSize>${body}</DataType>`;
    const sub = (/** @type {string} */ name, /** @type {string} */ type, attrs = '', rest = '') => `<SubItem><Name>${name}</Name><Type${attrs}>${type}</Type>${rest}</SubItem>`;
    const dims = '<ArrayInfo><LBound>0</LBound><Elements>3</Elements></ArrayInfo><BitSize>64</BitSize>';
    const withTypes = (/** @type {string[]} */ ...types) => (/** @type {string} */ xml) => xml.replace('</DataTypes>', `${types.join('')}</DataTypes>`);
    const PTRS = dataType('ST_SynPtrs', sub('p1', 'BYTE', ' PointerTo="1"') + sub('pp', 'BYTE', ' PointerTo="2"') + sub('ppp', 'BYTE', ' PointerTo="3"')
        + sub('rp', 'BYTE', ' ReferenceTo="true" PointerTo="1"') + sub('r', 'BYTE', ' ReferenceTo="true"') + sub('app', 'BYTE', ' PointerTo="2"', dims));
    const FB_PROPS = '<Properties><Property><Name>PouType</Name><Value>FunctionBlock</Value></Property></Properties>';
    const RESULTS = dataType('FB_SynResults', '<Method><Name>GetRef</Name><ReturnType ReferenceTo="true">DINT</ReturnType></Method>'
        + '<Method><Name>GetPtr</Name><ReturnType Namespace="SynMotion" PointerTo="2">ST_SynPos</ReturnType></Method>'
        + '<Method><Name>GetRange</Name><ReturnType>INT (0..5)</ReturnType></Method>'
        + '<Method><Name>__getpName</Name><ReturnType PointerTo="1">STRING(80)</ReturnType></Method>' + FB_PROPS);
    {
        const by = new Map(ld.parseTmcDeclarations(withTypes(PTRS, RESULTS)(TMC)).decls.map(d => [d.name, d]));
        const types = by.get('ST_SynPtrs').members.map(m => `${m.name}:${m.type}`).join('; ');
        assert(types === 'p1:POINTER TO BYTE; pp:POINTER TO POINTER TO BYTE; ppp:POINTER TO POINTER TO POINTER TO BYTE; rp:REFERENCE TO POINTER TO BYTE; r:REFERENCE TO BYTE; app:ARRAY [0..2] OF POINTER TO POINTER TO BYTE',
            `TMC: PointerTo gives the number of pointer levels, a reference is outside them (${types})`);
        const results = [...by.get('FB_SynResults').methods.map(m => `${m.name}:${m.returnType}`), ...by.get('FB_SynResults').properties.map(p => `${p.name}:${p.type}`)].join('; ');
        assert(results === 'GetRef:REFERENCE TO DINT; GetPtr:POINTER TO POINTER TO ST_SynPos; GetRange:INT (0..5); pName:POINTER TO STRING(80)',
            `TMC: a method's and a property's result keep theirs (${results})`);

        // The array itself behind a pointer or a reference: the attribute stands on its first dimension
        const arrayInfo = (attrs = '', lower = 1, count = 4) => `<ArrayInfo${attrs}><LBound>${lower}</LBound><Elements>${count}</Elements></ArrayInfo>`;
        const ARRAYS = dataType('ST_SynArrays', sub('pa', 'ST_SynPos', '', arrayInfo(' PointerTo="1"', 0, 10)) + sub('ra', 'INT', '', arrayInfo(' ReferenceTo="true"') + arrayInfo('', 0, 2))
            + sub('pap', 'BYTE', ' PointerTo="1"', arrayInfo(' PointerTo="1"')) + sub('plain', 'INT', '', arrayInfo() + arrayInfo('', 0, 2)) + sub('odd', 'INT', '', arrayInfo(' Level="0"') + arrayInfo(' Level="1"')) + sub('last', 'DINT'));
        const CALL = dataType('FB_SynTakes', `<Method><Name>Take</Name><Parameter><Name>pIn</Name><Type>ST_SynPos</Type>${arrayInfo(' PointerTo="1"')}<BitSize>64</BitSize></Parameter></Method>` + FB_PROPS);
        const read = new Map(ld.parseTmcDeclarations(withTypes(ARRAYS, CALL)(TMC)).decls.map(d => [d.name, d]));
        const arrays = read.get('ST_SynArrays').members.map(m => `${m.name}:${m.type}`).join('; ');
        assert(arrays === 'pa:POINTER TO ARRAY [0..9] OF ST_SynPos; ra:REFERENCE TO ARRAY [1..4, 0..1] OF INT; pap:POINTER TO ARRAY [1..4] OF POINTER TO BYTE; plain:ARRAY [1..4, 0..1] OF INT; odd:; last:DINT',
            `TMC: a pointer or a reference to an array keeps the array, and an array written another way has no type (${arrays})`);
        const takes = read.get('FB_SynTakes').methods[0].params.map(p => p.type).join();
        assert(takes === 'POINTER TO ARRAY [1..4] OF ST_SynPos', `TMC: so does a method's parameter (${takes})`);

        const t = (/** @type {string} */ s) => ld.readType(s, new Set());
        const textOf = (/** @type {string} */ s) => { const r = t(s); return r ? r.text : null; };
        assert(textOf('INT (INT#1..10)') === 'INT (1..10)' && textOf('UINT (UINT#0..UINT#16#FF)') === 'UINT (0..16#FF)' && textOf('ARRAY [INT#1..DINT#-1] OF INT') === 'ARRAY [1..-1] OF INT' && textOf('INT (REAL#1..10)') === null,
            'TYPE: a bound with its type written before it is that number');
        assert(textOf('INT (0..10)') === 'INT (0..10)' && textOf('uint(1..16#7FFF)') === 'UINT (1..16#7FFF)' && textOf('DINT (-5 .. 5)') === 'DINT (-5..5)' && textOf('ARRAY [0..1] OF INT') === 'ARRAY [0..1] OF INT',
            'TYPE: a subrange with literal bounds is written as it is');
        assert(textOf('POINTER TO INT (0..5)') === 'POINTER TO INT' && textOf('REFERENCE TO USINT (1..16)') === 'REFERENCE TO USINT' && textOf('POINTER TO POINTER TO INT (0..5)') === 'POINTER TO POINTER TO INT',
            'TYPE: under a pointer or a reference it is its base type, so a variable of that type is taken');
        assert(textOf('INT (0..cMax)') === null && textOf('REAL (0..1)') === null && textOf('ST_X (0..1)') === null, 'TYPE: one with a named bound, or of no integer type, is refused');
        assert(textOf('ARRAY [0..1] OF INT (0..5)') === 'ARRAY [0..1] OF INT' && textOf('ARRAY [0..1] OF POINTER TO INT (0..5)') === 'ARRAY [0..1] OF POINTER TO INT', 'TYPE: as an array element it is its base type');
        const range = t('INT (0..5)');
        assert(!!range && range.result === 'INT' && range.property === 'INT', 'TYPE: so it is as a result');
        assert(['POINTER TO POINTER TO ARRAY [0..1] OF INT', 'REFERENCE TO POINTER TO ARRAY [0..1] OF INT', 'ARRAY [0..1] OF POINTER TO ARRAY [0..1] OF INT', 'ARRAY [0..1] OF REFERENCE TO POINTER TO INT',
            'POINTER TO REFERENCE TO INT'].every(s => t(s) === null), 'TYPE: the shapes the compiler cannot read are refused, so each costs only its own member');
        const arr = t('POINTER TO ARRAY [0..1] OF INT');
        assert(arr.text === 'POINTER TO ARRAY [0..1] OF INT' && arr.result === null && arr.property === null && t('ARRAY [0..1] OF INT').result === 'ARRAY [0..1] OF INT' && t('ARRAY [0..1] OF INT').property === null,
            'TYPE: a pointer to an array is no result, an array no property');
    }
    /** The declarations and filter of a fixture project whose MAIN has one more variable and statement. */
    const prepare = (/** @type {any} */ options, decl = '', impl = '') => {
        const p = buildSynthLibProject({ root: SCRATCH, edit: (name, o) => (name === 'MAIN' ? { decl: o.decl.replace('\r\nEND_VAR', `\r\n${decl}\r\nEND_VAR`), impl: `${o.impl}\r\n${impl}` } : o), ...options });
        try {
            const check = ld.prepareLibraryCheck({ projectDir: p.projectDir, roots: [p.ws], inputs: inputsOf(p), compilerPath: BUNDLED });
            const file = (/** @type {string} */ head) => (check.extraFiles.find(f => f.text.startsWith(head)) || { text: '' }).text;
            const drops = (/** @type {string} */ message, extra = {}) => check.filter.select([{ severity: 'error', message, ...extra }]).size === 1;
            return { check, file, drops, knowledge: ld.gatherLibraryKnowledge({ projectDir: p.projectDir, roots: [p.ws] }) };
        } finally { p.cleanup(); }
    };
    {
        const def = (/** @type {string} */ v, tag = 'Value') => `<BitSize>32</BitSize><Default><${tag}>${v}</${tag}></Default>`;
        const SETUP = dataType('ST_SynSetup', sub('nCount', 'DINT', '', def('5')) + sub('bOn', 'BOOL', '', def('true', 'Bool')) + sub('pFirst', 'BYTE', ' PointerTo="1"', def('0'))
            + sub('rFirst', 'BYTE', ' ReferenceTo="true"', def('0')) + sub('eState', 'E_SynState', '', def('1')) + sub('stPos', 'ST_SynPos', '', def('0')) + sub('tWait', 'TIME', '', def('5000', 'DateTime'))
            + sub('nRange', 'INT (2..100)', '', def('7')) + sub('idObject', 'OTCID'));
        const input = '<Properties><Property><Name>ItemType</Name><Value>Input</Value></Property></Properties>';
        const FILTER = dataType('FB_SynFilter', sub('nDepth', 'UINT', '', def('8') + input) + sub('bRun', 'BOOL', '', '<BitSize>8</BitSize>' + input) + FB_PROPS);
        const a = prepare({ tmc: withTypes(SETUP, FILTER, RESULTS) }, '\tstSetup : ST_SynSetup;\r\n\tfbFilter : FB_SynFilter;\r\n\tfbResults : FB_SynResults;');
        const setup = a.file('TYPE ST_SynSetup');
        assert(setup === 'TYPE ST_SynSetup :\nSTRUCT\n\tnCount : DINT := 5;\n\tbOn : BOOL := TRUE;\n\tpFirst : POINTER TO BYTE := 0;\n\trFirst : REFERENCE TO BYTE;\n\teState : E_SynState := 1;\n\tstPos : ST_SynPos;\n\ttWait : TIME;'
            + '\n\tnRange : INT (2..100) := 7;\n\tidObject : OTCID;\nEND_STRUCT\nEND_TYPE\n', `DECL: a struct's members keep the plain initial values their types take (${JSON.stringify(setup)})`);
        assert(/VAR_INPUT\n\tnDepth : UINT := 8;\n\tbRun : BOOL;\nEND_VAR/.test(a.file('FUNCTION_BLOCK FB_SynFilter')), 'DECL: so do a function block\'s inputs');
        assert(/METHOD GetRef : REFERENCE TO DINT\n/.test(a.file('FUNCTION_BLOCK FB_SynResults')) && /METHOD GetRange : INT\n/.test(a.file('FUNCTION_BLOCK FB_SynResults')), 'DECL: a result is written with its reference, a subrange one as its base type');
        const own = (/** @type {any} */ x) => x.check.extraFiles.filter((/** @type {any} */ f) => /TYPE OTCID\b/.test(f.text));
        assert(own(a).length === 1 && own(a)[0].text === 'TYPE OTCID : UDINT;\nEND_TYPE\n' && !a.check.declaredSymbols.some(d => d.name === 'OTCID'), 'DECL: the system type OTCID is written, once, when a declaration needs it');
        assert(own(prepare({})).length === 0, 'DECL: and not when none does');
        const theirs = prepare({ tmc: withTypes(SETUP, dataType('OTCID', '<BaseType>UDINT</BaseType>', '')) }, '\tstSetup : ST_SynSetup;');
        assert(own(theirs).length === 1, `DECL: nor a second time when a source has it (${own(theirs).length})`);
        const set = ld.buildDeclarations(a.knowledge, { texts: ['ST_SynSetup'], userNames: new Set(['otcid']), compilerNames: new Set(), compilerTypes: ld.compilerProvidedTypeNames(BUNDLED) });
        assert(!set.files.some(f => /TYPE OTCID/.test(f.text)), 'DECL: nor when the project declares it');

        const only = prepare({ tmc: withTypes('<DataType><Name Namespace="SynMotion">GVL_SynOnly</Name><SubItem><Name Static="true">nSynOnly</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem>'
            + '<SubItem><Name Static="true">cSynOnly</Name><Type>DINT</Type><BitSize>32</BitSize><Default><Value>3</Value></Default></SubItem>'
            + '<Properties><Property><Name>qualified_only</Name></Property></Properties></DataType>'),
            signatures: (xml) => xml.replace('<TypeSignature type="VarGlobal"><Name>GVL_SynConst</Name>', '<TypeSignature type="VarGlobal"><Name>GVL_SynOnly</Name><Constants><Constant><Name>cSynOnly</Name><DataType>DINT</DataType></Constant></Constants></TypeSignature>\n      <TypeSignature type="VarGlobal"><Name>GVL_SynConst</Name>') }, '', 'GVL_SynOnly.nSynOnly := 1;');
        const listMark = only.knowledge.decls.get('gvl_synonly');
        assert(listMark.qualifiedOnly === true && only.knowledge.decls.get('gvl_synconst').qualifiedOnly !== true, 'GATHER: a list the .tmc marks qualified_only keeps the mark through the merge');
        const marked = only.check.extraFiles.filter(f => /qualified_only/.test(f.text));
        assert(marked.length === 1 && marked[0].text === "{attribute 'qualified_only'}\nVAR_GLOBAL CONSTANT\n\tcSynOnly : DINT := 3;\nEND_VAR\n{attribute 'qualified_only'}\nVAR_GLOBAL\n\tnSynOnly : DINT;\nEND_VAR\n",
        `DECL: the mark is written before each VAR_GLOBAL block of that list, and of no other declaration (${marked.map(f => f.text).join('|')})`);
        const twoLists = prepare({ tmc: withTypes(dataType('GVL_SynMore', '<SubItem><Name Static="true">cSynGain</Name><Type>LREAL</Type></SubItem>')) }, '', 'fDist := GVL_SynMore.cSynGain;');
        assert(twoLists.drops("'cSynGain' is declared in lists GVL_SynConst and GVL_SynMore; qualify it as GVL_SynConst.cSynGain or GVL_SynMore.cSynGain"), 'FILTER: drops a name two library lists declare');
        assert(!twoLists.drops("'cSynGain' is declared in lists GVL_SynConst and GVL_User; qualify it as GVL_SynConst.cSynGain or GVL_User.cSynGain")
            && !twoLists.drops("'nX' is declared in lists GVL_User and GVL_User2 and GVL_SynMore; qualify it as GVL_User.nX or GVL_User2.nX or GVL_SynMore.nX"), 'FILTER: keeps one with a list of the project among them');
        assert(JSON.stringify(twoLists.check.undeclaredUses([{ severity: 'error', message: "'cSynGain' is declared in lists GVL_SynConst and GVL_SynMore; qualify it as GVL_SynConst.cSynGain or GVL_SynMore.cSynGain" }]))
            === JSON.stringify([{ name: 'cSynGain', library: 'Synthetic Motion Library' }]), 'ATTRIB: the summary names it');
    }

    // ── Calls: a library function under a compiler function's name, and inputs with a default ────
    const fn = (/** @type {string} */ name, /** @type {Array<[string, string, string?]>} */ params, ret = 'BOOL') => `<TypeSignature type="Function"><Name>${name}</Name><Inputs>${params
        .map(([n, t, d]) => `<Input><Name>${n}</Name><DataType>${t}</DataType>${d === undefined ? '' : d ? `<Default>${d}</Default>` : '<Default/>'}</Input>`).join('')}</Inputs><Outputs><Output><Name>${name}</Name><DataType>${ret}</DataType></Output></Outputs></TypeSignature>`;
    const block = (/** @type {string} */ name, /** @type {Array<[string, string]>} */ params) => fn(name, params).replace('"Function"', '"FunctionBlock"').replace(/<Outputs>.*<\/Outputs>/, '');
    const inMotion = (/** @type {string[]} */ ...entries) => (/** @type {string} */ xml) => xml.replace('<TypeSignature type="Function"><Name>F_SynAdd</Name>', `${entries.join('')}$&`);
    const inOther = (/** @type {string[]} */ ...entries) => (/** @type {string} */ xml) => xml.replace('<TypeSignature type="Function"><Name>F_SynOtherOnly</Name>', `${entries.join('')}$&`);
    const known = (/** @type {string} */ xml) => xml.replace(/<TypeSignatures>/g, '<TcToolkitDefaults/>$&');
    {
        const c = prepare({ signatures: inMotion(fn('ROUND', [['fIn', 'REAL'], ['nDigits', 'INT']], 'REAL'), fn('LEN', [['STR', 'STRING(255)']], 'INT'), fn('ATAN2', [['Y', 'REAL'], ['X', 'REAL']], 'REAL'),
            fn('SHL', [['IN', 'REAL'], ['N', 'INT']], 'REAL')) });
        const cases = /** @type {Array<[string, boolean, string]>} */ ([
            ["'ROUND' requires 1 argument(s), got 2", true, 'the number of arguments the library function takes'],
            ["'ROUND' requires 1 argument(s), got 3", false, 'a number neither takes'],
            ["Function 'ROUND' has no parameter named 'nDigits'", true, 'a parameter of the library function'],
            ["Function 'ROUND' has no parameter named 'nDigit'", false, 'a parameter neither has'],
            ["Function 'ATAN2' has no parameter named 'Y' (the FUNCTION of library synthetic; its parameters: IN1, IN2)", true, 'a parameter under the library\'s name'],
            ["'LEN' requires 1 argument(s), got 2", false, 'a wrong count of a function both have alike'],
            // Fork 762ca6e9 words the count of a function of its own libraries this way
            ["Too many arguments: 'ROUND' has 1 parameter", true, 'more arguments than the compiler\'s function has, which the library function takes'],
            ["Too many arguments: 'LEN' has 1 parameters", false, 'more arguments than a function both have alike takes'],
            ["'ATAN2' is missing required input: IN2", false, 'a missing input with nothing else wrong'],
            ["'LEN' requires 1 argument(s), got 0", true, 'no argument at all for it, while its defaults are not known'],
            ["Argument 'IN' of 'LEN' expects ANY_STRING, got INT", false, 'a wrong type for it'],
            ["Argument 'IN' of 'SHL' expects ANY_BIT, got REAL", true, 'a type the library function takes'],
            ["Argument 'IN' of 'ROUND' expects ANY_REAL, got BOOL", false, 'a type neither takes'],
            ["'TRUNC' requires 1 argument(s), got 2", false, 'a compiler function no library has'],
            ["'F_UserOwn' requires 1 argument(s), got 2", false, 'the project\'s own function'],
            ["'ATAN2' requires 2 argument(s), got 1", true, 'an input left out whose default is not known'],
            ["Function 'ATAN2' is missing parameter 'IN1'", false, 'a missing parameter with nothing else wrong']
        ]);
        for (const [message, want, what] of cases) assert(c.drops(message) === want, `CALL: ${want ? 'drops' : 'keeps'} ${what}`);
        const pair = [{ severity: 'error', file: '1.st', message: "Function 'ATAN2' has no parameter named 'Y'" }, { severity: 'error', file: '1.st', message: "Function 'ATAN2' is missing parameter 'IN1'" }];
        assert(c.check.filter.select(pair).size === 2, 'CALL: a missing parameter goes with the dropped error on the name the library gives it');
        assert(JSON.stringify(c.check.undeclaredUses([{ severity: 'error', message: "'ROUND' requires 1 argument(s), got 2" }, pair[0]])) === JSON.stringify([{ name: 'ROUND', library: 'Synthetic Motion Library' }, { name: 'ATAN2', library: 'Synthetic Motion Library' }]),
            'CALL: the summary names the function and its library');
        assert(c.check.undeclaredUses([pair[1], { severity: 'warning', message: "'ROUND' requires 1 argument(s), got 2" }]).length === 0, 'ATTRIB: an error the filter keeps, a missing parameter with nothing else wrong, names no use');
        const atan = prepare({ signatures: (/** @type {string} */ xml) => known(inMotion(fn('ATAN2', [['Y', 'REAL'], ['X', 'REAL']], 'REAL'))(xml)) });
        assert(!atan.drops("'ATAN2' requires 2 argument(s), got 1"), 'CALL: keeps an input left out that is known to have no default');
        const unreferenced = prepare({ signatures: inOther(fn('ROUND', [['fIn', 'REAL'], ['nDigits', 'INT']], 'REAL')) });
        assert(!unreferenced.drops("'ROUND' requires 1 argument(s), got 2"), 'CALL: a library the project does not reference says nothing of a call');

        // What the message leaves open is read from the call itself, when it stands alone and whole on its line.
        const ROUND = fn('ROUND', [['fIn', 'REAL'], ['nDigits', 'INT']], 'REAL');
        const dayOf = fn('DAY_OF_WEEK', [['dtIn', 'DATE'], ['nFirst', 'INT', '1']], 'INT');
        /** Whether the error on the first `at` of this statement is dropped; the statement is MAIN's last. */
        const at = (/** @type {any} */ options, /** @type {string} */ statement, /** @type {string} */ marked, /** @type {string} */ message) => {
            const got = prepare(options, '', statement);
            const input = got.check.inputs[0];
            const lines = input.unit.stText.split('\n');
            const line = lines.findIndex((/** @type {string} */ l) => l.includes(marked));
            assert(line >= 0, `CALL: the fixture has ${marked}`);
            return got.drops(message, { file: input.name, line: line + 1, column: lines[line].indexOf(marked) + 1 });
        };
        const withDefaults = { signatures: (/** @type {string} */ xml) => known(inMotion(ROUND, dayOf)(xml)) };
        const without = { signatures: inMotion(ROUND, dayOf) };
        const noParameter = (/** @type {string} */ p) => `Function 'ROUND' has no parameter named '${p}'`;
        const calls = /** @type {Array<[any, string, string, string, boolean, string]>} */ ([
            [withDefaults, 'fDist := ROUND(fIn := 1.0, nDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), true, 'every input given by its library name'],
            [withDefaults, 'fDist := ROUND(nDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), false, 'an input with no default left out'],
            [without, 'fDist := ROUND(nDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), true, 'the same while the defaults are not known'],
            [without, 'fDist := ROUND(IN := 1.0, nDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), false, 'another name in the call that the library function does not have'],
            [withDefaults, 'fDist := ROUND();', 'ROUND()', "'ROUND' requires 1 argument(s), got 0", false, 'no argument at all, for inputs with no default'],
            [without, 'fDist := ROUND();', 'ROUND()', "'ROUND' requires 1 argument(s), got 0", true, 'the same while the defaults are not known'],
            [withDefaults, 'nSum := DAY_OF_WEEK();', 'DAY_OF_WEEK()', "'DAY_OF_WEEK' is missing required input: IN", false, 'no argument, in the words of a declared function'],
            [without, 'nSum := DAY_OF_WEEK();', 'DAY_OF_WEEK()', "'DAY_OF_WEEK' is missing required input: IN", true, 'the same while the defaults are not known'],
            [withDefaults, 'nSum := DAY_OF_WEEK(dtIn := dtNow);', 'dtIn :=', "Function 'DAY_OF_WEEK' has no parameter named 'DTIN' (the FUNCTION of library synthetic; its parameters: IN)", true, 'an input with a default left out'],
            [withDefaults, 'fDist := ROUND(\r\n\tnDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), true, 'a call over several lines, which is not read'],
            [withDefaults, 'fDist := ROUND(\r\n\tfIn := 1.0,\r\n\tnDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), true, 'a right call over several lines'],
            [withDefaults, 'fDist := ROUND(nDigits := ABS(2));', 'nDigits :=', noParameter('NDIGITS'), true, 'a call with a call inside, which is not read'],
            [withDefaults, 'fDist := ROUND(fIn := ABS(1.0), nDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), true, 'a right call with a call inside'],
            [withDefaults, 'fDist := ROUND(nDigits := 2 (* , fIn *));', 'nDigits :=', noParameter('NDIGITS'), true, 'a line with a comment, which is not read'],
            [withDefaults, 'fDist := ROUND(fIn := 1.0, nDigits := 2) + ROUND(nDigits := 2);', 'nDigits :=', noParameter('NDIGITS'), true, 'a line with two calls, which is not read'],
            [withDefaults, 'fDist := ROUND(nDigits := 2);', 'fDist :=', noParameter('NDIGITS'), true, 'a position that is not the argument\'s, which is not read']
        ]);
        for (const [options, statement, marked, message, want, what] of calls) assert(at(options, statement, marked, message) === want, `CALL: ${want ? 'drops' : 'keeps'} — ${what}`);
        const optional = { signatures: (/** @type {string} */ xml) => known(inMotion(fn('ROUND', [['fIn', 'REAL', '1.0'], ['nDigits', 'INT', '']], 'REAL'))(xml)) };
        assert(at(optional, 'fDist := ROUND();', 'ROUND()', "'ROUND' requires 1 argument(s), got 0"), 'CALL: drops — no argument, when the library gives every input a default');

        const missing = "'F_SynScale' is missing required inputs: NIN, FGAIN";
        const xae = prepare({ signatures: inMotion(fn('F_SynScale', [['nIn', 'INT'], ['fGain', 'REAL']], 'REAL')) }, '', 'fDist := F_SynScale(1);');
        assert(xae.drops(missing) && xae.drops("'F_SynScale' is missing required input: FGAIN"), 'CALL: a missing input of a library function is dropped while its defaults are not known');
        assert(!xae.drops("'F_UserOwn' is missing required input: A") && !xae.drops("Function 'F_SynScale' has no parameter named 'FGIAN'"), 'CALL: not one of the project\'s own, nor another mistake');
        const ours = prepare({ signatures: (/** @type {string} */ xml) => known(inMotion(fn('F_SynScale', [['nIn', 'INT'], ['fGain', 'REAL', '2.5'], ['fOffset', 'REAL', ''], ['nMode', 'INT', 'T#5s']], 'REAL'))(xml)) }, '', 'fDist := F_SynScale(1);');
        assert(/nIn : INT;\n\tfGain : REAL := 2\.5;\n\tfOffset : REAL;\n\tnMode : INT;/.test(ours.file('FUNCTION F_SynScale')), `DECL: a function's input keeps the default the dump gives (${ours.file('FUNCTION F_SynScale')})`);
        assert(!ours.drops(missing) && !ours.drops("'F_SynScale' is missing required input: NIN") && ours.drops("'F_SynScale' is missing required inputs: FOFFSET, NMODE"),
            'CALL: an input known to have no default stays an error; one with a default that is not written does not');
    }

    // ── One name in two referenced libraries ─────────────────────────────────────────────────────
    {
        const references = [['Synthetic Other Library', 'SynOther']];
        const user = 'FUNCTION_BLOCK FB_UserOwnName EXTENDS FB_SynLogger\r\nVAR_INPUT\r\n\tbMine : BOOL;\r\nEND_VAR';
        const edit = (/** @type {string} */ name, /** @type {any} */ o) => (name === 'FB_UserOwnName' ? { decl: user, impl: '' } : o);
        const differs = inOther(fn('F_SynAdd', [['fX', 'LREAL']], 'LREAL'), block('FB_SynLogger', [['nLevel', 'INT']]));
        for (const [order, signatures] of /** @type {Array<[string, (xml: string) => string]>} */ ([['first', differs], ['last', (xml) => {
            const libs = differs(xml).match(/<Library>[\s\S]*?<\/Library>/g) || [];
            return `<LibrarySignatures>${libs.reverse().join('')}</LibrarySignatures>`;
        }]])) {
            const two = prepare({ references, signatures, edit });
            assert(two.file('FUNCTION F_SynAdd') === '' && two.file('FUNCTION_BLOCK FB_SynLogger') === '' && two.file('FUNCTION F_SynDistance') !== '' && two.check.stats.ambiguous === 2,
                `AMBIGUOUS: what two referenced libraries declare differently is not declared (${order}, ${two.check.stats.ambiguous})`);
            assert(two.drops("Undeclared function 'F_SynAdd'") && two.drops("Undefined type 'FB_SynLogger' in PROGRAM 'MAIN'") && !two.drops("Undeclared function 'F_SynAddd'"), 'AMBIGUOUS: the error that follows is dropped, a typo is not');
            assert(two.drops("Undeclared variable 'sMessage'", { file: '2.st' }) && two.drops("Undeclared variable 'nLevel'", { file: '2.st' }), 'AMBIGUOUS: in a block that extends it, so is one on a variable either has');
            assert(!two.drops("Undeclared variable 'sMesage'", { file: '2.st' }), 'AMBIGUOUS: not on a name neither has');
            assert(two.drops("Undeclared variable 'nLevel'", { file: './2.st' }) && two.drops("Undeclared variable 'nLevel'", { file: 'C:\\tmp\\2.st' }) && !two.drops("Undeclared variable 'nLevel'", { file: './1.st' }),
                'AMBIGUOUS: whatever directory the compiler puts before the file');
            assert(two.drops("'FB_UserOwnName' has no FB_init method to take init arguments"), 'AMBIGUOUS: its FB_init is unknown');
        }
        const same = inOther(fn('F_SynAdd', [['nA', 'DINT'], ['nB', 'DINT']], 'DINT'), block('FB_SynLogger', [['nLevel', 'INT']]));
        const alike = prepare({ references, signatures: same });
        assert(alike.file('FUNCTION F_SynAdd') !== '' && alike.check.stats.ambiguous === 1, 'AMBIGUOUS: the same signature in both is declared as before');
        const unreferenced = prepare({ signatures: differs });
        assert(unreferenced.file('FUNCTION F_SynAdd') !== '' && /sMessage/.test(unreferenced.file('FUNCTION_BLOCK FB_SynLogger')) && unreferenced.check.stats.ambiguous === 0, 'AMBIGUOUS: a library the project does not reference changes nothing');
        const older = (/** @type {string} */ xml) => { const lib = (/<Library>[\s\S]*?<\/Library>/.exec(xml) || [''])[0]; return xml.replace(lib, lib + lib.replace('9.9.9.9', '1.0.0.0').replace('<Name>nB</Name>', '<Name>nC</Name>')); };
        assert(prepare({ signatures: older }).file('FUNCTION F_SynAdd') !== '', 'AMBIGUOUS: two versions of one library are one library');
    }

    // ── A library the project does not reference, with a block of the .tmc's name ─────────────────
    {
        const differs = inOther(block('FB_SynAxis', [['nLevel', 'INT']]));
        const last = (/** @type {string} */ xml) => `<LibrarySignatures>${(differs(xml).match(/<Library>[\s\S]*?<\/Library>/g) || []).reverse().join('')}</LibrarySignatures>`;
        const plain = prepare({}).file('FUNCTION_BLOCK FB_SynAxis');
        for (const [order, signatures] of /** @type {Array<[string, (xml: string) => string]>} */ ([['after the referenced one', differs], ['before it', last]])) {
            const written = prepare({ signatures }).file('FUNCTION_BLOCK FB_SynAxis');
            assert(plain !== '' && written === plain, `UNREFERENCED: its block changes nothing of the .tmc's (${order}: ${JSON.stringify(written.slice(0, 160))})`);
        }
        const only = (/** @type {string} */ xml) => differs(xml).replace(/<TypeSignature type="FunctionBlock"><Name>FB_SynAxis<\/Name>[\s\S]*?<\/TypeSignature>/, '');
        const k = prepare({ signatures: only }).knowledge.decls.get('fb_synaxis');
        assert(k.origin === 'tmc' && !k.ioComplete && !k.io.some((/** @type {any} */ p) => p.name === 'nLevel'), `UNREFERENCED: nor does it fill the .tmc's when no referenced library lists the block (${k.io.map((/** @type {any} */ p) => p.name).join()})`);
    }

    // ── TwinCAT's system types, which no library source has to describe ───────────────────────────────
    {
        const bare = (/** @type {any[]} */ decls) => ({ ...knowledge, decls: new Map(decls.map(d => [d.name.toLowerCase(), d])) });
        const build = (/** @type {any} */ k, /** @type {string} */ unit, user = new Set()) => ld.buildDeclarations(k, { texts: [unit], userNames: user, compilerNames: new Set() });
        const textOf = (/** @type {any} */ set) => set.files.map((/** @type {any} */ x) => x.text).join('');
        assert(textOf(build(bare([]), 'METHOD M : HRESULT')) === 'TYPE HRESULT : DINT;\nEND_TYPE\n', 'SYSTEM: HRESULT is declared when only the project\'s code names it');
        assert(textOf(build(bare([]), 'x : OTCID;')) === 'TYPE OTCID : UDINT;\nEND_TYPE\n', 'SYSTEM: so is OTCID');
        assert(build(bare([]), 'x : INT;').files.length === 0, 'SYSTEM: neither is written when nothing names it');
        assert(build(bare([]), 'x : HRESULT;', new Set(['hresult'])).files.length === 0, 'SYSTEM: a type the project declares itself is not redeclared');
        const f1 = { kind: 'function', name: 'F_SynHr', origin: 'sig', topLevel: true, returnType: 'HRESULT', io: [] };
        assert(/TYPE HRESULT : DINT;/.test(textOf(build(bare([f1]), 'F_SynHr()'))) && /FUNCTION F_SynHr : HRESULT/.test(textOf(build(bare([f1]), 'F_SynHr()'))), 'SYSTEM: a library declaration that needs it is written with it');
        const own = { kind: 'alias', name: 'HRESULT', origin: 'sig', topLevel: false, baseType: 'DINT' };
        assert((textOf(build(bare([own]), 'x : HRESULT;')).match(/HRESULT/g) || []).length === 1, 'SYSTEM: a source\'s own HRESULT is used, once');
    }

    // ── VAR_IN_OUT CONSTANT ──────────────────────────────────────────────────────────────────────────
    {
        const p = (/** @type {string} */ name, constant = false) => ({ name, type: 'INT', scope: 'VAR_IN_OUT', ...(constant ? { constant: true } : {}) });
        const k = { ...knowledge, decls: new Map([['f_synio', { kind: 'function', name: 'F_SynIo', origin: 'archive', topLevel: true, returnType: 'BOOL', io: [p('a'), p('b', true), p('c', true), p('d')] }]]) };
        const out = ld.buildDeclarations(k, { texts: ['F_SynIo'], userNames: new Set(), compilerNames: new Set() }).files.map((/** @type {any} */ x) => x.text).join('');
        // Positional arguments go by the order the library declares the parameters in
        const q = (/** @type {string} */ name, /** @type {string} */ scope, rest = {}) => ({ name, type: 'INT', scope, ...rest });
        const mixed = [q('v', 'VAR_INPUT'), q('member', 'VAR_IN_OUT', { anyConstant: true }), q('value', 'VAR_INPUT'), q('hr', 'VAR_OUTPUT')];
        const WANT = /VAR_INPUT\n\tv : INT;\nEND_VAR\nVAR_IN_OUT CONSTANT\n\tmember : INT;\nEND_VAR\nVAR_INPUT\n\tvalue : INT;\nEND_VAR\nVAR_OUTPUT\n\thr : INT;\nEND_VAR/;
        const text2 = (/** @type {any} */ d) => ld.buildDeclarations({ ...knowledge, decls: new Map([[d.name.toLowerCase(), { origin: 'tmc', topLevel: true, ...d }]]) }, { texts: [d.name], userNames: new Set(), compilerNames: new Set() }).files.map((/** @type {any} */ x) => x.text).join('');
        assert(WANT.test(text2({ kind: 'function', name: 'F_SynMixed', returnType: 'BOOL', io: mixed })) && WANT.test(text2({ kind: 'fb', name: 'FB_SynMixed', io: [], methods: [{ name: 'M', returnType: 'BOOL', params: mixed }] })),
            `IN_OUT: parameters keep the source's order; an in-out that may be a constant one takes a literal (${text2({ kind: 'function', name: 'F_SynMixed', returnType: 'BOOL', io: mixed })})`);
        // A pointer to another type is an error for a plain in-out only; C++ cannot pass one to a constant PVOID. A pack's stays: it is of any version
        for (const [type, origin, constant] of /** @type {Array<[string, string, boolean]>} */ ([['POINTER TO INT', 'sig', false], ['PVOID', 'sig', false], ['POINTER TO INT', 'pack', true], ['INT', 'sig', true]])) {
            const written = text2({ kind: 'function', name: 'F_SynPtr', origin, returnType: 'BOOL', io: [q('p', 'VAR_IN_OUT', { type, anyConstant: true })] });
            assert(/VAR_IN_OUT CONSTANT/.test(written) === constant && /VAR_IN_OUT/.test(written), `IN_OUT: a ${type} of a function from ${origin} is written ${constant ? 'CONSTANT' : 'plain'} (${written})`);
        }
        assert(/VAR_IN_OUT\n\tmember : INT;/.test(text2({ kind: 'fb', name: 'FB_SynOwn', io: [mixed[1]], methods: [] })), 'IN_OUT: a block\'s own stays one a derived block may write to');
        const I_MIXED = /** @type {any} */ ({ kind: 'interface', name: 'I_SynMixed', methods: [{ name: 'M', returnType: 'BOOL', params: mixed }, { name: 'N', returnType: 'BOOL', params: [q('b', 'VAR_IN_OUT', { constant: true })] }] });
        assert(WANT.test(text2(I_MIXED)), 'IN_OUT: an interface the project only calls takes a literal too');
        const asked = (/** @type {string} */ unit) => ld.buildDeclarations({ ...knowledge, decls: new Map(/** @type {any} */ ([['i_synmixed', { ...I_MIXED, origin: 'tmc', topLevel: true }], ['i_synmore', { kind: 'interface', name: 'I_SynMore', origin: 'tmc', topLevel: true, methods: [], implementsTypes: ['I_SynMixed'] }]])) }, { texts: [unit], userNames: new Set(), compilerNames: new Set() }).files.map((/** @type {any} */ x) => x.text).join('');
        const itf = asked('FUNCTION_BLOCK FB_Mine EXTENDS FB_Other IMPLEMENTS I_Else, SynMotion.I_SynMixed');
        assert(!/METHOD M\b/.test(asked('FUNCTION_BLOCK FB_Mine IMPLEMENTS I_SynMore')) && !/METHOD M\b/.test(asked('INTERFACE I_Mine EXTENDS I_SynMixed')), 'IN_OUT: so through an interface that extends it');
        assert(!/METHOD M\b/.test(itf) && /METHOD N : BOOL\nVAR_IN_OUT CONSTANT/.test(itf), `IN_OUT: an interface does not ask a block for a constness that is not known (${itf})`);
        assert(/VAR_IN_OUT\n\ta : INT;\nEND_VAR\nVAR_IN_OUT CONSTANT\n\tb : INT;\n\tc : INT;\nEND_VAR\nVAR_IN_OUT\n\td : INT;\nEND_VAR/.test(out), `IN_OUT: a constant one is marked, and the order stays (${out})`);
    }

    // ── A library list and a list of the project with one name (`Global_Variables`, `GVL`) ───────────────
    {
        const mine = { ...project, files: project.files };
        const own = inputsOf(mine).concat([{ name: 'own.st', filePath: path.join(project.projectDir, 'GVL_SynConst.TcGVL'), unit: { stText: 'VAR_GLOBAL\n\tnMine : INT;\n\tcSynGain : INT;\nEND_VAR\n', lines: [], rootType: 'GVL', rootName: 'GVL_SynConst', globalListName: 'GVL_SynConst' } }]);
        const c = ld.prepareLibraryCheck({ projectDir: project.projectDir, roots: [project.ws], inputs: own, compilerPath: BUNDLED, stubCacheDir: path.join(SCRATCH, 'no-packs') });
        const lists = c.extraFiles.filter((/** @type {any} */ x) => /cSynMax/.test(x.text));
        assert(lists.length === 1 && lists[0].globalListName !== 'GVL_SynConst' && /GVL_SynConst/.test(lists[0].globalListName) && !/cSynGain/.test(lists[0].text),
            `LISTS: the library's variables are declared in a list of another name, without those the project has (${JSON.stringify(lists.map((/** @type {any} */ x) => [x.globalListName, x.text]))})`);
        const wrong = { severity: 'error', message: "'cSynMax' is not a variable of global variable list 'GVL_SynConst'" };
        assert(!c.filter.select([wrong]).has(wrong), 'LISTS: a name that is not in the project\'s own list stays an error');
    }

    // ── A downloaded stub pack declares what no other source does ────────────────────────────────────
    {
        const cache = path.join(SCRATCH, 'packs');
        const pack = (/** @type {string} */ name, /** @type {string} */ source, /** @type {any} */ manifest = {}) => {
            fs.mkdirSync(path.join(cache, '1.0.0', name), { recursive: true });
            fs.writeFileSync(path.join(cache, '1.0.0', name, `${name}.stlib`), JSON.stringify({ manifest: { name, namespace: name, ...manifest }, sources: [{ fileName: `${name}.st`, source }] }));
        };
        pack('SynMotion', [
            'FUNCTION_BLOCK FB_SynPacked EXTENDS FB_SynBase IMPLEMENTS I_SynPacked', 'VAR_INPUT', '    nIn : INT := 3;', 'END_VAR', 'VAR_OUTPUT', '    hr : HRESULT := -1743714536;', 'END_VAR',
            'METHOD MRun : HRESULT', 'VAR_INPUT', '    sText : STRING(80);', 'END_VAR', 'END_METHOD',
            'PROPERTY nBoth : DINT', 'GET', 'END_GET', 'SET', 'END_SET', 'END_PROPERTY', 'PROPERTY nRead : DINT', 'GET', 'END_GET', 'END_PROPERTY',
            'METHOD MText : BOOL', 'VAR_IN_OUT', '    sKey : STRING;', 'END_VAR', 'END_METHOD',
            'METHOD MMixed : BOOL', 'VAR_INPUT', '    v : INT;', 'END_VAR', 'VAR_IN_OUT', '    sKey : STRING;', 'END_VAR', 'END_METHOD',
            'ACTION ActGo', 'END_ACTION', 'END_FUNCTION_BLOCK', '',
            'INTERFACE I_SynPacked', 'METHOD MRun : HRESULT', 'VAR_INPUT', '    sText : STRING(80);', 'END_VAR', 'END_METHOD', 'END_INTERFACE', '',
            'FUNCTION_BLOCK FB_SynAxis', 'VAR_INPUT', '    nWrong : INT;', 'END_VAR', 'METHOD MSynPackOnly : BOOL', 'END_METHOD', 'METHOD MSynReset : LREAL', 'END_METHOD', 'END_FUNCTION_BLOCK', '',
            'FUNCTION F_SynPacked : BOOL', 'VAR_INPUT', '    n : INT;', 'END_VAR', 'END_FUNCTION', '',
            'FUNCTION F_SynPackedMixed : BOOL', 'VAR_INPUT', '    v : INT;', 'END_VAR', 'VAR_IN_OUT', '    sKey : STRING;', 'END_VAR', 'END_FUNCTION', '',
            'FUNCTION F_SynPackedArray : BOOL', 'VAR_INPUT', '    a : ARRAY[0..cSynPacked] OF INT;', 'END_VAR', 'END_FUNCTION', '',
            '(* Global list: Global constants *)', 'VAR_GLOBAL CONSTANT', '    cSynPacked : UINT := 16#F;', 'END_VAR', '',
            'TYPE GVL :', 'STRUCT', 'END_STRUCT', 'END_TYPE', '', 'TYPE GVL_SynTyped :', 'STRUCT', '    a : INT;', 'END_STRUCT', 'END_TYPE', '',
            '(* Global list: GVL *)', 'VAR_GLOBAL CONSTANT', '    cSynInGvl : DINT := 5;', 'END_VAR', '', '(* Global list: GVL_SynTyped *)', 'VAR_GLOBAL CONSTANT', '    cSynInTyped : DINT := 6;', 'END_VAR', '',
            '(* Global list: GVL_SynConst *)', 'VAR_GLOBAL CONSTANT', '    cSynMax : DINT := 99;', '    cSynLater : DINT := 7;', 'END_VAR', ''].join('\n'),
        { functionBlocks: [{ name: 'FB_SYNPACKED', methods: [{ name: 'MRUN' }] }], functions: [{ name: 'F_SYNPACKED' }, { name: 'F_SYNPACKEDMIXED' }], globals: [{ name: 'CSYNPACKED' }] });
        pack('SynPackBase', 'FUNCTION_BLOCK FB_SynBase\nVAR_INPUT\n    stHead : ST_SynHead;\nEND_VAR\nEND_FUNCTION_BLOCK\n\nTYPE ST_SynHead :\nSTRUCT\n    a : INT;\nEND_STRUCT\nEND_TYPE\n');
        fs.writeFileSync(path.join(cache, 'index.json'), JSON.stringify({ index: { packVersion: '1.0.0', libraries: { SynMotion: { dependencies: ['SynPackBase'] }, SynPackBase: { dependencies: ['SynMotion'] } } } }));
        // A pack of the version the project pins is read in the place of the newest one, once it is in the cache
        {
            const file = fs.readdirSync(project.projectDir, { recursive: true }).map(f => path.join(project.projectDir, String(f))).find(f => /\.plcproj$/i.test(f)) || '';
            const title = 'SynMotion';
            const before = fs.readFileSync(file, 'utf8');
            const index = { packVersion: '1.0.0', libraries: { [title]: { libraryVersion: '9.0.0.0', dependencies: [], olderVersions: [{ libraryVersion: '8.0.0.0', dependencies: [] }] } } };
            const versionsCache = path.join(SCRATCH, 'packs-older');
            const write = (/** @type {string} */ folder, /** @type {string} */ name) => {
                fs.mkdirSync(path.join(versionsCache, '1.0.0', folder), { recursive: true });
                fs.writeFileSync(path.join(versionsCache, '1.0.0', folder, `${title}.stlib`), JSON.stringify({ manifest: { name: title, namespace: 'SynMotion', functions: [{ name }] }, sources: [{ fileName: `${title}.st`, source: `FUNCTION ${name} : BOOL\nEND_FUNCTION\n` }] }));
            };
            write(title, 'F_SynNewest');
            fs.writeFileSync(path.join(versionsCache, 'index.json'), JSON.stringify({ index }));
            const namesNow = () => ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], stubCacheDir: versionsCache }).knownNames;
            fs.writeFileSync(file, before.replace('Synthetic Motion Library, * (', 'SynMotion, 8.0.0.0 ('));
            assert(fs.readFileSync(file, 'utf8') !== before, 'PACK: the project pins the older version');
            assert(namesNow().has('f_synnewest'), 'PACK: until the older pack is downloaded, the newest one is read');
            write(`${title}@8.0.0.0`, 'F_SynOlder');
            assert(namesNow().has('f_synolder') && !namesNow().has('f_synnewest'), 'PACK: the pack of the version the project pins is read');
            fs.writeFileSync(file, before);
            assert(namesNow().has('f_synnewest') && !namesNow().has('f_synolder'), 'PACK: and the newest for a project that does not pin it');
        }
        const packed = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], stubCacheDir: cache });
        assert(packed.stats.stubPacks === 1, `PACK: the referenced library's pack is read (${packed.stats.stubPacks})`);
        const use = (/** @type {string} */ unit) => {
            const set = ld.buildDeclarations(packed, { texts: [unit], userNames: new Set(), compilerNames: new Set() });
            return set.files.map((/** @type {any} */ x) => x.text).join('');
        };
        const all = use('x : FB_SynPacked; cSynPacked');
        assert(/FUNCTION_BLOCK FB_SynPacked EXTENDS FB_SynBase IMPLEMENTS I_SynPacked\nVAR_INPUT\n\tnIn : INT := 3;\nEND_VAR\nVAR_OUTPUT\n\thr : HRESULT/.test(all)
            && /METHOD MRun : HRESULT\nVAR_INPUT\n\tsText : STRING\(80\);/.test(all) && /PROPERTY nBoth : DINT\nGET\nEND_GET\nSET\nEND_SET/.test(all)
            && /PROPERTY nRead : DINT\nGET\nEND_GET\nEND_PROPERTY/.test(all) && /ACTION ActGo/.test(all) && /INTERFACE I_SynPacked\nMETHOD MRun/.test(all),
        `PACK: a block only the pack has is declared with its members and interface (${all})`);
        assert(/FUNCTION_BLOCK FB_SynBase/.test(all) && /TYPE ST_SynHead/.test(all), 'PACK: what it needs of a pack its own depends on is declared too');
        assert(!/ST_SynHead|FB_SynBase/.test(use('y : ST_SynHead; z : FB_SynBase;')) && !packed.knownNames.has('st_synhead'), 'PACK: a library the project does not reference gives nothing on its own');
        assert(/VAR_GLOBAL CONSTANT\n\tcSynPacked : UINT := 16#F;/.test(all) && ld.buildDeclarations(packed, { texts: ['F_SynPackedArray'], userNames: new Set(), compilerNames: new Set() }).files.some((/** @type {any} */ x) => /ARRAY \[0\.\.15\] OF INT/.test(x.text)), 'PACK: a constant has its value, also of a list whose name is no identifier');
        const axisText = use('a : FB_SynAxis;');
        assert(/METHOD MSynPackOnly : BOOL/.test(axisText) && /METHOD MSynReset : BOOL/.test(axisText) && !/nWrong/.test(axisText), `PACK: a block another source has gains only the members it lacks (${axisText})`);
        const list = use('GVL_SynConst.cSynMax');
        assert(/cSynMax : DINT := 15;/.test(list) && /cSynLater : DINT := 7;/.test(list), 'PACK: a known constant keeps its value; the list gains the ones it lacks');
        assert(/cSynInGvl : DINT := 5;/.test(use('cSynInGvl')) && /cSynInTyped : DINT := 6;/.test(use('cSynInTyped')) && /TYPE GVL_SynTyped/.test(use('x : GVL_SynTyped;')),
            'PACK: a list named like a type keeps its variables, and the type stays');
        // Other sources put the lists of one name of several libraries together, under one library's name
        {
            const { packRecords } = require('../src/core/stubPackDecls');
            const packOf = (/** @type {string} */ library, /** @type {string} */ value) => ({ library, namespace: library, referenced: true,
                records: packRecords(`(* Global list: Global_Shared *)\nVAR_GLOBAL CONSTANT\n    cShared : UINT := ${value};\n    cOther : DINT := 3;\nEND_VAR\n`, library + '_Globals') });
            const valueWith = (/** @type {any[]} */ packs) => {
                const decls = new Map([['global_shared', { kind: 'gvl', name: 'Global_Shared', origin: 'tmc', topLevel: true, library: 'SynElse', namespace: 'SynElse', members: [
                    { name: 'cShared', type: 'UINT', value: '', constant: true }, { name: 'cOther', type: 'STRING', value: '', constant: true }] }]]);
                ld.applyPackDeclarations(packs, /** @type {any} */ (decls), new Set(), new Map());
                return /** @type {any} */ (decls.get('global_shared')).members.map((/** @type {any} */ m) => m.value).join('|');
            };
            assert(valueWith([packOf('SynA', '65535')]) === '65535|', `PACK: a constant of a list several libraries share gets its value, one of another type does not (${valueWith([packOf('SynA', '65535')])})`);
            assert(valueWith([packOf('SynA', '65535'), packOf('SynB', '7')]) === '|', 'PACK: not when the packs give different values');
        }
        // ── What a pack says may be of another version, or of another library with the same name ─────────
        {
            const { packRecords } = require('../src/core/stubPackDecls');
            /** One check of a unit against packs; `before` are the other sources' declarations. */
            const checkOf = (/** @type {Record<string, string>} */ sources, /** @type {string|string[]} */ unit, /** @type {any[]} */ before = [], /** @type {any} */ gvl = null) => {
                const decls = new Map(before.map((d) => [d.name.toLowerCase(), { topLevel: true, library: 'SynA', namespace: 'SynA', origin: 'tmc', ...d }]));
                const callables = new Map();
                const names = new Set([...decls.values()].flatMap(d => [d.name, ...(d.members || []).map((/** @type {any} */ m) => m.name)]).map(n => n.toLowerCase()));
                const read = Object.entries(sources).map(([library, source]) => ({ library, namespace: library, referenced: !library.startsWith('Dep'), records: packRecords(source, library + '_Globals') }));
                ld.applyPackDeclarations(read, /** @type {any} */ (decls), names, callables);
                for (const d of decls.values()) for (const n of [d.name, ...(d.members || []), ...(d.values || []), ...(d.methods || []), ...(d.properties || [])]) names.add((n.name || n).toLowerCase());
                const units = /** @type {any[]} */ ([unit].flat()).map((stText, i) => ({ name: `u${i}.st`, filePath: `u${i}.st`, unit: { stText, lines: stText.split('\n') } }));
                if (gvl) units.push(/** @type {any} */ ({ name: 'g.st', filePath: 'g.st', unit: { stText: gvl.text, lines: [], rootType: 'GVL', rootName: gvl.name, globalListName: gvl.name } }));
                const c = ld.prepareLibraryCheck({ projectDir: project.projectDir, inputs: units, compilerPath: BUNDLED, knowledge: { ...knowledge, decls, knownNames: names, callables } });
                const written = c.extraFiles.map((/** @type {any} */ x) => `[${x.globalListName || ''}] ${x.text}`).join('');
                return { text: written, reclassify: (/** @type {string} */ message) => c.reclassify([{ severity: 'error', message, filePath: 'u0.st' }])[0].message, drops: (/** @type {string} */ message) => { const d = { severity: 'error', message, file: 'u0.st' }; return c.filter.select([d]).has(d); } };
            };
            const enumOf = (/** @type {string} */ name, /** @type {string} */ values) => `TYPE ${name} :\n(${values}) INT;\nEND_TYPE\n`;
            const listOf = (/** @type {string} */ name, /** @type {string} */ rows, constant = ' CONSTANT') => `(* Global list: ${name} *)\nVAR_GLOBAL${constant}\n${rows}\nEND_VAR\n`;
            const FB = 'FUNCTION_BLOCK FB_T\nVAR_IN_OUT\n    sText : STRING;\nEND_VAR\nMETHOD M : BOOL\nVAR_INPUT\n    a : INT;\nEND_VAR\nEND_METHOD\nPROPERTY nProp : INT\nGET\nEND_GET\nEND_PROPERTY\nEND_FUNCTION_BLOCK\n';

            // 1: values
            let c = checkOf({ SynA: enumOf('E_M', 'eOne := 1, eTwo := 2') }, 'PROGRAM P VAR e : E_M; END_VAR e := E_M.eNew; END_PROGRAM');
            assert(c.drops("'ENEW' is not a value of enumeration E_M") && !c.drops("'ENEW' is not a value of enumeration E_Mine"), 'PACK: a value a pack\'s enumeration does not have is not reported');
            c = checkOf({ SynA: enumOf('E_M', 'eOne := 1, eTwo := 2'), SynB: enumOf('E_M', 'eOne := 1, eThree := 3') }, 'E_M');
            assert(/eOne := 1, eTwo := 2, eThree := 3/.test(c.text), `PACK: an enumeration two libraries have takes the values of both when none differs (${c.text})`);
            c = checkOf({ SynA: enumOf('E_M', 'eOne := 1, eTwo := 2'), SynB: enumOf('E_M', 'eOne := 1, eTwo := 7') }, 'E_M');
            assert(!/E_M/.test(c.text) && c.drops("Undefined type 'E_M' in PROGRAM 'P'"), `PACK: one whose values differ is not declared (${c.text})`);
            c = checkOf({ DepA: enumOf('E_M', 'eOne := 5'), SynB: enumOf('E_M', 'eOne := 1') }, 'E_M');
            assert(/eOne := 1\b/.test(c.text), `PACK: the library the project references goes before one only another library needs (${c.text})`);
            const struct = (/** @type {string} */ t) => `TYPE ST_M :\nSTRUCT\n    a : ${t};\nEND_STRUCT\nEND_TYPE\n`;
            assert(!/ST_M/.test(checkOf({ SynA: struct('INT'), SynB: struct('REAL') }, 'ST_M').text) && /ST_M/.test(checkOf({ SynA: struct('INT'), SynB: struct('INT') }, 'ST_M').text), 'PACK: a structure two libraries give different fields is not declared');

            // 2, 3, 5: calls
            c = checkOf({ SynA: FB }, 'FB_T');
            for (const m of ["Method 'M' of 'FB_T' takes 1 argument, got 2", "Method 'M' of 'FB_T' has no parameter named 'NNEW'", "Property 'nProp' of 'FB_T' is read-only (no SET accessor).",
                "VAR_IN_OUT 'sText' must be bound to a variable, not a literal"]) assert(c.drops(m), `PACK: not reported, the project's version may differ: ${m}`);
            for (const m of ["Method 'M' of 'FB_Mine' takes 1 argument, got 2", "VAR_IN_OUT 'sMine' must be bound to a variable, not a literal", "Property 'nProp' of 'FB_Mine' is read-only (no SET accessor)."])
                assert(!c.drops(m), `PACK: still reported: ${m}`);
            c = checkOf({ SynA: FB }, 'FB_T', [{ kind: 'fb', name: 'FB_T', io: [], methods: [{ name: 'MOwn', returnType: 'BOOL', params: [] }], properties: [] }]);
            assert(c.drops("Method 'M' of 'FB_T' takes 1 argument, got 2") && c.drops("Property 'nProp' of 'FB_T' is read-only (no SET accessor).") && !c.drops("Method 'MOwn' of 'FB_T' takes 0 arguments, got 1"),
                'PACK: so for a method and a property a pack adds to a block, not for the block\'s other methods');

            // 4: the project's own enumeration values
            const MINE = 'TYPE E_U : (eIdle, eRun := (2 + 1)) INT; END_TYPE';
            c = checkOf({ SynA: enumOf('E_L', 'eIdle := 0, eOther := 1') + listOf('GVL_L', '    eRun : DINT := 3;\n    cFree : DINT := 4;') }, [MINE, 'eIdle eRun cFree']);
            assert(/\{attribute 'qualified_only'\}\nTYPE E_L :/.test(c.text) && !/eRun :/.test(c.text) && /cFree :/.test(c.text), `NAMES: a plain name means the project's enumeration value, not a library's value or variable (${c.text})`);
            c = checkOf({ SynA: enumOf('E_L', 'eIdle := 0') }, ["{attribute 'qualified_only'}\n" + MINE, 'eIdle']);
            assert(!/qualified_only/.test(c.text), 'NAMES: a value the project gives only with its type\'s name takes no plain name');
            c = checkOf({ SynA: enumOf('E_L', 'eSame := 0'), SynB: enumOf('E_K', 'eSame := 0') }, 'eSame');
            assert(c.drops("Ambiguous enum member 'eSame' \u2014 qualify as 'E_K.eSame or E_L.eSame'") && !c.drops("Ambiguous enum member 'eMine' \u2014 qualify as 'E_A.eMine or E_B.eMine'"), 'PACK: a value two packs have is not reported as ambiguous');

            c = checkOf({ SynA: enumOf('E_L', 'eIdle := 0') }, ["// {attribute 'qualified_only'}\n(* {attribute 'qualified_only'} *)\n" + MINE, 'E_L eIdle']);
            assert(/\{attribute 'qualified_only'\}\nTYPE E_L :/.test(c.text), `NAMES: an attribute in a comment is none (${c.text})`);
            const L = { SynA: enumOf('E_L', 'eIdle := 4, eOther := 5') + listOf('GVL_L', '    eRun : DINT;\n    nFree : DINT;', '') };
            const written = (/** @type {string} */ code) => checkOf(L, [MINE, code]).text;
            assert(/E_L :\n\(eOther := 5\)/.test(written('l := eOther; e := eIdle;')) && !/qualified_only/.test(written('l := eOther; e := eIdle;')), `NAMES: only the value goes when another of the enumeration is used plainly (${written('l := eOther; e := eIdle;')})`);
            assert(/\] TYPE E_L :\n\(eIdle := 4, eOther := 5\)/.test(written('l := eOther; e := E_U.eIdle; l := E_L.eIdle;')), `NAMES: nothing changes when no plain name can mean both (${written('l := eOther; e := E_U.eIdle; l := E_L.eIdle;')})`);
            assert(/qualified_only'\}\nTYPE E_L :\n\(eIdle := 4, eOther := 5\)/.test(written('l := E_L.eIdle; e := eIdle;')), 'NAMES: the value stays when it is used with its type\'s name');
            assert(/\neRun : DINT|\teRun : DINT/.test(written('n := GVL_L.eRun; e := E_U.eRun;')) && !/qualified_only/.test(written('n := GVL_L.eRun; e := E_U.eRun;')), `NAMES: so for a list variable (${written('n := GVL_L.eRun; e := E_U.eRun;')})`);
            assert(/qualified_only'\}\nVAR_GLOBAL\n\teRun : DINT/.test(written('n := GVL_L.eRun; e := eRun;')), `NAMES: a list variable used with its list's name stays, and needs it (${written('n := GVL_L.eRun; e := eRun;')})`);
            assert(!checkOf({ SynA: enumOf('E_L', 'eIdle := 0') }, [MINE, 'TYPE E_V : (eIdle, eStop); END_TYPE', 'eIdle E_L']).drops("Ambiguous enum member 'eIdle' \u2014 qualify as 'E_U.eIdle or E_V.eIdle'"), 'PACK: a value two enumerations of the project have is reported');

            assert(/qualified_only/.test(checkOf({}, [MINE, 'l := eOther; e := eIdle;'], [{ kind: 'enum', name: 'E_L', values: [{ name: 'eIdle', value: '' }, { name: 'eOther', value: '' }] }]).text), 'NAMES: a value before one without a known number stays');

            // The project's own symbols with a name a pack has too
            const OWN = 'FUNCTION_BLOCK FB_U EXTENDS FB_T\nVAR_IN_OUT\n    sText : STRING;\nEND_VAR\nMETHOD PUBLIC MMine : BOOL\nVAR_INPUT\n    n : INT;\nEND_VAR\nEND_METHOD\nPROPERTY nMine : INT\nGET\nEND_GET\nEND_PROPERTY\nEND_FUNCTION_BLOCK';
            c = checkOf({ SynA: FB + listOf('GVL_L', '    cMax : DINT := 3;') }, ['VAR CONSTANT cMax : INT := 1; END_VAR cMax := 5; GVL_L.cMax', OWN, 'FUNCTION_BLOCK FB_V EXTENDS FB_U\nEND_FUNCTION_BLOCK']);
            for (const m of ["Cannot assign to CONSTANT variable 'cMax'", "VAR_IN_OUT 'sText' must be bound to a variable, not a literal", "Method 'MMine' of 'FB_U' takes 1 argument, got 2", "Method 'MMine' of 'FB_V' has no parameter named 'NTYPO'", "Property 'nMine' of 'FB_U' is read-only (no SET accessor)."])
                assert(!c.drops(m), `PACK: the project's own is reported: ${m}`);
            assert(c.drops("Method 'M' of 'FB_V' takes 1 argument, got 2"), 'PACK: what its block inherits from a pack is not');

            // A member that replaces a library's with another access specifier
            const HOOK = 'FUNCTION_BLOCK FB_H\nMETHOD Hook : BOOL\nEND_METHOD\nPROPERTY nProp : INT\nGET\nEND_GET\nEND_PROPERTY\nEND_FUNCTION_BLOCK\n';
            const HOOKED = 'FUNCTION_BLOCK FB_U EXTENDS FB_H\nMETHOD PROTECTED Hook : BOOL\nEND_METHOD\nMETHOD PUBLIC Mine : BOOL\nEND_METHOD\nEND_FUNCTION_BLOCK';
            const access = (/** @type {string} */ what, own = 'PROTECTED', base = 'FB_H') => `${what} of FUNCTION_BLOCK 'FB_U' is ${own}, the one of '${base}' it overrides is PUBLIC: give both the same access specifier`;
            const hookBase = { kind: 'fb', name: 'FB_H', io: [], methods: [{ name: 'Hook', returnType: 'BOOL', params: [] }], properties: [{ name: 'nProp', type: 'INT', get: true, set: false }] };
            for (const [from, h] of /** @type {Array<[string, any]>} */ ([['a pack', checkOf({ SynA: HOOK }, HOOKED)], ['the .tmc', checkOf({}, HOOKED, [hookBase])]])) {
                for (const m of [access("Method 'Hook'"), access("Property 'nProp'"), access("GET of property 'nProp'"), access("Method 'Hook'", 'PROTECTED (it has no access specifier, which IEC 61131-3 reads as PROTECTED)')])
                    assert(h.drops(m), `ACCESS: ${from} does not say a member's access, so a difference is not reported: ${m}`);
                assert(!h.drops(access("Method 'Mine'", 'PROTECTED', 'FB_Mine')), `ACCESS: a difference from a project block is reported (${from})`);
            }
            c = checkOf({}, HOOKED, [{ ...hookBase, origin: 'archive' }]);
            assert(!c.drops(access("Method 'Hook'")) && !c.drops(access("Property 'nProp'")), 'ACCESS: an installed library archive says it, so a difference is reported');
            assert(!c.drops(access("SET of property 'nProp'", 'PRIVATE')), 'ACCESS: and so of a GET or SET alone');
            assert(!checkOf({ SynA: HOOK }, [HOOK, HOOKED]).drops(access("Method 'Hook'")), 'ACCESS: a project block with the name of a library\'s is the project\'s');

            // The modifiers a pack writes
            const MARKED = 'INTERFACE I_K\nMETHOD Asked : BOOL\nEND_METHOD\nEND_INTERFACE\n'
                + 'FUNCTION_BLOCK ABSTRACT FB_K IMPLEMENTS I_K\nMETHOD PROTECTED Prot : BOOL\nEND_METHOD\nMETHOD PRIVATE Priv : BOOL\nEND_METHOD\nMETHOD INTERNAL Int : BOOL\nEND_METHOD\n'
                + 'METHOD INTERNAL Asked : BOOL\nEND_METHOD\nMETHOD FINAL Last : BOOL\nEND_METHOD\nMETHOD PROTECTED ABSTRACT Todo : BOOL\nEND_METHOD\nMETHOD Open : BOOL\nEND_METHOD\n'
                + 'PROPERTY nSet : INT\nGET\nEND_GET\nSET PRIVATE\nEND_SET\nEND_PROPERTY\nPROPERTY FINAL nGet : INT\nGET INTERNAL\nEND_GET\nEND_PROPERTY\nEND_FUNCTION_BLOCK\n'
                + 'FUNCTION_BLOCK FINAL FB_End\nEND_FUNCTION_BLOCK\n';
            c = checkOf({ SynA: MARKED }, 'FB_K FB_End');
            for (const line of ['FUNCTION_BLOCK ABSTRACT FB_K IMPLEMENTS I_K', 'FUNCTION_BLOCK FINAL FB_End', 'METHOD PROTECTED Prot : BOOL', 'METHOD PRIVATE Priv : BOOL', 'METHOD FINAL Last : BOOL',
                'METHOD PROTECTED ABSTRACT Todo : BOOL', 'METHOD Open : BOOL', 'SET PRIVATE', 'PROPERTY FINAL nGet : INT'])
                assert(c.text.replace(/^\[.*?\] /gm, '').split('\n').includes(line), `ACCESS: a pack's modifier is written for the check: ${line} (${c.text})`);
            assert(/^METHOD PRIVATE Int : BOOL$/m.test(c.text) && /^GET PRIVATE$/m.test(c.text), 'ACCESS: an INTERNAL member is closed to the project, whose files the compiler takes the declarations for');
            assert(/^METHOD Asked : BOOL$/m.test(c.text), 'ACCESS: one that an interface asks for stays open: the compiler refuses the block otherwise');
            const other = (/** @type {string} */ name, /** @type {string} */ its) => `Method '${name}' of FUNCTION_BLOCK 'FB_U' is PUBLIC, the one of 'FB_K' it overrides is ${its}: give both the same access specifier`;
            assert(!c.drops(other('Prot', 'PROTECTED')), 'ACCESS: a difference from an access that the pack writes is reported');
            assert(c.drops(other('Open', 'PUBLIC')), 'ACCESS: a pack made before the modifiers does not say that a member without one is PUBLIC');
            assert(!c.drops("SET of property 'nSet' of FUNCTION_BLOCK 'FB_U' is PUBLIC, the one of 'FB_K' it overrides is PRIVATE: give both the same access specifier"), 'ACCESS: so for a SET that the pack marks');

            assert(c.reclassify("Cannot call PRIVATE method 'Int' of 'FB_K' from outside 'FB_K'.") === "Cannot call INTERNAL method 'Int' of 'FB_K': only its library may use it.",
                `ACCESS: the message names the library's own word (${c.reclassify("Cannot call PRIVATE method 'Int' of 'FB_K' from outside 'FB_K'.")})`);
            assert(c.reclassify("Cannot call PRIVATE method 'Priv' of 'FB_K' from outside 'FB_K'.") === "Cannot call PRIVATE method 'Priv' of 'FB_K' from outside 'FB_K'.", 'ACCESS: a PRIVATE one stays as it is');
            for (const m of ["Cannot call PRIVATE method 'Int' of 'FB_K' from outside 'FB_K'.", "Cannot call PROTECTED method 'Prot' of 'FB_K' from 'PROGRAM'.", "Cannot access PRIVATE SET of property 'nSet' of 'FB_K' from outside 'FB_K'.",
                "Cannot instantiate ABSTRACT FUNCTION_BLOCK 'FB_K'.", "Cannot extend FINAL FUNCTION_BLOCK 'FB_End'."]) assert(!c.drops(m), `ACCESS: reported on a pack's word: ${m}`);

            // 6, 9: constants
            const level = (/** @type {any} */ row) => [{ kind: 'gvl', name: 'GVL_S', members: [{ name: 'nLevel', type: 'DINT', value: '', ...row }] }];
            c = checkOf({ SynB: listOf('GVL_S', '    nLevel : DINT := 3;') }, 'nLevel', level({}));
            assert(/VAR_GLOBAL\n\tnLevel : DINT;/.test(c.text), `PACK: another library's constant does not make a variable one (${c.text})`);
            c = checkOf({ SynA: listOf('GVL_S', '    nLevel : DINT := 3;') }, 'nLevel', level({}));
            assert(c.drops("Cannot assign to CONSTANT variable 'nLevel'") && !c.drops("Cannot assign to CONSTANT variable 'nMine'"), 'PACK: that a variable is a constant is not reported on a pack\'s word');
            assert(!checkOf({}, 'nLevel', level({ constant: true })).drops("Cannot assign to CONSTANT variable 'nLevel'"), 'PACK: it is on another source\'s');
            c = checkOf({ SynA: listOf('GC', '    cMax : DINT := 10;\n    cSame : DINT := 1;'), SynB: listOf('GC', '    cMax : DINT := 99;\n    cSame : DINT := 1;') }, 'cMax cSame');
            assert(!/cMax/.test(c.text) && /cSame : DINT := 1;/.test(c.text), `PACK: a constant two packs give different values is not declared (${c.text})`);
            c = checkOf({ SynA: listOf('GC', '    cMax : DINT := 10;'), SynB: listOf('GC', '    cMax : DINT := 99;') }, 'cMax', [{ kind: 'gvl', name: 'GC', members: [{ name: 'cMax', type: 'DINT', value: '', constant: true }] }]);
            assert(!/:= 10|:= 99/.test(c.text), `PACK: nor given one of them when another source declares it (${c.text})`);

            c = checkOf({ SynA: listOf('GC', '    cMax : DINT := 10;'), SynB: listOf('GC', '    cMax : DINT := 99;') + 'FUNCTION F_B : BOOL\nVAR_INPUT\n    a : ARRAY[0..GC.cMax] OF INT;\nEND_VAR\nEND_FUNCTION\n' }, 'F_B');
            assert(!/0\.\.10\]|0\.\.99\]/.test(c.text), `PACK: nor used as an array bound (${c.text})`);
            const alias = (/** @type {string} */ t) => `TYPE T_M : ${t};\nEND_TYPE\n`;
            assert(!/T_M/.test(checkOf({ SynA: alias('INT'), SynB: alias('REAL') }, 'T_M').text) && /T_M/.test(checkOf({ SynA: alias('INT'), SynB: alias('INT') }, 'T_M').text), 'PACK: an alias two libraries give different types is not declared');

            // 7, 8: a list under a name of its own
            c = checkOf({ SynA: 'TYPE GVL_T :\nSTRUCT\n    a : INT;\nEND_STRUCT\nEND_TYPE\n' + listOf('GVL_T', '    cA : DINT := 3;') + 'FUNCTION F_T : BOOL\nVAR_INPUT\n    a : ARRAY[0..GVL_T.cA] OF INT;\nEND_VAR\nEND_FUNCTION\n' }, 'F_T');
            assert(/ARRAY ?\[0\.\.3\] OF INT/.test(c.text), `LISTS: so for a list named like a type (${c.text})`);
            c = checkOf({ SynA: 'TYPE GVL_T :\nSTRUCT\n    a : INT;\nEND_STRUCT\nEND_TYPE\n' + listOf('GVL_T', '    cA : DINT := 3;') }, 'GVL_T cA');
            assert(c.drops("Cannot access members of type 'GVL_T' directly; use an instance variable"), 'PACK: a list named like a type is not reported when used by its name');
            c = checkOf({}, 'F_Q', [{ kind: 'gvl', name: 'GVL', members: [{ name: 'cN', type: 'DINT', value: '3', constant: true }] },
                { kind: 'function', name: 'F_Q', returnType: 'BOOL', io: [{ name: 'a', type: 'ARRAY [0..GVL.cN] OF INT', scope: 'VAR_INPUT' }] }], { name: 'GVL', text: 'VAR_GLOBAL\n\tnMine : INT;\nEND_VAR' });
            assert(/FUNCTION F_Q : BOOL\nVAR_INPUT\n\ta : ARRAY ?\[0\.\.3\] OF INT;/.test(c.text), `LISTS: a library's own types still find its list by its name (${c.text})`);

            // 10: comments
            const itf = [{ kind: 'interface', name: 'I_B', methods: [{ name: 'MGo', returnType: 'BOOL', params: [{ name: 'a', type: 'INT', scope: 'VAR_IN_OUT', anyConstant: true }] }] }];
            assert(/METHOD MGo/.test(checkOf({}, 'I_B // this IMPLEMENTS I_B', itf).text) && !/METHOD MGo/.test(checkOf({}, 'FUNCTION_BLOCK FB_U IMPLEMENTS I_A, (* x *) I_B', itf).text), 'IN_OUT: a comment does not say what a block implements');

            // What the packs may lack: parameters and list variables, and a call's errors
            c = checkOf({ SynA: FB + listOf('GVL_P', '    cP : DINT := 1;') + 'FUNCTION F_P : BOOL\nVAR_INPUT\n    a : INT;\nEND_VAR\nEND_FUNCTION\n' }, 'FB_T cP F_P', [{ kind: 'fb', name: 'FB_Tmc', io: [] }]);
            assert(c.drops('FB_T has no input or output named NNEW') && !c.drops('FB_Tmc has no input or output named NNEW'), 'PACK: a parameter a pack\'s block lacks is not reported');
            assert(c.drops("'CNEW' is not a variable of global variable list 'GVL_P'"), 'PACK: nor a variable a pack\'s list lacks');
            assert(c.drops("'F_P' requires 1 argument(s), got 2"), 'PACK: nor the arguments of a pack\'s function');
            const arch = checkOf({ SynA: listOf('GVL_P', '    cP : DINT := 1;') }, 'cP', [{ kind: 'alias', name: 'T_Any', baseType: 'INT', origin: 'archive' }]);
            assert(!/cP/.test(arch.text), 'PACK: a library an archive gives takes nothing from its pack');
            assert(/\[GVL_P\]/.test(checkOf({ DepA: listOf('GVL_P', '    cP : DINT := 1;') }, 'cP', [{ kind: 'gvl', name: 'GVL_X', library: 'SynX', namespace: 'SynX', members: [{ name: 'cP', type: 'DINT', value: '', constant: true }] }]).text), 'PACK: a name another source knows is declared from a library only another one needs');
            c = checkOf({}, 'GVL.cQ', [{ kind: 'gvl', name: 'GVL', qualifiedOnly: true, members: [{ name: 'cQ', type: 'DINT', value: '1', constant: true }] }], { name: 'GVL', text: 'VAR_GLOBAL\n\tnMine : INT;\nEND_VAR' });
            assert(/\[\w+_GVL\] \{attribute 'qualified_only'\}\nVAR_GLOBAL CONSTANT\n\tcQ/.test(c.text), `LISTS: a list whose variables need its name is declared under another, and still needs it (${c.text})`);
        }
        // What a pack leaves out is no proof that the library does not have it
        const packCheck = ld.prepareLibraryCheck({ projectDir: project.projectDir, roots: [project.ws], inputs, compilerPath: BUNDLED, stubCacheDir: cache, knowledge: undefined });
        // The packs write every in-out parameter without CONSTANT, also those that take a literal
        assert(/METHOD MText : BOOL\nVAR_IN_OUT CONSTANT\n\tsKey : STRING;\nEND_VAR/.test(all), `PACK: an in-out parameter takes a literal too (${all})`);
        // nor in what order in-out and other parameters stand
        assert(!/MMixed/.test(all) && use('F_SynPackedMixed()') === '' && packed.knownNames.has('f_synpackedmixed'), 'PACK: a method or function whose parameter order is lost is not declared');
        const e = (/** @type {string} */ message) => ({ severity: 'error', message });
        const drops = (/** @type {string} */ message) => packCheck.filter.select([e(message)]).size === 1;
        assert(drops("Function block 'FB_SYNPACKED' has no method 'NOWHERE'") && drops("Function block 'FB_SYNPACKED' has no member 'NOWHERE'"), 'PACK: a member the pack does not have is not reported');
        assert(!drops("Undeclared variable 'NOWHERE'") && !drops("Function block 'FB_SYNLOGGER' has no method 'NOWHERE'"), 'PACK: a typo elsewhere still is');
        // XAE may write a reference without its namespace (with library parameters it does)
        {
            const w = buildSynthLibProject({ root: SCRATCH });
            const file = path.join(w.projectDir, 'SynProj_PLC.plcproj');
            fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(\s*)<PlaceholderReference/, '$1<PlaceholderReference Include="SynPackBase"><DefaultResolution>SynPackBase, * (Synthetic Co)</DefaultResolution></PlaceholderReference>$&'));
            const plain = ld.gatherLibraryKnowledge({ projectDir: w.projectDir, roots: [w.ws], stubCacheDir: cache });
            assert(plain.decls.get('st_synhead').topLevel === true && plain.stats.stubPacks === 2, 'PACK: a reference without a namespace is one too');
            w.cleanup();
        }
        const none = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], stubCacheDir: path.join(SCRATCH, 'no-packs') });
        assert(none.stats.stubPacks === 0 && !none.decls.has('fb_synpacked'), 'PACK: without a downloaded pack nothing changes');
    }

    // ── An enumeration value its base type has only as a bit pattern ──────────────────────────────────
    {
        const e = { kind: 'enum', name: 'E_SynWide', origin: 'archive', topLevel: true, baseType: 'INT', values: [{ name: 'eA', value: '1' }, { name: 'eNone', value: '65535' }, { name: 'eLow', value: '-32768' }, { name: 'eFar', value: '70000' }] };
        const written = (/** @type {string} */ baseType) => ld.buildDeclarations({ ...knowledge, decls: new Map([['e_synwide', { ...e, baseType }]]) }, { texts: ['E_SynWide'], userNames: new Set(), compilerNames: new Set() }).files.map((/** @type {any} */ x) => x.text).join('');
        assert(/\(eA := 1, eNone := -1, eLow := -32768, eFar := 4464\) INT;/.test(written('INT')), `ENUM: a value outside INT is written as the INT with its bits (${written('INT')})`);
        assert(/eNone := 65535, eLow := 32768, eFar := 4464\) UINT;/.test(written('UINT')) && /eNone := 65535/.test(written('DINT')) && /eFar := 70000\);/.test(written('')), 'ENUM: so for an unsigned base; one that fits, or without a base, stays');
    }

    // ── No dump: the .tmc and the archive names still give types and the filter ───────────────
    {
        const noDump = buildSynthLibProject({ root: SCRATCH, withDump: false });
        const p = ld.prepareLibraryCheck({ projectDir: noDump.projectDir, roots: [noDump.ws], inputs: inputsOf(noDump), compilerPath: BUNDLED });
        const t = p.extraFiles.map(f => f.text).join('\n');
        assert(!p.hasSignatures && p.referencesLibraries, 'NO DUMP: reported as such, for the one-time hint');
        assert(/TYPE ST_SynPos/.test(t) && /FUNCTION_BLOCK FB_SynAxis/.test(t) && !/FUNCTION F_SynAdd/.test(t), 'NO DUMP: the .tmc\'s types are declared; functions are not (no signatures)');
        const dropped = p.filter.select([{ severity: 'error', message: "Undeclared function 'F_SYNADD'" }, { severity: 'error', message: "Undeclared function 'F_SYNADDD'" }]);
        assert(dropped.size === 1, 'NO DUMP: an archive name is filtered, a typo is not');
        noDump.cleanup();
    }

    // ── The dump parser keeps every function output ───────────────────────────────────────────
    {
        const parsed = parseLibrarySignaturesXml(SIGNATURES);
        const distance = parsed.libraries[0].functions.find(x => x.name === 'F_SynDistance');
        assert(distance.returnType === 'LREAL' && distance.outputs.map(o => o.name).join() === 'F_SynDistance,bValid', 'DUMP: a function keeps all its outputs');
    }

    // Alias base types and constant values of a dump TC Toolkit wrote from an archive
    {
        const OPAQUE = '<TypeSignature type="Type"><Name>T_SynOpaque</Name></TypeSignature>';
        const init = (rows) => `<TcToolkitFbInit>${[['bInitRetains', 'BOOL'], ['bInCopyCode', 'BOOL'], ...rows].map(([name, type]) => `<InitInput><Name>${name}</Name><DataType>${type}</DataType></InitInput>`).join('')}</TcToolkitFbInit>`;
        const extra = '<TypeSignature type="Type"><Name>T_SynCapacity</Name><TcToolkitBaseType>DINT(GVL_SynLimits.cSynLow..GVL_SynLimits.cSynHigh)</TcToolkitBaseType></TypeSignature>'
            + '<TypeSignature type="Type"><Name>T_SynCount</Name><TcToolkitBaseType>UDINT</TcToolkitBaseType></TypeSignature>'
            + '<TypeSignature type="Type"><Name>T_SynUnknownRange</Name><TcToolkitBaseType>DINT(0..cSynNoValue)</TcToolkitBaseType></TypeSignature>'
            + `<TypeSignature type="FunctionBlock"><Name>FB_SynStore</Name>${init([['nCapacity', 'T_SynCapacity'], ['nCount', 'T_SynCount']])}</TypeSignature>`
            + `<TypeSignature type="FunctionBlock"><Name>FB_SynRanged</Name>${init([['nRange', 'T_SynUnknownRange']])}</TypeSignature>`
            + '<TypeSignature type="VarGlobal"><Name>GVL_SynLimits</Name><Constants>'
            + '<Constant><Name>cSynLow</Name><DataType>DINT</DataType><TcToolkitValue>0</TcToolkitValue></Constant>'
            + '<Constant><Name>cSynHigh</Name><DataType>DINT</DataType><TcToolkitValue>100</TcToolkitValue></Constant>'
            + '<Constant><Name>cSynNoValue</Name><DataType>DINT</DataType></Constant></Constants></TypeSignature>';
        const q = buildSynthLibProject({ root: SCRATCH, signatures: (xml) => xml.replace(OPAQUE, OPAQUE + extra) });
        const k = ld.gatherLibraryKnowledge({ projectDir: q.projectDir, roots: [q.ws] });
        const capacity = k.decls.get('t_syncapacity');
        assert(capacity && capacity.kind === 'alias' && capacity.baseType === 'DINT(GVL_SynLimits.cSynLow..GVL_SynLimits.cSynHigh)' && capacity.origin === 'sig',
            `ALIAS: the dump's alias is a declaration with its base type (${JSON.stringify(capacity)})`);
        assert(!k.decls.has('t_synopaque'), 'ALIAS: a type the dump gives no base type for is still only a name');
        const limits = k.decls.get('gvl_synlimits');
        assert(limits && limits.members.map(m => `${m.name}=${m.value}`).join() === 'cSynLow=0,cSynHigh=100,cSynNoValue=', 'ALIAS: a dump constant keeps the value the dump gives');
        const set = ld.buildDeclarations(k, { texts: ['fb : FB_SynStore(nCapacity := 8, nCount := 1); r : FB_SynRanged(nRange := 1);'], userNames: new Set(), compilerNames: new Set() });
        const all = set.files.map(f => f.text).join('\n');
        assert(/TYPE T_SynCapacity : DINT \(0\.\.100\);/.test(all), `ALIAS: a subrange alias is written with the constants' values as its bounds (${all})`);
        assert(/TYPE T_SynCount : UDINT;/.test(all), 'ALIAS: a plain alias is written');
        assert(/FUNCTION_BLOCK FB_SynStore\nMETHOD FB_init : BOOL\nVAR_INPUT\n[\s\S]*?\tnCapacity : T_SynCapacity;\n\tnCount : T_SynCount;/.test(all), 'ALIAS: an FB_init input of an alias type is declared');
        assert(!/T_SynUnknownRange/.test(all) && !/nRange :/.test(all), 'ALIAS: a subrange with a bound of unknown value is not written, nor the input that needs it');
        // What two dump libraries say differently is not known, whichever comes first
        const OTHER_FN = '<TypeSignature type="Function"><Name>F_SynOtherOnly</Name>';
        const type = (name, base) => `<TypeSignature type="Type"><Name>${name}</Name><TcToolkitBaseType>${base}</TcToolkitBaseType></TypeSignature>`;
        const list = (name, rows) => `<TypeSignature type="VarGlobal"><Name>${name}</Name><Constants>${rows.map(([n, v]) => `<Constant><Name>${n}</Name><DataType>DINT</DataType>${v === '' ? '' : `<TcToolkitValue>${v}</TcToolkitValue>`}</Constant>`).join('')}</Constants></TypeSignature>`;
        const MOTION_LIB = /<Library>\s*<LibraryName>Synthetic Motion Library[\s\S]*?<\/Library>/;
        const last = (/** @type {string} */ xml) => { const lib = (MOTION_LIB.exec(xml) || [''])[0]; return xml.replace(lib, '').replace('</LibrarySignatures>', lib + '</LibrarySignatures>'); };
        const written = (/** @type {string} */ mine, /** @type {string} */ others, /** @type {string} */ unit, referencedLast = false) => {
            const w = buildSynthLibProject({ root: SCRATCH, signatures: (xml) => { const x = xml.replace(OPAQUE, OPAQUE + mine).replace(OTHER_FN, others + OTHER_FN); return referencedLast ? last(x) : x; } });
            try {
                const kn = ld.gatherLibraryKnowledge({ projectDir: w.projectDir, roots: [w.ws] });
                return ld.buildDeclarations(kn, { texts: [unit], userNames: new Set(), compilerNames: new Set() }).files.map(f => f.text).join('\n');
            } finally { w.cleanup(); }
        };
        const store = (t) => `<TypeSignature type="FunctionBlock"><Name>FB_SynStore</Name>${init([['nCapacity', t]])}</TypeSignature>`;
        const use = 'fb : FB_SynStore(nCapacity := 8);';
        let out = written(type('T_SynCap', 'STRING(20)') + store('T_SynCap'), type('T_SynCap', 'INT'), use);
        assert(!/TYPE T_SynCap/.test(out) && !/nCapacity :/.test(out), `ALIAS: an alias two libraries give different base types is not written (${out})`);
        out = written(type('T_SynCap', 'STRING(20)') + store('T_SynCap'), type('T_SynCap', 'INT'), use, true);
        assert(!/TYPE T_SynCap/.test(out) && !/nCapacity :/.test(out), `ALIAS: nor when the other library comes first (${out})`);
        for (const flip of [false, true]) {
            out = written('<TypeSignature type="Type"><Name>T_SynCap</Name></TypeSignature>' + store('T_SynCap'), type('T_SynCap', 'INT'), use, flip);
            assert(!/TYPE T_SynCap/.test(out), `ALIAS: a name one library has as a type without a base type is no alias of another's (${flip}: ${out})`);
            out = written('<TypeSignature type="Interface"><Name>T_SynCap</Name></TypeSignature>' + store('T_SynCap'), type('T_SynCap', 'INT'), use, flip);
            assert(!/TYPE T_SynCap/.test(out), `ALIAS: nor a name one library has as an interface (${flip})`);
            out = written(type('T_SynCap', 'DINT(0..GVL_SynFar.cSynHi)') + store('T_SynCap'), list('GVL_SynFar', [['cSynHi', '100']]), use, flip);
            assert(!/TYPE T_SynCap/.test(out), `ALIAS: a value only a library the project does not reference gives is no bound (${flip}: ${out})`);
            out = written('', list('GVL_SynZed', [['cSynMax', '']]), 'x := F_SynBounded(aData := a);', flip);
            assert(/aData : ARRAY \[0\.\.15\] OF/.test(out), `ALIAS: a like-named constant without a value in another library's list leaves a bound as it was (${flip}: ${out})`);
        }
        out = written(type('T_SynCap', 'STRING(20)') + store('T_SynCap'), type('T_SynCap', 'string (20)'), use);
        assert(/TYPE T_SynCap : STRING\(20\);/.test(out) && /nCapacity : T_SynCap;/.test(out), `ALIAS: the same base type twice is one alias (${out})`);
        out = written(type('T_SynCap', 'DINT(0..GVL_SynLim.cSynHi)') + store('T_SynCap') + list('GVL_SynLim', [['cSynHi', '200']]), list('GVL_SynLim', [['cSynHi', '100']]), use);
        assert(!/TYPE T_SynCap/.test(out), `ALIAS: a constant two libraries give different values is no bound (${out})`);
        out = written(type('T_SynCap', 'DINT(0..cSynNew)') + store('T_SynCap') + list('GVL_SynLim', [['cSynNew', '']]), list('GVL_SynOtherLim', [['cSynNew', '3']]), use);
        assert(!/TYPE T_SynCap/.test(out), `ALIAS: a constant without a value does not take a like-named one's of another list (${out})`);
        out = written(type('T_SynCap', 'DINT(0..GVL_SynLim.cSynHi)') + store('T_SynCap') + list('GVL_SynLim', [['cSynHi', '200']]), list('GVL_SynOtherLim', [['cSynHi', '100']]), use);
        assert(/TYPE T_SynCap : DINT \(0\.\.200\);/.test(out), `ALIAS: a bound qualified with its list takes that list's value (${out})`);
        out = written(type('T_SynCap', 'DINT(0..cSynHi)') + store('T_SynCap') + list('GVL_SynLim', [['cSynHi', '200']]), list('GVL_SynOtherLim', [['cSynHi', '100']]), use);
        assert(/TYPE T_SynCap : DINT \(0\.\.200\);/.test(out), `ALIAS: a plain bound does not take the value of a list the project does not reference (${out})`);
        q.cleanup();
    }

    // One name in two library lists: the list user code reads it from without a qualifier declares it
    {
        const OPAQUE = '<TypeSignature type="Type"><Name>T_SynOpaque</Name></TypeSignature>';
        const list = (name, rows) => `<TypeSignature type="VarGlobal"><Name>${name}</Name><Constants>${rows.map(([n, t]) => `<Constant><Name>${n}</Name><DataType>${t}</DataType></Constant>`).join('')}</Constants></TypeSignature>`;
        const library = (title, body) => `<Library><LibraryName>${title}</LibraryName><Version>1.0.0.0</Version><Distributor>Synthetic Co</Distributor><TypeSignatures>${body}</TypeSignatures></Library>`;
        /** The declarations of the lists, for a second library whose reference is or is not a system library's. */
        const lists = (/** @type {string} */ title, /** @type {string} */ listName, /** @type {{second?: boolean, first?: boolean}} */ system = {}) => {
            const w = buildSynthLibProject({ root: SCRATCH, references: [[title, title.replace(/ /g, '')]],
                signatures: (xml) => xml.replace(OPAQUE, OPAQUE + list('GVL_SynMath', [['PI', 'LREAL'], ['cSynTwo', 'LREAL']]))
                    .replace('</LibrarySignatures>', library(title, list(listName, [['PI', 'LREAL'], ['cSynMeterOnly', 'INT']])) + '</LibrarySignatures>') });
            try {
                const plcproj = path.join(w.projectDir, 'SynProj_PLC.plcproj');
                let xml = fs.readFileSync(plcproj, 'utf8');
                const mark = (/** @type {string} */ ns) => { xml = xml.replace(`<Namespace>${ns}</Namespace>`, `$&\n      <SystemLibrary>true</SystemLibrary>`); };
                if (system.second) mark(title.replace(/ /g, ''));
                if (system.first) mark('SynMotion');
                fs.writeFileSync(plcproj, xml);
                const kn = ld.gatherLibraryKnowledge({ projectDir: w.projectDir, roots: [w.ws] });
                const set = ld.buildDeclarations(kn, { texts: ['x := PI * cSynTwo + cSynMeterOnly;'], userNames: new Set(), compilerNames: new Set() });
                const of = (/** @type {string} */ name) => (set.files.find(file => file.globalListName === name) || { text: '' }).text;
                return { math: of('GVL_SynMath'), other: of(listName) };
            } finally { w.cleanup(); }
        };
        const has = (/** @type {string} */ listText, /** @type {string} */ name) => new RegExp(`\\t${name} :`).test(listText);
        let r = lists('Second Lib', 'GVL_SynMeter');
        assert(has(r.math, 'PI') && has(r.other, 'PI'), 'LISTS: two ordinary lists both declare a name they share (which is meant is not known)');
        r = lists('Second Lib', 'GVL_SynMeter', { second: true });
        assert(has(r.math, 'PI') && !has(r.other, 'PI') && has(r.other, 'cSynMeterOnly'),
            `LISTS: a system library's list does not declare a name an ordinary library's list has; its other names stay (${JSON.stringify(r)})`);
        r = lists('Second Lib', 'GVL_SynMeter', { second: true, first: true });
        assert(has(r.math, 'PI') && has(r.other, 'PI'), 'LISTS: two system libraries\' lists both declare it');
        r = lists('VisuElemMeter', 'CommonConstants');
        assert(has(r.math, 'PI') && !has(r.other, 'PI') && has(r.other, 'cSynMeterOnly'),
            `LISTS: a list that takes a qualifier does not declare a name another library's list has (${JSON.stringify(r)})`);
        r = lists('VisuElemMeter', 'GVL_SynMeter');
        assert(has(r.other, 'PI'), 'LISTS: only the list known to take a qualifier is treated so');
    }

    // ── A library installed as a `.library` archive is declared from the archive ─────────────────────
    // ── Interfaces of a `.tmc`, and names the compiler refuses ─────────────────────────────────────
    {
        const m = (/** @type {string} */ name, type = 'BOOL', param = '') => `<Method><Name>${name}</Name><ReturnType>${type}</ReturnType>${param ? `<Parameter><Name>${param}</Name><Type>DINT</Type><BitSize>32</BitSize></Parameter>` : ''}</Method>`;
        const type = (/** @type {string} */ name, /** @type {string} */ body) => `<DataType><Name Namespace="SynMotion">${name}</Name><BitSize>64</BitSize>${body}</DataType>`;
        const field = (/** @type {string} */ name) => `<SubItem><Name>${name}</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem>`;
        const w = buildSynthLibProject({ tmc: (/** @type {string} */ xml) => xml.replace('</DataTypes>',
            type('I_SynSource', '<ExtendsType GUID="{18071995-0000-0000-0000-000000000018}">PVOID</ExtendsType>' + m('SynOpen', 'BOOL', 'nMode') + m('__getnSynDepth', 'DINT') + m('__setnSynDepth', 'BOOL', 'nSynDepth'))
            + type('I_SynDeep', '<ExtendsType Namespace="SynMotion">I_SynSource</ExtendsType>' + m('SynDive'))
            + type('FB_SynSource', '<Implements Namespace="SynMotion">I_SynDeep</Implements>' + m('SynDive') + m('__getnSynDepth', 'DINT') + '<Properties><Property><Name>PouType</Name></Property></Properties>')
            + type('ST_SynWords', field('nPlain') + field('Protected'))
            + type('ST_SynWordOnly', field('Private'))
            + type('ST_SynWordChild', '<ExtendsType Namespace="SynMotion">ST_SynWordOnly</ExtendsType>' + field('nMore'))
            + '</DataTypes>') });
        try {
            const kn = ld.gatherLibraryKnowledge({ projectDir: w.projectDir, roots: [w.ws] });
            const written = ld.buildDeclarations(kn, { texts: ['FB_SynSource ST_SynWords ST_SynWordChild'], userNames: new Set(), compilerNames: new Set(), compilerTypes: new Set() }).files.map(f => f.text).join('\n');
            assert(/INTERFACE I_SynSource\nMETHOD SynOpen : BOOL\nVAR_INPUT\n\tnMode : DINT;\nEND_VAR\nEND_METHOD\nPROPERTY nSynDepth : DINT\nGET\nEND_GET\nSET\nEND_SET\nEND_PROPERTY\nEND_INTERFACE/.test(written), `TMC: a type with the base PVOID is an interface (${written})`);
            assert(/INTERFACE I_SynDeep EXTENDS I_SynSource\nMETHOD SynDive : BOOL\nEND_METHOD\nEND_INTERFACE/.test(written), 'TMC: a type whose base is an interface is one');
            const source = (/FUNCTION_BLOCK FB_SynSource[\s\S]*?END_FUNCTION_BLOCK/.exec(written) || [''])[0];
            assert(/^FUNCTION_BLOCK FB_SynSource IMPLEMENTS I_SynDeep\n/.test(source), `TMC: a block has its interfaces (${source})`);
            assert(/METHOD SynOpen : BOOL/.test(source) && (source.match(/METHOD SynDive/g) || []).length === 1, 'TMC: a block has the interface members its own entry leaves out');
            assert(/PROPERTY nSynDepth : DINT\nGET\nEND_GET\nSET\nEND_SET\nEND_PROPERTY/.test(source), 'TMC: a property has the accessors its interface has');
            assert(!/PVOID/.test(written), 'TMC: nothing extends PVOID');
            assert(/TYPE ST_SynWords :\nSTRUCT\n\tnPlain : DINT;\nEND_STRUCT/.test(written), 'NAMES: a field named like a compiler keyword is left out');
            assert(!/ST_SynWordOnly|ST_SynWordChild/.test(written), 'NAMES: a structure with only such fields is not written, nor what extends it');
        } finally { w.cleanup(); }
    }
    {
        const store = archiveStore();
        const know = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], ...store });
        const write = (/** @type {string} */ unitText, userNames = new Set()) => {
            const set = ld.buildDeclarations(know, { texts: [unitText], userNames, compilerNames: new Set(), compilerTypes: new Set() });
            return { set, text: set.files.map(f => f.text).join('\n') };
        };
        const w = write('FB_SynModule');
        const module = (/FUNCTION_BLOCK FB_SynModule[\s\S]*?END_FUNCTION_BLOCK/.exec(w.text) || [''])[0];
        assert(/^FUNCTION_BLOCK FB_SynModule EXTENDS FB_SynRoot IMPLEMENTS I_SynStep\n/.test(module), `ARCHIVE: a block has its base and its interfaces, without the qualifier (${module.split('\n')[0]})`);
        assert(/VAR\n[\s\S]*\t_synState : E_SynPhase;/.test(module), 'ARCHIVE: a block has its own variables');
        assert(/\t_synSlots : ARRAY \[0\.\.3\] OF DINT;/.test(module), 'ARCHIVE: an array bound that names a constant of the block has its value');
        assert(/VAR CONSTANT\n\tcSynSlots : INT := 3;\nEND_VAR/.test(module), 'ARCHIVE: a constant of the block is a constant');
        assert(/\t_synChild : FB_SynSizedPart;/.test(module), 'ARCHIVE: a variable with init arguments has its type');
        assert(!/_synForeign/.test(w.text) && !know.knownNames.has('_synforeign') && !know.knownNames.has('_synstate'), 'ARCHIVE: a variable of an unknown type is left out, and a block\'s own variables are no library names');
        assert(/METHOD PROTECTED SynInner\n/.test(module) && /METHOD SynStep : BOOL\n/.test(module), 'ARCHIVE: methods, with their access');
        assert(/INTERFACE I_SynStep EXTENDS I_SynNamed\nMETHOD SynStep : BOOL\nVAR_INPUT\n\tnBy : DINT;\nEND_VAR\nEND_METHOD\nEND_INTERFACE/.test(w.text),
            'ARCHIVE: an interface has its members and the bases that are known');
        assert(/INTERFACE I_SynNamed\nPROPERTY SynName : STRING\nGET\nEND_GET\nEND_PROPERTY\nEND_INTERFACE/.test(w.text), 'ARCHIVE: an interface has its properties');
        assert(/\t_synParent : I_SynStep;/.test(w.text), 'ARCHIVE: the base block has its variables');
        assert(/METHOD FB_init : BOOL\nVAR_INPUT\n\tbInitRetains : BOOL;\n\tbInCopyCode : BOOL;\n\tnSize : DINT;/.test(w.text), 'ARCHIVE: a block has its FB_init');
        assert(/\{attribute 'qualified_only'\}\nTYPE E_SynPhase :\n\(eSynOff := 0, eSynOn := 1\) INT;/.test(w.text), 'ARCHIVE: an enumeration, with its qualified_only mark');
        assert(/METHOD SynText : STRING\(3\)\n/.test(module), 'ARCHIVE: a result whose length names a constant of the block has its value');
        assert(/ACTION SynAct\nEND_ACTION/.test(module) && know.knownNames.has('synact'), 'ARCHIVE: a block has its actions, and their names are known');
        const qualified = know.decls.get('fb_synmodule').locals.find((/** @type {any} */ l) => l.name === '_synQualified');
        assert(/GVL_SynOther\.cSynSlots/.test(qualified.type), `ARCHIVE: a qualified name is not the block's own constant (${qualified.type})`);
        assert(/\(eSynLow := 1, eSynMask := 31\) INT;/.test(write('E_SynBased').text), 'ARCHIVE: a based enumeration value is written as a decimal');
        assert(!/E_SynSums/.test(write('E_SynSums').text) && know.knownNames.has('esynsum'), 'ARCHIVE: an enumeration whose values are not all known is not written');
        const limits = write('I_SynLimits').text;
        assert(/METHOD SynPlain : DINT/.test(limits) && !/SynRange|SynPoint|SynPart/.test(limits), 'ARCHIVE: an interface member with a subrange, which cannot be written as it is, is left out');
        const other = write('F_SynTwice(nIn := 1); U_SynRaw; T_SynTag; GVL_SynArchive.cSynLimit; FB_SynSecret').text;
        assert(/FUNCTION F_SynTwice : DINT\nVAR_INPUT\n\tnIn : DINT;/.test(other) && /TYPE U_SynRaw :\nUNION\n[\s\S]*END_UNION/.test(other) && /TYPE T_SynTag : STRING\(12\);/.test(other),
            'ARCHIVE: a function, a union and an alias');
        assert(/\{attribute 'qualified_only'\}\nVAR_GLOBAL CONSTANT\n\tcSynLimit : DINT := 7;\nEND_VAR/.test(other), 'ARCHIVE: a global list with its mark and its values');
        assert(!/ST_SynLost/.test(write('st : ST_SynLostChild;').text), 'ARCHIVE: a structure whose base cannot be written is left out too');
        assert(!/FB_SynSecret/.test(other) && know.knownNames.has('fb_synsecret'), 'ARCHIVE: an INTERNAL block is not given to the project');
        assert(/SynMotion/i.test(know.libraryOf('FB_SynModule')) || /Synthetic Motion/.test(know.libraryOf('FB_SynModule')), 'ARCHIVE: a declaration has its library');

        // The archive is used in place of the dump and the .tmc
        const records = store.readArchiveRecords();
        const add = { name: 'F_SynAdd', kind: 'FUNCTION', extends: null, implements: [], inputs: [{ name: 'nFirst', type: 'DINT', default: '' }], outputs: [], in_out: [], returns: 'LINT', methods: [], properties: [] };
        records.entries.set('F_SYNADD', { name: 'F_SynAdd', category: 'pou', hidden: false, internal: false, record: add });
        const over = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], ...archiveStore(records) });
        const d = over.decls.get('f_synadd');
        assert(d.origin === 'archive' && d.returnType === 'LINT' && d.io.length === 1 && over.callables.get('f_synadd').length === 1 && over.callables.get('f_synadd')[0].returnType === 'LINT',
            'ARCHIVE: a symbol the dump also has is the archive\'s');
        assert(over.decls.get('fb_synaxis').origin !== 'archive', 'ARCHIVE: a symbol the archive does not have stays as the other sources give it');

        // The .tmc has the effective values: what the archive writes as an expression, and what the project overrides
        const w3 = buildSynthLibProject({ tmc: (/** @type {string} */ xml) => xml.replace('</DataTypes>',
            '<DataType><Name Namespace="SynMotion">GVL_SynArchive</Name>' + [['cSynLimit', '100'], ['cSynOnlyTmc', '5']].map(([n, v]) => `<SubItem><Name Static="true">${n}</Name><Type>DINT</Type><BitSize>32</BitSize><Default><Value>${v}</Value></Default></SubItem>`).join('')
            + '</DataType><DataType><Name Namespace="SynMotion">E_SynSums</Name><BaseType>INT</BaseType><EnumInfo><Text>eSynSum</Text><Enum>8</Enum></EnumInfo><EnumInfo><Text>eSynAfter</Text><Enum>9</Enum></EnumInfo></DataType></DataTypes>') });
        try {
            const kn = ld.gatherLibraryKnowledge({ projectDir: w3.projectDir, roots: [w3.ws], ...archiveStore() });
            const list = kn.decls.get('gvl_synarchive');
            assert(list.origin === 'archive' && list.qualifiedOnly && list.members.map((/** @type {any} */ m) => `${m.name}=${m.value}`).join() === 'cSynLimit=100,nSynSpare=,cSynOnlyTmc=5',
                `ARCHIVE: a list has the .tmc's values, and the variables only it has (${JSON.stringify(list.members)})`);
            assert(kn.decls.get('e_synsums').values.map((/** @type {any} */ v) => v.value).join() === '8,9', 'ARCHIVE: an enumeration written with expressions stays the .tmc\'s');
        } finally { w3.cleanup(); }

        // What the project resolves to is the newest installed version, whatever its format
        const compiled = (/** @type {string} */ version) => { const s = archiveStore(); s.installedLibraries.libraries.push({ ...s.installedLibraries.libraries[0], version, file: 'Z:\\syn\\synthetic.compiled-library-v3', opaque: true }); return s; };
        const usesArchive = (/** @type {any} */ s) => ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], ...s }).decls.has('fb_synmodule');
        assert(!usesArchive(compiled('10.0.0.0')) && usesArchive(compiled('9.0.0.0')), 'ARCHIVE: an archive older than the installed compiled library is not used, a newer one is');

        // A block's actions: the archive's and the .tmc's, but none named like a keyword
        const acting = archiveRecords();
        const axisRecord = { name: 'FB_SynAxis', kind: 'FUNCTION_BLOCK', extends: null, implements: [], inputs: [], outputs: [], in_out: [], returns: '', methods: [], properties: [], locals: [], constants: [], actions: ['ActSynNew', 'Return'] };
        acting.entries.set('FB_SYNAXIS', { name: 'FB_SynAxis', category: 'pou', hidden: false, internal: false, record: axisRecord });
        const withActions = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], ...archiveStore(acting) });
        const axisText = ld.buildDeclarations(withActions, { texts: ['FB_SynAxis'], userNames: new Set(), compilerNames: new Set(), compilerTypes: new Set() }).files.map(f => f.text).join('\n');
        assert(/ACTION ActSynNew\n/.test(axisText) && /ACTION ActSynHome\n/.test(axisText) && !/ACTION Return/.test(axisText), `ARCHIVE: a block keeps the .tmc's actions, and one named like a keyword is left out (${axisText})`);

        // Another library's symbol, and the project's own, stay as they are
        const alien = archiveRecords();
        alien.entries.set('F_SYNOTHERONLY', { name: 'F_SynOtherOnly', category: 'pou', hidden: false, internal: false, record: { ...add, name: 'F_SynOtherOnly' } });
        alien.entries.set('ST_SYNTYPESYSTEMONLY', { name: 'ST_SynTypeSystemOnly', category: 'type', hidden: false, internal: false, record: { name: 'ST_SynTypeSystemOnly', kind: 'struct', base: '', extends: null, values: [], fields: [{ name: 'nAlien', type: 'DINT', default: '' }] } });
        const kept = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], ...archiveStore(alien) });
        assert(kept.decls.get('st_syntypesystemonly').origin === 'tmc', 'ARCHIVE: a type the .tmc has without a library is not replaced');

        // Two libraries with a list of one name: neither list's variables are lost, and the mark of one is not the other's
        const w2 = buildSynthLibProject({ references: [['Second Lib', 'Second']],
            signatures: (/** @type {string} */ xml) => xml.replace('</LibrarySignatures>', '<Library><LibraryName>Second Lib</LibraryName><Version>1.0</Version><Distributor>Synthetic Co</Distributor><TypeSignatures>'
                + '<TypeSignature type="VarGlobal"><Name>GVL_SynArchive</Name><Constants><Constant><Name>cSynForeign</Name><DataType>DINT</DataType></Constant></Constants></TypeSignature>'
                + '<TypeSignature type="VarGlobal"><Name>GVL_SynTwin</Name><Constants><Constant><Name>cSynTwin</Name><DataType>DINT</DataType></Constant></Constants></TypeSignature>'
                + '</TypeSignatures></Library></LibrarySignatures>'),
            tmc: (/** @type {string} */ xml) => xml.replace('</DataTypes>', '<DataType><Name Namespace="SynMotion">GVL_SynTwin</Name><SubItem><Name Static="true">nSynOwn</Name><Type>DINT</Type><BitSize>32</BitSize></SubItem>'
                + '<Properties><Property><Name>qualified_only</Name></Property></Properties></DataType></DataTypes>') });
        try {
            const two = ld.gatherLibraryKnowledge({ projectDir: w2.projectDir, roots: [w2.ws], ...archiveStore() });
            const shared = two.decls.get('gvl_synarchive');
            const has = (/** @type {any} */ list, /** @type {string} */ n) => list.members.some((/** @type {any} */ m) => m.name === n);
            assert(has(shared, 'cSynForeign') && has(shared, 'cSynLimit') && !shared.qualifiedOnly, `LISTS: an archive's list keeps a like-named list's variables, and no mark (${shared.members.map((/** @type {any} */ m) => m.name)}, ${shared.qualifiedOnly})`);
            const twin = two.decls.get('gvl_syntwin');
            assert(has(twin, 'cSynTwin') && has(twin, 'nSynOwn') && !twin.qualifiedOnly, `LISTS: a marked .tmc list with another library's variables has no mark (${twin.qualifiedOnly})`);
        } finally { w2.cleanup(); }

        // Not another library's archive, and a store without archives changes nothing
        const foreign = archiveStore();
        foreign.installedLibraries.libraries[0].title = 'Another Library';
        foreign.installedLibraries.libraries[0].namespace = 'Another';
        assert(!ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], ...foreign }).decls.has('fb_synmodule'), 'ARCHIVE: only a library the project references is read');
        const broken = { ...archiveStore(), readArchiveRecords: () => { throw new Error('unreadable'); } };
        const fallback = ld.gatherLibraryKnowledge({ projectDir: project.projectDir, roots: [project.ws], ...broken });
        assert(fallback.decls.get('f_synadd').origin === 'sig', 'ARCHIVE: an archive that cannot be read leaves the dump in use');
    }

    project.cleanup();
    fs.rmSync(SCRATCH, { recursive: true, force: true });
    if (errors > 0) {
        console.error(`\n${errors} library-declaration assertion(s) failed.`);
        process.exit(1);
    }
    console.log('\nAll library-declaration assertions passed.');
})().catch((err) => { console.error(err); process.exit(1); });
