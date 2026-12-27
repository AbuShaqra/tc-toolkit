/**
 * @file scripts/landing-page/capture-desktop.js
 * @description Captures the user guide's screenshots that need desktop VS Code rather than code-server:
 * the ST diff (in code-server the diff of the two virtual sides opened in the TC Toolkit custom editor and
 * stayed empty), two Settings pages, the PLC Libraries view with its stub marks and Build Project's hint for
 * a compiler define that is set nowhere. Runs this checkout as an Extension Development Host on a copy of
 * the sample in its own Git repository, with one object changed so the diff has something to show.
 *
 * Dev-only (not shipped). Needs Playwright and a desktop VS Code binary (on Linux the `code` inside the
 * .deb or .tar.gz, run under Xvfb; on Windows `Code.exe` of the installed VS Code, which opens a real window
 * for the run). VS Code refuses to run as root without warnings, so run it as a user:
 *
 *     VSCODE_BIN=/usr/share/code/code xvfb-run -a node scripts/landing-page/capture-desktop.js [shot …]
 *
 * THEME=light takes the same shots in the light theme, into site/assets/light/ (see capture-docs.js).
 *
 * Run it from a clean checkout: the workspace is a copy of `sample/TcToolkitSample` as it is on disk. The
 * `libraries` shot downloads the sample's stub packs into `~/.tc-toolkit/library-stubs` when they are not cached.
 *
 * The Settings shots show dummy Windows paths (set in the throwaway user settings), never this machine's;
 * every shot is cropped to the editor area, so the window title and the workspace's real path stay out.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { _electron } = require('playwright');

const REPO = path.resolve(__dirname, '..', '..');
const LIGHT = process.env.THEME === 'light';
const OUT_DIR = path.join(REPO, ...(LIGHT ? ['site', 'assets', 'light'] : ['docs', 'images']));
const VSCODE_BIN = process.env.VSCODE_BIN;
const W = 1300, H = 760;

const DUMMY = {
    'tcToolkit.compiler.gppPath': 'C:\\msys64\\ucrt64\\bin\\g++.exe',
    'tcToolkit.xaeShell.path4024': 'C:\\Program Files (x86)\\Beckhoff\\TcXaeShell\\Common7\\IDE\\TcXaeShell.exe',
    'tcToolkit.xaeShell.path4026': 'C:\\Program Files\\Beckhoff\\TcXaeShell\\Common7\\IDE\\TcXaeShell.exe'
};

/** Replaces exactly one occurrence, or fails loudly (a silent miss would capture a diff with no change). */
function replaceOnce(text, from, to) {
    const at = text.indexOf(from);
    if (at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`sample edit no longer applies: ${from.slice(0, 50)}`);
    return text.slice(0, at) + to + text.slice(at + from.length);
}

function prepare(tmp) {
    const ws = path.join(tmp, 'TcToolkitSample');
    fs.cpSync(path.join(REPO, 'sample', 'TcToolkitSample'), ws, { recursive: true });
    const git = (...a) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', ...a], { cwd: ws, stdio: 'ignore' });
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'sample');
    // The change the diff shows: a counter and an early return in FB_Cylinder.Extend.
    const file = path.join(ws, 'TcToolkitSample_PLC', 'POUs', 'Actuators', 'FB_Cylinder.TcPOU');
    let t = fs.readFileSync(file, 'utf8');
    t = replaceOnce(t, '\trefRetractOut\t\t\t: REFERENCE TO BOOL;\r\n', '\trefRetractOut\t\t\t: REFERENCE TO BOOL;\r\n\tnExtendCount\t\t\t: UDINT;\r\n');
    t = replaceOnce(t, '<ST><![CDATA[refExtendOut := TRUE;\r\nrefRetractOut := FALSE;\r\nExtend := TRUE;',
        '<ST><![CDATA[IF refExtendOut THEN\r\n\tExtend := TRUE;\r\n\tRETURN;\r\nEND_IF\r\nrefExtendOut := TRUE;\r\nrefRetractOut := FALSE;\r\nnExtendCount := nExtendCount + 1;\r\nExtend := TRUE;');
    fs.writeFileSync(file, t);
    // The define hint: MAIN tests a compiler define that no project setting gives a value.
    const mainPou = path.join(ws, 'TcToolkitSample_PLC', 'POUs', 'MAIN.TcPOU');
    fs.writeFileSync(mainPou, replaceOnce(fs.readFileSync(mainPou, 'utf8'), '<ST><![CDATA[nCycleCount := nCycleCount + 1;',
        '<ST><![CDATA[' + ["{IF hasvalue(MachineSize, 'large')}", 'fScaled := 20.0;', '{ELSE}', 'fScaled := 10.0;', '{END_IF}',
            'nCycleCount := nCycleCount + 1;'].join('\r\n')));

    const userData = path.join(tmp, 'user-data');
    fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
    fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
        'workbench.colorTheme': LIGHT ? 'Default Light Modern' : 'Default Dark Modern',
        'workbench.startupEditor': 'none',
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'workbench.tips.enabled': false,
        'workbench.enableExperiments': false,
        'security.workspace.trust.enabled': false,
        'window.titleBarStyle': 'custom',
        'editor.minimap.enabled': false,
        'extensions.ignoreRecommendations': true,
        'update.mode': 'none',
        'telemetry.telemetryLevel': 'off',
        'chat.disableAIFeatures': true,
        ...DUMMY
    }, null, 2));
    return { ws, userData };
}

const SHOTS = {
    /** Compare with Git (ST) on the changed object, side by side, side bar closed. */
    'st-diff': async (k) => {
        await k.open('FB_Cylinder.TcPOU');
        await k.command('TC Toolkit: Compare with Git (ST)', 2500);
        await k.command('View: Close Primary Side Bar');
        await k.shot('st-diff', { x: 52, y: 32, width: W - 52, height: H - 36 - 32 }); // both hunks
        await k.command('View: Close All Editors');
    },
    /** The two g++ path settings, the compiler's holding a dummy path. */
    'settings-gpp': (k) => k.settings('gppPath', 'settings-gpp', 330),
    /** The two XAE Shell path settings, with dummy paths. */
    'settings-xae': (k) => k.settings('xaeShell.path', 'settings-xae', 360),
    /** PLC Libraries with the first library opened: the stub marks on the library rows. */
    'libraries': async (k) => {
        await k.command('TC Toolkit: Focus on PLC Libraries View', 6000);
        // Room for the view: the other two sections closed, the side bar wide enough for the row descriptions.
        for (const title of ['Start', 'PLC Objects']) { await k.p.locator('.part.sidebar .pane-header', { hasText: title }).first().click(); await k.wait(600); }
        const bar = await k.p.locator('.part.sidebar').first().boundingBox();
        if (!bar) throw new Error('the side bar is not open');
        await k.p.mouse.move(bar.x + bar.width + 1, 400); await k.p.mouse.down();
        await k.p.mouse.move(bar.x + 560, 400, { steps: 12 }); await k.p.mouse.up(); await k.wait(1500);
        await k.row('Tc2_Standard');
        await k.p.mouse.move(W - 40, H - 80); await k.wait(400); // off the tree: no hover row, no tooltip
        const box = await k.p.locator('.part.sidebar').first().boundingBox();
        await k.shot('plc-libraries-stub', { x: box.x, y: box.y, width: box.width, height: 300 });
    },
    /** Build Project on MAIN with an unset define: the hint in the pane and in the Problems panel. */
    'define-hint': async (k) => {
        await k.open('MAIN.TcPOU');
        await k.command('View: Close Primary Side Bar', 500);
        await k.command('TC Toolkit: Build Project', 15000);
        await k.command('Notifications: Clear All Notifications', 500);
        await k.command('View: Focus Problems', 1500);
        await k.shot('define-hint', { x: 52, y: 32, width: W - 52, height: 548 });
        await k.command('View: Close All Editors');
    }
};

async function main() {
    if (!VSCODE_BIN || !fs.existsSync(VSCODE_BIN)) throw new Error('Set VSCODE_BIN to a desktop VS Code binary (see the header).');
    const wanted = process.argv.slice(2);
    for (const n of wanted) if (!SHOTS[n]) throw new Error(`unknown shot ${n}; known: ${Object.keys(SHOTS).join(', ')}`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-desktop-'));
    const { ws, userData } = prepare(tmp);
    const app = await _electron.launch({ executablePath: VSCODE_BIN, args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=2',
        '--skip-welcome', '--skip-release-notes', `--user-data-dir=${userData}`, `--extensions-dir=${path.join(tmp, 'ext')}`,
        `--extensionDevelopmentPath=${REPO}`, ws] });
    try {
        const p = await app.firstWindow();
        await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.w, s.h), { w: W, h: H });
        await p.waitForTimeout(9000);
        const wait = (ms) => p.waitForTimeout(ms);
        const k = {
            p,
            wait,
            /** Expands the first tree row whose text holds `label` (a click on its text). */
            row: async (label) => {
                await p.locator('.part.sidebar .monaco-list-row', { hasText: label }).first().click(); await wait(1500);
            },
            command: async (name, ms = 1500) => {
                await p.keyboard.press('F1'); await wait(400); await p.keyboard.type(name); await wait(700); await p.keyboard.press('Enter'); await wait(ms);
            },
            open: async (name) => {
                await p.keyboard.press('Control+P'); await wait(400); await p.keyboard.type(name); await wait(900); await p.keyboard.press('Enter'); await wait(3000);
            },
            shot: async (name, clip) => {
                await p.screenshot({ path: path.join(OUT_DIR, `${name}.png`), clip });
                console.log(`wrote ${path.relative(REPO, path.join(OUT_DIR, `${name}.png`))}`);
            },
            /** Opens the Settings editor filtered to `query` and captures the top `height` px of it. */
            settings: async (query, name, height) => {
                await k.command('View: Close Primary Side Bar', 500);
                await k.command('Preferences: Open User Settings', 2000);
                await p.keyboard.press('Control+A'); await p.keyboard.type(query); await wait(2500);
                const box = await p.locator('.settings-editor').first().boundingBox();
                if (!box) throw new Error('the Settings editor did not open');
                await k.shot(name, { x: box.x, y: box.y + 4, width: box.width, height });
                await p.keyboard.press('Escape'); await wait(300);
                await k.command('View: Close All Editors', 800);
            }
        };
        await k.command('View: Close All Editors');
        for (const [name, run] of Object.entries(SHOTS)) if (!wanted.length || wanted.includes(name)) await run(k);
    } finally {
        await app.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
