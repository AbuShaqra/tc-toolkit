/**
 * @file scripts/PLC engine host/selftest.js
 * @description Runs the host on copies of the committed sample: as it is, and with planted code whose messages
 * were compared with a TwinCAT 3.1.4026.29 XAE build. Needs TwinCAT XAE, so it is run by hand and is no part of
 * `npm test`:
 *
 *     node "scripts/PLC engine host/selftest.js"
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkProject, defineText, exitCodeOf } = require('./check');

const REPO = path.resolve(__dirname, '..', '..');

/** An installed Tc2_System, as a pinned version names it. */
const VENDOR = 'Beckhoff Automation GmbH';
const versions = fs.readdirSync(path.join(process.env.ProgramData, 'Beckhoff', 'TwinCAT', 'PlcEngineering', 'Managed Libraries', VENDOR, 'Tc2_System'));
const INSTALLED = `Tc2_System, ${versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop()} (${VENDOR})`;
let failures = 0;

function check(ok, what) {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${what}`);
    if (!ok) failures++;
}

/** Every file under `dir` with its size and time, to show that a check writes nothing there. */
function snapshot(dir) {
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
        .map((e) => path.join(e.parentPath, e.name)).sort().map((f) => { const s = fs.statSync(f); return `${f}|${s.size}|${s.mtimeMs}`; }).join('\n');
}

function edit(file, from, to) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.split(from).length !== 2) throw new Error(`the sample no longer has ${from} once in ${file}`);
    fs.writeFileSync(file, text.replace(from, () => to));
}

const numbers = (result, severity) => result.messages.filter((m) => m.kind === 'P' && m.severity === severity).map((m) => `${m.object}:${m.number}`).sort().join(' ');
const about = (result) => `${result.summary}; errors [${numbers(result, 'Error')}] warnings [${numbers(result, 'Warning')}]`;

// The launcher alone.
check(defineText([{ name: 'A', value: null }, { name: 'B', value: '' }, { name: 'C', value: 'x y' }]) === "A, B := '', C := 'x y'", 'defines as the engine writes them');
const done = 'RESULT mode=all finished=1 errors=0';
check(exitCodeOf(0, done, []) === 0 && exitCodeOf(0, undefined, []) === 3 && exitCodeOf(0, 'RESULT mode=all finished=0 errors=0', []) === 2
    && exitCodeOf(0, done, ['a note']) === 2 && exitCodeOf(3762504530, done, []) === 3 && exitCodeOf(null, undefined, []) === 3,
'a run without a finished result is never clean');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'plc-engine-selftest-'));
try {
    const sample = path.join(temp, 'sample');
    fs.cpSync(path.join(REPO, 'sample', 'TcToolkitSample'), sample, { recursive: true });
    const folder = path.join(sample, 'TcToolkitSample_PLC');
    const project = path.join(folder, 'TcToolkitSample_PLC.plcproj');
    const before = snapshot(sample);

    const clean = checkProject(project);
    check(clean.exitCode === 0 && clean.messages.every((m) => m.severity !== 'Error'), `the sample has no error (${about(clean)})`);
    check(/finished=1 .*notLoaded=0 .*rightsAsked=0/.test(clean.summary), 'everything is loaded and no right is asked for');
    check(snapshot(sample) === before, 'nothing is written in the project folder');

    // The task list used rightly and wrongly, a mistake in MAIN, one in a block nothing calls, and a define.
    edit(path.join(folder, 'POUs', 'MAIN.TcPOU'), 'nCycleCount := nCycleCount + 1;', ['nCycleCount := nCycleCount + 1;',
        'nCycleCount := TwinCAT_SystemInfoVarList._TaskInfo[1].CycleCount;', 'nCycleCount := _TaskInfo[1].CycleCount;',
        'nCycleCount := _TaskInfo[1].NoSuchField;', 'PlantedInMain;',
        "{IF hasvalue(HostTest, 'on')}", 'nCycleCount := 0;', '{ELSE}', 'nCycleCount := PlantedWithoutDefine;', '{END_IF}'].join('\r\n'));
    fs.writeFileSync(path.join(folder, 'POUs', 'FB_Unused.TcPOU'), ['<?xml version="1.0" encoding="utf-8"?>', '<TcPlcObject Version="1.1.0.1">',
        '  <POU Name="FB_Unused" Id="{7d0b7f0e-3f4b-4f0c-9a51-1c2f7b1f0a11}" SpecialFunc="None">',
        '    <Declaration><![CDATA[FUNCTION_BLOCK FB_Unused', 'VAR', 'END_VAR', ']]></Declaration>', '    <Implementation>',
        '      <ST><![CDATA[PlantedInUnused;]]></ST>', '    </Implementation>', '  </POU>', '</TcPlcObject>'].join('\r\n'));
    edit(project, '<Compile Include="POUs\\MAIN.TcPOU">', '<Compile Include="POUs\\FB_Unused.TcPOU">\r\n      <SubType>Code</SubType>\r\n    </Compile>\r\n    <Compile Include="POUs\\MAIN.TcPOU">');
    edit(project, '<Name>TcToolkitSample_PLC</Name>', "<Name>TcToolkitSample_PLC</Name>\r\n    <CompilerDefines>HostTest := 'on'</CompilerDefines>");

    const used = checkProject(project, { usedOnly: true });
    check(used.exitCode === 1 && numbers(used, 'Error') === 'MAIN:32 MAIN:4 MAIN:46' && numbers(used, 'Warning') === 'MAIN:139', `used code: the errors in MAIN only (${about(used)})`);
    const all = checkProject(project);
    check(all.exitCode === 1 && numbers(all, 'Error') === 'FB_Unused:46 MAIN:32 MAIN:4 MAIN:46' && numbers(all, 'Warning') === 'FB_Unused:139 MAIN:139', `all objects: the unused block too (${about(all)})`);
    check(!all.messages.some((m) => /PlantedWithoutDefine/.test(m.text)), "the project's compiler define selects its branch");

    // What is not loaded or not checked must never pass as a clean result. Each case starts from the sample.
    const PLCPROJ = 'TcToolkitSample_PLC.plcproj', TASK = 'PlcTask.TcTTO';
    const variant = (what, change, options, exitCode, expected) => {
        fs.rmSync(sample, { recursive: true, force: true });
        fs.cpSync(path.join(REPO, 'sample', 'TcToolkitSample'), sample, { recursive: true });
        change((file, from, to) => edit(path.join(folder, file), from, to));
        const result = checkProject(project, options);
        const said = result.messages.map((m) => m.text).concat(result.defineNotes).join('\n');
        check(result.exitCode === exitCode && expected.test(said), `${what}: exit ${exitCode} (got ${result.exitCode}; ${result.summary})`);
    };
    const NAME = '<Name>TcToolkitSample_PLC</Name>';
    variant('a missing file', () => fs.rmSync(path.join(folder, 'POUs', 'P_Startup.TcPOU')), {}, 2, /P_Startup/);
    variant('a library that is not installed', (e) => e(PLCPROJ, '<PlaceholderReference Include="Tc2_System">',
        '<PlaceholderReference Include="NoSuchLib">\r\n      <DefaultResolution>NoSuchLib, * (Nobody)</DefaultResolution>\r\n      <Namespace>NoSuchLib</Namespace>\r\n    </PlaceholderReference>\r\n    <PlaceholderReference Include="Tc2_System">'), {}, 2, /NoSuchLib/);
    variant('a library version that is not installed', (e) => e(PLCPROJ, 'Tc2_System, * (', 'Tc2_System, 9.9.9.9 ('), {}, 2, /Tc2_System/);
    const pin = (e, resolution) => e(PLCPROJ, '<PlaceholderReference Include="Tc2_System">',
        `<PlaceholderResolution Include="Tc2_System">\r\n      <Resolution>${resolution}</Resolution>\r\n    </PlaceholderResolution>\r\n    <PlaceholderReference Include="Tc2_System">`);
    variant('a pinned library version that is not installed', (e) => pin(e, 'Tc2_System, 9.9.9.9 (Beckhoff Automation GmbH)'), {}, 2, /Tc2_System/);
    variant('a pinned version that is installed, over a default that is not', (e) => { e(PLCPROJ, 'Tc2_System, * (', 'Tc2_System, 9.9.9.9 ('); pin(e, INSTALLED); }, {}, 0, /^(?![\s\S]*not)/);
    variant('a task that calls a missing program', (e) => e(TASK, '<Name>MAIN</Name>', '<Name>NoSuchProgram</Name>'), {}, 1, /NoSuchProgram/);
    variant('a task that calls a function block', (e) => e(TASK, '<Name>MAIN</Name>', '<Name>FB_Station</Name>'), {}, 1, /FB_Station/i);
    variant('used code without a task call', (e) => e(TASK, '<Name>MAIN</Name>', '<Name></Name>'), { usedOnly: true }, 2, /no used code/);
    variant('objects that a condition leaves out', (e) => e(PLCPROJ, '<Compile Include="POUs\\MAIN.TcPOU">', "<Compile Include=\"POUs\\MAIN.TcPOU\" Condition=\"'$(Configuration)' == 'Release'\">"), {}, 1, /MAIN/);
    variant('compiler defines that cannot be read', (e) => e(PLCPROJ, NAME, `${NAME}\r\n    <CompilerDefines>A := 'x, B</CompilerDefines>`), {}, 2, /./);
    variant('a protected project', (e) => e(PLCPROJ, NAME, `${NAME}\r\n    <Encrypted>true</Encrypted>`), {}, 4, /^$/);
} finally {
    fs.rmSync(temp, { recursive: true, force: true });
}
console.log(failures ? `${failures} self-test assertion(s) failed.` : 'All self-test assertions passed.');
process.exitCode = failures ? 1 : 0;
