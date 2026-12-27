/**
 * @file test_site_build.js
 * @description Builds the website (scripts/landing-page/build-site.js) into a temp folder, without network, and
 * checks what a visitor and a search engine get: every section of the guide has a page, every link and anchor
 * exists under any base path, every address the site ever had still leads somewhere, every page has a written
 * summary and preview tags, and no paragraph of the docs is a wall of text.
 *
 * `test/fixtures/site-old-addresses.json` holds the addresses (page → `#anchors`) the site published before the
 * redesign. Never remove one: links to them are out in the world. Add the current ones when a page or heading is
 * about to be renamed.
 *
 * The build needs `marked` (a dev dependency), which is an ES module: `require` of one needs Node 22, so the suite
 * skips on the older Node versions the compatibility job runs. The Pages workflow builds with Node 22.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..');
let errors = 0;
/** @param {any} cond @param {string} msg */
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}
/** Passes when `list` is empty; else fails and names its first entries. */
const none = (/** @type {string[]} */ list, /** @type {string} */ msg) => assert(list.length === 0, `${msg}${list.length ? ` (${list.length}: ${list.slice(0, 12).join(' | ')})` : ''}`);

if (Number(process.versions.node.split('.')[0]) < 22) {
    console.log(`[SKIP] the site build needs Node 22 or newer; this is ${process.versions.node}`);
    process.exit(0);
}

const { buildSite, slug } = require('../scripts/landing-page/build-site.js');
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(REPO, f), 'utf8').replace(/\r\n/g, '\n');
const guide = read('docs/user-guide.md');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-site-'));
const out = path.join(tmp, 'site');

/** The message of what `fn` throws, or ''. */
const thrown = (/** @type {() => void} */ fn) => { try { fn(); return ''; } catch (e) { return String(e && e.message); } };

try {
    buildSite({ out });

    // ── The files ───────────────────────────────────────────────────────────────────────────────
    /** @type {string[]} */
    const files = [];
    const walk = (/** @type {string} */ dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory()) walk(path.join(dir, e.name));
            else files.push(path.relative(out, path.join(dir, e.name)).replace(/\\/g, '/'));
        }
    };
    walk(out);
    const htmlFiles = files.filter(f => f.endsWith('.html'));
    /** @type {Map<string, string>} */
    const html = new Map(htmlFiles.map(f => [f, fs.readFileSync(path.join(out, f), 'utf8')]));
    /** @type {Map<string, Set<string>>} */
    const ids = new Map([...html].map(([f, h]) => [f, new Set([...h.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]))]));
    const isRedirect = (/** @type {string} */ f) => /<meta http-equiv="refresh"/.test(html.get(f) || '');
    const pages = htmlFiles.filter(f => f !== '404.html' && !isRedirect(f));
    const docs = pages.filter(f => f.startsWith('docs/'));
    const docPages = docs.filter(f => f !== 'docs/index.html');
    assert(docPages.length >= 25, `the docs have their pages (${docPages.length})`);
    for (const f of ['index.html', 'docs/index.html', '404.html', 'sitemap.xml', 'robots.txt', 'assets/search.json']) assert(files.includes(f), `${f} is built`);

    // ── A section without a page stops the build ────────────────────────────────────────────────
    const extra = thrown(() => buildSite({ out: path.join(tmp, 'extra'), guide: guide + '\n## A brand new section\n\nText.\n' }));
    assert(/a-brand-new-section/.test(extra), `a guide section in no group fails the build (${extra})`);
    const gone = thrown(() => buildSite({ out: path.join(tmp, 'gone'), guide: guide.replace(/^## Generate ST$/m, '## Export ST') }));
    assert(/generate-st/.test(gone), `a group that names a missing section fails the build (${gone})`);

    // ── Links ───────────────────────────────────────────────────────────────────────────────────
    /** The built file a relative address names, or '' when it leaves the site. */
    const fileOf = (/** @type {string} */ from, /** @type {string} */ href) => {
        const p = path.posix.normalize(path.posix.join(path.posix.dirname(from), href || path.posix.basename(from)));
        if (p.startsWith('..')) return '';
        return p === '.' || p === './' ? 'index.html' : p.endsWith('/') ? p + 'index.html' : p;
    };
    const target = (/** @type {string} */ from, /** @type {string} */ href) => {
        const [p, hash] = href.replace(/&amp;/g, '&').split('#');
        const f = fileOf(from, p.replace(/\?v=[0-9a-f]{10}$/, ''));
        if (!f || !files.includes(f)) return `${from} -> ${href}: no file`;
        return hash && !(ids.get(f) || new Set()).has(decodeURIComponent(hash)) ? `${from} -> ${href}: no anchor` : '';
    };
    // A browser keeps the old styles for ten minutes: under the same address they would dress the new page
    none([...html].filter(([, h]) => /<body/.test(h) && !/location\.replace\('/.test(h) && !(/assets\/site\.css\?v=[0-9a-f]{10}"/.test(h) && /assets\/site\.js\?v=[0-9a-f]{10}"/.test(h))).map(([f]) => f), 'every page asks for the styles and the script by their content\'s hash');
    /** @type {string[]} */
    const dead = [];
    /** @type {string[]} */
    const absolute = [];
    for (const [f, h] of html) {
        for (const [, , href] of h.matchAll(/\s(href|src|poster)="([^"]*)"/g)) {
            if (/^(https?:|mailto:|data:)/.test(href)) continue;
            if (f === '404.html') { if (href !== '/' && target('index.html', href)) dead.push(target('index.html', href)); continue; }
            if (href.startsWith('/')) { absolute.push(`${f}: ${href}`); continue; }
            const bad = target(f, href);
            if (bad) dead.push(bad);
        }
    }
    none(dead, 'no dead link, image or anchor');
    none(absolute, 'every address is relative, so the site works under the domain and under /tc-toolkit/');
    none([...html].flatMap(([f, h]) => { const all = [...h.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]); return all.filter((x, i) => all.indexOf(x) !== i).map(x => `${f}#${x}`); }), 'no id twice on a page');
    assert(/<base href="\/">\s*<script>/.test(html.get('404.html') || '') && (html.get('404.html') || '').includes("'/tc-toolkit/'"), '404.html sets its base before it loads anything, for both base paths');

    // ── Old addresses ───────────────────────────────────────────────────────────────────────────
    /** @type {Record<string, string[]>} */
    const old = JSON.parse(read('test/fixtures/site-old-addresses.json'));
    /** @type {string[]} */
    const lost = [];
    for (const [page, anchors] of Object.entries(old)) {
        let f = page === '' ? 'index.html' : page.endsWith('/') ? page + 'index.html' : page;
        if (!html.has(f)) { lost.push(page); continue; }
        if (isRedirect(f)) {
            const to = /content="0; ?url=([^"]+)"/.exec(html.get(f) || '');
            const bad = to ? target(f, to[1]) : 'no target';
            if (bad) { lost.push(`${page}: ${bad}`); continue; }
            f = fileOf(f, /** @type {RegExpExecArray} */ (to)[1].split('#')[0]);
        }
        const moved = JSON.parse((/<script type="application\/json" id="moved">([\s\S]*?)<\/script>/.exec(html.get(f) || '') || ['', '{}'])[1]);
        for (const a of anchors) {
            if ((ids.get(f) || new Set()).has(a)) continue;
            const bad = moved[a] ? target(f, moved[a]) : 'not redirected';
            if (bad) lost.push(`${page}#${a}: ${bad}`);
        }
    }
    none(lost, `every address the site had still leads somewhere (${Object.keys(old).length} pages, ${Object.values(old).flat().length} anchors)`);

    // ── Head, summaries, structure ──────────────────────────────────────────────────────────────
    const one = (/** @type {string} */ h, /** @type {RegExp} */ re) => { const m = [...h.matchAll(new RegExp(re.source, 'g'))]; return m.length === 1 ? m[0][1] : ''; };
    /** @type {string[]} */
    const head = [];
    /** @type {Map<string, string>} */
    const seen = new Map();
    for (const f of pages) {
        const h = html.get(f) || '';
        const desc = one(h, /<meta name="description" content="([^"]*)">/);
        if (desc.length < 30 || desc.length > 200 || !/[.?!]$/.test(desc)) head.push(`${f}: description "${desc}"`);
        if (seen.has(desc)) head.push(`${f}: same description as ${seen.get(desc)}`);
        seen.set(desc, f);
        const url = 'https://tctoolkit.dev/' + f.replace(/(^|\/)index\.html$/, '$1');
        if (one(h, /<link rel="canonical" href="([^"]*)">/) !== url) head.push(`${f}: canonical`);
        if (one(h, /<meta property="og:url" content="([^"]*)">/) !== url) head.push(`${f}: og:url`);
        for (const p of ['og:title', 'og:description', 'og:image', 'og:type']) if (!one(h, new RegExp(`<meta property="${p}" content="([^"]+)">`))) head.push(`${f}: ${p}`);
        const image = one(h, /<meta property="og:image" content="https:\/\/tctoolkit\.dev\/([^"]+)">/);
        if (!files.includes(image)) head.push(`${f}: og:image ${image}`);
    }
    none(head, 'every page has its own written description, canonical address and preview tags');
    const empty = [...(html.get('docs/index.html') || '').matchAll(/<li><a href="([^"]+)">[^<]*<\/a><span>([^<]*)<\/span><\/li>/g)];
    assert(empty.length === docPages.length && empty.every(m => m[2].length > 15 && /[.]$/.test(m[2])), `the docs home has a whole-sentence summary for each page (${empty.length})`);
    /** @type {string[]} */
    const outline = [];
    for (const f of [...pages, '404.html']) {
        const h = html.get(f) || '';
        for (const re of [/<h1[\s>]/g, /<main[\s>]/g, /<header[\s>]/g, /<footer[\s>]/g]) if ((h.match(re) || []).length !== 1) outline.push(`${f}: ${re.source} x${(h.match(re) || []).length}`);
        let last = 1;
        for (const [, d] of (/<main[\s\S]*<\/main>/.exec(h) || [''])[0].replace(/<nav[\s\S]*?<\/nav>/g, '').matchAll(/<h([1-6])[\s>]/g)) {
            if (+d > last + 1) { outline.push(`${f}: h${last} then h${d}`); break; }
            last = +d;
        }
    }
    none(outline, 'every page has one h1, one main, a header and a footer, and no skipped heading level');

    // ── Search engines and the search box ───────────────────────────────────────────────────────
    const sitemap = [...fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8').matchAll(/<loc>https:\/\/tctoolkit\.dev\/([^<]*)<\/loc>/g)].map(m => fileOf('index.html', m[1] || './'));
    assert(sitemap.length === pages.length && pages.every(f => sitemap.includes(f)), `sitemap.xml lists every page and nothing else (${sitemap.length} of ${pages.length})`);
    assert(/Sitemap: https:\/\/tctoolkit\.dev\/sitemap\.xml/.test(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8')), 'robots.txt names the sitemap');
    /** @type {Array<{u: string, p: string, h: string, t: string}>} */
    const index = JSON.parse(fs.readFileSync(path.join(out, 'assets/search.json'), 'utf8'));
    none(index.map(x => target('index.html', x.u)).filter(Boolean), `every search entry leads to its section (${index.length})`);
    none(docPages.filter(f => !index.some(x => x.u.split('#')[0] === f)), 'every docs page can be found by the search');

    // ── The settings ────────────────────────────────────────────────────────────────────────────
    const contributed = [].concat(JSON.parse(read('package.json')).contributes.configuration).flatMap((/** @type {any} */ c) => Object.keys(c.properties)).filter(k => k.startsWith('tcToolkit.'));
    const listed = [...(ids.get('docs/settings.html') || [])].filter(x => x.startsWith('tcToolkit.'));
    none([...contributed.filter(k => !listed.includes(k)), ...listed.filter(k => !contributed.includes(k))], `the settings page lists the settings of package.json (${contributed.length})`);

    // Their defaults: *(empty)* and *(detected)* stand for an empty value
    const defaults = Object.assign({}, ...[].concat(JSON.parse(read('package.json')).contributes.configuration).map((/** @type {any} */ c) => c.properties));
    const rows = [...guide.matchAll(/^\| `(tcToolkit\.[\w.]+)` \| (.+?) \| /gm)];
    const wrongDefaults = rows.filter(([, key, shown]) => {
        const real = defaults[key] && defaults[key].default;
        const text = /^\*\((empty|detected)\)\*$/.test(shown) ? '' : shown.replace(/^`(.*)`$/, '$1');
        return text !== (typeof real === 'string' ? real : JSON.stringify(real));
    }).map(([, key, shown]) => `${key}: guide ${shown}, package.json ${JSON.stringify(defaults[key] && defaults[key].default)}`);
    assert(rows.length === contributed.length, `the guide has one row for each setting (${rows.length} of ${contributed.length})`);
    none(wrongDefaults, 'the defaults in the guide are those of package.json');

    // ── The stylesheet and the script name elements that exist ──────────────────────────────────
    const allIds = new Set([...ids.values()].flatMap(x => [...x]));
    const selectors = read('site/assets/site.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^{}]*\}/g, ' ');
    const cssIds = [...selectors.matchAll(/#([a-z][\w-]*)/gi)].map(m => m[1]);
    const script = read('site/assets/site.js').replace(/^\s*\/\/.*$/gm, '');
    const jsIds = [...script.matchAll(/\$\$?\('([^']*)'/g)].flatMap(m => [...m[1].matchAll(/#([\w-]+)/g)].map(x => x[1]));
    assert(cssIds.length > 0 && jsIds.length > 0, `site.css and site.js name elements by id (${cssIds.length}, ${jsIds.length})`);
    none([...new Set(cssIds)].filter(x => !allIds.has(x)).map(x => `site.css #${x}`), 'every #id in site.css exists on a page');
    none([...new Set(jsIds)].filter(x => !allIds.has(x)).map(x => `site.js #${x}`), 'every #id site.js looks up exists on a page');

    // ── Reading ─────────────────────────────────────────────────────────────────────────────────
    /** @type {string[]} */
    const long = [];
    for (const f of docPages) {
        if (f === 'docs/changelog.html') continue; // history, written once per release
        for (const [, , body] of (html.get(f) || '').matchAll(/<(p|li|td|th)(?:\s[^>]*)?>([\s\S]*?)(?=<\/?(?:p|li|td|th|ul|ol|pre)[\s>])/g)) {
            const words = body.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean);
            if (words.length > 90) long.push(`${f}: ${words.length} words, "${words.slice(0, 6).join(' ')}"`);
        }
    }
    none(long, 'no paragraph, list item or table cell of the guide has more than 90 words: split it');

    // ── What the site must and must not say ─────────────────────────────────────────────────────
    const all = [...html.values()].join('\n');
    assert(!/open.?vsx/i.test(all), 'the site does not send anyone to Open VSX, where the extension is not published');
    assert(!/8RG7TZtBV2cuupsrwWtknv|>[^<]*roadmap[^<]*<\/a>/i.test([...html].filter(([f]) => f !== 'docs/changelog.html').map(([, h]) => h).join('\n')), 'the site does not link the roadmap');
    const landing = html.get('index.html') || '';
    const look = read('site/assets/site.css'), phone = look.slice(look.indexOf('@media(max-width:700px)'));
    assert(/#signal\{position:static/.test(phone) && !/#signal\{[^}]*display:none/.test(look), 'the signals stand beside the headline, and on a phone under the install command (user, 2026-12-27)');
    assert(/<canvas id="signal"/.test(landing) && !/<video|\.gif"/.test([...html.values()].join('')), 'the landing page opens with the moving signals, and no page has a video (user, 2026-12-27)');
    // Light and dark follow the visitor's setting, the pictures of VS Code too
    const pictures = [...html].flatMap(([f, h]) => [...h.matchAll(/<button class="zoom[^>]*>([\s\S]*?)<\/button>/g)].map(m => ({ f, m: m[1] })));
    assert(pictures.length > 10, `the pages show screenshots (${pictures.length})`);
    none(pictures.filter(({ f, m }) => {
        const [, light, dark] = /<picture><source media="\(prefers-color-scheme: light\)" srcset="([^"]+)"><img src="([^"]+)"/.exec(m) || [];
        const size = (/** @type {string} */ src) => {
            const file = path.join(out, path.posix.join(path.posix.dirname(f), src));
            return fs.existsSync(file) ? fs.readFileSync(file).subarray(16, 24).toString('hex') : `no ${src}`;
        };
        return !light || light === dark || size(light) !== size(dark);
    }).map(({ f, m }) => `${f}: ${m.slice(0, 120)}`), 'every screenshot has a light one of the same size, for a visitor whose system is light');
    const part = (/** @type {string} */ id) => (new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`).exec(landing) || [''])[0];
    assert(['docs/library-stubs.html#test-a-block-that-calls-a-library', 'docs/library-stubs.html"', 'docs/plc-libraries-explorer.html'].every(x => part('stubs').includes(x)), 'the landing page has a section on the library stubs, with its docs pages');
    const agent = part('ai');
    const tools = [...agent.matchAll(/<li><div><code>(\w+)<\/code>/g)].map(m => m[1]);
    const server = fs.readdirSync(path.join(REPO, 'src', 'mcp')).map(f => read('src/mcp/' + f)).join('\n');
    assert(tools.length >= 5 && ['find_library_symbol', 'get_library_symbol', 'docs/library-tools.html', 'docs/ai-agents-mcp-server.html'].every(x => agent.includes(x)), `the landing page has a section on AI agents, with a session (${tools.join(', ')}) and its docs pages`);
    assert(['create_object', 'write_test', 'compile', 'run_tests'].every((t, i, a) => tools.includes(t) && (!i || tools.indexOf(a[i - 1]) < tools.indexOf(t))), 'the agent session writes the test it runs');
    // A bare name can resolve to a block of another library's pack (HANDOFF.md "Open / deferred"), and the example must run as shown
    none([...landing.matchAll(/: (?:MC_Power|AXIS_REF);/g)].map(m => m[0]).slice(1), 'the landing page\'s code names the library of each block it uses (the pack\'s own declaration aside)');
    // The script puts these classes on the header and the docs: a rule for a bare one would restyle them
    none([...read('site/assets/site.css').matchAll(/(?<=[{},]\s*)\.open(?![\w-])[^{}]*/g)].map(m => m[0]), 'no style is given to .open alone');
    const css = read('site/assets/site.css');
    none([...css.matchAll(/([^{}]*)\{[^{}]*--bg:/g)].map(m => m[1].trim()).filter(s => s !== ':root'), 'no part of the page keeps its own colours: all of it follows the visitor\'s theme');
    none([...new Set([...css.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]))].filter(v => !css.includes(`${v}:`)), 'every variable the styles use is set');
    none([...html].filter(([, h]) => /Edit this page/i.test(h)).map(([f]) => f), 'no page asks its reader to edit it (user, 2026-12-27)');
    none([...css.matchAll(/\.cmd[^{}]*\{[^{}]*nowrap[^{}]*\}/g)].map(m => m[0]), 'the install command can always wrap (it was cut on phones of 360 px)');
    none(tools.filter(t => !server.includes(`name: '${t}'`)), 'the agent session on the landing page names real tools of the MCP server');
    assert(landing.indexOf('id="features"') < landing.indexOf('id="stubs"') && landing.indexOf('id="stubs"') < landing.indexOf('id="ai"') && !/agent/i.test((/<div class="hero"[\s\S]*?(?=<section)/.exec(landing) || ['agent'])[0]), 'the landing page opens with the editor; agents come after the features and the stubs');
    assert(landing.replace(/<\/?span>/g, '').includes('<code>code --install-extension a-abushaqra.twincat-plc-toolkit</code>'), 'the landing page has the install command');

    // ── Nothing comes from another host: no visitor's address goes to a font or script service ─────
    none([...css.matchAll(/url\(["']?([^"')]+)/g)].map(m => m[1]).filter(u => !files.includes('assets/' + u)), 'every file site.css asks for is on the site');
    none([...html].flatMap(([f, h]) => [...h.matchAll(/<(?:script|link|img|source|video|iframe)\b[^>]*\s(?:src|href|poster)="(https?:[^"]*)"/g)].filter(m => !/rel="canonical"/.test(m[0])).map(m => `${f}: ${m[1]}`)), 'no page loads anything from another host');
    none(files.filter(f => f.endsWith('.woff2') && !files.includes(f.replace('.woff2', '-OFL.txt'))), 'every font has its licence beside it');
    assert(/library-tools\.html/.test(html.get('docs/library-stubs.html') || '') && /library-stubs\.html/.test(html.get('docs/library-tools.html') || ''), 'Library stubs and the agent\'s library tools link each other');

    // ── The guide as one Markdown file (GitHub, VS Code) ────────────────────────────────────────
    const headings = (/** @type {string} */ md) => md.replace(/^\s*```[\s\S]*?^\s*```/gm, '').split('\n').flatMap(l => { const m = /^#{1,6} (.+)$/.exec(l); return m ? [slug(m[1])] : []; });
    const anchors = headings(guide);
    none(anchors.filter((a, i) => anchors.indexOf(a) !== i), 'no heading of the guide repeats, so its anchors are the same on GitHub and on the site');
    none([...guide.matchAll(/\]\(#([^)]+)\)/g)].map(m => m[1]).filter(a => !anchors.includes(a)), 'every anchor the guide links exists in it');
    none(['README.md', 'CHANGELOG.md', 'DEVELOPMENT.md', 'package.json', 'site/index.html'].flatMap(f => [...read(f).matchAll(/user-guide\.md#([\w-]+)/g)].filter(m => !anchors.includes(m[1])).map(m => `${f}: #${m[1]}`)), 'every link into the guide from the other files exists');
    const contents = (/^## Contents\n([\s\S]*?)^## /m.exec(guide) || ['', ''])[1];
    none(guide.replace(/^\s*```[\s\S]*?^\s*```/gm, '').split('\n').filter(l => /^## /.test(l)).map(l => slug(l.slice(3))).filter(a => a !== 'contents' && !contents.includes(`(#${a})`)), 'the guide\'s contents list names every section');
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(errors ? `\n${errors} check(s) failed` : '\nAll site build checks passed');
process.exit(errors ? 1 : 0);
