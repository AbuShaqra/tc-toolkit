/**
 * @file scripts/PLC engine host/check.js
 * @description Checks a PLC project with the compiler of the installed TwinCAT, without Visual Studio or the
 * XAE Shell. Developer-only and experimental, not shipped; README.md has the limits and why. Build first:
 *
 *     pwsh "scripts/PLC engine host/build.ps1"
 *     node "scripts/PLC engine host/check.js" <project.plcproj> [--used] [--json] [--log] [--engine=<folder>]
 *
 * --used   only the code the tasks reach, as a build does; without it all objects, as "Check all objects" does
 * --json   the whole result as JSON
 * --log    the host's log on stderr
 * --engine another engine folder than the newest, the one build.ps1 was given
 *
 * Nothing is written beside the project: the work files go to a temporary folder that is removed afterwards.
 * Exit code: 0 no errors and everything loaded, 1 errors in the project, 2 incomplete, 3 no result (wrong use, or
 * the host failed), 4 a protected project.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { projectDefineArgs, CHECK_CONFIGURATION } = require('../../src/compilerDefines');

const HOST = path.join(__dirname, 'bin', 'plchost.exe');
const TIMEOUT_MS = 10 * 60 * 1000;

/** The project's compiler defines as the engine's own option text: `A, B := 'x'`. */
function defineText(defines) {
    return defines.map(({ name, value }) => (value === null ? name : `${name} := '${value}'`)).join(', ');
}

/** One line of the host's result file. */
function parseLine(line) {
    const [kind, severity, number, object, position, ...text] = line.split('\t');
    return { kind, severity, number: number ? Number(number) : null, object, position: position ? Number(position) : null, text: text.join('\t') };
}

/** The host's own code only where its last line agrees; a crash or a run without a result is never clean. */
function exitCodeOf(status, last, defineNotes) {
    if (status === 4 && /^REFUSED/.test(last || '')) return 4;
    if (![0, 1, 2].includes(status) || !/^RESULT/.test(last || '')) return 3;
    if (status === 0 && (!/ finished=1 /.test(last) || defineNotes.length)) return 2;
    return status;
}

/**
 * @param {string} plcproj
 * @param {{usedOnly?: boolean, engine?: string, host?: string}} [options] `host`: another program, for the self-test
 * @returns {{exitCode: number, summary: string, messages: ReturnType<typeof parseLine>[], log: string, defineNotes: string[]}}
 */
function checkProject(plcproj, options = {}) {
    const host = options.host || HOST;
    if (!fs.existsSync(host)) throw new Error(`Build the host first: pwsh "${path.join(__dirname, 'build.ps1')}"`);
    const project = path.resolve(plcproj);
    const { defines, notes } = projectDefineArgs(project);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'plc-engine-host-'));
    try {
        const result = path.join(work, 'result.tsv');
        const definesFile = path.join(work, 'defines.txt');
        fs.writeFileSync(definesFile, defineText(defines));
        const args = ['--project', project, '--work', path.join(work, 'work'), '--result', result, '--defines', definesFile,
            '--configuration', CHECK_CONFIGURATION.configuration, '--platform', CHECK_CONFIGURATION.platform];
        if (options.engine) args.push('--engine', options.engine);
        if (options.usedOnly) args.push('--used');
        const run = spawnSync(host, args, { encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
        if (run.error) throw run.error;
        const log = run.stdout + run.stderr;
        const messages = fs.existsSync(result) ? fs.readFileSync(result, 'utf8').split(/\r?\n/).filter(Boolean).map(parseLine) : [];
        const last = log.split(/\r?\n/).map((l) => l.replace(/^\[[^\]]*\]\s*/, '')).filter((l) => /^(RESULT|REFUSED|ERROR)\b/.test(l)).pop();
        return { exitCode: exitCodeOf(run.status, last, notes), summary: last || `the host wrote no result (exit ${run.status})`, messages, log, defineNotes: notes };
    } finally {
        fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

function main(argv) {
    const flags = new Set(argv.filter((a) => a.startsWith('--')));
    const files = argv.filter((a) => !a.startsWith('--'));
    const engine = [...flags].filter((f) => f.startsWith('--engine=')).map((f) => f.slice('--engine='.length))[0];
    const unknown = [...flags].filter((f) => !['--used', '--json', '--log'].includes(f) && !f.startsWith('--engine='));
    if (files.length !== 1 || unknown.length) {
        console.error('usage: node check.js <project.plcproj> [--used] [--json] [--log] [--engine=<folder>]');
        return 3;
    }
    const result = checkProject(files[0], { usedOnly: flags.has('--used'), engine });
    if (flags.has('--log')) process.stderr.write(result.log);
    if (flags.has('--json')) {
        const { exitCode, summary, messages, defineNotes } = result;
        console.log(JSON.stringify({ exitCode, summary, messages, defineNotes }, null, 2));
        return exitCode;
    }
    for (const m of result.messages) {
        if (m.kind === 'N') console.log(`${m.severity === 'Skipped' ? 'left out' : 'NOT LOADED'}: ${m.text}`);
        else if (m.severity === 'Error' || (m.severity === 'Warning' && m.kind === 'P')) {
            console.log(`${m.kind === 'P' ? '' : m.kind === 'L' ? '[library] ' : '[task call] '}${m.object}: ${m.severity.toLowerCase()} C${String(m.number).padStart(4, '0')}: ${m.text}`);
        }
    }
    for (const note of result.defineNotes) console.log(`defines: ${note}`);
    console.log(result.summary);
    return result.exitCode;
}

if (require.main === module) {
    try { process.exitCode = main(process.argv.slice(2)); }
    catch (e) { console.error(e.message); process.exitCode = 3; }
}

module.exports = { checkProject, defineText, parseLine, exitCodeOf };
