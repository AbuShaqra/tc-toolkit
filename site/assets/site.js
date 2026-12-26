/**
 * @file site/assets/site.js
 * @description The website's only script, on every page: the menu, the docs menu on small screens, search, copy buttons,
 * full-size screenshots, the settings filter, and anchors that moved to another page. Pages read without it.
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

    // Screenshots at full size
    const big = $('#ui-big');
    $$('.zoom').forEach(b => b.addEventListener('click', () => {
        const from = $('img', b), to = $('img', big);
        to.src = from.src;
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
