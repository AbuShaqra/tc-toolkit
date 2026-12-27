/**
 * @file scripts/landing-page/record-demo.js
 * @description Records the landing page's IDE demo and screenshot in a real VS Code (code-server):
 *   site/assets/demo.mp4, demo.webm, demo-poster.png (the video) and ide.png (the full-window screenshot).
 * With THEME=light VS Code runs in its light theme and the files are demo-light.mp4, demo-light.webm and
 * demo-light-poster.png (no ide.png): the website shows them to a visitor whose system is light.
 *
 * The demo: open MAIN from PLC Objects, type with an IF snippet and completion of a global variable
 * list and its member, then TC Toolkit: Go Online, and live values appear next to every variable.
 *
 * Everything on screen is the extension as it ships, running in code-server, except the PLC: there is
 * no PLC here, so a DEMO COPY of the extension (made in a temp folder, never in the repo) has two
 * patches. Go Online connects to the in-memory PLC of test/_fakeAds.js with ticking values, and the
 * code check reports that PLC as running the code on screen. The page's caption says the values are
 * simulated. The workspace is a temp copy of sample/TcToolkitSample, so the repo is never edited.
 *
 * Dev-only (not shipped; .vscodeignore excludes scripts/landing-page/). Needs:
 *   - code-server (https://github.com/coder/code-server/releases): CODE_SERVER=/path/to/bin/code-server
 *   - Playwright with Chromium, and ffmpeg/ffprobe (libx264, libvpx-vp9)
 *   - the repo's npm dependencies installed (the demo copy uses them)
 *
 *     CODE_SERVER=/opt/code-server/bin/code-server node scripts/landing-page/record-demo.js
 *
 * On Windows CODE_SERVER is the release's bin/code-server.cmd.
 *
 * code-server is started bound to 127.0.0.1 only, without a password, for the length of the run.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(REPO, 'site', 'assets');
const CODE_SERVER = process.env.CODE_SERVER;
const PORT = Number(process.env.DEMO_PORT || 8090);
const W = 1600, H = 900;
const LIGHT = process.env.THEME === 'light';
const COLOR_THEME = LIGHT ? 'Default Light Modern' : 'Default Dark Modern';

const { chromium } = require('playwright');

const pkg = require(path.join(REPO, 'package.json'));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-demo-'));
const EXT_DIR = path.join(TMP, 'ext');
const EXT = path.join(EXT_DIR, `${pkg.publisher}.${pkg.name}-${pkg.version}`);
const WS = path.join(TMP, 'ws', 'TcToolkitSample');
const USER_DATA = path.join(TMP, 'user-data');
const PROFILE = path.join(TMP, 'browser');

/** Replaces exactly one occurrence, or fails loudly: a patch that silently stops applying would record the real ADS path. */
function patchOnce(file, from, to) {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); // a Windows checkout
    const at = text.indexOf(from);
    if (at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`demo patch no longer applies to ${path.relative(EXT, file)}: ${from.slice(0, 60)}`);
    fs.writeFileSync(file, text.slice(0, at) + to + text.slice(at + from.length));
}

function prepare() {
    // The demo copy of the extension.
    const skip = new Set(['.git', 'sample', 'scratch', 'site', '_site', 'test']);
    fs.mkdirSync(EXT, { recursive: true });
    for (const e of fs.readdirSync(REPO)) if (!skip.has(e)) fs.cpSync(path.join(REPO, e), path.join(EXT, e), { recursive: true, verbatimSymlinks: true });
    fs.copyFileSync(path.join(REPO, 'test', '_fakeAds.js'), path.join(EXT, 'src', 'online', '_demoFakeAds.js'));
    fs.writeFileSync(path.join(EXT, 'src', 'online', '_demoPlc.js'), `'use strict';
// DEMO COPY ONLY (scripts/landing-page/record-demo.js): a simulated PLC instead of ADS.
const { createFakePlc } = require('./_demoFakeAds.js');
const plc = createFakePlc({ symbols: {
    'MAIN.nCycleCount': { type: 'UDINT', value: 184213 },
    'MAIN.nIdx': { type: 'INT', value: 10 },
    'MAIN.fScaled': { type: 'LREAL', value: 0.5 },
    'GVL_Hmi.bEnable': { type: 'BOOL', value: true },
    'GVL_Hmi.nSpeed': { type: 'INT', value: 50 }
} });
let n = 184213;
setInterval(() => {
    n += 37;
    const f = Math.round((0.6 + 0.55 * Math.sin(Date.now() / 900)) * 1000) / 1000;
    plc.set('MAIN.nCycleCount', n);
    plc.set('MAIN.fScaled', f);
    plc.set('GVL_Hmi.nSpeed', Math.min(100, Math.round(f * 100)));
}, 200).unref();
module.exports = { createClient: plc.createClient };
`);
    patchOnce(path.join(EXT, 'src', 'commands', 'onlineCommands.js'),
        'createClient: deps.createClient || ((o) => createAdsClient(o, { dlls: adsDlls() })),',
        "createClient: deps.createClient || require('../online/_demoPlc.js').createClient,");
    patchOnce(path.join(EXT, 'src', 'online', 'codeIdentity.js'),
        '    const details = [];\n    const tmcPath =',
        "    // DEMO COPY ONLY: the simulated PLC runs the code on screen.\n    if (project) return { state: 'match', name: 'match', layout: 'match', edits: 'none', showValues: true, project, reason: 'Project name and variable layout match the last build.', details: [] };\n    const details = [];\n    const tmcPath =");

    // The workspace: a copy of the sample in its own Git repository, so Source Control has something to show.
    fs.cpSync(path.join(REPO, 'sample', 'TcToolkitSample'), WS, { recursive: true });
    const git = (...a) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', ...a], { cwd: WS, stdio: 'ignore' });
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'sample');

    fs.mkdirSync(path.join(USER_DATA, 'User'), { recursive: true });
    fs.writeFileSync(path.join(USER_DATA, 'User', 'settings.json'), JSON.stringify({
        'workbench.colorTheme': COLOR_THEME,
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'chat.disableAIFeatures': true,
        'security.workspace.trust.enabled': false,
        'tcToolkit.tests.libraryStubs': 'off', // the sample's tests call no library, and packs make each run a minute longer
        'editor.minimap.enabled': false,
        'extensions.ignoreRecommendations': true
    }, null, 2));
}

async function waitForServer(url, ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        try { const r = await fetch(url, { redirect: 'manual' }); if (r.status) return; } catch (e) { /* not up yet */ }
        await new Promise(r => setTimeout(r, 500));
    }
    throw new Error('code-server did not start');
}

/** Opens the workbench in a persistent browser profile (workspace trust is kept there) and trusts the sample copy. */
async function openWorkbench(o = {}) {
    const ctx = await chromium.launchPersistentContext(PROFILE, { viewport: { width: o.width || W, height: H }, deviceScaleFactor: o.dsf || 1,
        ...(o.videoDir ? { recordVideo: { dir: o.videoDir, size: { width: W, height: H } } } : {}) });
    const p = ctx.pages()[0] || await ctx.newPage();
    // The status bar names the keyboard's layout: without the browser's map it is the default, not this machine's
    await p.addInitScript(() => { Object.defineProperty(navigator, 'keyboard', { value: undefined }); });
    await p.goto(`http://127.0.0.1:${PORT}/?folder=${encodeURIComponent(WS.replace(/^([a-z]):/i, '/$1:').replace(/\\/g, '/'))}`);
    await p.waitForTimeout(7000);
    const trust = p.getByRole('button', { name: 'Yes, I trust the authors' });
    if (await trust.count()) { await trust.click(); await p.waitForTimeout(6000); }
    return { ctx, p };
}

/** A shorter declaration pane: drags the splitter of the open editor (in its webview's frame) up to `y`. */
async function raiseSplitter(p, y) {
    for (let tries = 0; tries < 30; tries++, await p.waitForTimeout(1000)) for (const f of p.frames()) { // the first editor of a run opens slowly
        const at = await f.locator('#pane-splitter').first().boundingBox({ timeout: 500 }).catch(() => null);
        if (!at) continue;
        await p.mouse.move(1000, at.y + at.height / 2); await p.mouse.down(); await p.mouse.move(1000, y, { steps: 16 }); await p.mouse.up();
        return p.waitForTimeout(800);
    }
    throw new Error('no splitter on screen');
}

/** The scripted session. Returns the time (ms since epoch) the part worth keeping began. */
async function play(p) {
    const w = (ms) => p.waitForTimeout(ms);
    const type = async (t, d = 80) => { for (const ch of t) { await p.keyboard.type(ch); await w(d); } };
    const row = (label) => p.locator(`.monaco-list-row[aria-label^="${label}"]`).first();
    await p.click('.activitybar a[aria-label^="TC Toolkit"]'); await w(2500);
    const startView = p.locator('.pane-header[aria-label^="Start"]').first();
    if ((await startView.getAttribute('aria-expanded')) === 'true') await startView.click();
    if (!(await row('Program — MAIN').count())) await row('POUs').click();
    await p.mouse.move(150, 345); await w(500);
    const began = Date.now();
    await w(600);
    await row('Program — MAIN').click(); await w(5000);
    await raiseSplitter(p, 330);
    // Type at the end of the implementation.
    await p.mouse.click(900, 800); await w(400);
    await p.keyboard.press('Control+End'); await w(500);
    await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await w(300);
    await type('// Limit the HMI speed'); await p.keyboard.press('Enter'); await w(300);
    await type('IF'); await p.keyboard.press('Control+Space'); await w(1600);
    await p.keyboard.press('Enter'); await w(800);                       // the IF … THEN … END_IF snippet
    await type('GVL_H'); await w(1200); await p.keyboard.press('Enter'); await w(400);
    await type('.'); await w(1400);
    await type('nSp'); await w(900); await p.keyboard.press('Enter'); await w(400);
    await type(' > 100'); await w(400);
    await p.keyboard.press('Tab'); await w(600);                         // to the snippet's body
    await type('GVL_Hmi.nSpeed := 100;'); await p.keyboard.press('Escape'); await w(1500);
    // Go online.
    await p.keyboard.press('Control+Shift+P'); await w(600);
    await type('TC Toolkit: Go Online', 35); await w(900);
    await p.keyboard.press('Enter'); await w(1400);
    await p.keyboard.press('Enter'); await w(3000);                      // Local runtime
    await p.keyboard.press('Control+Shift+P'); await w(300);
    await type('Notifications: Clear All', 20); await w(400); await p.keyboard.press('Enter');
    await p.mouse.move(1200, 870); await w(6500);
    return began;
}

/** Starts code-server on the workspace copy (127.0.0.1 only, no password) and waits until it answers. */
async function startServer() {
    if (!CODE_SERVER || !fs.existsSync(CODE_SERVER)) {
        console.error('Set CODE_SERVER to the code-server binary (bin/code-server of a release).');
        process.exit(2);
    }
    // On Windows the release's .cmd only starts its own Node on the release folder; a .cmd cannot be spawned directly
    const release = path.resolve(path.dirname(CODE_SERVER), '..');
    const [file, first] = /\.cmd$/i.test(CODE_SERVER) ? [path.join(release, 'lib', 'node.exe'), [release]] : [CODE_SERVER, []];
    const server = spawn(file, [...first, '--bind-addr', `127.0.0.1:${PORT}`, '--auth', 'none', '--user-data-dir', USER_DATA,
        '--extensions-dir', EXT_DIR, '--disable-telemetry', '--disable-update-check', WS], { stdio: 'ignore' });
    await waitForServer(`http://127.0.0.1:${PORT}/`, 30000);
    return server;
}

/** Stops the server with the processes it started (Windows leaves those running) and removes the temp folder. */
async function stopServer(server) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    else server.kill();
    await new Promise(r => setTimeout(r, 1500));
    try { await fs.promises.rm(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
    catch (e) { console.error(`not removed: ${TMP} (${e.code})`); } // must not hide the error that ended the run
}

module.exports = { prepare, startServer, stopServer, openWorkbench, raiseSplitter, play, TMP, WS, W, H, LIGHT };

if (require.main === module) (async () => {
    prepare();
    const server = await startServer();
    try {
        fs.mkdirSync(OUT_DIR, { recursive: true });

        // 1. The video.
        let { ctx, p } = await openWorkbench({ videoDir: path.join(TMP, 'video') });
        const name = LIGHT ? 'demo-light' : 'demo';
        const began = await play(p);
        const ended = Date.now();
        await p.screenshot({ path: path.join(OUT_DIR, `${name}-poster.png`) });
        const video = p.video();
        await ctx.close();
        const raw = await video.path();
        const duration = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', raw], { encoding: 'utf8' }).stdout);
        // The recording starts when the browser opens; keep the scripted part only.
        const start = Math.max(0, duration - (ended - began) / 1000 - 0.3).toFixed(2);
        const ff = (args) => { const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' }); if (r.status !== 0) throw new Error('ffmpeg failed'); };
        ff(['-ss', start, '-i', raw, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '27', '-preset', 'slow', '-movflags', '+faststart', path.join(OUT_DIR, `${name}.mp4`)]);
        ff(['-ss', start, '-i', raw, '-an', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '40', '-row-mt', '1', path.join(OUT_DIR, `${name}.webm`)]);

        // 2. The full-window screenshot at 2x: the same session on a fresh copy of the sample.
        if (!LIGHT) {
            execFileSync('git', ['checkout', '-q', '--', '.'], { cwd: WS });
            ({ ctx, p } = await openWorkbench({ dsf: 2 }));
            await play(p);
            await p.screenshot({ path: path.join(OUT_DIR, 'ide.png') });
            await ctx.close();
        }

        console.log('written:', [`${name}.mp4`, `${name}.webm`, `${name}-poster.png`, ...(LIGHT ? [] : ['ide.png'])]
            .map(f => `${f} ${(fs.statSync(path.join(OUT_DIR, f)).size / 1024).toFixed(0)} KB`).join(', '));
    } finally {
        await stopServer(server);
    }
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
