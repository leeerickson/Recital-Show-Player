// Recital Show Player on a phone: the phone screens around the desktop show page.
// Adds the tab bar (Show, Playlist, Desk, Song), touch gestures the desktop does with a mouse (hold a row for its
// menu, hold and drag to move it), full-screen sheets for help, the run sheet, the log and the phone's own storage,
// the Android back button, and unlocking the sound on the first tap. Loaded after js/app.js.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const desk = window.desk, P = desk._phone;
  const body = document.body;
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'text') el.textContent = v; else if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v); }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const icon = name => { const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), u = document.createElementNS(NS, 'use'); s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', '#i-' + name); s.append(u); return s; };
  const SP = () => window.SP || null;
  const sizeTxt = n => n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? Math.round(n / 1e6) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';

  /* ---------- tab bar ---------- */
  const TABS = [['show', 'play', 'Show'], ['list', 'music', 'Playlist'], ['desk', 'audio-lines', 'Desk'], ['song', 'sticky-note', 'Song']];
  const nav = h('nav', { class: 'ph-tabs', role: 'tablist', 'aria-label': 'Screens' },
    TABS.map(([id, ic, label]) => h('button', { type: 'button', role: 'tab', 'data-ph': id, 'aria-selected': 'false', onclick: () => tab(id) }, icon(ic), h('span', { text: label }), id === 'show' ? h('i', { class: 'ph-live' }) : null)));
  document.querySelector('main.layout').after(nav);
  function tab(id) {
    if (id === 'song' && body.classList.contains('show-mode')) id = 'show';
    body.dataset.ph = id;
    nav.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.ph === id)));
    try { sessionStorage.setItem('ph-tab', id); } catch (_) {}
    window.dispatchEvent(new Event('resize')); // the waveform and meters size themselves to the screen
  }
  tab((() => { try { return sessionStorage.getItem('ph-tab') || 'show'; } catch (_) { return 'show'; } })());
  // Show mode: back to the Show screen; a tapped song opens its details while editing.
  new MutationObserver(() => { if (body.classList.contains('show-mode') && body.dataset.ph === 'song') tab('show'); }).observe(body, { attributes: true, attributeFilter: ['class'] });
  $('iCueNext') && $('iCueNext').addEventListener('click', () => tab('show'));
  // playing light on the Show tab
  setInterval(() => { const s = SP(); body.classList.toggle('ph-playing', !!(s && s.S && s.S.live && s.S.live.state === 'playing')); }, 500);

  /* ---------- sound: phones only start sound after a tap ---------- */
  const unlock = () => { try { if (window.Engine && Engine.ctx && Engine.ctx.state !== 'running') Engine.ctx.resume(); } catch (_) {} };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') unlock(); });

  /* ---------- touch: hold a row for its menu, hold and drag to move it ---------- */
  const HOLD_MS = 450, SLOP = 9;
  let hold = null;
  const fire = (el, type, x, y, dt) => {
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: y };
    let ev;
    if (dt) { try { ev = new DragEvent(type, { ...init, dataTransfer: dt }); } catch (_) { ev = new Event(type, init); Object.defineProperty(ev, 'dataTransfer', { value: dt }); Object.assign(ev, { clientX: x, clientY: y }); } }
    else ev = new MouseEvent(type, { ...init, button: 2 });
    el.dispatchEvent(ev);
    return ev;
  };
  document.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) { hold = null; return; }
    const row = e.target.closest('#plist .row, #flist .row, .hot'); if (!row) return;
    const t = e.touches[0];
    hold = { row, x: t.clientX, y: t.clientY, lifted: false, moved: false, dt: null, list: row.closest('ol') };
    hold.timer = setTimeout(() => {
      if (!hold) return;
      hold.lifted = true; row.classList.add('ph-lift');
      try { navigator.vibrate && navigator.vibrate(15); } catch (_) {}
    }, HOLD_MS);
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!hold) return;
    const t = e.touches[0];
    if (!hold.lifted) { if (Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > SLOP) { clearTimeout(hold.timer); hold = null; } return; }
    if (!hold.list || hold.row.classList.contains('hot') || body.classList.contains('show-mode') && hold.list.id === 'plist') return;
    e.preventDefault(); // dragging a row, not scrolling
    if (!hold.moved) {
      if (Math.abs(t.clientY - hold.y) < SLOP) return;
      hold.moved = true;
      try { hold.dt = new DataTransfer(); } catch (_) { hold.dt = null; }
      if (hold.dt) fire(hold.row, 'dragstart', t.clientX, t.clientY, hold.dt);
    }
    if (hold.dt) fire(hold.list, 'dragover', t.clientX, t.clientY, hold.dt);
    hold.lastY = t.clientY; hold.lastX = t.clientX;
    // scroll the list while dragging near its top or bottom
    const r = hold.list.getBoundingClientRect();
    if (t.clientY < r.top + 40) hold.list.scrollTop -= 12; else if (t.clientY > r.bottom - 40) hold.list.scrollTop += 12;
  }, { passive: false });
  const endHold = cancel => {
    if (!hold) return;
    const H = hold; hold = null; clearTimeout(H.timer); H.row.classList.remove('ph-lift');
    if (cancel || !H.lifted) return;
    if (H.moved && H.dt) { fire(H.list, 'drop', H.lastX, H.lastY, H.dt); fire(H.row, 'dragend', H.lastX, H.lastY, H.dt); }
    else if (!H.moved) { const r = H.row.getBoundingClientRect(); fire(H.row, 'contextmenu', H.x, Math.min(H.y, window.innerHeight - 320 > r.bottom ? r.bottom : H.y)); }
  };
  document.addEventListener('touchend', e => { if (hold && hold.lifted) e.preventDefault(); endHold(false); }, { passive: false });
  document.addEventListener('touchcancel', () => endHold(true));
  // the phone's own long-press menu would fight ours
  document.addEventListener('contextmenu', e => { if (e.isTrusted && e.target.closest && e.target.closest('#plist .row, #flist .row, .hot')) e.preventDefault(); }, true);

  /* ---------- sheets (help, run sheet, log, storage, choosing files) ---------- */
  const sheets = [];
  function sheet(title, content, { onclose } = {}) {
    const close = () => { const i = sheets.indexOf(api); if (i >= 0) sheets.splice(i, 1); el.remove(); if (onclose) onclose(); };
    const el = h('div', { class: 'ph-sheet', role: 'dialog', 'aria-label': title },
      h('div', { class: 'ph-sheet-head' }, h('b', { text: title }), h('button', { class: 'btn', type: 'button', onclick: () => close() }, icon('x'), 'Close')),
      content);
    document.body.append(el);
    const api = { el, close };
    sheets.push(api);
    return api;
  }
  function help(section) {
    const src = 'help/index.html' + (section ? '#' + encodeURIComponent(section) : '');
    sheet('Recital Show Player Help', h('iframe', { src, title: 'Help' }));
  }
  function print(html) {
    const f = h('iframe', { title: 'Run sheet' }); f.srcdoc = html;
    sheet('Run sheet', f);
  }
  function showLog(lines) { sheet('Log', h('div', { class: 'ph-body' }, h('pre', { class: 'ph-log', text: lines.join('\n') || 'Nothing logged yet.' }))); }

  // Choosing files needs a tap on a phone. When the request didn't come straight from a tap (it came after a
  // question, or a check), this sheet asks for one.
  function tapToPick(title, run) {
    return new Promise(resolve => {
      let done = false;
      const s = sheet(title, h('div', { class: 'ph-body' },
        h('p', { class: 'muted', text: 'Tap the button to choose from the files on this phone.' }),
        h('button', { class: 'btn primary', type: 'button', onclick: async () => { done = true; s.close(); resolve(await run()); } }, icon('folder-open'), 'Choose files')), { onclose: () => { if (!done) resolve([]); } });
    });
  }

  // Open: the shows kept on this phone, or a .recital file (from the desktop app, by email, cloud drive…).
  function chooseShow(names) {
    return new Promise(resolve => {
      let done = false;
      const pickName = v => { done = true; s.close(); resolve(v); };
      const list = names.length ? h('ul', { class: 'ph-list' }, names.map(n => h('li', {}, icon('presentation'), h('span', { text: n }), h('button', { class: 'btn small primary', type: 'button', onclick: () => pickName({ path: P.SHOW_PFX + n }) }, 'Open'))))
        : h('p', { class: 'muted', text: 'No shows are saved on this phone yet. Save puts the show here; Open a file brings one in from a laptop.' });
      const s = sheet('Open show', h('div', { class: 'ph-body' },
        h('h3', { text: 'Shows on this phone' }), list,
        h('p', {}), h('button', { class: 'btn', type: 'button', onclick: () => pickName({ file: true }) }, icon('folder-open'), 'Open a .recital file…'),
        h('p', { class: 'muted', text: 'A show from the desktop app finds its songs by file name. Add the music first (Playlist → Add music or video), or use Preflight → Find missing files after opening.' })),
      { onclose: () => { if (!done) resolve(null); } });
    });
  }

  // What's kept on the phone, and room to delete songs no longer used.
  async function storage() {
    await P.ready;
    const s = SP(), used = new Set();
    if (s && s.S) for (const t of [...s.S.show.tracks, ...s.S.show.filler, ...s.S.show.hotCues.filter(Boolean)]) if (t && t.path) used.add(String(t.path).slice(P.PFX.length).split('/')[0]);
    const files = [...P.meta.values()].sort((a, b) => a.name.localeCompare(b.name));
    const total = files.reduce((a, f) => a + (f.size || 0), 0);
    let est = null; try { est = await navigator.storage.estimate(); } catch (_) {}
    const ul = h('ul', { class: 'ph-list' });
    const paint = () => ul.replaceChildren(...[...P.meta.values()].sort((a, b) => a.name.localeCompare(b.name)).map(f => h('li', {},
      icon('music'), h('span', { text: f.name }), h('small', { text: sizeTxt(f.size || 0) }),
      used.has(f.id) ? h('small', { text: 'in this show' }) : h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await P.removeFile(f.id); paint(); } }, 'Delete'))));
    paint();
    sheet('Music on this phone', h('div', { class: 'ph-body' },
      h('p', { class: 'muted', text: `${files.length} file${files.length === 1 ? '' : 's'}, ${sizeTxt(total)}` + (est && est.quota ? ` · about ${sizeTxt(Math.max(0, est.quota - est.usage))} free for the app` : '') + '. Songs in the open show can\'t be deleted.' }),
      ul));
  }
  const tools = document.querySelector('.top .tools');
  if (tools) tools.append(h('button', { class: 'btn ibtn', id: 'bPhoneStore', type: 'button', 'aria-label': 'Music on this phone', title: 'Music on this phone', onclick: () => storage() }, icon('package'), h('span', { class: 'lbl', text: 'Phone storage' })));

  /* ---------- Android back button: never closes the app (that would stop the music) ---------- */
  const App = window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.App;
  if (App && App.addListener) App.addListener('backButton', () => {
    if (sheets.length) { sheets[sheets.length - 1].close(); return; }
    const ctxEl = document.querySelector('.ctx:not([hidden])'); if (ctxEl) { const s = SP(); if (s && s.ctxClose) s.ctxClose(); else ctxEl.hidden = true; return; }
    const dlg = [...document.querySelectorAll('dialog[open]')].pop(); if (dlg) { dlg.close(); return; }
    if (body.dataset.ph !== 'show') { tab('show'); return; }
    const s = SP(); const live = s && s.S && s.S.live && (s.S.live.state === 'playing' || s.S.live.state === 'paused');
    if (!live && App.minimizeApp) App.minimizeApp(); // to the home screen, still running
  });

  window.PhoneUI = { tab, help, print, showLog, sheet, chooseShow, tapToPick, storage };
})();
