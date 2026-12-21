/**
 * @file test_compiler_defines.js
 * @description src/compilerDefines.js: a PLC project's compiler defines read from its `.plcproj`
 * (`<CompilerDefines>` in a `<PropertyGroup>`, and per object in an item) and turned into the compiler's
 * `--pragma-define` / `--file-define` arguments.
 *
 * Pinned: names and `NAME := 'value'` entries, spacing, case kept, duplicates, empty/missing
 * elements, malformed entries skipped with a note, per-object defines read per item (conditions, `%(CompilerDefines)`,
 * notes) and mapped to their check unit, MSBuild's last-wins
 * and `$(CompilerDefines)`, MSBuild `Condition`s evaluated for Debug|TwinCAT RT (x64) on property groups
 * and elements (the spellings real `.plcproj` files use; undecidable ones left out with a note), XML
 * entities, numeric values passed exactly (a pragma define is never a global constant), and
 * an unreadable file.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { readCompilerDefines, parseDefineList, defineArgs, fileDefineArgs, projectDefineArgs, evaluateCondition, CHECK_CONFIGURATION, readXtiDefines, readVariantGroups } = require('../src/compilerDefines');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}
const show = (defines) => defines.map(d => (d.value === null ? d.name : `${d.name}=${JSON.stringify(d.value)}`)).join(' ');
const project = (...groups) => ['<?xml version="1.0" encoding="utf-8"?>',
    '<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">', ...groups, '</Project>'].join('\r\n');
const group = (inner, attrs = '') => `  <PropertyGroup${attrs}>\r\n    <Name>P</Name>\r\n${inner}\r\n  </PropertyGroup>`;

// ── The list ─────────────────────────────────────────────────────────────────────────────────────
let r = parseDefineList('SIM');
assert(show(r.defines) === 'SIM' && r.problems.length === 0, 'LIST: one name');
r = parseDefineList("SIM,Mode := 'fast',  TRACE ,X:='a b, c'");
assert(show(r.defines) === 'SIM Mode="fast" TRACE X="a b, c"' && r.problems.length === 0,
    `LIST: names and values, any spacing, a comma inside quotes stays in the value (${show(r.defines)})`);
r = parseDefineList("sim, Sim, SIM");
assert(show(r.defines) === 'sim Sim SIM', 'LIST: names are case-sensitive and kept as written');
r = parseDefineList("A, B := 'x', A, B := 'y'");
assert(show(r.defines) === 'A B="y"', `LIST: a name given twice keeps its last entry (${show(r.defines)})`);
r = parseDefineList("E := ''");
assert(show(r.defines) === 'E=""', 'LIST: an empty quoted value is a value');
r = parseDefineList('  ');
assert(r.defines.length === 0 && r.problems.length === 0, 'LIST: blank text is no define and no problem');
r = parseDefineList('A,,B,');
assert(show(r.defines) === 'A B' && r.problems.length === 0, 'LIST: empty entries are ignored');
r = parseDefineList("1st, a-b, Plain:=x, C = 'v', D := 'v' extra, OK, F := \"v\", G :=");
assert(show(r.defines) === 'OK' && r.problems.length === 7 && r.problems.every(p => /skipped: expected NAME or NAME := 'value'/.test(p)),
    `LIST: malformed entries are skipped, each with a note; the good one stays (${r.problems.length} notes)`);
r = parseDefineList("A, B := 'open");
assert(r.defines.length === 0 && r.problems.length === 1 && /quote is not closed/.test(r.problems[0]), 'LIST: an unclosed quote drops the list with a note');

// ── The .plcproj ─────────────────────────────────────────────────────────────────────────────────
r = readCompilerDefines(project(group("    <CompilerDefines>SIM, Mode := 'fast'</CompilerDefines>")));
assert(show(r.defines) === 'SIM Mode="fast"' && r.problems.length === 0, 'PLCPROJ: <CompilerDefines> in the property group');
r = readCompilerDefines(project(group('')));
assert(r.defines.length === 0 && r.problems.length === 0, 'PLCPROJ: no element, no defines');
r = readCompilerDefines(project(group('    <CompilerDefines />')));
assert(r.defines.length === 0 && r.problems.length === 0, 'PLCPROJ: <CompilerDefines /> is empty');
r = readCompilerDefines(project(group('    <CompilerDefines>\r\n    </CompilerDefines>')));
assert(r.defines.length === 0 && r.problems.length === 0, 'PLCPROJ: whitespace only is empty (the form XAE writes)');
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'),
    '  <ItemGroup>\r\n    <Compile Include="POUs\\MAIN.TcPOU">\r\n      <SubType>Code</SubType>\r\n      <CompilerDefines>PER_OBJECT</CompilerDefines>\r\n    </Compile>\r\n  </ItemGroup>'));
assert(show(r.defines) === 'A', 'PLCPROJ: a per-object <CompilerDefines> in an item is not a project define');
assert(r.problems.length === 0 && r.objects.length === 1 && r.objects[0].include === 'POUs\\MAIN.TcPOU' && show(r.objects[0].defines) === 'PER_OBJECT',
    `PLCPROJ: a per-object define is returned for its item, with no note (${JSON.stringify(r.objects)}; ${r.problems.join(' | ')})`);
r = readCompilerDefines(project(group(''),
    '  <ItemGroup>\r\n    <Compile Include="POUs\\MAIN.TcPOU">\r\n      <CompilerDefines />\r\n    </Compile>\r\n    <Compile Include="POUs\\FB.TcPOU" />\r\n  </ItemGroup>'));
assert(r.defines.length === 0 && r.problems.length === 0 && r.objects.length === 0, 'PLCPROJ: an empty per-object define and a self-closed item give no object and no note');
// Per-object defines: case kept, quoted values, conditions on the item group, the item and the element.
const items = (...xml) => project(group("    <Mode>fast</Mode>"), ...xml);
r = readCompilerDefines(items('  <ItemGroup>', "    <Compile Include=\"POUs\\A.TcPOU\">\r\n      <CompilerDefines>Local, N := '4', M := '$(Mode)', 2bad</CompilerDefines>\r\n    </Compile>",
    "    <Compile Include=\"POUs\\B.TcPOU\" Condition=\" '$(Configuration)' == 'Release' \">\r\n      <CompilerDefines>REL</CompilerDefines>\r\n    </Compile>",
    "    <Compile Include=\"POUs\\C.TcPOU\">\r\n      <CompilerDefines Condition=\"'$(Configuration)|$(Platform)'=='Debug|TwinCAT RT (x64)'\">DBG</CompilerDefines>\r\n" +
    "      <CompilerDefines>%(CompilerDefines), MORE</CompilerDefines>\r\n    </Compile>",
    "    <Compile Include=\"POUs\\D.TcPOU\" Condition=\"Exists('x')\">\r\n      <CompilerDefines>UNSURE</CompilerDefines>\r\n    </Compile>",
    '  </ItemGroup>', "  <ItemGroup Condition=\" '$(Configuration)' == 'Release' \">", "    <Compile Include=\"POUs\\E.TcPOU\">\r\n      <CompilerDefines>RELGROUP</CompilerDefines>\r\n    </Compile>", '  </ItemGroup>'));
const objs = r.objects.map(o => `${o.include}:${show(o.defines)}`).join(' ; ');
assert(objs === 'POUs\\A.TcPOU:Local N="4" M="fast" ; POUs\\C.TcPOU:DBG MORE',
    `ITEMS: per-object values kept exactly (case, a numeric value, $(Prop)); a Release item and a Release item group skipped; %(CompilerDefines) expanded (${objs})`);
assert(r.problems.length === 2 && r.problems.some(p => /per-object compiler defines on POUs\\A\.TcPOU: compiler define "2bad" skipped/.test(p)) &&
    r.problems.some(p => /per-object compiler defines on POUs\\D\.TcPOU were not passed: its Condition="Exists\('x'\)" cannot be evaluated/.test(p)),
    `ITEMS: a malformed entry and an undecidable item condition each get a note (${r.problems.join(' | ')})`);
r = parseDefineList('A, B, A');
assert(show(r.defines) === 'B A', `LIST: a repeated name keeps its last entry at its last place (${show(r.defines)})`);
r = readCompilerDefines(project(group('    <CompilerDefines>ABC</CompilerDefines>\r\n    <CompilerDefines>$(CompilerDefines), backstop, EMLabeling</CompilerDefines>')));
assert(show(r.defines) === 'ABC backstop EMLabeling', `PLCPROJ: MSBuild last-wins with $(CompilerDefines) (${show(r.defines)})`);
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'), group('    <CompilerDefines>B</CompilerDefines>')));
assert(show(r.defines) === 'B', 'PLCPROJ: a later property group wins');
r = readCompilerDefines(project(group("    <CompilerDefines>InclSerialCom := &apos;true&apos;, T &amp; X</CompilerDefines>")));
assert(show(r.defines) === 'InclSerialCom="true"' && r.problems.length === 1, `PLCPROJ: XML entities are decoded (${show(r.defines)})`);
r = readCompilerDefines(project('  <!-- <PropertyGroup><CompilerDefines>OLD</CompilerDefines></PropertyGroup> -->', group('    <CompilerDefines>NEW</CompilerDefines>')));
assert(show(r.defines) === 'NEW', 'PLCPROJ: commented-out XML is ignored');
r = readCompilerDefines('not xml at all <CompilerDefines>');
assert(r.defines.length === 0, 'PLCPROJ: garbage gives no defines and does not throw');

// ── Conditions (evaluated for Debug | TwinCAT RT (x64)) ──────────────────────────────────────────
assert(CHECK_CONFIGURATION.configuration === 'Debug' && CHECK_CONFIGURATION.platform === 'TwinCAT RT (x64)' && Object.isFrozen(CHECK_CONFIGURATION),
    'COND: the check configuration is Debug | TwinCAT RT (x64), in one frozen constant');
const debugProps = new Map([['configuration', 'Debug'], ['platform', 'TwinCAT RT (x64)'], ['flavour', 'Sim']]);
const cases = [
    // The spellings XAE writes (public .plcproj files on GitHub: Beckhoff/TF6310_Samples, Beckhoff/TF6300_Samples, …)
    [" '$(Configuration)' == 'Debug' ", true], [" '$(Configuration)' == 'Release' ", false], [" '$(Configuration)' == ''", false],
    [" '$(Configuration)' == 'CE' ", false],
    // Visual Studio's configuration|platform form, and hand-edited variants
    [" '$(Configuration)|$(Platform)' == 'Debug|TwinCAT RT (x64)' ", true], ["'$(Configuration)|$(Platform)'=='Release|TwinCAT RT (x64)'", false],
    ["'$(Configuration)|$(Platform)' == 'Debug|TwinCAT RT (x86)'", false], ["'$(Platform)' == 'TwinCAT RT (x64)'", true],
    ["'$(Configuration)' == 'debug'", true], ["'$(CONFIGURATION)' == 'DEBUG'", true], ["'$(Configuration)' != 'Release'", true],
    ["'$(Configuration)' != 'Debug'", false], ["'Debug' == '$(Configuration)'", true], ["\t'$(Configuration)'  ==\r\n 'Debug'", true],
    ["$(Configuration) == Debug", true],
    ["'$(Configuration)' == 'Debug' And '$(Platform)' == 'TwinCAT RT (x64)'", true], ["'$(Configuration)' == 'Debug' and '$(Platform)' == 'x86'", false],
    ["'$(Configuration)' == 'Release' OR '$(Configuration)' == 'Debug'", true], ["'$(Configuration)' == 'Release' or '$(Platform)' == 'x86'", false],
    ["('$(Configuration)' == 'Release' Or '$(Configuration)' == 'Debug') And ('$(Platform)' == 'TwinCAT RT (x64)')", true],
    ["!('$(Configuration)' == 'Release')", true], ["false", false], ["true", true], ["'1.0' == '1'", true],
    // Other properties: from earlier groups, else ''
    ["'$(Flavour)' == 'sim'", true], ["'$(Undefined)' == ''", true], ["'$(Undefined)' != ''", false],
    // Undecidable, unreadable
    ["Exists('C:\\x.props')", null], ["Exists('x') And '$(Configuration)' == 'Debug'", null], ["Exists('x') And '$(Configuration)' == 'Release'", false],
    ["Exists('x') Or '$(Configuration)' == 'Debug'", true], ["HasTrailingSlash('$(OutputPath)')", null],
    ["'$(Configuration)' > 'A'", null], ["'$(Configuration)' == 'Debug", null], ["'$(Configuration)' ==", null], ["Debug", null],
    // MSBuild: an empty condition is true; booleans compare as booleans; signed hex by value
    ["", true], ["  ", true], ["'on' == 'true'", true], ["'yes' != 'false'", true], ["'-0x1' == '-1'", true],
    // Properties MSBuild sets outside the file are not '' in a real build: not readable
    ["'$(MSBuildProjectName)' == ''", null], ["'$(SolutionDir)' != ''", null], ["'$(ProjectDir)' == ''", null],
    ["('$(Configuration)' == 'Debug'", null], ["'$([System.DateTime]::Now.Year)' == '2026'", null], ["'@(Compile)' == ''", null],
    ["'$(Configuration)' == 'Debug' Xor true", null],
];
for (const [cond, want] of cases) {
    let got;
    try { got = evaluateCondition(cond, debugProps); } catch (e) { got = `threw ${e.message}`; }
    assert(got === want, `COND: ${JSON.stringify(cond)} → ${want} (${got})`);
}

const debugGroup = " Condition=\" '$(Configuration)' == 'Debug' \"";
const releaseGroup = " Condition=\" '$(Configuration)' == 'Release' \"";
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'), group('    <CompilerDefines>$(CompilerDefines), DBG</CompilerDefines>', debugGroup),
    group('    <CompilerDefines>REL</CompilerDefines>', releaseGroup)));
assert(show(r.defines) === 'A DBG' && r.problems.length === 0,
    `PLCPROJ: a Debug group applies in document order with $(CompilerDefines); a Release group is skipped without a note (${show(r.defines)}; ${r.problems.join(' | ')})`);
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'), group('    <CompilerDefines>DBG</CompilerDefines>', debugGroup)));
assert(show(r.defines) === 'DBG' && r.problems.length === 0, 'PLCPROJ: a later Debug group wins (MSBuild last-wins)');
r = readCompilerDefines(project(group('    <CompilerDefines>REL</CompilerDefines>', releaseGroup), group('    <CompilerDefines>A</CompilerDefines>')));
assert(show(r.defines) === 'A' && r.problems.length === 0, 'PLCPROJ: a Release group before the unconditioned one changes nothing');
r = readCompilerDefines(project(group("    <CompilerDefines>A</CompilerDefines>\r\n    <CompilerDefines Condition=\"'$(Configuration)'=='Debug'\">$(CompilerDefines),DBG</CompilerDefines>\r\n" +
    "    <CompilerDefines Condition=\"'$(Configuration)'=='Release'\">REL</CompilerDefines>")));
assert(show(r.defines) === 'A DBG' && r.problems.length === 0, `PLCPROJ: a Condition on the element itself: Debug applied, Release skipped (${show(r.defines)})`);
r = readCompilerDefines(project(group('    <CompilerDefines>X64</CompilerDefines>', " Condition=\"'$(Configuration)|$(Platform)'=='Debug|TwinCAT RT (x64)'\""),
    group('    <CompilerDefines>X86</CompilerDefines>', " Condition=\"'$(Configuration)|$(Platform)'=='Debug|TwinCAT RT (x86)'\"")));
assert(show(r.defines) === 'X64' && r.problems.length === 0, `PLCPROJ: a platform mismatch is skipped (${show(r.defines)})`);
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'), group('    <CompilerDefines>EX</CompilerDefines>', " Condition=\"Exists('local.props')\""),
    group("    <CompilerDefines Condition=\"'$(Configuration)' &gt; 'A'\">GT</CompilerDefines>")));
assert(show(r.defines) === 'A' && r.problems.length === 2 &&
    /property group whose Condition="Exists\('local\.props'\)" cannot be evaluated for Debug\|TwinCAT RT \(x64\) was not used/.test(r.problems[0]) &&
    /<CompilerDefines Condition="'\$\(Configuration\)' > 'A'"> that cannot be evaluated for Debug\|TwinCAT RT \(x64\) was not used/.test(r.problems[1]),
    `PLCPROJ: an undecidable group or element condition is left out with a note naming it (${r.problems.join(' | ')})`);
r = readCompilerDefines(project(group('    <OutputPath>bin</OutputPath>', " Condition=\"Exists('x')\"")));
assert(r.defines.length === 0 && r.problems.length === 0, 'PLCPROJ: an undecidable group without <CompilerDefines> gives no note');
r = readCompilerDefines(project(group('    <Flavour>Sim</Flavour>'), group('    <CompilerDefines>SIMBUILD</CompilerDefines>', " Condition=\"'$(Flavour)' == 'sim'\""),
    group('    <CompilerDefines>$(CompilerDefines), NEVER</CompilerDefines>', " Condition=\"'$(Later)' == 'x'\""), group('    <Later>x</Later>')));
assert(show(r.defines) === 'SIMBUILD' && r.problems.length === 0, `PLCPROJ: another property comes from an earlier group; one set only later is '' (${show(r.defines)})`);
r = readCompilerDefines(project(group('    <Stamp>$([System.DateTime]::Now)</Stamp>'), group('    <CompilerDefines>S</CompilerDefines>', " Condition=\"'$(Stamp)' == ''\"")));
assert(r.defines.length === 0 && r.problems.length === 1, 'PLCPROJ: a condition on a property whose value is not readable is not decided');
r = readCompilerDefines(project(group("    <Configuration Condition=\" '$(Configuration)' == ''\">Release</Configuration>\r\n    <Platform>x86</Platform>"),
    group('    <CompilerDefines>DBG</CompilerDefines>', debugGroup)));
assert(show(r.defines) === 'DBG', 'PLCPROJ: the project\'s own <Configuration>/<Platform> defaults do not override the check configuration');
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'), group('    <CompilerDefines>R</CompilerDefines>', releaseGroup)),
    { configuration: 'Release', platform: 'TwinCAT RT (x64)' });
assert(show(r.defines) === 'R', 'PLCPROJ: the configuration is a parameter (a later setting can change it)');
// The shape XAE writes (Beckhoff/TF6300_Samples FileUpload.plcProj, abridged): defaults, empty defines, Debug/Release groups.
r = readCompilerDefines(project("  <PropertyGroup>\r\n    <Configuration Condition=\" '$(Configuration)' == '' \">Debug</Configuration>\r\n    <CompilerDefines />\r\n  </PropertyGroup>",
    "  <PropertyGroup Condition=\" '$(Configuration)' == 'Debug' \">\r\n    <DebugSymbols>true</DebugSymbols>\r\n    <OutputPath>bin\\Debug\\</OutputPath>\r\n  </PropertyGroup>",
    "  <PropertyGroup Condition=\" '$(Configuration)' == 'Release' \">\r\n    <OutputPath>bin\\Release\\</OutputPath>\r\n  </PropertyGroup>",
    "  <PropertyGroup Condition=\" '$(Configuration)' == 'Debug' \" />"));
assert(r.defines.length === 0 && r.problems.length === 0, 'PLCPROJ: the shape XAE writes gives no defines and no note');

// A self-closing group (XAE writes them) consumes no body: the group after it is still read.
r = readCompilerDefines(project(group('    <CompilerDefines>BASE</CompilerDefines>'), "  <PropertyGroup Condition=\" '$(Configuration)' == 'Release' \" />",
    group('    <CompilerDefines>$(CompilerDefines), DBG</CompilerDefines>', debugGroup)));
assert(show(r.defines) === 'BASE DBG' && r.problems.length === 0, `PLCPROJ: a self-closing Release group before a Debug group (${show(r.defines)})`);
r = readCompilerDefines(project("  <PropertyGroup Condition=\"'$(Configuration)'=='Debug'\" />", group('    <CompilerDefines>A</CompilerDefines>')));
assert(show(r.defines) === 'A' && r.problems.length === 0, `PLCPROJ: a self-closing group before an unconditioned defines group (${show(r.defines)})`);
// What an undecided group or element may set is unknown: later conditions on it are undecided, with a note.
r = readCompilerDefines(project(group('    <Sim>1</Sim>', " Condition=\"Exists('sim.flag')\""), group('    <CompilerDefines>REAL_HW</CompilerDefines>', " Condition=\"'$(Sim)'==''\"")));
assert(r.defines.length === 0 && r.problems.length === 1 && /Condition="'\$\(Sim\)'==''" cannot be evaluated/.test(r.problems[0]),
    `PLCPROJ: a property set in an undecided group makes a later condition on it undecided (${show(r.defines)}; ${r.problems.join(' | ')})`);
r = readCompilerDefines(project(group('    <Sim>1</Sim>', " Condition=\"Exists('sim.flag')\""), group('    <CompilerDefines>SIM</CompilerDefines>', " Condition=\"'$(Sim)'=='1'\"")));
assert(r.defines.length === 0 && r.problems.length === 1, `PLCPROJ: ... whichever way the later condition reads (${r.problems.join(' | ')})`);
r = readCompilerDefines(project(group("    <Sim Condition=\"Exists('sim.flag')\">1</Sim>"), group('    <CompilerDefines>REAL_HW</CompilerDefines>', " Condition=\"'$(Sim)'!='1'\"")));
assert(r.defines.length === 0 && r.problems.length === 1, `PLCPROJ: ... and the same for an undecided element (${r.problems.join(' | ')})`);
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'), group('    <CompilerDefines>B</CompilerDefines>', " Condition=\"Exists('x')\""),
    group('    <CompilerDefines>$(CompilerDefines), C</CompilerDefines>', " Condition=\"'$(CompilerDefines)'=='A'\"")));
assert(show(r.defines) === 'A' && r.problems.length === 2, `PLCPROJ: a condition on $(CompilerDefines) after an undecided one is undecided (${show(r.defines)}; ${r.problems.join(' | ')})`);
// Empty condition, Condition= inside another attribute, well-known properties, $(Prop) in a define value.
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>', ' Condition=""')));
assert(show(r.defines) === 'A' && r.problems.length === 0, 'PLCPROJ: an empty Condition is true, as in MSBuild');
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>', " Label=\"Condition='x'\"")));
assert(show(r.defines) === 'A' && r.problems.length === 0, 'PLCPROJ: "Condition=" inside another attribute\'s value is not a condition');
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>', " Condition=\"'$(MSBuildProjectName)'==''\"")));
assert(r.defines.length === 0 && r.problems.length === 1, 'PLCPROJ: a condition on a property MSBuild sets outside the file is undecided, with a note');
r = readCompilerDefines(project(group("    <M>fast</M>\r\n    <CompilerDefines>SIM, MODE := '$(M)'</CompilerDefines>")));
assert(show(r.defines) === 'SIM MODE="fast"' && r.problems.length === 0, `PLCPROJ: $(Prop) in a define value expands from the file (${show(r.defines)})`);
r = readCompilerDefines(project(group('    <CompilerDefines>A</CompilerDefines>'), group("    <CompilerDefines>$(CompilerDefines), D := '$(SolutionName)'</CompilerDefines>")));
assert(show(r.defines) === 'A' && r.problems.length === 1 && /uses a property whose value cannot be read; it was not used/.test(r.problems[0]),
    `PLCPROJ: a define value using a property that cannot be read is left out with a note (${show(r.defines)}; ${r.problems.join(' | ')})`);

// ── The arguments ───────────────────────────────────────────────────────────────────────────────
let a = defineArgs(parseDefineList("SIM, Mode := 'fast', Sp := 'a b', E := ''").defines);
assert(JSON.stringify(a.args) === JSON.stringify(['--pragma-define', 'SIM', '--pragma-define', 'Mode=fast', '--pragma-define', 'Sp=a b', '--pragma-define', 'E=']) && a.notes.length === 0,
    `ARGS: NAME → --pragma-define NAME, NAME := 'v' → --pragma-define NAME=v (${a.args.join(' ')})`);
a = defineArgs(parseDefineList("Axes := '4', Neg := '-1', Lead := '12abc', Ver := 'v2'").defines);
assert(JSON.stringify(a.args) === JSON.stringify(['--pragma-define', 'Axes=4', '--pragma-define', 'Neg=-1', '--pragma-define', 'Lead=12abc', '--pragma-define', 'Ver=v2']) && a.notes.length === 0,
    `ARGS: numeric values are passed exactly, with no note (a pragma define is never a global constant) (${a.args.join(' ')})`);
a = defineArgs([]);
assert(a.args.length === 0 && a.notes.length === 0, 'ARGS: no defines, no arguments');

// ── Per-object arguments: an item's Include → the check unit built from that object ────────────
const proj = path.resolve('/x/Proj/P.plcproj');
const inputs = [{ filePath: path.resolve('/x/Proj/POUs/FB_A.TcPOU'), name: '1.st' }, { filePath: path.resolve('/x/Proj/POUs/MAIN.TcPOU'), name: '2.st' },
    { filePath: path.resolve('/x/Shared/FB_Linked.TcPOU'), name: '3.st' }];
const objects = readCompilerDefines(project(group(''), '  <ItemGroup>',
    "    <Compile Include=\"POUs\\MAIN.TcPOU\">\r\n      <CompilerDefines>Local, N := '4'</CompilerDefines>\r\n    </Compile>",
    "    <Compile Include=\"pous\\fb_a.tcpou\">\r\n      <CompilerDefines>OTHER</CompilerDefines>\r\n    </Compile>",
    "    <Compile Include=\"..\\Shared\\FB_Linked.TcPOU\">\r\n      <CompilerDefines>LINKED</CompilerDefines>\r\n    </Compile>",
    "    <Compile Include=\"POUs\\Seq.TcPOU\">\r\n      <CompilerDefines>SFC</CompilerDefines>\r\n    </Compile>", '  </ItemGroup>')).objects;
a = fileDefineArgs(objects, inputs, proj);
assert(JSON.stringify(a.args) === JSON.stringify(['--file-define', '2.st=Local', '--file-define', '2.st=N=4', '--file-define', '1.st=OTHER', '--file-define', '3.st=LINKED']),
    `FILE ARGS: each object's defines go to its own unit, resolved against the .plcproj's folder (case-insensitively, as the project map does; a ..\\ link too) (${a.args.join(' ')})`);
assert(a.notes.length === 1 && /per-object compiler defines on POUs\\Seq\.TcPOU \(SFC\) were not passed: the check compiles no Structured Text unit from that object/.test(a.notes[0]),
    `FILE ARGS: an item that matches no unit gets a note (${a.notes.join(' | ')})`);
a = fileDefineArgs([], inputs, proj);
assert(a.args.length === 0 && a.notes.length === 0, 'FILE ARGS: no per-object defines, no arguments');

// ── One project ─────────────────────────────────────────────────────────────────────────────────
let p = projectDefineArgs('/x/P.plcproj', () => project(group("    <CompilerDefines>SIM, 2x, N := '7'</CompilerDefines>")));
assert(p.args.join(' ') === '--pragma-define SIM --pragma-define N=7' && p.notes.length === 1 && p.objects.length === 0,
    `PROJECT: arguments (the numeric value exact) plus the skipped-entry note (${p.notes.join(' | ')})`);
p = projectDefineArgs('/x/P.plcproj', () => { throw new Error('EACCES'); });
assert(p.args.length === 0 && p.objects.length === 0 && p.notes.length === 1 && /not read: EACCES/.test(p.notes[0]), 'PROJECT: an unreadable .plcproj gives no defines and a note');
p = projectDefineArgs(null);
assert(p.args.length === 0 && p.notes.length === 0, 'PROJECT: no .plcproj, nothing');

// ── The .xti (System Manager / variant compiler defines) ───────────────────────────────────────
const xti = (projectAttrs, inner = '', rootAttrs = '') => ['<?xml version="1.0"?>',
    `<TcSmItem xsi:noNamespaceSchemaLocation="http://www.beckhoff.com/schemas/2012/07/TcSmProject" TcSmVersion="1.0" ${rootAttrs}>`,
    `  <Project GUID="{g}" Name="P" PrjFilePath="..\\..\\P\\P.plcproj" ${projectAttrs}>`,
    inner, '  </Project>', '</TcSmItem>'].join('\n');
const variant = (names, defines) => `      <Variant>\n${names.map(n => `        <Name>${n}</Name>`).join('\n')}\n` +
    (defines === undefined ? '' : `        <Defines>${defines}</Defines>\n`) + '      </Variant>';
const projectVariant = (variants, attrs = 'PvUseDefine="true"') =>
    `    <ProjectVariant ${attrs}>\n${variants.join('\n')}\n    </ProjectVariant>`;

let x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([
    variant(['Venice', 'Venice2'], "A, Mode := 'fast'"), variant(['HPR40'], 'B')]) , 'TcProjectVariant="Venice"'));
assert(show(x.defines) === 'A Mode="fast"' && x.problems.length === 0,
    `XTI: the active variant's <Defines> is read, not the default CompilerDefines or another variant (${show(x.defines)})`);
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([
    variant(['Venice'], "A, Mode := 'fast'"), variant(['HPR40'], 'B')]), 'TcProjectVariant="HPR40"'));
assert(show(x.defines) === 'B', `XTI: another active variant picks its own <Defines> (${show(x.defines)})`);
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([
    variant(['Venice', 'Venice2'], '')]), 'TcProjectVariant="Venice2"'));
assert(x.defines.length === 0 && x.problems.length === 0,
    'XTI: a variant listed with its siblings shares the empty <Defines> (the default CompilerDefines is for another variant)');
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([variant(['Venice'])]), 'TcProjectVariant="Venice"'));
assert(x.defines.length === 0, 'XTI: an active variant with no <Defines> element has no defines');
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([variant(['Venice'], 'V')])));
assert(show(x.defines) === 'DEFAULT', `XTI: without an active variant the Project CompilerDefines applies (${show(x.defines)})`);
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([variant(['Venice'], 'V')])), 'TcProjectVariant="Missing"');
assert(show(x.defines) === 'DEFAULT', `XTI: an active variant with no variant entry falls back to CompilerDefines (${show(x.defines)})`);
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([variant(['Venice'], 'V')], 'PvUseDefine="false"')), 'TcProjectVariant="Venice"');
assert(show(x.defines) === 'DEFAULT', 'XTI: a ProjectVariant without PvUseDefine="true" does not select variant defines');
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([variant(['Venice'], 'V')]) +
    '    <Instance Id="#x1"><ProjectVariant PvUseDefine="true">' + variant(['Venice'], 'WRONG') + '</ProjectVariant></Instance>',
    'TcProjectVariant="Venice"'));
assert(show(x.defines) === 'V', `XTI: an Instance's ProjectVariant is not the PLC project's defines (${show(x.defines)})`);
x = readXtiDefines(xti("CompilerDefines=\"A, M := &apos;x&apos;\""));
assert(show(x.defines) === 'A M="x"', `XTI: CompilerDefines XML entities are decoded (${show(x.defines)})`);
x = readXtiDefines(xti('', projectVariant([variant(['Venice'], '<![CDATA[M := \'c\']]>')]), 'TcProjectVariant="Venice"'));
assert(show(x.defines) === 'M="c"', `XTI: a CDATA <Defines> is read (${show(x.defines)})`);
x = readXtiDefines(xti('', projectVariant([variant(['Venice'], "<![CDATA[N := '&amp;']]>")]), 'TcProjectVariant="Venice"'));
assert(show(x.defines) === 'N="&amp;"', `XTI: CDATA is literal, entities inside it are not decoded (${show(x.defines)})`);
x = readXtiDefines(xti('CompilerDefines="A, 2bad"'), null, 'P.xti');
assert(show(x.defines) === 'A' && x.problems.length === 1 && /^P\.xti: compiler define "2bad" skipped/.test(x.problems[0]),
    `XTI: a malformed entry is skipped with a note naming the file (${x.problems.join(' | ')})`);
x = readXtiDefines(xti('CompilerDefines="DEFAULT" EnableImplicitDefines="true"', projectVariant([
    variant(['Venice'], "Mode := 'fast'")]), 'TcProjectVariant="Venice"'), new Map([['Venice', ['LineA', 'LineB']]]));
assert(show(x.defines) === 'Mode="fast" Venice LineA LineB' && x.problems.length === 0 &&
    x.explicit.length === 1 && x.implicit.map(d => d.name).join() === 'Venice,LineA,LineB',
    `XTI: EnableImplicitDefines adds the active variant and its group names after explicit defines (${show(x.defines)})`);
x = readXtiDefines(xti('CompilerDefines="DEFAULT" EnableImplicitDefines="true"', projectVariant([
    variant(['venice'], "Mode := 'fast'")]), 'TcProjectVariant="VENICE"'), new Map([['Venice', ['LineA']]]));
assert(show(x.defines) === 'Mode="fast" VENICE LineA',
    `XTI: group lookup is case-insensitive like variant matching (${show(x.defines)})`);
x = readXtiDefines(xti('CompilerDefines="DEFAULT"', projectVariant([variant(['Venice'], 'V')]), 'TcProjectVariant="Venice"'),
    new Map([['Venice', ['G']]]));
assert(show(x.defines) === 'V', 'XTI: implicit defines are not added when EnableImplicitDefines is not true');
x = readXtiDefines(xti('CompilerDefines="DEFAULT" EnableImplicitDefines="true"', projectVariant([variant(['Venice'], 'Venice')]),
    'TcProjectVariant="Venice"'));
assert(show(x.defines) === 'Venice' && x.problems.length === 0, 'XTI: an implicit variant name never duplicates an explicit one');

const groups = readVariantGroups('<TcSmProject><Project><Variants>' +
    '<Group><Name>LineA</Name><Desc>line A</Desc><Member>Venice</Member><Member>Venice2</Member></Group>' +
    '<Group><Name>All</Name><Member>Venice</Member><Member>HPR40</Member></Group>' +
    '</Variants></Project></TcSmProject>');
assert(groups.get('Venice').join() === 'LineA,All' && groups.get('Venice2').join() === 'LineA' && groups.get('HPR40').join() === 'All',
    'XTI GROUPS: a variant -> its groups map is read from the .tsproj');

// Project discovery: _Config/PLC/<Project>.xti beside the project, matching PrjFilePath, plus the .tsproj groups.
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-xti-defines-'));
    try {
        const sol = path.join(root, 'Sol');
        const projDir = path.join(sol, 'PLC');
        const cfgDir = path.join(sol, '_Config', 'PLC');
        fs.mkdirSync(projDir, { recursive: true });
        fs.mkdirSync(cfgDir, { recursive: true });
        const plcproj = path.join(projDir, 'PLC.plcproj');
        fs.writeFileSync(plcproj, project(group("    <CompilerDefines>BASE, MODE := 'plc'</CompilerDefines>")));
        fs.writeFileSync(path.join(cfgDir, 'PLC.xti'), xti('CompilerDefines="DEFAULT" EnableImplicitDefines="true"',
            projectVariant([variant(['Venice'], "VARIANT, MODE := 'xti'")]), 'TcProjectVariant="Venice"')
            .replace('PrjFilePath="..\\..\\P\\P.plcproj"', 'PrjFilePath="..\\..\\PLC\\PLC.plcproj"'));
        fs.writeFileSync(path.join(cfgDir, 'Other.xti'), xti('CompilerDefines="OTHER"', '', '')
            .replace('PrjFilePath="..\\..\\P\\P.plcproj"', 'PrjFilePath="..\\..\\Other\\Other.plcproj"'));
        fs.writeFileSync(path.join(sol, 'Sol.tsproj'), '<TcSmProject><Project><Variants>' +
            '<Group><Name>LineA</Name><Member>Venice</Member></Group></Variants></Project></TcSmProject>');
        p = projectDefineArgs(plcproj);
        assert(p.args.join(' ') === '--pragma-define BASE --pragma-define VARIANT --pragma-define MODE=xti --pragma-define Venice --pragma-define LineA',
            `XTI PROJECT: .plcproj + .xti active variant + implicit variant/group, later wins for a shared name (${p.args.join(' ')})`);
        assert(p.notes.length === 0, `XTI PROJECT: no notes (${p.notes.join(' | ')})`);
        // An implicit bare name must not replace an explicit value from the .plcproj.
        fs.writeFileSync(plcproj, project(group("    <CompilerDefines>Venice := 'x'</CompilerDefines>")));
        p = projectDefineArgs(plcproj);
        assert(p.args.join(' ') === '--pragma-define Venice=x --pragma-define VARIANT --pragma-define MODE=xti --pragma-define LineA',
            `XTI PROJECT: an implicit variant name never discards the .plcproj's explicit value (${p.args.join(' ')})`);
        // A .plcproj in the solution root (beside _Config) finds the XTI in its own directory.
        const rootProj = path.join(sol, 'Root.plcproj');
        fs.writeFileSync(rootProj, project(group('    <CompilerDefines>ROOT</CompilerDefines>')));
        fs.writeFileSync(path.join(cfgDir, 'Root.xti'), xti('CompilerDefines="XT"', '', '')
            .replace('PrjFilePath="..\\..\\P\\P.plcproj"', 'PrjFilePath="..\\..\\Root.plcproj"'));
        p = projectDefineArgs(rootProj);
        assert(p.args.join(' ') === '--pragma-define ROOT --pragma-define XT',
            `XTI PROJECT: a .plcproj in the solution root checks its own _Config/PLC (${p.args.join(' ')})`);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}
{
    // Injected read/listDir: an unreadable .xti gives a note and keeps the .plcproj defines.
    const root = path.resolve('/virtual-sol');
    const plcproj = path.join(root, 'PLC', 'PLC.plcproj');
    const cfgDir = path.join(root, '_Config', 'PLC');
    const files = new Map([
        [path.normalize(plcproj), project(group('    <CompilerDefines>BASE</CompilerDefines>'))]
    ]);
    const listed = new Map([[path.normalize(cfgDir), ['PLC.xti', 'Other.xti']]]);
    p = projectDefineArgs(plcproj, (f) => {
        const key = path.normalize(f);
        if (!files.has(key)) {
            const err = new Error(`EACCES ${path.basename(f)}`);
            /** @type {any} */ (err).code = key.startsWith(path.normalize(cfgDir)) ? 'EACCES' : 'ENOENT';
            throw err;
        }
        return files.get(key);
    }, CHECK_CONFIGURATION, { listDir: (d) => { const l = listed.get(path.normalize(d)); if (!l) throw new Error('ENOENT'); return l; } });
    assert(p.args.join(' ') === '--pragma-define BASE' && p.notes.length === 1 && /compiler defines in PLC\.xti not read: EACCES PLC\.xti/.test(p.notes[0]),
        `XTI PROJECT: an unreadable matching .xti gives one note and the .plcproj defines still apply; another project's unreadable .xti is not this project's note (${p.notes.join(' | ')})`);
}

if (errors > 0) {
    console.error(`\n${errors} compiler-define assertion(s) failed.`);
    process.exit(1);
}
console.log('\nAll compiler-define assertions passed.');
