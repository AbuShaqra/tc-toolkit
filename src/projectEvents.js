/**
 * @file projectEvents.js
 * @description The Event Logger's generated globals of a PLC project: `TC_EVENTS.<class>.<event>` and
 * `TC_EVENT_CLASSES.<class>`. TwinCAT generates them from the event classes of the system project
 * (`.tsproj`: a `<DataType>` holding `<EventId>` entries) and of exported `.tmc` files; no source file
 * declares them. Pure readers and builders: nothing is written.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { plcProjectsOfSystemProject } = require('./solutionMap');

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** How many folders above the PLC project are looked through for the system project. */
const MAX_PARENTS = 3;

/**
 * @typedef {{name: string, events: string[]}} EventClass
 */

/** The text of an element's content: plain, or in a CDATA section. */
function contentOf(text) {
    const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(text);
    return (cdata ? cdata[1] : text).trim();
}

/**
 * The event classes one `.tsproj` or `.tmc` declares. A file keeps the earlier versions of a class,
 * each hidden (`<Hides>`) by the version that replaced it; only the current ones are returned.
 * @param {string} xml
 * @returns {EventClass[]}
 */
function parseEventClasses(xml) {
    /** @type {Array<EventClass & {guid: string}>} */
    const out = [];
    const hidden = new Set();
    for (const m of String(xml || '').matchAll(/<DataType>([\s\S]*?)<\/DataType>/g)) {
        if (!m[1].includes('<EventId>')) continue;
        for (const h of m[1].matchAll(/<Hide\s+GUID="([^"]+)"/g)) hidden.add(h[1].toUpperCase());
        const head = /<Name([^>]*)>([\s\S]*?)<\/Name>/.exec(m[1]);
        const name = head ? contentOf(head[2]) : '';
        if (!IDENT.test(name)) continue;
        const events = [...m[1].matchAll(/<EventId>\s*<Name[^>]*>([\s\S]*?)<\/Name>/g)]
            .map((e) => contentOf(e[1])).filter((e) => IDENT.test(e));
        const guid = /\bGUID="([^"]+)"/.exec(head ? head[1] : '');
        out.push({ name, events, guid: guid ? guid[1].toUpperCase() : '' });
    }
    return out.filter((c) => !hidden.has(c.guid)).map(({ name, events }) => ({ name, events }));
}

/**
 * The system projects (`.tsproj`, `.tspproj`) that hold the PLC project of a folder.
 * @param {string} projectDir The folder of the `.plcproj`.
 * @returns {string[]}
 */
function systemProjectsOf(projectDir) {
    const own = path.resolve(projectDir).toLowerCase();
    let dir = path.resolve(projectDir);
    for (let i = 0; i < MAX_PARENTS; i++) {
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
        /** @type {string[]} */
        let names = [];
        try { names = fs.readdirSync(dir).filter((n) => /\.(?:tsproj|tspproj)$/i.test(n)).sort(); } catch { continue; }
        const holding = names.map((n) => path.join(dir, n))
            .filter((file) => plcProjectsOfSystemProject(file).some((p) => path.dirname(p).toLowerCase() === own));
        if (holding.length > 0) return holding;
    }
    return [];
}

/**
 * The declarations behind the two globals, as src/libraryDecls.js takes them: a structure of
 * `TcEventEntry` members for each class, and the variables `TC_EVENTS` and `TC_EVENT_CLASSES`, whose
 * structures have a member for each class (no list of that name: a class may have the name of a project's
 * symbol). The first class of a name is used.
 * @param {EventClass[]} classes
 * @returns {Array<{kind: 'struct'|'gvl', name: string, origin: string, topLevel: boolean, namespace: string,
 *   members: Array<{name: string, type: string}>}>}
 */
function eventDeclarations(classes) {
    /** @type {Map<string, EventClass>} */
    const byName = new Map();
    for (const c of classes) {
        const key = c.name.toLowerCase();
        if (!byName.has(key) && c.events.length > 0) byName.set(key, c);
    }
    if (byName.size === 0) return [];
    const typeOf = (/** @type {EventClass} */ c) => `TcEvents_${c.name}`;
    const common = { origin: 'tsproj', topLevel: true, namespace: '' };
    const list = [...byName.values()];
    return [
        ...list.map((c) => ({
            ...common, kind: /** @type {'struct'} */ ('struct'), name: typeOf(c),
            members: c.events.map((name) => ({ name, type: 'TcEventEntry' }))
        })),
        { ...common, kind: 'struct', name: 'TcEvents_All', members: list.map((c) => ({ name: c.name, type: typeOf(c) })) },
        { ...common, kind: 'struct', name: 'TcEventClasses_All', members: list.map((c) => ({ name: c.name, type: 'GUID' })) },
        { ...common, kind: 'gvl', name: 'TcEvents_Globals', members: [
            { name: 'TC_EVENTS', type: 'TcEvents_All' }, { name: 'TC_EVENT_CLASSES', type: 'TcEventClasses_All' }
        ] }
    ];
}

module.exports = { parseEventClasses, systemProjectsOf, eventDeclarations };
