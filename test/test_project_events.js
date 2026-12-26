/**
 * @file test_project_events.js
 * @description The Event Logger's generated globals (src/projectEvents.js): the event classes of the
 * system project and of a `.tmc`, their declarations, and Compile Project's check of a program that uses
 * them with the vendored compiler. Enumerations written as a `.tmc` spells them (CDATA, prefix).
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseEventClasses, systemProjectsOf, eventDeclarations } = require('../src/projectEvents');
const { parseTmcDeclarations, prepareLibraryCheck } = require('../src/libraryDecls');
const cc = require('../src/compileCheck');
const { parseTwinCatXml } = require('../src/xmlParser');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { errors++; console.error(`[FAIL] ${msg}`); }
}

const event = (id, name) => `<EventId><Name Id="${id}">${name}</Name><DisplayName TxtId=""><![CDATA[text ${id}]]></DisplayName><Severity>Error</Severity></EventId>`;
const eventClass = (guid, name, events, hides = []) => `<DataType><Name GUID="{${guid}}" PersistentType="true">${name}</Name>`
    + events.map((e, i) => event(i + 1, e)).join('')
    + `<Hides>${hides.map((h) => `<Hide GUID="{${h}}"/>`).join('')}</Hides></DataType>`;
// The class Axis was edited once: the file keeps the version it had before
const SYSTEM = `<TcSmProject><DataTypes>
${eventClass('A-1', 'Axis', ['Old'])}
${eventClass('A-2', 'Axis', ['Homing', 'Enabling'], ['A-1'])}
${eventClass('B-1', 'Door', ['Open'])}
<DataType><Name GUID="{C-1}">ST_NoEvents</Name><SubItem><Name>a</Name><Type>INT</Type></SubItem></DataType>
</DataTypes><Project><Plc><Project GUID="{P}" Name="Plc1" PrjFilePath="Plc1\\Plc1.plcproj"/></Plc></Project></TcSmProject>`;
const ENTRY_TMC = `<TcModuleClass><DataTypes>
<DataType><Name GUID="{G}" TcBaseType="true">GUID</Name><SubItem><Name>Data1</Name><Type>UDINT</Type></SubItem></DataType>
<DataType><Name GUID="{S}" TcBaseType="true" RemovableEnumPrefix="TCEVENTSEVERITY_">TcEventSeverity</Name><BaseType>INT</BaseType>
<EnumInfo><Text><![CDATA[TCEVENTSEVERITY_Info]]></Text><Enum>1</Enum></EnumInfo><EnumInfo><Text><![CDATA[TCEVENTSEVERITY_Error]]></Text><Enum>3</Enum></EnumInfo>
<Properties><Property><Name>plcAttribute_qualified_only</Name></Property></Properties></DataType>
<DataType><Name GUID="{E}" TcBaseType="true">TcEventEntry</Name><SubItem><Name>uuidEventClass</Name><Type>GUID</Type></SubItem>
<SubItem><Name>nEventId</Name><Type>UDINT</Type></SubItem><SubItem><Name>eSeverity</Name><Type>TcEventSeverity</Type></SubItem></DataType>
</DataTypes></TcModuleClass>`;

const classes = parseEventClasses(SYSTEM);
assert(classes.map((c) => `${c.name}(${c.events.join()})`).join(' ') === 'Axis(Homing,Enabling) Door(Open)',
    `reads the current version of each event class (${JSON.stringify(classes)})`);
assert(parseEventClasses('').length === 0 && eventDeclarations([]).length === 0, 'no event class, no declaration');
const decls = eventDeclarations([...classes, { name: 'AXIS', events: ['Other'] }]);
assert(decls.filter((d) => /^TcEvents_axis$/i.test(d.name)).length === 1 && decls.some((d) => d.kind === 'gvl'
    && d.members.map((m) => m.name).join() === 'TC_EVENTS,TC_EVENT_CLASSES'), 'the first class of a name is declared, with the two globals');

const severity = parseTmcDeclarations(ENTRY_TMC).decls.find((d) => d.name === 'TcEventSeverity');
assert(severity.values.map((v) => `${v.name}=${v.value}`).join() === 'Info=1,Error=3' && severity.qualifiedOnly === true,
    `reads enumeration values from CDATA, without the removable prefix (${JSON.stringify(severity.values)})`);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tctk-events-'));
try {
    const dir = path.join(root, 'Plc1');
    fs.mkdirSync(dir);
    fs.mkdirSync(path.join(root, 'Plc2'));
    fs.writeFileSync(path.join(root, 'Machine.tsproj'), SYSTEM);
    fs.writeFileSync(path.join(root, 'Other.tsproj'), SYSTEM.replace(/Plc1/g, 'Plc3'));
    fs.writeFileSync(path.join(dir, 'Plc1.plcproj'), '<Project><ItemGroup><Compile Include="MAIN.TcPOU"/></ItemGroup></Project>');
    fs.writeFileSync(path.join(dir, 'Plc1.tmc'), ENTRY_TMC);
    assert(systemProjectsOf(dir).map((f) => path.basename(f)).join() === 'Machine.tsproj', 'finds the system project that holds the PLC project');
    assert(systemProjectsOf(path.join(root, 'Plc2')).length === 0, 'a PLC project no system project holds has none');

    const check = (body) => {
        const text = `<?xml version="1.0" encoding="utf-8"?><TcPlcObject><POU Name="MAIN"><Declaration><![CDATA[PROGRAM MAIN
VAR
	entry : TcEventEntry;
	id : GUID;
	severity : TcEventSeverity;
	Axis : INT;
END_VAR]]></Declaration><Implementation><ST><![CDATA[${body}]]></ST></Implementation></POU></TcPlcObject>`;
        const built = cc.buildCheckInputs([{ filePath: path.join(dir, 'MAIN.TcPOU'), text }], parseTwinCatXml);
        const compilerPath = path.join(__dirname, '..', 'resources', 'compiler', 'compiler.cjs');
        const library = prepareLibraryCheck({ projectDir: dir, roots: [root], inputs: built.inputs, compilerPath });
        const run = fs.mkdtempSync(path.join(root, 'run-'));
        for (const f of library.extraFiles) fs.writeFileSync(path.join(run, f.name), f.text);
        for (const f of library.inputs) fs.writeFileSync(path.join(run, f.name), f.unit.stText);
        const args = cc.buildCheckArgs({ compilerPath, dialectFile: path.join(__dirname, '..', 'resources', 'dialects', 'twincat3.json'),
            inputs: library.inputs, extraFiles: library.extraFiles });
        const r = spawnSync(process.execPath, args, { cwd: run, encoding: 'utf8' });
        const parsed = cc.parseCheckOutput(r.stdout, r.status, r.stderr);
        return parsed.ok ? parsed.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message) : [parsed.message];
    };
    if (Number(process.versions.node.split('.')[0]) >= 22) { // what the compiler needs
        const good = check('entry := TC_EVENTS.Axis.Homing; id := TC_EVENT_CLASSES.Door; severity := TcEventSeverity.Error; Axis := 1;');
        assert(good.length === 0, `a program may use the events, the classes and the severities (${good.join(' | ')})`);
        const bad = check('entry := TC_EVENTS.Axis.Old;');
        assert(bad.length === 1 && /Old/i.test(bad[0]), `an event only an earlier version had is reported (${bad.join(' | ')})`);
    } else console.log(`[SKIP] the compiler needs Node 22, this is ${process.versions.node}`);
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}

if (errors > 0) {
    console.error(`\n${errors} project-event assertion(s) failed.`);
    process.exit(1);
}
console.log('\nAll project-event assertions passed.');
