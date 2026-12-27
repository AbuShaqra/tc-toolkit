/**
 * @file site/assets/site.js
 * @description The website's only script, on every page: the menu, the docs menu on small screens, search, copy buttons,
 * full-size screenshots, the settings filter, the landing page's diagram and agent session, and anchors that moved to another page. Pages read without it.
 */
{
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => [...r.querySelectorAll(s)];
    // The site's root, from this script's own address: it differs per page depth and under /tc-toolkit/
    const root = new URL('..', document.currentScript.src);

    // An old link to a section that has its own page now
    const forward = () => {
        const id = decodeURIComponent(location.hash.slice(1));
        const map = $('#moved');
        if (!id || !map || document.getElementById(id)) return;
        const to = JSON.parse(map.textContent)[id];
        if (to) location.replace(to);
    };
    addEventListener('hashchange', forward);
    forward();

    // The menu on small screens
    const top = $('.top');
    const burger = $('.burger');
    const menu = (open) => { top.classList.toggle('open', open); burger.setAttribute('aria-expanded', String(open)); };
    burger.addEventListener('click', () => menu(!top.classList.contains('open')));
    $$('.top nav a').forEach(a => a.addEventListener('click', () => menu(false)));
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && top.classList.contains('open')) { menu(false); burger.focus(); }
    });
    // 404.html has a <base>, where a bare #content would leave the page
    $('.skip').addEventListener('click', (e) => { e.preventDefault(); $('#content').focus(); });

    const docs = $('.docbar button');
    if (docs) docs.addEventListener('click', () => docs.setAttribute('aria-expanded', String($('.docs').classList.toggle('open'))));
    const here = $('.side [aria-current]');
    if (here) { const side = $('.side'); side.scrollTop = Math.max(0, here.offsetTop - side.clientHeight / 2); }

    $$('.cp').forEach(b => b.addEventListener('click', async () => {
        const code = $('code', b.parentElement);
        try {
            await navigator.clipboard.writeText(code.textContent);
            b.textContent = 'Copied';
        } catch {
            const range = document.createRange();
            range.selectNodeContents(code);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            b.textContent = 'Selected';
        }
        setTimeout(() => { b.textContent = 'Copy'; }, 2000);
    }));

    // The demo in the visitor's theme. The page's <source media> picks it, but older browsers take the first one listed
    const demo = $('.demo video'), light = matchMedia('(prefers-color-scheme: light)');
    const pick = () => {
        const name = light.matches ? 'demo-light' : 'demo';
        demo.poster = `assets/${name}-poster.png`;
        if (demo.currentSrc && !demo.currentSrc.includes(`/${name}.`)) demo.src = `assets/${name}.mp4`;
    };
    if (demo) {
        pick();
        demo.addEventListener('loadedmetadata', pick);
        light.addEventListener('change', pick);
    }

    // Screenshots at full size
    const big = $('#ui-big');
    $$('.zoom').forEach(b => b.addEventListener('click', () => {
        const from = $('img', b), to = $('img', big);
        // A lazy picture has no currentSrc before it loads: take the one the browser would
        const other = $('source', b);
        to.src = from.currentSrc || (other && matchMedia(other.media).matches ? other.srcset : from.src);
        to.alt = from.alt;
        $('.bar span', big).textContent = from.alt;
        big.showModal();
        // By the size in the page, half the picture's own: the picture itself may not be loaded yet
        const half = Number(from.getAttribute('width'));
        to.style.width = Math.max(half, Math.min(half * 2, $('.pan', big).clientWidth)) + 'px';
    }));
    $$('dialog').forEach(d => d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('.x')) d.close(); }));

    // Search: assets/search.json, written by the build and loaded when first asked for
    const dialog = $('#ui-search'), field = $('#ui-q'), hits = $('#ui-hits'), count = $('#ui-count');
    let index = null;
    const find = () => {
        const words = field.value.toLowerCase().split(/\s+/).filter(Boolean);
        hits.textContent = '';
        if (!index) return;
        if (!words.length) { count.textContent = 'Try "g++", "AMS Net ID" or "stub".'; return; }
        const found = [];
        for (const x of index) {
            const head = (x.h || x.p).toLowerCase(), page = x.p.toLowerCase(), text = x.t.toLowerCase();
            if (!words.every(w => head.includes(w) || page.includes(w) || text.includes(w))) continue;
            const score = words.reduce((s, w) => s + (head.includes(w) ? 6 : 0) + (page.includes(w) ? 3 : 0) + (text.includes(w) ? 1 : 0), 0);
            found.push([score - (page === 'changelog' ? 4 : 0), x]);
        }
        found.sort((a, b) => b[0] - a[0]);
        count.textContent = found.length ? `${found.length} section${found.length > 1 ? 's' : ''}${found.length > 12 ? ', best 12 shown' : ''}` : 'Nothing found. Try fewer words.';
        for (const [, x] of found.slice(0, 12)) {
            const li = document.createElement('li'), a = document.createElement('a'), small = document.createElement('small');
            a.href = new URL(x.u, root).href;
            a.textContent = x.h || x.p;
            const at = x.t.toLowerCase().indexOf(words[0]);
            const from = at < 40 ? 0 : x.t.lastIndexOf(' ', at - 25) + 1;
            small.textContent = x.t ? `${x.p} · ${x.t.slice(from, from + 110)}` : x.p;
            a.append(small);
            li.append(a);
            hits.append(li);
        }
    };
    const open = async () => {
        dialog.showModal();
        field.select();
        if (!index) {
            count.textContent = 'Loading…';
            try {
                index = await (await fetch(new URL('assets/search.json', root))).json();
            } catch {
                count.textContent = 'The search could not be loaded. All pages are listed under Docs.';
                return;
            }
        }
        find();
    };
    $$('.find').forEach(b => b.addEventListener('click', open));
    field.addEventListener('input', find);
    // A search field takes the first Escape to clear itself; here one closes the dialog
    field.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); dialog.close(); } });
    hits.addEventListener('click', (e) => { if (e.target.closest('a')) dialog.close(); });
    $('form', dialog).addEventListener('submit', (e) => {
        e.preventDefault();
        const first = $('a', hits);
        if (first) { dialog.close(); location.href = first.href; }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA/.test(document.activeElement.tagName) || $('dialog[open]')) return;
        e.preventDefault();
        open();
    });

    // The landing page's timing diagram, in dots: an enable request, the drive's status and the axis position
    const canvas = $('#signal');
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    if (canvas) {
        const g2 = canvas.getContext('2d');
        let w = 0, h = 0, dot = '', ink = '', red = '', now = 0, shown = 0, seen = true;
        const PERIOD = 14, mod = (u) => ((u % PERIOD) + PERIOD) % PERIOD;
        const ease = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
        const enable = (u) => mod(u) > 1 && mod(u) < 9 ? 1 : 0;
        const status = (u) => mod(u) > 1.8 && mod(u) < 9.4 ? 1 : 0;
        const position = (u) => ease((mod(u) - 2.4) / 4) - ease((mod(u) - 10) / 3);
        const rows = [[enable, .13, .27], [status, .44, .58], [position, .73, .94]];
        const draw = () => {
            const step = w < 600 ? 9 : 13, scale = w < 600 ? 40 : 62;
            g2.clearRect(0, 0, w, h);
            for (let i = 0; i <= w / step; i++) {
                const x = i * step + step / 2, u = x / scale + now * .0009;
                const lines = rows.map(([f, hi, lo]) => { const a = f(u), b = f(u - step / scale); return [(lo - (lo - hi) * Math.max(a, b)) * h, (lo - (lo - hi) * Math.min(a, b)) * h]; });
                for (let j = 0; j <= h / step; j++) {
                    const y = j * step + step / 2;
                    let near = Infinity, row = 0;
                    lines.forEach(([from, to], r) => { const d = y < from ? from - y : y > to ? y - to : 0; if (d < near) { near = d; row = r; } });
                    const on = near < step * .62;
                    g2.fillStyle = on ? (row === 2 ? red : ink) : dot;
                    g2.beginPath();
                    g2.arc(x, y, on ? step * .4 : step * (.1 + Math.max(0, 1 - near / (step * 4)) * .1), 0, 7);
                    g2.fill();
                }
            }
        };
        const fit = () => {
            const style = getComputedStyle(document.documentElement), px = Math.min(devicePixelRatio || 1, 2);
            [dot, ink, red] = ['--dot', '--ink', '--mark'].map(v => style.getPropertyValue(v).trim());
            w = canvas.clientWidth; h = canvas.clientHeight;
            canvas.width = w * px; canvas.height = h * px;
            g2.setTransform(px, 0, 0, px, 0, 0);
            draw();
        };
        new ResizeObserver(fit).observe(canvas);
        new IntersectionObserver(e => { seen = e[e.length - 1].isIntersecting; }).observe(canvas);
        matchMedia('(prefers-color-scheme: dark)').addEventListener('change', fit);
        const tick = (t) => {
            if (seen && !still.matches && t - shown > 32) { now += Math.min(t - shown, 60); shown = t; draw(); }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }

    // The landing page's agent session: complete when the page loads, then it plays again and again while it is in view
    const ask = $('#ask');
    if (ask) {
        const text = ask.textContent, steps = $$('#log li'), lines = $$('#written .ln');
        const wait = (/** @type {number} */ ms) => new Promise(r => setTimeout(r, ms));
        let near = false;
        new IntersectionObserver(e => { near = e[e.length - 1].isIntersecting; }).observe($('.session'));
        // A screen reader keeps the whole request; only its picture is typed. The steps are hidden to the eye alone (.off)
        // The part not typed yet keeps its place, so the page below never moves
        const [shown, typed, rest, whole] = Array.from({ length: 4 }, () => document.createElement('span'));
        shown.setAttribute('aria-hidden', 'true');
        shown.append(typed, rest);
        rest.style.visibility = 'hidden';
        typed.textContent = whole.textContent = text;
        whole.className = 'vh';
        ask.replaceChildren(shown, whole);
        const play = async () => {
            for (;;) {
                await wait(5000);
                if (!near || still.matches) continue;
                [...steps, ...lines].forEach(el => el.classList.add('off'));
                for (let i = 1; i <= text.length; i++) { typed.textContent = text.slice(0, i); rest.textContent = text.slice(i); await wait(26); }
                for (const step of steps) {
                    await wait(700);
                    step.classList.remove('off');
                    // The code appears with the step that creates the object
                    if (step.textContent.includes('create_object')) for (const line of lines) { line.classList.remove('off'); await wait(75); }
                }
            }
        };
        play();
    }

    const filter = $('#ui-setf');
    if (filter) filter.addEventListener('input', () => {
        const word = filter.value.trim().toLowerCase();
        let shown = 0;
        for (const set of $$('.set')) {
            set.hidden = !set.textContent.toLowerCase().includes(word);
            if (!set.hidden) shown++;
        }
        // A heading whose settings are all filtered out goes with them; the other text only shows unfiltered
        for (const list of $$('.sets')) list.hidden = list.previousElementSibling.hidden = !$('.set:not([hidden])', list);
        for (const el of $$('.art > *')) if (el.matches('.sets ~ :not(.sets, h2, .pager, .crumb)')) el.hidden = !!word;
        for (const h of $$('.art > h2')) if (!h.nextElementSibling.matches('.sets')) h.hidden = !!word;
        $('#ui-setn').textContent = word ? `${shown} of ${$$('.set').length} settings` : `${shown} settings`;
    });
}
