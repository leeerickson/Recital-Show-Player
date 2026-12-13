// The help guide: contents list, search, the show setup tutorial's ticks, and pictures that open bigger.
// A plain page with no access to the computer: the app opens it in its own window (Help → Help guide, F1 or the ? button).
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const main = $('main'), doc = $('doc'), toc = $('toc');

  // Version, passed by the app as ?v=
  const v = new URLSearchParams(location.search).get('v');
  if (v) for (const el of document.querySelectorAll('[data-version]')) el.textContent = `Version ${v}`;

  /* ---------- contents list, made from the chapters and their topics ---------- */
  const chapters = [...doc.querySelectorAll('section.chap')];
  const links = new Map();
  let group = null;
  for (const ch of chapters) {
    if (ch.dataset.group && ch.dataset.group !== group) { group = ch.dataset.group; toc.append(Object.assign(document.createElement('h4'), { textContent: group })); }
    const h = ch.querySelector('h2'), wrap = document.createElement('div');
    wrap.className = 'grp';
    const a = Object.assign(document.createElement('a'), { href: '#' + ch.id, textContent: ch.dataset.title || h.textContent.trim() });
    wrap.append(a); links.set(ch.id, a);
    const subs = document.createElement('div'); subs.className = 'subs';
    for (const t of ch.querySelectorAll(':scope > .topic[id], :scope > .tut .stage[id]')) {
      const th = t.querySelector('h3');
      const s = Object.assign(document.createElement('a'), { href: '#' + t.id, className: 'sub', textContent: t.dataset.title || (th ? th.textContent.trim() : t.id) });
      subs.append(s); links.set(t.id, s);
    }
    if (subs.children.length) wrap.append(subs);
    toc.append(wrap);
  }

  // Which part is on screen: light it up in the contents and open its chapter there.
  let spyLock = 0;
  function spy() {
    if (Date.now() < spyLock) return;
    const top = main.getBoundingClientRect().top + 90;
    let cur = null;
    for (const id of links.keys()) { const el = $(id); if (el && el.getBoundingClientRect().top <= top) cur = id; }
    if (!cur) cur = chapters[0].id;
    mark(cur);
  }
  function mark(id) {
    for (const a of toc.querySelectorAll('a.on')) a.classList.remove('on');
    for (const g of toc.querySelectorAll('.grp.open')) g.classList.remove('open');
    const a = links.get(id); if (!a) return;
    a.classList.add('on');
    const grp = a.closest('.grp'); grp.classList.add('open'); grp.firstElementChild.classList.add('on');
    const r = a.getBoundingClientRect(), tr = toc.getBoundingClientRect();
    if (r.top < tr.top + 40 || r.bottom > tr.bottom - 40) a.scrollIntoView({ block: 'center' });
  }
  main.addEventListener('scroll', () => requestAnimationFrame(spy), { passive: true });

  /* ---------- going to a place: links, the app (F1 opens the part you're on) and search ---------- */
  function go(id, flash) {
    const el = id && $(id);
    if (!el) return false;
    spyLock = Date.now() + 700;
    main.style.scrollBehavior = 'auto';
    el.scrollIntoView({ block: 'start' });
    main.style.scrollBehavior = '';
    mark(links.has(id) ? id : (el.closest('.topic[id],section.chap') || {}).id);
    if (flash) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
    return true;
  }
  const fromHash = () => { const id = decodeURIComponent(location.hash.slice(1)); return !!id && go(id, true); };
  window.addEventListener('hashchange', fromHash);

  /* ---------- search ---------- */
  const q = $('q'), res = $('results');
  // Every topic, step and chapter introduction is a search result of its own.
  const entries = [];
  for (const el of doc.querySelectorAll('section.chap, .topic[id], .step[id]')) {
    const head = el.querySelector('h2, h3, h4');
    const clone = el.cloneNode(true);
    for (const inner of clone.querySelectorAll('.topic, .step, section')) inner.remove();
    const ch = clone.querySelector('h1, h2, h3, h4'); if (ch) ch.remove(); // the title is shown on its own
    const chap = el.closest('section.chap');
    entries.push({ id: el.id, title: (el.dataset.title || (head ? head.textContent : el.id)).replace(/\s+/g, ' ').trim(),
      where: chap && chap !== el ? (chap.dataset.title || chap.querySelector('h2').textContent).trim() : '',
      text: clone.textContent.replace(/\s+/g, ' ').trim() });
  }
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const words = s => s.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u).filter(w => w.length > 1);
  let hits = [], selIdx = 0;
  function search() {
    const ws = words(q.value);
    if (!ws.length) { res.hidden = true; return; }
    hits = entries.map(e => {
      const t = e.title.toLowerCase(), x = e.text.toLowerCase();
      let score = 0;
      for (const w of ws) { if (!x.includes(w) && !t.includes(w)) return null; score += (t.includes(w) ? 10 : 0) + Math.min(5, x.split(w).length - 1); }
      return { e, score };
    }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 30);
    selIdx = 0;
    if (!hits.length) { res.innerHTML = `<div class="none">Nothing found for “${esc(q.value)}”. Try another word, for example “GO”, “cue”, “EQ” or “backup”.</div>`; res.hidden = false; return; }
    const re = new RegExp(ws.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    res.innerHTML = hits.map(({ e }, i) => {
      const lx = e.text.toLowerCase(), at = Math.max(0, Math.min(...ws.map(w => { const k = lx.indexOf(w); return k < 0 ? 1e9 : k; })) - 40);
      const snip = (at ? '…' : '') + e.text.slice(at, at + 150);
      return `<a href="#${esc(e.id)}" data-i="${i}" class="${i === 0 ? 'sel' : ''}">${e.where ? `<i>${esc(e.where)}</i>` : ''}<b>${esc(e.title).replace(re, m => `<mark>${m}</mark>`)}</b><span>${esc(snip).replace(re, m => `<mark>${m}</mark>`)}</span></a>`;
    }).join('');
    res.hidden = false;
  }
  function pick(i) {
    const h = hits[i]; if (!h) return;
    res.hidden = true;
    highlight(h.e.id, words(q.value));
    if (location.hash === '#' + h.e.id) go(h.e.id, true); else location.hash = h.e.id;
  }
  // Marks the words searched for in the part found, for a few seconds.
  function highlight(id, ws) {
    for (const m of doc.querySelectorAll('mark.found')) m.replaceWith(...m.childNodes);
    const el = $(id); if (!el || !ws.length) return;
    const re = new RegExp(`(${ws.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = [];
    while (walker.nextNode()) if (re.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
    for (const n of nodes.slice(0, 60)) {
      const frag = document.createDocumentFragment();
      n.nodeValue.split(re).forEach((part, i) => frag.append(i % 2 ? Object.assign(document.createElement('mark'), { className: 'found', textContent: part }) : part));
      n.replaceWith(frag);
    }
    setTimeout(() => { for (const m of doc.querySelectorAll('mark.found')) m.replaceWith(...m.childNodes); }, 8000);
  }
  q.addEventListener('input', search);
  q.addEventListener('focus', () => { if (q.value) search(); });
  q.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (res.hidden || !hits.length) return;
      selIdx = (selIdx + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
      res.querySelectorAll('a').forEach((a, i) => a.classList.toggle('sel', i === selIdx));
      res.querySelector('a.sel').scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); pick(selIdx); }
    else if (e.key === 'Escape') { if (q.value) { q.value = ''; res.hidden = true; } else q.blur(); }
  });
  res.addEventListener('click', e => { const a = e.target.closest('a[data-i]'); if (a) { e.preventDefault(); pick(+a.dataset.i); } });
  document.addEventListener('click', e => { if (!e.target.closest('.search')) res.hidden = true; });
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); q.focus(); q.select(); }
    else if (e.key === '/' && document.activeElement !== q) { e.preventDefault(); q.focus(); q.select(); }
  });

  /* ---------- the show setup tutorial: tick steps off; the ticks are kept on this computer ---------- */
  const KEY = 'sp-help-tutorial';
  const steps = [...doc.querySelectorAll('.tut .step[id]')];
  let done = new Set();
  try { done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch (_) {}
  steps.forEach((s, i) => {
    const h = s.querySelector('h4');
    h.insertAdjacentHTML('afterbegin', `<span class="n">${i + 1}.</span>`);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tick'; b.textContent = '✓';
    b.title = 'Tick this step off when it\'s done';
    b.onclick = () => { done.has(s.id) ? done.delete(s.id) : done.add(s.id); saveTut(); };
    s.prepend(b);
  });
  function saveTut() {
    try { localStorage.setItem(KEY, JSON.stringify([...done])); } catch (_) {}
    let n = 0;
    for (const s of steps) {
      const on = done.has(s.id); if (on) n++;
      s.classList.toggle('done', on);
      const b = s.querySelector('.tick'); b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', `${on ? 'Done' : 'Not done'}: ${s.querySelector('h4').textContent.replace(/^\d+\.\s*/, '')}`);
    }
    if ($('tutMeter')) $('tutMeter').style.width = `${Math.round(100 * n / (steps.length || 1))}%`;
    if ($('tutCount')) $('tutCount').textContent = n === steps.length && n ? 'All done. Have a great show!' : `${n} of ${steps.length} done`;
  }
  if ($('tutReset')) $('tutReset').onclick = () => { done.clear(); saveTut(); };
  if ($('tutNext')) $('tutNext').onclick = () => { const s = steps.find(x => !done.has(x.id)); if (s) go(s.id, true); };
  saveTut();

  /* ---------- pictures open bigger ---------- */
  doc.addEventListener('click', e => {
    const img = e.target.closest('figure img'); if (!img) return;
    const box = document.createElement('div'); box.className = 'lightbox'; box.tabIndex = -1;
    box.append(Object.assign(document.createElement('img'), { src: img.src, alt: img.alt }));
    const close = () => { box.remove(); document.removeEventListener('keydown', key); };
    const key = ev => { if (ev.key === 'Escape') close(); };
    box.onclick = close; document.addEventListener('keydown', key);
    document.body.append(box); box.focus();
  });

  $('bPrint').onclick = () => window.print();
  $('bTop').onclick = () => { history.replaceState(null, '', location.pathname + location.search); spyLock = Date.now() + 300; main.scrollTo({ top: 0, behavior: 'instant' }); mark(chapters[0].id); };

  if (!location.hash || !fromHash()) spy();
  // Pictures change the page height as they load, so go to the asked-for place again once they have.
  window.addEventListener('load', () => { if (location.hash) fromHash(); });
})();
