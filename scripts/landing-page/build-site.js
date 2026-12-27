/**
 * @file scripts/landing-page/build-site.js
 * @description Builds the GitHub Pages site into `_site/`: the landing page (site/index.html), the documentation
 * pages, a 404 page, the search index, sitemap.xml and robots.txt. The docs are rendered from docs/user-guide.md (one
 * page per `##` section), README.md's Install section and CHANGELOG.md, so the site can never drift from the repo.
 *
 * GROUPS below is the site's table of contents: the order of the pages, and each page's written summary. A `##` section
 * of the guide that no group names stops the build, and so does a link to an anchor that does not exist.
 *
 * An address that was once published keeps working: a renamed page leaves a redirect (`was`), and an anchor that moved to
 * another page is sent on by site.js from the map the page carries (MOVED). test/test_site_build.js holds the list.
 *
 * Every link is relative, so the site works at https://tctoolkit.dev/ and under /tc-toolkit/. Only 404.html, served at any
 * depth, sets a `<base>`. Run by .github/workflows/pages.yml; locally, after `npm ci`:
 *
 *     node scripts/landing-page/build-site.js
 *
 * Dev-only (not shipped; .vscodeignore excludes scripts/landing-page/ and site/).
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Marked } = require('marked');

const REPO = path.resolve(__dirname, '..', '..');
const SITE = 'https://tctoolkit.dev/';
const GH = 'https://github.com/AbuShaqra/tc-toolkit';
const GH_BLOB = GH + '/blob/main/';
const MARKET = 'https://marketplace.visualstudio.com/items?itemName=a-abushaqra.twincat-plc-toolkit';
const NODE_NEED = 'Node.js 22 or newer. VS Code\'s own runtime is enough when it is Node.js 22+.';

/**
 * @typedef {Object} Page
 * @property {string} id The guide's `##` anchor, and the page's file name.
 * @property {string} desc Its summary: under the title, on the docs home and in search results. A whole sentence.
 * @property {string} [title] A shorter title than the guide's heading.
 * @property {string} [needs] What the reader needs first (HTML; `#anchor` links are rewritten like the guide's).
 * @property {string} [source] The file it is rendered from, when that is not the guide.
 * @property {string[]} [was] Anchors or pages that had this content before.
 */
/** @type {Array<{title: string, desc: string, pages: Page[]}>} */
const GROUPS = [
    { title: 'Start here', desc: 'Install it, open a project, find your way around.', pages: [
        { id: 'get-started', title: 'Get started', source: 'README.md', was: ['install'], desc: 'Install TC Toolkit, open your TwinCAT project and make a first edit. Also: what each feature needs.' },
        { id: 'create-a-new-twincat-project', desc: 'Write a new, empty TwinCAT 3.1.4024 or 3.1.4026 solution from VS Code, without opening XAE.', needs: 'VS Code. You need TwinCAT XAE only to build and run the project.' },
        { id: 'tc-toolkit-sidebar-and-start-page', title: 'Sidebar and start page', desc: 'What the TC Toolkit icon in the Activity Bar opens, and where each action lives.' }] },
    { title: 'Edit', desc: 'Work on declarations, code and objects.', pages: [
        { id: 'two-pane-editor', desc: 'Declaration on top, implementation below, no raw XML. What the header, the Build button and the Actions menu do.' },
        { id: 'structured-text-language-support', desc: 'Completion, live checks, Go to Definition, Find References, pragmas and folding.' },
        { id: 'plc-objects-explorer', desc: 'Browse, create, move, copy and rename POUs, GVLs, DUTs and their members, with the .plcproj kept in sync.' },
        { id: 'generate-st', desc: 'Export each PLC project to plain .st files.' }] },
    { title: 'Libraries and stubs', desc: 'The libraries your project uses, with and without TwinCAT on the PC.', pages: [
        { id: 'library-stubs', desc: 'Free packs that declare more than 150 TwinCAT libraries: unit tests compile, the editor knows the blocks, and AI agents look them up.' },
        { id: 'plc-libraries-explorer', desc: 'Browse every referenced library by its namespace and insert ready-to-fill calls.' },
        { id: 'add-or-install-a-library', desc: 'Reference a library that is installed on this PC, or install a missing one with Beckhoff\'s tcpkg.' },
        { id: 'update-library-definitions', desc: 'Give the editor and the build the full signatures of the libraries your project uses.', needs: 'Nothing more when every library your project references is installed as a <code>.library</code> archive. If one is not: Windows with TwinCAT XAE.', was: ['-twincat-xae-is-needed-only-when-a-library-is-not-an-installed-library-archive'] }] },
    { title: 'Check, test and review', desc: 'Find mistakes before the machine does.', pages: [
        { id: 'build-project', desc: 'Check a whole PLC project offline with the bundled IEC 61131-3 compiler.', needs: NODE_NEED },
        { id: 'unit-tests', desc: 'Write tests in Structured Text and run them on your PC from VS Code\'s Test Explorer.', needs: 'Node.js 22 or newer, and g++ 7 or later. <a href="#what-unit-tests-need">How to get them</a>.' },
        { id: 'compare-twincat-xml-as-st', title: 'Compare changes as ST', desc: 'Review Git changes as Structured Text, without the XML around it.', needs: 'A project in a Git repository.' },
        { id: 'c-output-optional', desc: 'Write a checked project as C++, and compile that C++ with g++.', needs: NODE_NEED + ' For <b>Build with g++</b>: g++ 7 or later.' }] },
    { title: 'Run on the PLC', desc: 'Build with XAE, activate, watch live values.', pages: [
        { id: 'build-and-activate-through-xae', desc: 'Build with XAE\'s own compiler and activate on a runtime of this PC that you pick and confirm.', needs: 'Windows with TwinCAT XAE.' },
        { id: 'online-monitoring-live-values-write-plc-watch', title: 'Online monitoring', desc: 'Go online over ADS, see live values next to the code, watch variables and, if you allow it, write a value.', needs: 'TwinCAT XAE or XAR on this PC. Or, in <a href="#connection-modes">direct mode</a>, no TwinCAT but a static route on the PLC.' }] },
    { title: 'AI agents', desc: 'Let a coding agent work through the toolkit.', pages: [
        { id: 'ai-agents-mcp-server', title: 'Connect an AI agent', desc: 'Give Claude Code, Cursor, Windsurf, Claude Desktop, Codex or Copilot access to your PLC project through TC Toolkit.' },
        { id: 'what-an-agent-can-do', desc: 'Every tool the MCP server offers, how an agent checks its work, and what it cannot do.' },
        { id: 'library-tools', title: 'Library tools for agents', desc: 'How an agent finds the right library and reads a block\'s real inputs and outputs from the stub packs, with an example.' },
        { id: 'agent-safety', was: ['safety'], desc: 'What protects your unsaved edits, and which permissions are off until you turn them on.' },
        { id: 'for-ai-coding-assistants', title: 'Project guide for agents', desc: 'A field guide to the TwinCAT file formats and a headless build script to copy into your project.' }] },
    { title: 'Reference', desc: 'Look something up.', pages: [
        { id: 'settings', desc: 'Every tcToolkit setting, its default and what it does.' },
        { id: 'how-library-symbols-are-resolved', desc: 'Where the editor gets a library\'s names and types, and why something may stay unknown.' },
        { id: 'known-limitations', desc: 'What TC Toolkit does not do, and what its checks cannot see.' },
        { id: 'changelog', title: 'Changelog', source: 'CHANGELOG.md', desc: 'What changed in each release of TC Toolkit.' }] }
];

/** Page → the anchors it once had that are on another page now. `''` is the docs home, whose group anchors changed. */
const MOVED = {
    'plc-libraries-explorer': ['add-a-library-reference', 'install-a-library'],
    'build-project': ['c-output-optional'],
    'unit-tests': ['library-stubs'],
    'update-library-definitions': ['-twincat-xae-is-needed-only-when-a-library-is-not-an-installed-library-archive'],
    'ai-agents-mcp-server': ['what-an-agent-can-do', 'what-an-agent-cannot-do', 'library-tools', 'safety', 'what-tc-toolkit-holds-and-protecting-it']
};
const MOVED_HOME = { 'getting-started': '#start-here', 'navigate-and-edit': '#edit', 'build': '#check-test-and-review', 'run-and-monitor': '#run-on-the-plc', 'test-and-review': '#check-test-and-review' };

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to dashes. */
function slug(text) {
    return text.trim().toLowerCase().replace(/<[^>]+>/g, '').replace(/&\w+;/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}
const esc = (/** @type {any} */ s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (/** @type {string} */ s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const plain = (/** @type {string} */ html) => html.replace(/<[^>]+>/g, '');

/** Splits markdown into its `## ` sections (code fences respected). */
function splitH2(/** @type {string} */ md) {
    /** @type {Array<{title: string, id: string, lines: string[]}>} */
    const sections = [];
    let fence = false;
    for (const line of md.split('\n')) {
        if (/^\s*```/.test(line)) fence = !fence;
        const m = !fence && /^## (.+)$/.exec(line);
        if (m) sections.push({ title: m[1].trim(), id: slug(m[1]), lines: [] });
        else if (sections.length) sections[sections.length - 1].lines.push(line);
    }
    return sections.map(s => ({ title: s.title, id: s.id, md: s.lines.join('\n') }));
}

/** A small Structured Text highlighter (keywords, types, strings, numbers, comments, assertions). */
const ST_KEYWORDS = /^(PROGRAM|END_PROGRAM|FUNCTION_BLOCK|END_FUNCTION_BLOCK|FUNCTION|END_FUNCTION|METHOD|END_METHOD|PROPERTY|END_PROPERTY|ACTION|END_ACTION|INTERFACE|END_INTERFACE|VAR|VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_GLOBAL|VAR_TEMP|VAR_INST|VAR_STAT|VAR_EXTERNAL|CONSTANT|RETAIN|PERSISTENT|END_VAR|IF|THEN|ELSIF|ELSE|END_IF|CASE|OF|END_CASE|FOR|TO|BY|DO|END_FOR|WHILE|END_WHILE|REPEAT|UNTIL|END_REPEAT|RETURN|EXIT|CONTINUE|AND|OR|XOR|NOT|MOD|TRUE|FALSE|EXTENDS|IMPLEMENTS|THIS|SUPER|TYPE|END_TYPE|STRUCT|END_STRUCT|ARRAY|REFERENCE|POINTER|REF_TO|SETUP|END_SETUP|TEARDOWN|END_TEARDOWN|TEST|END_TEST|RETURNS|MOCK|MOCK_FUNCTION|MOCK_VERIFY_CALLED|MOCK_VERIFY_CALL_COUNT|ADVANCE_TIME)$/;
const ST_TYPES = /^(BOOL|BYTE|WORD|DWORD|LWORD|SINT|USINT|INT|UINT|DINT|UDINT|LINT|ULINT|REAL|LREAL|TIME|LTIME|DATE|TOD|DT|STRING|WSTRING)$/;
function highlightSt(/** @type {string} */ code) {
    const re = /(\(\*[\s\S]*?\*\)|\/\/[^\n]*)|('(?:\$.|[^'$])*'|"(?:\$.|[^"$])*")|(\b(?:T#)?\d[\w.#]*)|([A-Za-z_]\w*)/g;
    let out = '', last = 0, m;
    while ((m = re.exec(code))) {
        const cls = m[1] ? 'cm' : m[2] ? 'str' : m[3] ? 'num' : ST_KEYWORDS.test(m[4]) ? 'kw' : ST_TYPES.test(m[4]) ? 'ty' : /^ASSERT_/.test(m[4]) ? 'fn' : '';
        out += esc(code.slice(last, m.index)) + (cls ? `<span class="${cls}">${esc(m[0])}</span>` : esc(m[0]));
        last = re.lastIndex;
    }
    return out + esc(code.slice(last));
}
const codeBlock = (/** @type {string} */ text, /** @type {boolean} */ st) =>
    `<div class="code"><pre tabindex="0"><code>${st ? highlightSt(text) : esc(text)}</code></pre><button class="cp" type="button">Copy</button></div>\n`;

/** Text a tool answered (HTML-escaped): its long lines wrap, and there is nothing to copy. */
const answer = (/** @type {string} */ html) => `<pre class="answer" tabindex="0"><code>${html}</code></pre>\n`;

/**
 * A screenshot that opens at full size. They are captured at 2x, so they are shown at half their pixel size. A visitor
 * whose system is light gets the one of the same name in site/assets/light/.
 */
function screenshot(/** @type {string} */ file, /** @type {string} */ src, /** @type {string} */ alt, caption = '', root = '') {
    const png = fs.readFileSync(file);
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    return `<figure><button class="zoom${w > 1190 ? ' big' : ''}" type="button" title="Show at full size"><picture><source media="(prefers-color-scheme: light)" srcset="${esc(root)}assets/light/${path.basename(src)}"><img src="${esc(src)}" alt="${esc(alt)}" width="${Math.round(w / 2)}" height="${Math.round(h / 2)}" loading="lazy"></picture></button>${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure>`;
}

/**
 * Builds the site.
 * @param {{out?: string, guide?: string}} [options] `out`: the folder to write (default `_site`, or SITE_OUT), emptied
 *   first. `guide`: the guide's text instead of the file's (tests).
 * @returns {{pages: number, out: string}}
 */
function buildSite(options = {}) {
    const OUT = path.resolve(REPO, options.out || process.env.SITE_OUT || '_site');
    const read = (/** @type {string} */ f) => fs.readFileSync(path.join(REPO, f), 'utf8').replace(/\r\n/g, '\n');

    // ── Inputs ──────────────────────────────────────────────────────────────────────────────────
    const guide = splitH2(options.guide === undefined ? read('docs/user-guide.md') : options.guide.replace(/\r\n/g, '\n')).filter(s => s.id !== 'contents');
    const install = splitH2(read('README.md')).find(s => s.id === 'install');
    if (!install) throw new Error('README.md has no "## Install" section');
    const sections = new Map(guide.map(s => [s.id, s]));
    sections.set('get-started', { ...install, id: 'get-started' });
    sections.set('changelog', { id: 'changelog', title: 'Changelog', md: read('CHANGELOG.md').replace(/^# .*\n/, '') });

    const pages = GROUPS.flatMap(g => g.pages.map(p => {
        const section = sections.get(p.id);
        if (!section) throw new Error(`GROUPS names "${p.id}", which is not a section of the guide`);
        // The page title is the h1, so the guide's ### is the page's h2. The changelog's ## already is.
        return { ...p, group: g.title, title: p.title || section.title, md: section.md, lift: p.id === 'changelog' ? 0 : 1, source: p.source || 'docs/user-guide.md' };
    }));
    for (const id of sections.keys()) if (!pages.some(p => p.id === id)) throw new Error(`the guide's section "${id}" is in no GROUPS entry: add it, with a summary`);

    // Which page holds each anchor: the pages, their old names, and every heading inside them.
    /** @type {Map<string, {page: string, anchor: string}>} */
    const anchors = new Map();
    for (const p of pages) for (const id of [p.id, ...(p.was || [])]) anchors.set(id, { page: p.id, anchor: '' });
    for (const p of pages) {
        if (p.id === 'changelog') continue;
        for (const [, text] of p.md.replace(/^\s*```[\s\S]*?^\s*```/gm, '').matchAll(/^#{3,6} (.+)$/gm)) if (!anchors.has(slug(text))) anchors.set(slug(text), { page: p.id, anchor: slug(text) });
    }

    /** The address of an anchor of the guide, from a page in docs/ (`prefix` '') or from the landing page ('docs/'). */
    const guideLink = (/** @type {string} */ hash, /** @type {string} */ prefix, /** @type {string} */ from) => {
        if (!hash) return prefix || './';
        const to = anchors.get(hash.slice(1));
        if (!to) throw new Error(`${from} links ${hash}, which is no heading of the guide`);
        if (to.page === from && to.anchor) return '#' + to.anchor;
        return prefix + to.page + '.html' + (to.anchor ? '#' + to.anchor : '');
    };
    /** A link of a Markdown source, rewritten for the site. */
    const rewriteHref = (/** @type {string} */ href, /** @type {{id: string, source: string}} */ page, prefix = '') => {
        const inGuide = /^(?:https:\/\/github\.com\/AbuShaqra\/tc-toolkit\/blob\/main\/docs\/|docs\/)?user-guide\.md(#.*)?$/.exec(href);
        if (inGuide) return guideLink(inGuide[1] || '', prefix, page.id);
        if (/^(https?:|mailto:)/.test(href)) return href;
        if (href.startsWith('#')) return guideLink(href, prefix, page.id);
        const file = path.posix.normalize(path.posix.join(path.posix.dirname(page.source), href));
        if (file === 'CHANGELOG.md') return prefix + 'changelog.html';
        if (file === 'README.md#install') return prefix + 'get-started.html';
        return GH_BLOB + file;
    };

    // ── Markdown to HTML ────────────────────────────────────────────────────────────────────────
    /** @param {string} md @param {{id: string, source: string, lift: number}} page @param {Array<[string, string]>} toc Gets each h2. */
    function render(md, page, toc, prefix = '') {
        const marked = new Marked({ gfm: true });
        /** @type {Map<string, number>} GitHub numbers a heading that repeats: `new`, `new-1`, … */
        const used = new Map();
        marked.use({
            renderer: {
                heading({ tokens, depth }) {
                    const text = this.parser.parseInline(tokens);
                    const level = Math.min(6, Math.max(2, depth - page.lift));
                    const n = used.get(slug(text)) || 0;
                    used.set(slug(text), n + 1);
                    const id = slug(text) + (n ? `-${n}` : '');
                    if (level === 2) toc.push([id, plain(text)]);
                    return `<h${level} id="${id}">${text}<a class="hash" href="#${id}" aria-label="Link to this section: ${esc(unesc(plain(text)))}">#</a></h${level}>\n`;
                },
                code: ({ text, lang }) => lang === 'text' ? answer(esc(text)) : codeBlock(text, /^st$/i.test(lang || '') || (!lang && /:=|=>/.test(text)) || /^FUNCTION_BLOCK /m.test(text)),
                image({ href, text }) {
                    const name = path.posix.basename(href);
                    return screenshot(path.join(REPO, 'docs', 'images', name), prefix + 'images/' + name, text, '', '../');
                },
                paragraph({ tokens }) {
                    const html = this.parser.parseInline(tokens);
                    return /^\s*<figure/.test(html) ? html + '\n' : `<p>${html}</p>\n`;
                },
                link({ href, tokens }) {
                    return `<a href="${esc(rewriteHref(href, page, prefix))}">${this.parser.parseInline(tokens)}</a>`;
                },
                table({ header, rows }) {
                    const cells = (/** @type {any[]} */ row) => row.map(c => this.parser.parseInline(c.tokens));
                    // A long name in a cell breaks after its _ or ., not in the middle of a word
                    const breaks = (/** @type {string} */ html) => html.replace(/<code>([^<]+)<\/code>/g, (_, name) => `<code>${name.replace(/([_.])(?=\w)/g, '$1<wbr>')}</code>`);
                    const head = cells(header);
                    if (head[0] === 'Setting') return settingsList(rows.map(cells));
                    const label = head.map(h => esc(unesc(plain(h))));
                    return `<div class="tbl" role="region" aria-label="Table: ${label.join(', ')}" tabindex="0"><table class="stack"><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cells(r).map(breaks).map((c, i) => i ? `<td data-l="${label[i]}${/[?:]$/.test(label[i]) ? '' : ':'}">${c}</td>` : `<th scope="row">${c}</th>`).join('')}</tr>`).join('')}</tbody></table></div>\n`;
                }
            }
        });
        return /** @type {string} */ (marked.parse(md));
    }
    /** The guide's settings tables as a list: a table of 47 long names and descriptions does not fit a page. */
    function settingsList(/** @type {string[][]} */ rows) {
        return `<div class="sets">${rows.map(([key, value, text]) => {
            const name = plain(key);
            const scope = (/(Per machine|Per user|User settings only)\./.exec(text) || ['', ''])[1];
            return `<div class="set"><h3 id="${name}">${name.replace(/\./g, '.<wbr>')}</h3><p class="def">Default: ${value}${scope ? ` · ${scope}` : ''}</p><p>${text.replace(/ ?(Per machine|Per user|User settings only)\.$/, '')}</p></div>`;
        }).join('')}</div>\n`;
    }

    // ── Templates ───────────────────────────────────────────────────────────────────────────────
    const MAG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>';
    // The logo's "TC" and square (media/marketplace-icon.png) without the tile: the letters take the text's colour
    const MARK = '<svg class="mark" viewBox="0 0 23 14" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.6"><path d="M.6 2.3H8.6M4.6 2.3V13.2"/><path d="M19.3 3.6A5.1 5.1 0 1 0 19.3 10.4"/></g><path class="sq" d="M18.9 5.6h2.9v2.9h-2.9z"/></svg>';
    const header = (/** @type {string} */ root, current = '') => {
        const link = (/** @type {string} */ href, /** @type {string} */ text, /** @type {string} */ name) => `<a href="${root}${href}"${name && name === current ? ' aria-current="true"' : ''}>${text}</a>`;
        return `<header class="top"><a class="skip" href="#content">Skip to content</a><div class="in"><a class="brand" href="${root || './'}">${MARK}TC Toolkit</a><button class="find" type="button" aria-label="Search the docs">${MAG}<span>Search docs</span></button><button class="burger" type="button" aria-expanded="false" aria-controls="ui-menu"><span>Menu</span></button><nav id="ui-menu" aria-label="Main">${link('#features', 'Features', '')}${link('#stubs', 'Library stubs', '')}${link('docs/', 'Docs', 'docs')}${link('docs/changelog.html', 'Changelog', 'changelog')}<a href="${GH}">GitHub</a><a class="btn p" href="${MARKET}">Install</a></nav></div></header>`;
    };
    const footer = (/** @type {string} */ root) => `<footer class="foot"><div class="in"><ul><li><a href="${GH}">GitHub</a></li><li><a href="${root}docs/">Docs</a></li><li><a href="${root}docs/changelog.html">Changelog</a></li><li><a href="${GH}/issues">Report an issue</a></li><li><a href="${GH_BLOB}LICENSE">License</a></li><li><a href="https://www.linkedin.com/in/aabushaqra/">LinkedIn</a></li><li><a href="mailto:hello@tctoolkit.dev">hello@tctoolkit.dev</a></li></ul><p class="legal">Built by <a href="https://www.linkedin.com/in/aabushaqra/">A. AbuShaqra</a>. TC Toolkit is an independent project, not affiliated with, endorsed by, or sponsored by Beckhoff Automation GmbH &amp; Co. KG. TwinCAT is a registered trademark of Beckhoff Automation GmbH, used here only to describe compatibility.</p></div></footer>
<dialog id="ui-search" aria-label="Search the docs"><form><label for="ui-q">Search the docs<input id="ui-q" type="search" autocomplete="off"></label><button class="x" type="button">Close</button></form><p id="ui-count" role="status"></p><ul id="ui-hits"></ul></dialog>
<dialog id="ui-big" aria-label="Screenshot at full size"><div class="bar"><span></span><button class="x" type="button">Close</button></div><div class="pan" tabindex="0"><img alt=""></div></dialog>`;
    // The styles and the script carry their content's hash: a browser keeps a file for ten minutes, and a new page with old
    // styles is unreadable (it happened when the redesign went live).
    const asset = (/** @type {string} */ name) => `assets/${name}?v=${crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO, 'site', 'assets', name), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 10)}`;
    /** The head of a page. `file` is its path in the site; '' for a page without a preview (404). */
    const head = (/** @type {{title: string, desc: string, file: string, root: string, image?: string}} */ { title, desc, file, root, image = 'assets/ide.png' }) => {
        const url = SITE + file.replace(/(^|\/)index\.html$/, '$1');
        return `<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
${file ? `<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="TC Toolkit">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}${image}">
<meta name="twitter:card" content="summary_large_image">` : '<meta name="robots" content="noindex">'}
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
<link rel="preload" href="${root}assets/fonts/host-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" type="image/png" href="${root}assets/marketplace-icon.png">
<link rel="stylesheet" href="${root}${asset('site.css')}">
<script src="${root}${asset('site.js')}" defer></script>`;
    };
    const shell = (/** @type {{head: string, body: string, first?: string}} */ p) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${p.first || ''}${p.head}
</head>
<body>
${p.body}
</body>
</html>
`;
    const sidebar = (/** @type {string} */ current) => `<div class="docbar"><button type="button" aria-expanded="false" aria-controls="ui-side">All docs pages</button></div><div class="side" id="ui-side"><nav aria-label="Documentation">${GROUPS.map(g => `<p class="grp">${esc(g.title)}</p><ul>${g.pages.map(p => `<li><a href="${p.id}.html"${p.id === current ? ' aria-current="page"' : ''}>${esc(titleOf(p.id))}</a></li>`).join('')}</ul>`).join('')}</nav></div>`;
    const titleOf = (/** @type {string} */ id) => /** @type {{title: string}} */ (pages.find(p => p.id === id)).title;
    const movedMap = (/** @type {Record<string, string>} */ map) => Object.keys(map).length ? `<script type="application/json" id="moved">${JSON.stringify(map)}</script>` : '';

    // ── Write ───────────────────────────────────────────────────────────────────────────────────
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.cpSync(path.join(REPO, 'site'), OUT, { recursive: true });
    fs.copyFileSync(path.join(REPO, 'media', 'marketplace-icon.png'), path.join(OUT, 'assets', 'marketplace-icon.png'));
    fs.mkdirSync(path.join(OUT, 'docs'), { recursive: true });
    fs.cpSync(path.join(REPO, 'docs', 'images'), path.join(OUT, 'docs', 'images'), { recursive: true });
    const write = (/** @type {string} */ file, /** @type {string} */ text) => fs.writeFileSync(path.join(OUT, file), text);

    /** @type {Array<{u: string, p: string, h: string, t: string}>} The search index: address, page, section, text. */
    const index = [];
    pages.forEach((p, i) => {
        /** @type {Array<[string, string]>} */
        const toc = [];
        let body = render(p.md, p, toc);
        if (p.id === 'settings') {
            const count = (body.match(/class="set"/g) || []).length;
            body = `<label class="filter" for="ui-setf">Filter settings<input id="ui-setf" type="search" placeholder="g++, timeout, online" autocomplete="off"></label><p id="ui-setn" role="status" class="def">${count} settings</p>${body}`;
        }
        // The text of each section, for the search
        const parts = body.split(/(?=<h[2-4] id=")/);
        for (const part of parts) {
            const h = /^<h[2-4] id="([^"]+)">([\s\S]*?)<\/h[2-4]>/.exec(part);
            const text = unesc(plain(part.slice(h ? h[0].length : 0).replace(/<button class="cp"[\s\S]*?<\/button>/g, '').replace(/<(?!\/?(?:a|b|i|em|strong|code|span|wbr)\b)[^>]+>/g, ' '))).replace(/\s+/g, ' ').trim();
            index.push({ u: `docs/${p.id}.html${h ? '#' + h[1] : ''}`, p: p.title, h: h ? unesc(plain(h[2].replace(/<a class="hash"[\s\S]*$/, ''))) : '', t: h ? text : `${p.desc} ${text}` });
        }
        const items = p.id === 'changelog' ? toc.slice(0, 12) : toc;
        const links = items.map(([a, t]) => `<a href="#${a}">${t}</a>`).join('');
        const [prev, next] = [pages[i - 1], pages[i + 1]];
        const needs = p.needs ? `<p class="need"><b>Needs</b>${p.needs.replace(/href="(#[^"]+)"/g, (_, h) => `href="${guideLink(h, '', p.id)}"`)}</p>` : '';
        const moved = Object.fromEntries((MOVED[/** @type {keyof typeof MOVED} */ (p.id)] || []).map(a => [a, guideLink('#' + a, '', p.id)]));
        write(`docs/${p.id}.html`, shell({
            head: head({ title: `${p.title} · TC Toolkit docs`, desc: p.desc, file: `docs/${p.id}.html`, root: '../' }),
            body: `${header('../', p.id === 'changelog' ? 'changelog' : 'docs')}
<main id="content" tabindex="-1"><div class="in docs">${sidebar(p.id)}<div class="page"><article class="art"><p class="crumb"><a href="./">Docs</a> / ${esc(p.group)}</p>
<h1>${esc(p.title)}</h1>
<p class="sum">${esc(p.desc)}</p>${needs}
${items.length > 2 ? `<details class="toc-m"><summary>On this page</summary>${links}</details>` : ''}
${body}
<nav class="pager" aria-label="Previous and next page">${prev ? `<a href="${prev.id}.html"><small>Previous</small>${esc(prev.title)}</a>` : ''}${next ? `<a class="nx" href="${next.id}.html"><small>Next</small>${esc(next.title)}</a>` : ''}</nav>
<p class="crumb"><a href="${GH}/edit/main/${p.source}">Edit this page on GitHub</a></p></article>${items.length > 2 ? `<nav class="toc" aria-label="On this page"><p>On this page</p>${links}</nav>` : ''}</div></div></main>
${footer('../')}${movedMap(moved)}`
        }));
        // A page that had another name leaves a redirect there. GitHub Pages has no server-side ones.
        for (const old of p.was || []) {
            if (fs.existsSync(path.join(OUT, `docs/${old}.html`)) || !OLD_PAGES.includes(old)) continue;
            write(`docs/${old}.html`, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(p.title)}</title><meta name="robots" content="noindex"><link rel="canonical" href="${SITE}docs/${p.id}.html">
<script>location.replace('${p.id}.html' + location.search + location.hash)</script>
<meta http-equiv="refresh" content="0; url=${p.id}.html"></head>
<body><p>This page is now <a href="${p.id}.html">${esc(p.title)}</a>.</p></body></html>
`);
        }
    });
    write('assets/search.json', JSON.stringify(index));

    write('docs/index.html', shell({
        head: head({ title: 'TC Toolkit documentation', desc: 'Guides and reference for TC Toolkit, the VS Code extension for Beckhoff TwinCAT 3 PLC projects.', file: 'docs/index.html', root: '../' }),
        body: `${header('../', 'docs')}
<main id="content" tabindex="-1"><div class="in docs">${sidebar('')}<div class="page wide"><div class="art"><h1>Documentation</h1><p class="sum">New here? <a href="get-started.html">Get started</a> takes you from install to a first edit.</p>
<p><button class="find btn" type="button">${MAG}Search the docs</button></p>
<div class="goals">${GROUPS.map(g => `<section><h2 id="${slug(g.title)}">${esc(g.title)}</h2><p class="def">${esc(g.desc)}</p><ul>${g.pages.map(p => `<li><a href="${p.id}.html">${esc(titleOf(p.id))}</a><span>${esc(p.desc)}</span></li>`).join('')}</ul></section>`).join('')}</div></div></div></div></main>
${footer('../')}${movedMap(MOVED_HOME)}`
    }));

    // The landing page: site/index.html with the shared parts filled in, and its links into the guide rewritten.
    const home = { id: '', source: 'README.md', lift: 0 };
    /** The landing page's code by its class: `st` is a block to copy, `decl` only to read, `lines` one element per line (the
     *  agent session shows them one by one), anything else a tool's answer. */
    const codeOf = (/** @type {string} */ lang, /** @type {string} */ text) => lang === 'st' ? codeBlock(unesc(text), true)
        : lang === 'decl' ? `<pre class="decl" tabindex="0"><code>${highlightSt(unesc(text))}</code></pre>`
            : lang === 'lines' ? highlightSt(unesc(text)).split('\n').map(l => `<span class="ln">${l || ' '}</span>`).join('')
                : answer(text);
    /** @type {Record<string, (arg: string) => string>} */
    const parts = {
        head: arg => { const [title, desc] = arg.split('|').map(s => s.trim()); return head({ title, desc, file: 'index.html', root: '' }); },
        header: () => header(''),
        footer: () => footer(''),
        shot: arg => { const [src, alt, caption] = arg.split('|').map(s => s.trim()); return screenshot(path.join(REPO, src.startsWith('assets/') ? 'site/' + src : src), src, alt, caption); }
    };
    const landing = read('site/index.html')
        .replace(/<!--#(\w+)([\s\S]*?)-->/g, (_, name, arg) => { if (!parts[name]) throw new Error(`site/index.html: unknown part "${name}"`); return parts[name](arg); })
        .replace(/<pre><code class="language-(\w+)">([\s\S]*?)<\/code><\/pre>/g, (_, lang, text) => codeOf(lang, text))
        .replace(/(<pre id="written")><code class="language-lines">([\s\S]*?)<\/code>/, (_, pre, text) => `${pre} tabindex="0"><code>${codeOf('lines', text)}</code>`)
        .replace(/href="(https:\/\/github\.com\/AbuShaqra\/tc-toolkit\/blob\/main\/docs\/user-guide\.md[^"]*)"/g, (_, href) => `href="${rewriteHref(href, home, 'docs/')}"`);
    write('index.html', landing);

    // GitHub Pages serves 404.html for any wrong address, at any depth: the base must be set before anything loads.
    write('404.html', shell({
        first: `<base href="/">\n<script>if (location.pathname.startsWith('/tc-toolkit/')) document.querySelector('base').href = '/tc-toolkit/';</script>\n`,
        head: head({ title: 'Page not found · TC Toolkit', desc: 'This address is not a page of tctoolkit.dev.', file: '', root: '' }),
        body: `${header('')}
<main id="content" tabindex="-1"><div class="in"><div class="page wide lone"><div class="art"><h1>This page does not exist</h1><p class="sum">The address may be old, or mistyped.</p>
<p><button class="find btn" type="button">${MAG}Search the docs</button></p>
<ul><li><a href="docs/">All documentation pages</a></li><li><a href="docs/get-started.html">Get started</a></li><li><a href="./">The front page</a></li></ul>
<p>Did a link on this site bring you here? Please <a href="${GH}/issues">report it</a>.</p></div></div></div></main>
${footer('')}`
    }));

    const files = ['', 'docs/', ...pages.map(p => `docs/${p.id}.html`)];
    write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${files.map(f => `<url><loc>${SITE}${f}</loc></url>`).join('\n')}\n</urlset>\n`);
    write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n`);
    return { pages: pages.length, out: OUT };
}
/** The `was` names that were pages of their own (the others were anchors). */
const OLD_PAGES = ['install'];

module.exports = { buildSite, slug, GROUPS };

if (require.main === module) {
    const built = buildSite();
    console.log(`site written to ${path.relative(REPO, built.out) || built.out}: landing page + ${built.pages} docs pages`);
}
