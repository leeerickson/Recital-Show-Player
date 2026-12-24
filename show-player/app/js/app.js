// Recital Show Player: the show. Playlist, transport (GO / fade / crossfade / straight on),
// cues, props, hot sounds, pre-show music, preflight, test and calibration, phones, recovery.
// Every handler is wrapped so a mistake in one place logs and carries on instead of stopping the music.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const desk = window.desk;
  const bootStep = (id, detail) => { try { desk.bootStep(id, detail || ''); } catch (_) {} }; // the startup splash screen
  bootStep('engine');
  const E = Engine;

  /* ---------- small helpers ---------- */
  const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmt = (sec, tenths = false) => {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = Math.floor(sec % 60);
    const t = tenths ? '.' + Math.floor(sec * 10 % 10) : '';
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}${t}`;
  };
  const parseTime = str => {
    str = String(str || '').trim(); if (!str) return 0;
    const parts = str.split(':').map(Number); if (parts.some(isNaN)) return NaN;
    return parts.reduce((a, v) => a * 60 + v, 0);
  };
  const mediaUrl = p => 'show://media/' + btoa(unescape(encodeURIComponent(p))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), safe(v)); else if (k === 'style') el.style.cssText = v; else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  // A Lucide icon from the sprite in index.html.
  const icon = (name, cls) => {
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
    svg.setAttribute('class', 'ic' + (cls ? ' ' + cls : '')); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', '#i-' + name); svg.append(use);
    return svg;
  };
  const log = (...a) => { try { desk.log(...a); } catch (_) {} };
  function safe(fn) { return function (...args) { try { const r = fn.apply(this, args); if (r && r.catch) r.catch(oops); return r; } catch (err) { oops(err); } }; }
  const oopsSeen = new Map(); let oopsToastAt = 0;
  function oops(err) {
    const text = String(err && err.stack || err), key = text.slice(0, 200), now = Date.now();
    const seen = oopsSeen.get(key) || { n: 0, at: 0 };
    seen.n++;
    if (now - seen.at > 10000) { log('error', seen.n > 1 ? `(x${seen.n}) ` + text : text); seen.at = now; seen.n = 0; console.error(err); }
    oopsSeen.set(key, seen); if (oopsSeen.size > 50) oopsSeen.clear();
    if (now - oopsToastAt > 15000) { oopsToastAt = now; toast('Something went wrong (it has been logged). The show keeps running.'); }
  }
  window.addEventListener('error', e => log('page error', e.message, e.filename, e.lineno));
  window.addEventListener('unhandledrejection', e => log('page rejection', String(e.reason && e.reason.stack || e.reason)));
  const on = (el, ev, fn) => (typeof el === 'string' ? $(el) : el).addEventListener(ev, safe(fn));
  let toastTimer = 0;
  function toast(msg, ms = 3200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms); }
  function banner(id, text, level = 'warn', actions = []) {
    let b = document.querySelector(`.banner[data-id="${id}"]`);
    if (!b) { b = h('div', { class: 'banner', 'data-id': id }); $('banners').append(b); }
    b.className = 'banner' + (level === 'info' ? ' info' : '');
    b.replaceChildren(h('span', { style: 'flex:1' }, text), ...actions.map(a => h('button', { class: 'btn small', onclick: a.fn }, a.label)), h('button', { class: 'btn small', onclick: () => b.remove() }, 'Dismiss'));
  }
  const unbanner = id => { const b = document.querySelector(`.banner[data-id="${id}"]`); if (b) b.remove(); };
  // Asks a yes/no question without freezing the app. (The built-in confirm() stops every timer while it's
  // open, which mid-show could hold up the move to the next song.)
  const nativeConfirm = window.confirm;
  let askQueue = Promise.resolve();
  function ask(text, yes = 'OK', no = 'Cancel') {
    if (typeof window.confirm === 'function' && window.confirm !== nativeConfirm) return Promise.resolve(!!window.confirm(text)); // tests swap confirm() to answer
    const run = () => new Promise(resolve => {
      const d = $('dlgAsk');
      $('askText').textContent = text; $('askYes').textContent = yes; $('askNo').textContent = no;
      d.returnValue = 'no';
      d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true });
      d.showModal(); $('askYes').focus();
    });
    return (askQueue = askQueue.then(run, run));
  }
  const b64FromI8 = arr => { let s = ''; const u = new Uint8Array(Int8Array.from(arr).buffer); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const i8FromB64 = str => { const bin = atob(str); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Int8Array(u.buffer); };

  /* ---------- state ---------- */
  const DEFAULTS = {
    outputId: '', lpOn: true, lpBeat: false, sdOn: true, sdUsbOn: true, sdBright: 70, sdLayouts: {}, normalize: true, targetLufs: -16, maxBoost: 12, limiterOn: true, ceiling: -1.5, masterDb: 0, balance: 0, trimL: 0, trimR: 0,
    eqOn: true, eq: [0, 0, 0, 0, 0], hpf: false, fx: JSON.parse(JSON.stringify(E.FX_DEFAULT)), verb: { ...E.VERB_DEFAULT }, defTrans: 'stop', xfade: 5, fadeSec: 3, fadeOutSec: 3, cueWarn: 10,
    fillerAuto: true, autoResume: true, duckDb: -12, hotDb: 0, wpCode: '', wpOn: false, micOffset: null, calTarget: 85,
    videoDisplay: null, trimNew: true,
    stUrl: '', stKey: '', stQ: '720', stTitle: '', stLogo: '', stAccent: 'gold', stProgress: true, stCam: true, stCamOvl: 'same',
    stService: 'streamingidiot', stYtKey: '', stCredit: true, lcars: false, uiTheme: 'standard', folds: {}, showMode: false, touch: false, micProfiles: [], micProfile: 'auto', updOn: true, sbRole: 'off', sbCode: '', sbHost: '', sbDir: '', sbAuto: false, outGraphics: false,
    stEnc: 'auto', stAuto: true, outBackup: 'default', speed: null, lastRehearsal: null, specOn: true, scopeOn: true, scopeSrc: 'program', outTimes: 'always',
    camOn: false, camId: '', camVid: 'number', ovl: null, intScreen: true,
    geqOn: false, geq: Array(32).fill(0), geqCal: null, geqFlat: false, geqTarget: 'flat', geqCurveOnly: false, geqRooms: [], geqRoom: ''
  };
  // Recommended values, shown with a ▲ mark in Settings. Master, balance and the trims are marked but
  // "Use recommended" leaves them alone, because they're set for the room.
  const REC = { normalize: true, targetLufs: -16, maxBoost: 9, limiterOn: true, ceiling: -1.5, masterDb: 0, balance: 0, trimL: 0, trimR: 0,
    eqOn: true, hpf: true, duckDb: -12, hotDb: 0,
    xfade: 5, fadeSec: 3, fadeOutSec: 3, cueWarn: 10, fillerAuto: true, autoResume: true, trimNew: true };
  const ROOM_KEYS = ['masterDb', 'balance', 'trimL', 'trimR'];
  const fx = { knobs: {}, view: 'simple', raf: 0 };
  // Show from the website: what the desk knows about the website's playlist (see the section further down).
  const web = { known: 0, dismissed: 0, busy: false, doc: null, rows: null, undo: null, lastPoll: 0, prog: null, error: '' };
  const newShow = () => ({ id: uid(), name: 'Recital', tracks: [], breaks: [], filler: [], fillerOpts: { loop: true, shuffle: false, levelDb: -6 }, hotCues: Array(8).fill(null) });
  const S = {
    settings: { ...DEFAULTS, geq: Array(32).fill(0) }, show: newShow(), filePath: null, dirty: false, selectedId: null,
    live: { state: 'idle', currentId: null, standbyId: null, nextId: null, played: new Set(), lastId: null, cueFrom: null, failed: null, lastCue: null, lastPos: 0, busy: false, fadingOut: false, xfade: null, endsAt: 0 },
    phones: { message: '', intermissionEnds: 0 }
  };
  const tracks = () => S.show.tracks;
  const byId = id => tracks().find(t => t.id === id) || null;
  const enabled = () => tracks().filter(t => t.enabled);
  const numberOf = t => enabled().indexOf(t) + 1;
  const effStart = t => clamp(+t.startAt || 0, 0, Math.max(0, (t.duration || 0) - 0.5));
  const effEnd = t => { const d = t.duration || (t.an && t.an.duration) || 0; return t.endAt > 0 && t.endAt < d ? t.endAt : d; };
  const effLen = t => Math.max(0, effEnd(t) - effStart(t));
  const label = t => t ? (t.dance || t.title || t.name) : '';
  // Seconds into the song where GO will start it (set by dragging the waveform while stopped).
  const fromOffset = t => (t && S.live.cueFrom && S.live.cueFrom.id === t.id) ? Math.max(0, S.live.cueFrom.at - effStart(t)) : 0;
  function gainFor(t) {
    let g = +t.trimDb || 0;
    if (S.settings.normalize && t.an && t.an.lufs > -70) g += clamp(S.settings.targetLufs - t.an.lufs, -30, S.settings.maxBoost);
    return clamp(g, -40, 24);
  }
  // The song after this one: the one marked "play this next", otherwise the next one included in the show.
  function nextAfter(id) {
    const L = S.live;
    if (L.nextId && L.nextId !== id) { const n = byId(L.nextId); if (n && n.enabled) return n; }
    const list = tracks(); let i = list.findIndex(t => t.id === id);
    for (let k = i + 1; k < list.length; k++) if (list[k].enabled) return list[k];
    return null;
  }
  const firstTrack = () => enabled()[0] || null;
  // Intermission markers sit after a song (S.show.breaks: { id, afterId, minutes, message }) and move with it.
  const breakAfter = id => (S.show.breaks || []).find(b => b.afterId === id) || null;

  /* ---------- decks ---------- */
  const mkVideo = () => { const v = document.createElement('video'); v.playsInline = true; v.disablePictureInPicture = true; $('deckHost').append(v); return v; };
  const decks = [new E.Deck('A', mkVideo()), new E.Deck('B', mkVideo())];
  const fillerBus = E.ctx.createGain(); fillerBus.connect(E.program);
  const fillerDeck = new E.Deck('F', document.createElement('audio'), fillerBus);
  let active = null;        // deck playing the current song
  let preload = { deck: null, id: null, promise: null };
  decks.forEach(d => { d.onError = (deck, err) => deckError(deck, err); });
  fillerDeck.onError = () => { log('filler error', fillerDeck.url); setTimeout(safe(fillerNext), 500); };
  const freeDeck = () => decks.find(d => d !== active && !(S.live.xfade && S.live.xfade.from === d)) || decks.find(d => d !== active);

  /* ---------- settings ---------- */
  /** The settings for the song about to play or playing: when the SI Music Editor already put SI Audio Fixer or SI Mid
   *  Verb into its music (t.processed, see DANCE-FORMAT.md), those are turned off for it, so they aren't added twice.
   *  Every other song gets the teacher's settings as they are. */
  function soundFor(t) {
    const p = t && t.processed; if (!p) return S.settings;
    return { ...S.settings, fx: p.fixer ? { ...(S.settings.fx || {}), on: false } : S.settings.fx, verb: p.verb ? { ...(S.settings.verb || {}), on: false } : S.settings.verb };
  }
  let soundTrack = null, soundSkip = null;   // the song the effects were last set for, and what was turned off for it
  const skipKey = t => { const p = t && t.processed; return p && (p.fixer || p.verb) ? `${!!p.fixer}${!!p.verb}` : null; };
  function applySettings(t) {
    if (t !== undefined) soundTrack = t; else soundTrack = active && active.track ? active.track : soundTrack;
    soundSkip = skipKey(soundTrack);
    E.apply(soundFor(soundTrack));
    renderFxSkip();
    syncMaster();
    fillerBus.gain.value = E.db2g(S.show.fillerOpts.levelDb);
    if (active && active.track) E.ramp(active.trim.gain, E.db2g(gainFor(active.track)), 0.3);
  }
  /** Says in the effects panel when the song playing already has the Fixer or Verb in it, so it's off for that song. */
  function renderFxSkip() {
    const p = (soundTrack && soundTrack.processed) || {}, name = soundTrack ? label(soundTrack) : '';
    const put = (id, on, what) => { const el = $(id); if (!el) return; el.hidden = !on; if (on) el.textContent = `Off for "${name}": the SI Music Editor already put ${what} into this song. It comes back on for the next song that doesn't have it.`; };
    put('fxSkip', !!p.fixer, 'the Audio Fixer' + (typeof p.fixer === 'string' ? ` (${p.fixer})` : ''));
    put('vbSkip', !!p.verb, 'the Mid Verb' + (typeof p.verb === 'string' ? ` (${p.verb})` : ''));
  }
  let settingsTimer = 0;
  function saveSettings() { clearTimeout(settingsTimer); settingsTimer = setTimeout(() => desk.writeSettings(S.settings).catch(oops), 400); }

  /* ---------- dirty / autosave ---------- */
  let autoTimer = 0, programTimer = 0, appVersion = '';
  function changed(opts = {}) {
    if (!opts.quiet) { S.dirty = true; $('dirty').hidden = false; }
    clearTimeout(autoTimer); autoTimer = setTimeout(autosave, 700);
    clearTimeout(programTimer); programTimer = setTimeout(pushProgram, 1200);
    if (S.settings.sbRole === 'main') { clearTimeout(changed.sbT); changed.sbT = setTimeout(() => sbSendShow(), 800); }
  }
  async function autosave() { try { await desk.writeAutosave({ show: S.show, filePath: S.filePath, dirty: S.dirty }); } catch (err) { log('autosave failed', String(err)); } }

  /* ---------- adding media ---------- */
  const isVideo = name => /\.(mp4|m4v|mov|webm|mkv)$/i.test(name);
  function makeTrack(info) {
    const base = info.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/^\d{1,3}[\s.\-]+/, '').trim();
    return { id: uid(), path: info.path, name: info.name, title: base || info.name, dance: '', cls: '', notes: '', type: isVideo(info.name) ? 'video' : 'audio',
      transition: S.settings.defTrans, xfade: S.settings.xfade, trimDb: 0, startAt: 0, endAt: 0, fadeIn: 0, fadeOut: 0, enabled: true, showProps: true, props: [], cues: [],
      sig: { size: info.size, mtime: info.mtime }, an: null, duration: 0, _fresh: true, processed: info.processed || null };
  }
  // Adding a .dance: the SI Dance Files folder every studio app saves to comes first; "Look elsewhere…" opens the usual picker.
  async function addDance() {
    if (!window.SIFiles || !desk.listDance) return addFiles(await desk.chooseMedia(), 'show');
    const r = await SIFiles.pick({ title: 'Add a .dance file', list: desk.listDance, reveal: desk.revealDance });
    if (!r) return;
    if (r.browse) return addFiles(await desk.chooseDance(), 'show');
    const info = await desk.danceInfo(r.file.path);
    if (info) addFiles([info], 'show');
  }
  async function addFiles(list, where = 'show', index = null) {
    const picked = (list || []).filter(i => i && i.exists !== false && i.path);
    if (!picked.length) return;
    // .dance files from the Choreography Workbook: take the song out, with the dance name, props and (if wanted) cues.
    const dances = picked.filter(i => /\.dance$/i.test(i.path));
    const metaFor = new Map();
    let infos = picked.filter(i => !/\.dance$/i.test(i.path));
    if (dances.length) {
      const withCues = where === 'show' && await ask(`Bring in the sections and formations as cues too?\n\nSections become Note cues and formations become Stage cues, at their times in the song. You can delete any you don't want.`, 'Music and cues', 'Music only');
      const problems = [];
      for (const d of dances) {
        const r = await desk.importDance(d.path, withCues);
        if (r.error) { problems.push(r.error === 'no-music' ? `“${r.title}” has no music inside. In the Workbook, save the share file with “Everything, including music and video”.` : `${d.name}: ${r.error}`); continue; }
        infos.push(r.info); metaFor.set(r.info.path, r.meta);
      }
      if (problems.length) banner('dance-import', problems.join(' '), 'warn');
      if (!infos.length) return;
    }
    // A newer copy of a dance already in the show (the same dance id) updates that song where it is, instead of adding
    // it a second time. Its place, transition and trims stay; cues made by hand stay too (only cues that came from the
    // .dance file are replaced, and only when cues were asked for).
    let updated = 0;
    infos = infos.filter(i => {
      const m = metaFor.get(i.path), id = m && m.counts && m.counts.uid; if (!id) return true;
      const old = [...tracks(), ...S.show.filler].find(x => x.counts && x.counts.uid === id); if (!old) return true;
      Object.assign(old, { path: i.path, name: i.name, sig: { size: i.size, mtime: i.mtime }, an: null, duration: 0, _fresh: true, dance: m.dance, cls: m.cls || old.cls, title: m.title || old.title, counts: m.counts, processed: m.processed || i.processed || null });
      old.props = m.props.map(text => ({ id: uid(), text }));
      if (m.cues.length) old.cues = old.cues.filter(c => !c.fromDance).concat(m.cues.map(c => ({ id: uid(), ...c }))).sort((a, b) => a.t - b.t);
      queueAnalysis(old); updated++; return false;
    });
    if (!infos.length) { changed(); renderLists(); renderInspector(); toast(`Updated ${updated} dance${updated > 1 ? 's' : ''} already in the show (same place, transition and trims). Measuring loudness…`); return; }
    const made = infos.map(i => {
      const t = makeTrack(i), m = metaFor.get(i.path);
      if (m) { t.dance = m.dance; t.cls = m.cls; t.title = m.title || t.title; t.props = m.props.map(text => ({ id: uid(), text })); t.cues = m.cues.map(c => ({ id: uid(), ...c })); t.fromDance = true; if (m.counts) t.counts = m.counts; t.processed = m.processed || t.processed; }
      return t;
    });
    if (where === 'show') {
      const arr = tracks(); const at = index == null ? arr.length : clamp(index, 0, arr.length);
      arr.splice(at, 0, ...made);
      if (!S.selectedId) S.selectedId = made[0].id;
    } else {
      made.forEach(t => { t.transition = 'straight'; });
      S.show.filler.splice(index == null ? S.show.filler.length : index, 0, ...made);
    }
    made.forEach(t => queueAnalysis(t));
    changed(); renderLists(); renderInspector();
    toast(metaFor.size ? `Added ${made.length} song${made.length > 1 ? 's' : ''} (${metaFor.size - updated} from .dance files)${updated ? `, updated ${updated} already in the show` : ''}. Measuring loudness…` : `Added ${made.length} file${made.length > 1 ? 's' : ''}. Measuring loudness…`);
  }
  async function pathsToInfos(paths) { return (await desk.statMedia(paths)).filter(i => i.exists); }

  /* ---------- loudness + waveform analysis (one at a time, in the background) ---------- */
  const queue = []; let analysing = false;
  const deferred = []; // big files waiting for the music to stop
  setInterval(() => { if (deferred.length && S.live.state !== 'playing' && S.live.state !== 'paused' && !(S.live.state === 'standby' && S.live.played.size > 0)) { deferred.splice(0).forEach(t => { if (t.anError === 'Will be measured when the music stops.') t.anError = ''; queueAnalysis(t); }); } }, 3000);
  const sigOk = (t, info) => t.sig && info && t.sig.size === info.size && Math.abs((t.sig.mtime || 0) - (info.mtime || 0)) < 2000;
  function queueAnalysis(item, opts = {}) { if (!queue.includes(item)) queue.push(item); if (opts.buffer) item._wantBuffer = true; runQueue(); }
  async function runQueue() {
    if (analysing) return;
    analysing = true;
    try {
      while (queue.length) {
        const t = queue.shift();
        try {
          const [info] = await desk.statMedia([t.path]);
          if (!info.exists) { t.missing = true; continue; }
          t.missing = false;
          const wantBuf = t._wantBuffer; delete t._wantBuffer;
          if (t.an && t.an.peaks && sigOk(t, info) && !wantBuf) continue;
          // Measuring decodes the whole file into memory (a compressed file grows about ten times). During the show
          // (playing, paused, or standing by between numbers) only small files are measured; the rest wait for the end.
          const inShow = S.live.state === 'playing' || S.live.state === 'paused' || (S.live.state === 'standby' && S.live.played.size > 0);
          const lossless = /\.(wav|wave|aif|aiff|flac)$/i.test(t.path), vid = isVideo(t.name || t.path);
          const tooBig = vid ? info.size > 40 * 1024 * 1024 : lossless ? info.size > 60 * 1024 * 1024 : info.size > 12 * 1024 * 1024;
          if (inShow && tooBig && !(t.an && sigOk(t, info))) {
            if (wantBuf) t._wantBuffer = true;
            deferred.push(t); t.anError = t.anError || 'Will be measured when the music stops.'; continue;
          }
          if (t.an && sigOk(t, info) && wantBuf) { await loadHotBuffer(t); continue; }
          const r = await E.analyze(mediaUrl(t.path), { keep: wantBuf });
          t.an = { lufs: r.lufs, peak: r.peak, peaks: b64FromI8(r.peaks), duration: r.duration };
          t.duration = t.duration || r.duration;
          t.sig = { size: info.size, mtime: info.mtime }; t.anError = ''; t.vcodec = null;
          if (r.buffer) hotBuffers.set(t.id, r.buffer);
          if (active && active.track === t) E.ramp(active.trim.gain, E.db2g(gainFor(t)), 0.5);
          if (isVideo(t.name || t.path) && !t.vcodec && S.show.tracks.includes(t)) findCodec([t]);
          if (t._fresh) { delete t._fresh; if (S.settings.trimNew && S.show.tracks.includes(t) && !t.startAt && !t.endAt) trimSilence(t, true); }
        } catch (err) {
          if (isVideo(t.name || t.path) && !t.vcodec && S.show.tracks.includes(t)) findCodec([t]);
          t.anError = err.message === 'too-large' ? 'Too big to measure; set the volume trim by ear.' : /decodeAudioData|decode|EncodingError/i.test(String(err.message) + (err.name || '')) ? "Can't read this file: it's empty, damaged, or not a music or video format. Try exporting it again as MP3 or WAV." : `Couldn't measure: ${err.message}`;
          if (!t.duration) { const p = await probe(t.path).catch(() => null); if (p) { t.duration = p.duration; if (p.video) t.type = 'video'; } }
          log('analysis failed', t.name, err.message);
        }
        changed({ quiet: true }); renderListsSoon(); if (S.selectedId === t.id) renderInspector();
        await new Promise(r => setTimeout(r, 30));
      }
    } finally { analysing = false; }
  }
  // Opens just the file's header to check it plays and get its length. Times out so a bad file can't hang anything.
  function probe(p, timeout = 9000) {
    return new Promise((resolve, reject) => {
      const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
      const done = (ok, val) => { clearTimeout(timer); v.removeAttribute('src'); v.load(); ok ? resolve(val) : reject(val); };
      const timer = setTimeout(() => done(false, new Error('took too long to open')), timeout);
      v.onloadedmetadata = () => done(true, { duration: v.duration, video: v.videoWidth > 0, w: v.videoWidth, h: v.videoHeight });
      v.onerror = () => done(false, new Error(v.error && v.error.code === 4 ? 'format not supported' : 'could not be read'));
      v.src = mediaUrl(p);
    });
  }

  /* ---------- transport ---------- */
  let lastGo = 0;
  function setState(st) { S.live.state = st; renderTransport(); renderListsSoon(); pushStatus(true); snapshot(); }

  async function go() {
    // A bounced key can't fire GO twice. (GO already does nothing while a song plays or loads, so this can be short.)
    if (Date.now() - lastGo < 300 || S.live.busy) return;
    lastGo = Date.now();
    const L = S.live;
    if (L.state === 'playing') { toast('Already playing. Press F to fade into the next song, or Esc to fade out.'); return; }
    if (L.state === 'paused') return resume();
    if (sbS.following) { toast('This is the backup laptop, following the main one. To play from here, press Take over now (Ctrl+Shift+T).', 6000); return; }
    if (L.breakPending && !L.inBreak) { // the song before the intermission was set to Wait for GO: this GO starts the intermission
      const b = (S.show.breaks || []).find(x => x.id === L.breakPending); L.breakPending = null;
      if (b) { log('GO: intermission', b.minutes + ' min'); startBreak(b); renderTransport(); return; }
    }
    let t = byId(L.standbyId);
    if (!t || !t.enabled) t = L.state === 'idle' ? firstTrack() : null;
    if (!t) { toast(tracks().length ? 'Nothing is standing by. Click a song and choose "Play this next".' : 'Add songs to the show first.'); return; }
    log('GO', label(t), { preshow: fillerState.playing, fading: fillerState.fading, intermission: !!L.inBreak });
    if (fillerState.playing && (S.settings.fillerAuto || L.inBreak)) fillerFadeOut(2.5);
    if (L.inBreak) endBreak();
    const from = L.cueFrom && L.cueFrom.id === t.id ? L.cueFrom.at : null;
    await startTrack(t, from != null ? { at: from } : { fadeIn: +t.fadeIn || 0 }); // its own fade in, when it starts from its start point
  }

  // Starts a song on the free deck. With xfade, the current song fades out while this one fades in.
  async function startTrack(t, { xfade = 0, at = null, fadeIn = 0 } = {}) {
    const L = S.live;
    if (L.breakPending) { L.breakPending = null; if (!L.inBreak) unbanner('break'); } // another song was started instead of the intermission
    L.busy = true; renderTransport();
    const deck = preload.id === t.id && preload.deck && preload.deck !== active ? preload.deck : freeDeck();
    try {
      if (!(preload.id === t.id && preload.deck === deck && at == null)) await loadDeck(deck, t, at != null ? at : effStart(t));
      else await preload.promise;
      preload = { deck: null, id: null, promise: null };
      const outgoing = active;
      E.ramp(deck.trim.gain, E.db2g(gainFor(t)), 0.01);
      if (skipKey(t) !== soundSkip) { applySettings(t); if (t.processed) log('effects off for this song: already in the music', label(t), SIProcessed.describe(t.processed)); } else { soundTrack = t; renderFxSkip(); }
      // The new song must be playing before the old one is touched: if it can't start, the old one carries on.
      await deck.play(1, xfade > 0 ? xfade : fadeIn);
      deck._tail = 1; // its own fade out (see tick) starts from full
      if (outgoing && outgoing !== deck) {
        if (xfade > 0) { outgoing.fade(0, xfade, 'out'); L.xfade = { from: outgoing, until: E.ctx.currentTime + xfade }; setTimeout(safe(() => finishXfade(outgoing)), xfade * 1000 + 80); }
        else outgoing.stop(0.03);
      }
      active = deck; L.failed = null;
      L.currentId = t.id; L.standbyId = null; if (L.nextId === t.id) L.nextId = null;
      L.played.add(t.id); L.lastId = t.id; L.cueFrom = null; L.lastPos = deck.time; L.fadingOut = false; L.lastCue = null;
      stall.t = deck.time; stall.at = performance.now();
      showVideo();
      setState('playing');
      log('play', numberOf(t), label(t), xfade ? `crossfade ${xfade}s` : '');
    } catch (err) {
      log('start failed', t.name, err.message);
      try { deck.el.pause(); } catch (_) {}
      L.failed = { id: t.id, at: Date.now() }; // the automatic move to this song won't be tried again for a while
      banner('play-' + t.id, `Couldn't play “${label(t)}”: ${err.message}. Check the file, or pick another song.`);
      if (!active || !active.playing) { L.standbyId = t.id; setState('standby'); }
    } finally { L.busy = false; renderTransport(); }
  }
  async function loadDeck(deck, t, startAt) {
    if (!t.path) throw new Error('no file');
    await deck.load(t, mediaUrl(t.path), gainFor(t), startAt);
    if (!t.duration && deck.el.duration) t.duration = deck.el.duration;
    if (deck.el.videoWidth > 0 && t.type !== 'video') { t.type = 'video'; changed({ quiet: true }); }
  }
  function finishXfade(deck) {
    if (S.live.xfade && S.live.xfade.from === deck) S.live.xfade = null;
    if (deck !== active) { deck.stop(0.02); }
    showVideo();
  }
  // Fade to next (F): crossfade into the next song right now.
  async function fadeToNext() {
    const L = S.live;
    if (L.state !== 'playing' || L.busy || L.xfade) { if (L.state === 'standby') toast('Press GO (Space) to start the song that is standing by.'); return; }
    const next = nextAfter(L.currentId);
    if (!next) return fadeOut();
    await startTrack(next, { xfade: S.settings.fadeSec });
  }
  // Fade out (Esc): fade the music away, then stand by on the next song.
  function fadeOut() {
    const L = S.live;
    if (!active || (L.state !== 'playing' && L.state !== 'paused') || L.fadingOut) return;
    const cur = byId(L.currentId), sec = S.settings.fadeOutSec, deck = active;
    if (L.state === 'paused') { stopNow(false); return; }
    L.fadingOut = true; deck.fade(0, sec, 'out'); renderTransport();
    setTimeout(safe(() => { if (active === deck && L.fadingOut) { deck.stop(0.02); endOf(cur); } }), sec * 1000 + 50);
  }
  // Stop (Shift+Esc): stop at once. Stand by on the same song (to restart it) unless told otherwise.
  function stopNow(sameSong = true) {
    const L = S.live, cur = byId(L.currentId);
    decks.forEach(d => d.stop(0.05));
    L.xfade = null; L.fadingOut = false;
    if (sameSong && cur) { L.standbyId = cur.id; L.currentId = null; active = null; setState('standby'); }
    else endOf(cur);
    showVideo();
  }
  function pause() {
    const L = S.live;
    if (L.state !== 'playing') return L.state === 'paused' ? resume() : undefined;
    if (L.xfade) finishXfade(L.xfade.from);
    if (L.fadingOut) { stopNow(false); return; }
    active && active.pause();
    setState('paused');
  }
  async function resume() { if (S.live.state !== 'paused' || !active) return; await active.resume(); stall.at = performance.now(); setState('playing'); }
  // The song finished (or was faded out): stand by on the next, or the show is over.
  function endOf(t) {
    const L = S.live;
    const next = t ? nextAfter(t.id) : null;
    if (active) { active.stop(0.02); }
    active = null; L.currentId = null; L.fadingOut = false;
    const brk = t && !reh.running ? breakAfter(t.id) : null;
    if (next) { L.standbyId = next.id; setState('standby'); }
    else { L.standbyId = null; setState(t ? 'ended' : 'idle'); }
    if (brk && t.transition === 'stop') { // Wait for GO: stop here; the next GO starts the intermission
      L.breakPending = brk.id;
      log('intermission waiting for GO', brk.minutes + ' min');
      banner('break', `“${label(t)}” has ended. GO starts the intermission (${brk.minutes} min).`, 'info');
      pushStatus(true); renderLists(); renderTransport();
    } else if (brk) startBreak(brk);
    showVideo();
  }
  /* ---------- intermission markers ----------
     When the song before a marker ends, the intermission begins by itself: pre-show music plays, the intermission
     timer starts (phones count down, and the video screen shows the countdown if chosen) and the next number
     stands by. GO fades the music out, stops the timer and carries straight on with the show. */
  function startBreak(b) {
    const L = S.live, msg = b.message || `Intermission: ${b.minutes} minutes`;
    L.inBreak = b.id; L.breakPending = null;
    S.phones.intermissionEnds = Date.now() + b.minutes * 60000; S.phones.breakMsg = msg;
    if (!S.phones.message) { S.phones.message = msg; $('phoneMsg').value = msg; }
    $('intMin').value = b.minutes; $('intGo').textContent = 'Stop timer';
    if (S.show.filler.some(f => !f.missing)) fillerPlay(); else toast('Intermission: add pre-show music (Pre-show & intermission tab) to play music now.', 6000);
    const nx = byId(L.standbyId);
    log('intermission start', b.minutes + ' min');
    banner('break', `Intermission (${b.minutes} min). Pre-show music is playing.${nx ? ` GO starts “${label(nx)}”.` : ''}`, 'info');
    pushStatus(true); renderLists(); updateOutTimes();
  }
  function endBreak() {
    const L = S.live; if (!L.inBreak) return;
    L.inBreak = null; S.phones.intermissionEnds = 0;
    if (S.phones.message && S.phones.message === S.phones.breakMsg) { S.phones.message = ''; $('phoneMsg').value = ''; }
    S.phones.breakMsg = '';
    $('intGo').textContent = 'Start intermission timer'; $('intLeft').textContent = '';
    unbanner('break'); log('intermission end');
    pushStatus(true); renderLists(); updateOutTimes();
  }
  function addBreak(t, minutes = 15) {
    if (breakAfter(t.id)) return;
    (S.show.breaks = S.show.breaks || []).push({ id: uid(), afterId: t.id, minutes, message: '' });
    changed(); renderLists(); toast(`Intermission added after “${label(t)}”.`);
  }
  function removeBreak(b) { if (S.live.inBreak === b.id) endBreak(); if (S.live.breakPending === b.id) { S.live.breakPending = null; unbanner('break'); renderTransport(); } S.show.breaks = S.show.breaks.filter(x => x !== b); changed(); renderLists(); }
  function cueNext(id) {
    const L = S.live, t = byId(id); if (!t) return;
    if (!t.enabled) { t.enabled = true; changed(); }
    if (id !== L.currentId) L.played.delete(id);
    if (L.cueFrom && L.cueFrom.id !== id) L.cueFrom = null;
    if (L.state === 'playing' || L.state === 'paused') { L.nextId = id === L.currentId ? null : id; preload = { deck: null, id: null, promise: null }; toast(`Next: ${label(t)}`); }
    else { L.standbyId = id; if (L.state === 'idle' || L.state === 'ended') L.state = 'standby'; toast(`Standing by: ${label(t)}. Press GO.`); }
    renderTransport(); renderLists(); pushStatus(true);
  }
  // Restart (R): while a song plays, jump back to its start and keep going (a quick dip so there's no click).
  // When nothing is playing, stand the song that just played by again, so GO plays it once more.
  function restart() {
    const L = S.live;
    if ((L.state === 'playing' || L.state === 'paused') && active && active.track && !L.busy) {
      const t = active.track, deck = active, wasPaused = L.state === 'paused';
      if (L.xfade) finishXfade(L.xfade.from);
      L.fadingOut = false;
      const go = () => {
        deck.el.currentTime = effStart(t);
        L.lastPos = effStart(t); L.lastCue = null; stall.t = L.lastPos; stall.at = performance.now();
        preload = { deck: null, id: null, promise: null };
        if (!wasPaused) deck.fade(1, 0.12);
        renderTransport(); pushStatus(true);
      };
      if (wasPaused) { deck.fader.gain.value = 1; go(); }
      else { deck.fade(0, 0.06); setTimeout(safe(go), 70); }
      log('restart', label(t));
      toast(`Restarted “${label(t)}” from the top.`);
      return;
    }
    if (L.cueFrom) { L.cueFrom = null; renderTransport(); toast('GO will start the song from the top.'); return; }
    const t = byId(L.lastId) || byId(L.standbyId);
    if (!t) { toast('Nothing has played yet. Click a song and choose "Play this again", or press GO.'); return; }
    cueNext(t.id);
  }
  // Reset show: every song back to "not played", standing by on the first one.
  async function resetShow() {
    const L = S.live;
    if (L.state === 'playing' || L.state === 'paused') { toast('Stop the music first, then reset the show.'); return; }
    if (L.played.size && !(await ask('Mark every song as not played and stand by on the first one?', 'Reset show'))) return;
    L.played = new Set(); L.lastId = null; L.nextId = null; L.lastCue = null; L.cueFrom = null;
    const first = firstTrack();
    L.standbyId = first ? first.id : null;
    setState(first ? 'standby' : 'idle');
    renderInspector();
    toast(first ? `Show reset. Standing by on “${label(first)}”.` : 'Show reset.');
    log('reset show');
  }
  function deckError(deck, err) {
    log('deck error', deck.name, deck.url, err && err.code);
    if (deck === active && S.live.state === 'playing') {
      // Try once to carry on from the same place; if that fails, stand by on the next song.
      const t = deck.track, pos = deck.time;
      if (!deck._retried) {
        deck._retried = true;
        banner('deck', `Playback problem on “${label(t)}”. Trying to carry on…`);
        loadDeck(deck, t, pos).then(() => deck.play(1, 0.2)).then(() => { deck._retried = false; unbanner('deck'); }).catch(() => { banner('deck', `“${label(t)}” stopped: the file couldn't be read. Standing by on the next song.`); endOf(t); });
      }
    }
  }

  /* ---------- the clock: transitions, cues, stalls ---------- */
  const stall = { t: 0, at: 0, warned: false };
  function tick() {
    const L = S.live;
    if (L.state !== 'playing' || !active || !active.track || L.busy) return;
    const t = active.track, pos = active.time, end = effEnd(t), left = end - pos;
    // cues crossed since the last tick
    if (pos >= L.lastPos && pos - L.lastPos < 1.5) {
      for (const c of t.cues) if (c.t > L.lastPos && c.t <= pos) fireCue(t, c);
    }
    L.lastPos = pos;
    // stall watchdog: the clock should move while playing
    const nowMs = performance.now();
    if (Math.abs(pos - stall.t) > 0.001) { stall.t = pos; stall.at = nowMs; if (stall.warned) { stall.warned = false; unbanner('stall'); } }
    else if (nowMs - stall.at > 1500 && !active.el.paused) {
      if (!stall.warned) { stall.warned = true; log('stall', label(t), pos); banner('stall', `“${label(t)}” seems stuck at ${fmt(pos)}. Trying to restart it…`); active.el.play().catch(() => {}); }
      if (nowMs - stall.at > 5000) { stall.at = nowMs; active.el.currentTime = pos + 0.05; active.el.play().catch(() => {}); }
    }
    // The song's own fade out: the level follows how far it is from its end, so a pause, or a jump back while paused,
    // can't leave it quiet. Fade out (Esc) and crossfades take over from wherever it has got to.
    const fo = +t.fadeOut || 0;
    if ((fo > 0 || active._tail < 1) && !L.fadingOut && !L.xfade) {
      const lvl = fo > 0 && left < fo ? clamp(left / fo, 0, 1) : 1;
      if (Math.abs(lvl - (active._tail == null ? 1 : active._tail)) > 0.004) { active._tail = lvl; E.ramp(active.fader.gain, lvl, 0.06); }
    }
    if (L.fadingOut || L.xfade) { if (left <= 0.02 || active.el.ended) { if (!L.xfade) endOf(t); } return; }
    let next = nextAfter(t.id);
    // If the next song just failed to load, don't keep retrying 40 times a second: let this song finish and stand by.
    const nextFailed = next && L.failed && L.failed.id === next.id && Date.now() - L.failed.at < 60000;
    // get the next song ready on the other deck
    const preWait = next && L.preFail && L.preFail.id === next.id && Date.now() - L.preFail.at < 5000; // a failed preload is retried every 5 s, not every tick
    if (next && !nextFailed && !preWait && (preload.id !== next.id) && left < 45 && !L.xfade) {
      const d = freeDeck();
      if (d && d !== active) { const p = loadDeck(d, next, effStart(next)); p.catch(err => { log('preload failed', next.name, err.message); L.preFail = { id: next.id, at: Date.now() }; preload = { deck: null, id: null, promise: null }; }); preload = { deck: d, id: next.id, promise: p }; }
    }
    if (nextFailed) next = null;
    if (next && breakAfter(t.id)) { /* an intermission comes first: the song plays to its end, then the break starts */ }
    else if (next && t.transition === 'crossfade') {
      const xf = clamp(+t.xfade || 5, 0.5, Math.max(0.5, effLen(next) / 2));
      if (left <= xf) { startTrack(next, { xfade: Math.max(0.3, left) }); return; }
    } else if (next && t.transition === 'straight') {
      if (left <= 0.045 || active.el.ended) { startTrack(next, { fadeIn: +next.fadeIn || 0 }); return; }
    }
    if (left <= 0.02 || active.el.ended) {
      if (t.endAt > 0 && !active.el.ended) active.stop(0.04); // a set end point: tiny fade, no click
      endOf(t);
    }
  }
  function fireCue(t, c) {
    S.live.lastCue = { trackId: t.id, cue: c, at: Date.now() };
    const box = $('cueNowBox'); box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
    box.style.setProperty('--cue', `var(--c-${c.type})`);
    renderCues(); pushStatus(true);
  }

  /* ---------- show remaining ---------- */
  function showRemaining() {
    const L = S.live; let total = 0, t = null;
    if ((L.state === 'playing' || L.state === 'paused') && active && active.track) { t = active.track; total += Math.max(0, effEnd(t) - active.time); }
    else { t = byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null); if (!t) return 0; total += effLen(t) - fromOffset(t); }
    if (!((L.state === 'playing' || L.state === 'paused') && active) && L.inBreak) total += Math.max(0, S.phones.intermissionEnds - Date.now()) / 1000;
    const seen = new Set([t.id]);
    let cur = t, n = nextAfter(t.id);
    while (n && !seen.has(n.id)) {
      seen.add(n.id); total += effLen(n);
      const brk = breakAfter(cur.id);
      if (brk) total += brk.minutes * 60;
      else if (cur.transition === 'crossfade') total -= Math.min(+cur.xfade || 0, effLen(n) / 2);
      cur = n; n = nextAfter(n.id); if (S.live.nextId && n && n.id === S.live.nextId) n = null; // the "next" override only applies once
    }
    return Math.max(0, total);
  }

  /* ---------- current / next cue ---------- */
  function cueInfo() {
    const L = S.live;
    const cur = active && (L.state === 'playing' || L.state === 'paused') ? active.track : null;
    const pos = cur ? active.time : 0;
    let nextCue = null, nextIn = null, nextTrack = null;
    if (cur) {
      const c = cur.cues.filter(c => c.t > pos).sort((a, b) => a.t - b.t)[0];
      if (c) { nextCue = c; nextIn = c.t - pos; nextTrack = cur; }
      else {
        const nx = nextAfter(cur.id);
        const c2 = nx && nx.cues.slice().sort((a, b) => a.t - b.t).find(c => c.t >= effStart(nx));
        if (c2) { nextCue = c2; nextTrack = nx; nextIn = cur.transition === 'stop' ? null : (effEnd(cur) - pos) + (c2.t - effStart(nx)) - (cur.transition === 'crossfade' ? +cur.xfade || 0 : 0); }
      }
    } else {
      const sb = byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null);
      const c = sb && sb.cues.slice().sort((a, b) => a.t - b.t).find(c => c.t >= effStart(sb) + fromOffset(sb));
      if (c) { nextCue = c; nextTrack = sb; nextIn = null; }
    }
    const upcoming = cur ? cur.cues.filter(c => c.t > pos).sort((a, b) => a.t - b.t).slice(0, 8) : [];
    return { cur, pos, nextCue, nextIn, nextTrack, upcoming };
  }

  /* ---------- rendering: playlist ---------- */
  const TR = { stop: 'Wait for GO', straight: 'Straight on', crossfade: 'Crossfade' };
  const TRS = { stop: 'wait', straight: 'straight', crossfade: 'xfade' };
  const TRI = { stop: 'square', straight: 'arrow-right', crossfade: 'arrow-right-left' };
  let renderSoon = 0;
  function renderListsSoon() { if (!renderSoon) renderSoon = requestAnimationFrame(() => { renderSoon = 0; renderLists(); }); }
  function renderLists() {
    const L = S.live, list = $('plist');
    const nextT = L.state === 'playing' || L.state === 'paused' ? nextAfter(L.currentId) : null;
    let n = 0;
    const rows = tracks().map(t => {
      if (t.enabled) n++;
      const cls = ['row'];
      if (t.id === S.selectedId) cls.push('sel');
      let mark = null;
      if (t.id === L.currentId && (L.state === 'playing' || L.state === 'paused')) { cls.push('playing'); mark = L.state === 'paused' ? 'pause' : 'play'; }
      else if (t.id === L.standbyId && L.state === 'standby') { cls.push('standby'); mark = 'circle-dot'; }
      else if (nextT && t.id === nextT.id) cls.push('next');
      else if (L.played.has(t.id)) { cls.push('done'); mark = 'check'; }
      if (!t.enabled) cls.push('off');
      if (t.missing || (t.anError && !t.duration) || cantShow(t)) cls.push('bad');
      const g = t.an ? `${gainFor(t) >= 0 ? '+' : ''}${gainFor(t).toFixed(1)} dB` : t.anError ? '!' : '…';
      return h('li', { class: cls.join(' '), 'data-id': t.id, draggable: 'true', title: t.path },
        h('span', { class: 'n' }, mark ? icon(mark, 'mark') : null, t.enabled ? String(n) : '–'),
        h('span', { class: 't1' }, label(t), t.type === 'video' ? h('span', { class: 'badge v', style: 'margin-left:6px' }, icon('film'), 'VIDEO') : null, cantShow(t) ? h('span', { class: 'badge', style: 'margin-left:6px;color:var(--warn)', title: `This is ${CODEC_NAMES[t.vcodec] || t.vcodec} video, which this computer can't play. Convert it in Preflight.` }, "CAN'T PLAY") : null, t.missing ? h('span', { class: 'badge', style: 'margin-left:6px;color:var(--warn)' }, 'MISSING') : null,
          t.processed ? h('span', { class: 'badge fxdone', style: 'margin-left:6px', title: `The SI Music Editor already put ${SIProcessed.describe(t.processed)} into this song, so this app turns its own off while it plays.` }, 'FX IN SONG') : null,
          t.cues && t.cues.length ? h('span', { class: 'badge cq', title: `${t.cues.length} cue${t.cues.length === 1 ? '' : 's'}: ` + [...t.cues].sort((a, b) => a.t - b.t).slice(0, 8).map(c => `${fmt(c.t)} ${c.text || CT[c.type]}`).join(', ') + (t.cues.length > 8 ? '…' : '') }, icon('flag'), String(t.cues.length)) : null),
        h('span', { class: 't2' }, t.dance ? t.title : (t.cls || t.name)),
        h('span', { class: 'meta' }, h('span', { class: 'len' }, h('b', { class: 'eta', 'data-eta': t.id, title: 'Estimated clock time this song starts, if the show runs straight through from now' }), fmt(effLen(t))), h('span', { class: 'tr' }, TRI[t.transition] ? icon(TRI[t.transition]) : null, TRS[t.transition] || ''), h('span', { title: 'Volume change to even it out' }, g)),
        cls.includes('playing') ? h('i', { class: 'prog', id: 'rowProg', 'aria-hidden': 'true' }) : null);
    });
    // intermission markers go right after their song
    const withBreaks = [];
    rows.forEach((row, i) => {
      withBreaks.push(row);
      const b = breakAfter(tracks()[i].id); if (!b) return;
      const on = L.inBreak === b.id, left = on ? Math.max(0, (S.phones.intermissionEnds - Date.now()) / 1000) : 0;
      withBreaks.push(h('li', { class: 'brk' + (on ? ' on' : ''), 'data-brk': b.id, title: 'Intermission: when the song above ends, pre-show music plays and the timer starts. GO carries on with the show. Right-click to change.' },
        h('span', { class: 'bi' }, icon('coffee')), h('span', { class: 'bt' }, b.message || 'Intermission'), h('span', { class: 'bm', 'data-brkleft': on ? '1' : null }, on ? fmt(left) : `${b.minutes} min`)));
    });
    if (S.settings.showMode) withBreaks.forEach(r => r.classList.contains('row') && r.setAttribute('draggable', 'false'));
    list.replaceChildren(...withBreaks);
    renderEtas();
    $('showCount').textContent = enabled().length;
    const tot = enabled().reduce((a, t) => a + effLen(t), 0);
    $('showTotal').textContent = enabled().length ? `${enabled().length} songs · ${fmt(tot)}` : '';
    // filler
    const fl = $('flist');
    fl.replaceChildren(...S.show.filler.map((t, i) => h('li', { class: 'row' + (fillerState.id === t.id && fillerState.playing ? ' playing' : '') + (fillerState.sel === t.id ? ' sel' : '') + (t.missing ? ' bad' : ''), 'data-id': t.id, draggable: 'true', title: t.path },
      h('span', { class: 'n' }, i + 1), h('span', { class: 't1' }, t.title), h('span', { class: 't2' }, t.name),
      h('span', { class: 'meta' }, h('span', null, fmt(t.duration || (t.an && t.an.duration) || 0)), h('button', { class: 'xbtn', title: 'Remove', 'data-a': 'del' }, '×')))));
    $('fillCount').textContent = S.show.filler.length;
    $('fillLoop').checked = !!S.show.fillerOpts.loop; $('fillShuffle').checked = !!S.show.fillerOpts.shuffle;
  }

  // Estimated clock time each upcoming song starts, if the show carries on from now with no waiting:
  // the rest of the current song, then each song's length in order (less any crossfade overlap).
  function etaTimes() {
    const L = S.live, out = new Map();
    const playing = active && active.track && (L.state === 'playing' || L.state === 'paused');
    let cur = playing ? active.track : (byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null));
    if (!cur) return out;
    const breakLeft = !playing && L.inBreak ? Math.max(0, S.phones.intermissionEnds - Date.now()) : 0; // standing by during an intermission
    let cursor = Date.now() + breakLeft + (playing ? Math.max(0, effEnd(cur) - active.time) : effLen(cur) - fromOffset(cur)) * 1000;
    if (!playing) out.set(cur.id, Date.now() + breakLeft);
    const seen = new Set([cur.id]);
    let n = nextAfter(cur.id);
    while (n && !seen.has(n.id)) {
      seen.add(n.id);
      const brk = breakAfter(cur.id);
      if (brk) cursor += brk.minutes * 60000;
      const start = cursor - (!brk && cur.transition === 'crossfade' ? Math.min(+cur.xfade || 0, effLen(n) / 2) * 1000 : 0);
      out.set(n.id, start);
      cursor = start + effLen(n) * 1000;
      cur = n; n = nextAfter(n.id);
      if (L.nextId && n && n.id === L.nextId) n = null; // "play this next" only applies once
    }
    return out;
  }
  const clockTxt = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function renderEtas() {
    const times = etaTimes();
    document.querySelectorAll('#plist [data-eta]').forEach(el => { const at = times.get(el.dataset.eta); const v = at ? clockTxt(at) : ''; if (el.textContent !== v) el.textContent = v; });
  }
  setInterval(safe(renderEtas), 5000);

  /* ---------- rendering: inspector ---------- */
  const sel = () => byId(S.selectedId);
  function renderInspector() {
    const t = sel();
    $('inspEmpty').hidden = !!t; $('inspBody').hidden = !t;
    if (!t) return;
    $('iHead').textContent = `Song ${t.enabled ? numberOf(t) : '(not in show)'}`;
    $('iCueNext').textContent = S.live.played.has(t.id) && t.id !== S.live.currentId ? 'Play this again' : 'Play this next';
    // Just the file name; the full path is in the tooltip (and the folder, shortened, after it).
    const parts = String(t.path || '').split(/[\\/]/), fname = parts.pop(), dir = parts.slice(-2).join('/');
    $('iFile').title = t.path + (t.missing ? '  (missing)' : '');
    $('iFileName').textContent = fname + (t.missing ? '  (missing)' : '');
    $('iFileDir').textContent = dir ? ` · in …/${dir}` : '';
    const setv = (id, v) => { const el = $(id); if (document.activeElement !== el) el.value = v; };
    setv('iDance', t.dance); setv('iTitle', t.title); setv('iClass', t.cls); setv('iNotes', t.notes);
    $('iTrans').value = t.transition; setv('iXfade', t.xfade); $('iXfade').disabled = t.transition !== 'crossfade';
    setv('iStart', t.startAt ? fmt(t.startAt, true) : ''); setv('iEnd', t.endAt ? fmt(t.endAt, true) : ''); setv('iTrim', t.trimDb);
    setv('iFadeIn', +t.fadeIn ? t.fadeIn : ''); setv('iFadeOut', +t.fadeOut ? t.fadeOut : '');
    $('iShowProps').checked = t.showProps !== false; $('iEnabled').checked = t.enabled;
    $('iLufs').textContent = t.an ? `Measured ${t.an.lufs} LUFS, peak ${t.an.peak} dBFS · plays at ${gainFor(t) >= 0 ? '+' : ''}${gainFor(t).toFixed(1)} dB · ${fmt(t.duration)}` : (t.anError || 'Measuring loudness…');
    renderCues();
    $('iProps').replaceChildren(...t.props.map(p => h('li', { class: 'prow' },
      h('input', { type: 'text', value: p.text, 'aria-label': 'Prop', oninput: e => { p.text = e.target.value; changed(); renderPropsBox(); } }),
      h('button', { class: 'xbtn', title: 'Remove prop', onclick: () => { t.props = t.props.filter(x => x !== p); changed(); renderInspector(); renderPropsBox(); } }, '×'))));
  }
  function renderCues() {
    const t = sel(); if (!t) return;
    const L = S.live, isCur = active && active.track === t && (L.state === 'playing' || L.state === 'paused'), pos = isCur ? active.time : -1;
    t.cues.sort((a, b) => a.t - b.t);
    const live = L.lastCue && L.lastCue.trackId === t.id ? L.lastCue.cue : null;
    const focusedCue = document.activeElement && document.activeElement.closest && document.activeElement.closest('.cue');
    if (focusedCue && $('iCues').contains(focusedCue)) return; // don't rebuild under the typist
    $('iCues').replaceChildren(...t.cues.map(c => h('li', { class: 'cue' + (isCur && c.t <= pos ? ' past' : '') + (c === live ? ' live' : ''), style: `border-left-color:var(--c-${c.type})` },
      h('input', { type: 'text', class: 'mono', value: fmt(c.t, true), 'aria-label': 'Cue time', onchange: e => { const v = parseTime(e.target.value); if (!isNaN(v)) { c.t = clamp(v, 0, t.duration || 36000); changed(); } renderCues(); } }),
      h('select', { 'aria-label': 'Cue type', onchange: e => { c.type = e.target.value; changed(); renderCues(); } },
        ...['light', 'prop', 'spot', 'sound', 'stage', 'note'].map(v => h('option', { value: v, selected: v === c.type }, CT[v]))),
      h('input', { type: 'text', class: 'cue-text', value: c.text, placeholder: 'What to call', 'aria-label': 'Cue text', oninput: e => { c.text = e.target.value; changed(); } }),
      h('button', { class: 'xbtn', title: 'Delete cue', onclick: () => { t.cues = t.cues.filter(x => x !== c); changed(); renderCues(); } }, '×'))));
    if (!t.cues.length) $('iCues').append(h('li', { class: 'muted' }, 'No cues yet. Press C during the song, or "+ Cue at playhead".'));
  }
  const CT = { light: 'Lighting', prop: 'Props', spot: 'Spots', sound: 'Sound', stage: 'Stage', note: 'Note' };
  // Adds a cue at the exact time (the moment C was pressed), then opens the New cue box to type what to call.
  function addCue(t, at) {
    if (!t) return;
    const c = { id: uid(), t: Math.round(at * 10) / 10, type: $('cueType').value, text: '' };
    t.cues.push(c); changed();
    if (S.selectedId !== t.id) { S.selectedId = t.id; renderLists(); }
    renderInspector();
    openCuePop(t, c);
  }
  let cuePop = null; // { t, c }
  const CUE_TYPES = ['light', 'prop', 'spot', 'sound', 'stage', 'note'];
  function openCuePop(t, c) {
    if (cuePop && cuePop.c !== c) closeCuePop(true);
    cuePop = { t, c };
    $('cpTime').textContent = fmt(c.t, true);
    $('cpSong').textContent = label(t);
    $('cpText').value = c.text;
    renderCueTypes();
    const d = $('dlgCue');
    if (!d.open) d.show();
    $('cpText').focus();
    requestAnimationFrame(() => { if (cuePop && document.activeElement !== $('cpText')) $('cpText').focus(); });
  }
  function renderCueTypes() {
    if (!cuePop) return;
    $('cpTypes').replaceChildren(...CUE_TYPES.map(v => h('button', { type: 'button', role: 'radio', 'aria-checked': String(cuePop.c.type === v), style: `--ct:var(--c-${v})`, tabindex: '-1',
      onmousedown: e => e.preventDefault(), // keep typing in the text box
      onclick: () => setCuePopType(v) }, CT[v])));
  }
  function setCuePopType(v) {
    if (!cuePop) return;
    cuePop.c.type = v; $('cueType').value = v; changed(); renderCueTypes(); renderCues();
  }
  // keep = save what was typed; otherwise (Esc / Cancel) the new cue is removed.
  function closeCuePop(keep) {
    const d = $('dlgCue');
    if (!cuePop) { if (d.open) d.close(); return; }
    const { t, c } = cuePop;
    cuePop = null;
    if (d.open) d.close();
    if (keep) { c.text = $('cpText').value.trim(); toast(c.text ? `Cue saved at ${fmt(c.t, true)}: ${c.text}` : `Cue saved at ${fmt(c.t, true)} with no text. You can type it in the song details.`); }
    else { t.cues = t.cues.filter(x => x !== c); toast('Cue cancelled.'); }
    changed(); renderInspector();
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#dlgCue')) document.activeElement.blur();
  }
  on('cpText', 'input', e => { if (cuePop) { cuePop.c.text = e.target.value; changed(); renderCues(); } });
  on('cpText', 'keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); closeCuePop(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCuePop(false); }
    else if (e.key === 'Tab' && cuePop) { e.preventDefault(); const i = CUE_TYPES.indexOf(cuePop.c.type); setCuePopType(CUE_TYPES[(i + (e.shiftKey ? CUE_TYPES.length - 1 : 1)) % CUE_TYPES.length]); }
  });
  on('cpSave', 'click', () => closeCuePop(true));
  on('cpCancel', 'click', () => closeCuePop(false));
  // Clicking somewhere else in the app saves the cue as typed so far.
  document.addEventListener('mousedown', e => { if (cuePop && !e.target.closest('#dlgCue')) closeCuePop(true); }, true);

  /* ---------- rendering: transport + now ---------- */
  const STATE_TXT = { idle: 'Not started', standby: 'Standing by', playing: 'Playing', paused: 'Paused', ended: 'Show over' };
  function renderTransport() {
    const L = S.live;
    $('stateChip').textContent = L.fadingOut ? 'Fading out' : STATE_TXT[L.state];
    $('stateChip').className = 'state ' + L.state;
    $('nowPanel').className = 'now panel st-' + (L.fadingOut ? 'playing' : L.state);
    const sb = byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null);
    const go = $('bGo');
    const ready = (L.state === 'standby' || L.state === 'idle' || L.state === 'paused') && (sb || L.state === 'paused');
    go.classList.toggle('ready', !!ready && !L.busy);
    go.classList.toggle('busy', L.state === 'playing' || L.busy);
    // GO says what it will do: the song it starts, or why it won't do anything right now.
    const nxGo = L.state === 'playing' && active && active.track ? nextAfter(active.track.id) : null;
    $('goSub').textContent = L.state === 'paused' ? 'Resume' : L.breakPending && !L.inBreak && L.state !== 'playing' ? 'Start the intermission' : L.state === 'playing' ? (nxGo ? `Playing · next: ${label(nxGo)}` : 'Playing the last song') : sb ? (fromOffset(sb) ? `From ${fmt(fromOffset(sb))} · ${label(sb)}` : `#${numberOf(sb)} ${label(sb)}`) : (L.state === 'ended' ? 'Show over' : 'Nothing standing by');
    go.classList.toggle('idle', !ready && L.state !== 'playing' && !L.busy);
    go.title = ready ? `GO (Space): ${L.state === 'paused' ? 'resume' : 'start ' + (sb ? label(sb) : '')}` : L.state === 'playing' ? 'GO does nothing while a song plays. F fades into the next song, Esc fades out.' : 'Nothing to start. Click a song and choose Play this next.';
    $('pauseIc').setAttribute('href', L.state === 'paused' ? '#i-play' : '#i-pause');
    $('pauseTxt').textContent = L.state === 'paused' ? 'Resume' : 'Pause';
    const cur = active && active.track && (L.state === 'playing' || L.state === 'paused') ? active.track : sb;
    document.querySelectorAll('#segTrans button').forEach(b => b.setAttribute('aria-checked', String(!!cur && cur.transition === b.dataset.v)));
    renderNowText();
  }
  function renderNowText() {
    const L = S.live;
    const playing = active && active.track && (L.state === 'playing' || L.state === 'paused');
    const t = playing ? active.track : (byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null));
    $('nowDance').textContent = t ? label(t) : (L.state === 'ended' ? 'That was the last song' : tracks().length ? 'Nothing standing by' : 'Add songs to start');
    $('nowTitle').textContent = t ? [t.dance ? t.title : '', t.cls].filter(Boolean).join(' · ') : '';
    $('nowNum').textContent = t && t.enabled ? `#${numberOf(t)} of ${enabled().length}` : '';
    $('nowTrans').textContent = t ? (breakAfter(t.id) ? `then: ${t.transition === 'stop' ? 'Wait for GO, then ' : ''}intermission (${breakAfter(t.id).minutes} min)` : `then: ${TR[t.transition]}${t.transition === 'crossfade' ? ` ${t.xfade}s` : ''}`) : '';
    const nx = playing ? nextAfter(t.id) : (t ? nextAfter(t.id) : null);
    const showNext = playing ? nx : t;
    // "Up next": while playing, the song after this one; while standing by, the one that GO starts.
    $('nextDance').textContent = (playing ? nx : t) ? label(playing ? nx : t) : '–';
    const ref = playing ? nx : t;
    $('nextInfo').textContent = ref ? [ref.dance ? ref.title : '', ref.cls].filter(Boolean).join(' · ') : (playing ? 'This is the last song' : '');
    $('nextHow').textContent = ref ? (playing ? (breakAfter(t.id) ? 'after the intermission' : t.transition === 'stop' ? 'starts on GO' : t.transition === 'straight' ? 'plays straight on' : `crossfades in ${t.xfade}s`) : 'press GO to start') : '';
    $('nextHow').hidden = !ref;
    const eta = ref ? etaTimes().get(ref.id) : null;
    $('nextMeta').textContent = ref ? [`#${numberOf(ref)}`, fmt(effLen(ref)), eta ? `about ${clockTxt(eta)}` : ''].filter(Boolean).join(' · ') : '';
    const notes = (el, tr) => { const v = tr && String(tr.notes || '').trim(); el.hidden = !v; el.querySelector('span').textContent = v || ''; };
    notes($('nextNotes'), ref);
    const cur = playing ? t : null;
    notes($('nowNotes'), cur);
    $('nowCls').textContent = cur ? [`#${numberOf(cur)}`, label(cur)].join(' ') : 'nothing playing';
    $('nowEmpty').hidden = !!cur; $('nowProps').hidden = !cur;
    renderPropsBox(playing ? t : null, playing ? nx : showNext);
  }
  function renderPropsBox(cur, nx) {
    if (cur === undefined) { const L = S.live; const playing = active && active.track && (L.state === 'playing' || L.state === 'paused'); cur = playing ? active.track : null; nx = playing ? nextAfter(cur.id) : (byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null)); }
    const li = t => !t ? [h('li', { class: 'muted' }, '–')] : (t.showProps === false ? [h('li', { class: 'muted' }, 'Hidden')] : t.props.filter(p => p.text.trim()).length ? t.props.filter(p => p.text.trim()).map(p => h('li', null, p.text)) : [h('li', { class: 'muted' }, 'None')]);
    $('propsNow').replaceChildren(...li(cur)); $('propsNext').replaceChildren(...li(nx));
  }

  /* ---------- frame loop: timers, waveform, cue countdown, meters ---------- */
  // On-screen numbers (timers, cue countdowns, clock) run on their own 10-a-second timer, not on screen
  // redraws: Windows stops redraws when it thinks the window is covered, and the numbers must keep moving.
  // Each part is separate, so a problem in one can't freeze the others.
  const setTxt = (id, v) => { const el = $(id); if (el._t !== v) { el._t = v; el.textContent = v; } };
  let intermissionToasted = 0;
  // Where a dance from a .dance file is at song time s: "Chorus · 8-count 12 · 5" (its counts, see DANCE-FORMAT.md).
  /** Where song time s falls in a .dance's counts: beat index, 8-count, count and section index (-1 before count 1). */
  function countPos(c, s) {
    let b;
    if (c.beats && c.beats.length > 1) {
      const B = c.beats, n = B.length;
      if (s <= B[0]) b = (s - B[0]) / (B[1] - B[0]); else if (s >= B[n - 1]) b = n - 1 + (s - B[n - 1]) / (B[n - 1] - B[n - 2]);
      else { let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (B[m] <= s) lo = m; else hi = m; } b = lo + (s - B[lo]) / (B[lo + 1] - B[lo]); }
    } else b = (s - c.offset) * c.bpm / 60;
    if (b < 0) return null;
    const bi = Math.floor(b + 1e-6), eight = Math.floor(bi / c.phrase) + 1, count = bi % c.phrase + 1;
    let si = -1; (c.sections || []).forEach((x, i) => { if (x.start <= eight) si = i; });
    return { bi, eight, count, si, sec: si >= 0 ? c.sections[si] : null };
  }
  function countText(c, s) {
    const p = countPos(c, s);
    if (!p) return 'before count 1';
    return `${p.sec ? p.sec.name + ' · ' : ''}8-count ${p.eight} · ${p.count}`;
  }
  function updateText() {
    const L = S.live;
    const playing = active && active.track && (L.state === 'playing' || L.state === 'paused');
    const t = playing ? active.track : null;
    const part = (name, fn) => { try { fn(); } catch (err) { if (!part.logged) { part.logged = true; log('display error', name, String(err)); } } };
    part('timers', () => {
      const sbT = byId(L.standbyId);
      const pos = t ? active.time - effStart(t) : (sbT ? fromOffset(sbT) : 0), left = t ? effEnd(t) - active.time : (sbT ? effLen(sbT) - fromOffset(sbT) : 0);
      setTxt('tElapsed', fmt(pos));
      setTxt('tLeft', fmt(left));
      const big = $('tLeft').parentElement; big.classList.toggle('amber', !!t && left < 30 && left >= 10); big.classList.toggle('red', !!t && left < 10);
      const rem = showRemaining(); setTxt('tShow', fmt(rem));
      setTxt('tEnds', rem > 0 ? new Date(Date.now() + rem * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '–');
    });
    part('counts', () => {
      const c = t && t.counts, el = $('nowCount'); el.hidden = !c;
      if (c) setTxt('nowCount', countText(c, active.time));
    });
    part('cues', () => {
      const ci = cueInfo();
      const lc = L.lastCue && (!t || L.lastCue.trackId === t.id) ? L.lastCue.cue : null;
      setCueText($('cueNow'), lc);
      setCueText($('cueNext'), ci.nextCue, ci.nextTrack && t && ci.nextTrack !== t ? `${label(ci.nextTrack)}: ` : (!t && ci.nextTrack ? `${label(ci.nextTrack)}: ` : ''));
      let when = '';
      if (ci.nextIn != null) when = `in ${fmt(ci.nextIn, ci.nextIn < 10)}`;
      else if (ci.nextCue && t) when = `after GO · this song ends in ${fmt(effEnd(t) - active.time)}`; // next song waits for GO
      else if (ci.nextCue) { const nt = ci.nextTrack; when = `${fmt(Math.max(0, ci.nextCue.t - effStart(nt) - fromOffset(nt)))} after GO`; }
      setTxt('cueNextIn', when);
      $('cueNextBox').classList.toggle('warnsoon', ci.nextIn != null && ci.nextIn <= S.settings.cueWarn);
      $('cueNextBox').style.borderLeftColor = ci.nextCue ? `var(--c-${ci.nextCue.type})` : '';
      $('cueNowBox').style.borderLeftColor = lc ? `var(--c-${lc.type})` : '';
      // No cues in this song or the next: the two cue boxes would only say "–", so they step aside.
      const noCues = !lc && !ci.nextCue && !(t && t.cues && t.cues.length);
      if ($('cueBar').hidden !== noCues) { $('cueBar').hidden = noCues; waveKey = ''; }
    });
    part('cuelist', renderNowCues);
    part('rowprog', () => {
      const bar = $('rowProg'); if (!bar || !t) return;
      const p = clamp((active.time - effStart(t)) / Math.max(0.1, effLen(t)), 0, 1), v = (p * 100).toFixed(1) + '%';
      if (bar._v !== v) { bar._v = v; bar.style.width = v; }
    });
    part('clock', () => { setTxt('clock', new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })); });
    part('intermission', () => {
      if (!S.phones.intermissionEnds) return;
      const s = (S.phones.intermissionEnds - Date.now()) / 1000;
      $('intLeft').textContent = s > 0 ? fmt(s) : '0:00';
      const bl = document.querySelector('#plist [data-brkleft]'); if (bl) bl.textContent = s > 0 ? fmt(s) : '0:00';
      if (s <= 0 && intermissionToasted !== S.phones.intermissionEnds) { intermissionToasted = S.phones.intermissionEnds; toast('Intermission timer is up.'); }
    });
    part('filler', renderFillerStrip);
    part('hot', hotProgress);
  }
  // Screen redraws: just the waveform and meters (they only matter while the window is visible anyway).
  let frameN = 0;
  function frame() {
    requestAnimationFrame(frame);
    frameN++;
    try { drawWave(); } catch (err) { if (frameN % 300 === 0) log('waveform error', String(err)); }
    try { waveFx(); } catch (err) { if (frameN % 300 === 0) log('waveform stars error', String(err)); }
    try { if (frameN % 2 === 0) drawMeters(); } catch (err) { if (frameN % 300 === 0) log('meter error', String(err)); }
    try { if (frameN % 3 === 1) drawSpectrum(); } catch (err) { if (frameN % 300 === 0) log('spectrum error', String(err)); }
    try { if (frameN % 2 === 1) drawScope(); } catch (err) { if (frameN % 300 === 0) log('scope error', String(err)); }
  }
  // This number: every cue in the playing song. Passed ones dimmed with a tick, the one that just fired
  // highlighted, the coming ones counting down; the list keeps the next cue in view.
  function renderNowCues() {
    const L = S.live, t = active && active.track && (L.state === 'playing' || L.state === 'paused') ? active.track : null;
    const box = $('nowCues'), cues = t ? [...t.cues].sort((a, b) => a.t - b.t) : [];
    box.hidden = !cues.length;
    if (!cues.length) { box._key = ''; return; }
    const pos = active.time, live = L.lastCue && L.lastCue.trackId === t.id ? L.lastCue.cue : null;
    const key = t.id + '|' + cues.map(c => c.id + c.t + c.type + c.text).join(',');
    if (box._key !== key) {
      box._key = key;
      box.replaceChildren(...cues.map(c => h('li', { 'data-cue': c.id, style: `--ct:var(--c-${c.type})` },
        h('span', { class: 'cl-when mono' }), h('span', { class: 'ctype', style: `background:var(--c-${c.type})` }, CT[c.type]), h('span', { class: 'cl-text' }, c.text || '(no text)'))));
    }
    let nextLi = null;
    [...box.children].forEach((li, i) => {
      const c = cues[i], past = c.t <= pos + 0.02, isLive = c === live || (live && live.id === c.id), dt = c.t - pos;
      const st = isLive ? 'live' : past ? 'past' : !nextLi ? 'next' : 'later';
      if (st === 'next') nextLi = li;
      if (li._st !== st) { li._st = st; li.className = st; li.querySelector('.cl-when').replaceChildren(past ? icon('check') : ''); }
      if (!past) { const v = dt < 10 ? `in ${fmt(dt, true)}` : `in ${fmt(dt)}`; const w = li.querySelector('.cl-when'); if (w._v !== v) { w._v = v; w.textContent = v; } }
      else li.querySelector('.cl-when')._v = '';
      li.classList.toggle('soon', st === 'next' && dt <= S.settings.cueWarn);
    });
    const target = nextLi || box.lastElementChild, card = $('propsBox');
    if (target && box._shown !== target) {
      box._shown = target;
      const cr = card.getBoundingClientRect(), tr = target.getBoundingClientRect();
      const prev = target.previousElementSibling, anchor = prev ? prev.getBoundingClientRect().top : tr.top;
      card.scrollTo({ top: Math.max(0, card.scrollTop + anchor - cr.top - 34), behavior: 'smooth' }); // the next cue near the top, the one before it just above
    }
  }
  function setCueText(el, c, prefix = '') {
    const key = c ? prefix + c.id + c.text + c.type : '';
    if (el._key === key) return; el._key = key;
    el.replaceChildren(...(c ? [h('span', { class: 'ctype', style: `background:var(--c-${c.type})` }, CT[c.type]), prefix, c.text || '(no text)'] : ['–']));
  }

  // Waveform: the playing song, or the one standing by, or the selected one.
  const wave = $('wave'); const wctx = wave.getContext('2d');
  const peakCache = new Map();
  let waveCache = { key: '', img: null };
  function waveTrack() {
    const L = S.live;
    if (active && active.track && (L.state === 'playing' || L.state === 'paused')) return { t: active.track, pos: active.time };
    const t = byId(L.standbyId) || sel() || (L.state === 'idle' ? firstTrack() : null);
    return t ? { t, pos: effStart(t) + fromOffset(t) } : null;
  }
  // Theme colours, looked up once every 2 s instead of 60 times a second.
  const themeCss = { at: 0, vals: {}, getPropertyValue(name) { const now = performance.now(); if (now - this.at > 2000) { this.at = now; this.vals = {}; } return this.vals[name] ?? (this.vals[name] = getComputedStyle(document.documentElement).getPropertyValue(name)); } };
  let waveKey = '', waveFullAt = 0;
  // A graphics-chip reset wipes canvases. Start again when that happens, and redraw everything every few seconds
  // anyway, so the waveform and cue marks can never stay blank because nothing else changed.
  wave.addEventListener('contextlost', () => { waveKey = ''; waveCache.key = ''; log('waveform: graphics context lost'); });
  wave.addEventListener('contextrestored', () => { waveKey = ''; waveCache.key = ''; log('waveform: graphics context restored'); });
  const STUDIO_TAPES = ['#F2C200', '#E8508A', '#19A7BC', '#45A852', '#F07B24', '#9A6BF7'];
  const playFx = window.SIMotion && SIMotion.playhead ? SIMotion.playhead() : null;
  let waveHeld = false;   // the mouse is down on the waveform: the magnifying glass shows
  // The Music Editor's playhead (si-motion.js): stars fly off the playhead while a song plays (in the .dance section's
  // colour, a burst on each count, a big one on 1), and a magnifying glass while the waveform is held. The stars are on
  // their own layer over the waveform, without glow, so the waveform itself is still only redrawn when it changes.
  let fxCv = null, fxOn = false;
  function waveFx() {
    if (!playFx) return;
    const wt = waveTrack(), t = wt && wt.t, dur = t ? t.duration || (t.an && t.an.duration) || 0 : 0;
    const playing = !!(t && active && active.track === t && S.live.state === 'playing');
    if (!dur || (!playing && !playFx.busy() && !waveHeld)) { if (fxOn) { fxOn = false; if (fxCv) fxCv.style.display = 'none'; playFx.clear(); playFx.loupe(wave, { show: false }); } return; }
    fxOn = true;
    const r = wave.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
    if (!W || !H) { if (fxCv) fxCv.style.display = 'none'; return; }
    if (!fxCv) { fxCv = document.createElement('canvas'); fxCv.setAttribute('aria-hidden', 'true'); fxCv.style.cssText = 'position:fixed; pointer-events:none; z-index:5'; document.body.append(fxCv); }
    if (fxCv.width !== W || fxCv.height !== H) { fxCv.width = W; fxCv.height = H; }
    const place = `${r.left}|${r.top}|${r.width}|${r.height}`;   // touch the layer's style only when the waveform moves
    if (fxCv.dataset.place !== place || fxCv.style.display !== 'block') { fxCv.dataset.place = place; Object.assign(fxCv.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }); }
    const g = fxCv.getContext('2d'), pos = wt.pos, x = pos / dur * W, cp = t.counts ? countPos(t.counts, pos) : null, waveH = H - rulerH() * dpr;
    g.clearRect(0, 0, W, H);
    playFx.sparkles(g, { x, top: 0, h: waveH, W, d: dpr, playing, maxSparks: 100, glow: false, color: cp && cp.si >= 0 ? STUDIO_TAPES[cp.si % 6] : (themeCss.getPropertyValue('--accent').trim() || '#A9A4FF'), beat: cp ? cp.bi : null, one: !!cp && cp.count === 1 });
    playFx.loupe(wave, { x: pos / dur * r.width, top: 0, h: r.height - rulerH(), show: waveHeld, label: fmt(pos, true) });
  }
  function drawWave() {
    if (performance.now() - waveFullAt > 5000) { waveFullAt = performance.now(); waveKey = ''; waveCache.key = ''; }
    const dpr = window.devicePixelRatio || 1, W = Math.round(wave.clientWidth * dpr), H0 = Math.round(wave.clientHeight * dpr);
    if (!W || !H0) return;
    if (wave.width !== W || wave.height !== H0) { wave.width = W; wave.height = H0; waveCache.key = ''; }
    const tcH = rulerH() * dpr, H = H0 - tcH;   // the time ruler along the bottom, like the Music Editor's; the waveform above it
    const css = themeCss;
    const wt = waveTrack();
    // Nothing moved by a whole pixel and nothing was edited: leave the picture as it is.
    const drawKey = wt ? [wt.t.id, W, H, Math.round(wt.pos / (wt.t.duration || 1) * W), wt.t.startAt, wt.t.endAt, wt.t.fadeIn, wt.t.fadeOut, wt.t.transition, wt.t.xfade, wt.t.an ? wt.t.an.peaks.length : 0, document.documentElement.dataset.theme || '', document.documentElement.dataset.uiTheme || '', wt.t.cues.map(c => c.t + c.type + c.text).join('|')].join('~') : `none|${W}|${H}`;
    if (drawKey === waveKey) return;
    waveKey = drawKey;
    wctx.clearRect(0, 0, W, H0);
    if (!wt) { wctx.fillStyle = css.getPropertyValue('--muted'); wctx.font = `${13 * dpr}px Inter`; wctx.fillText('The waveform shows here', 12 * dpr, H / 2); return; }
    const { t, pos } = wt, dur = t.duration || (t.an && t.an.duration) || 0;
    if (!dur) return;
    const x = s => s / dur * W;
    const key = `${t.id}|${W}|${H}|${t.an ? t.an.peaks.length : 0}`;
    if (waveCache.key !== key) {
      const off = document.createElement('canvas'); off.width = W; off.height = H; const o = off.getContext('2d');
      if (t.an && t.an.peaks) {
        let pk = peakCache.get(t.an.peaks); if (!pk) { pk = i8FromB64(t.an.peaks); peakCache.set(t.an.peaks, pk); }
        const nb = pk.length / 2, mid = H / 2;
        // Scaled to the song's own loudest point, so a quietly mastered file still fills the box.
        let top = 0; for (let i = 0; i < pk.length; i++) { const v = pk[i] < 0 ? -pk[i] : pk[i]; if (v > top) top = v; }
        const norm = Math.max(16, top);
        o.fillStyle = '#fff';
        for (let px = 0; px < W; px++) {
          const b0 = Math.floor(px / W * nb), b1 = Math.max(b0 + 1, Math.floor((px + 1) / W * nb));
          let mn = 0, mx = 0; for (let b = b0; b < b1; b++) { if (pk[b * 2] < mn) mn = pk[b * 2]; if (pk[b * 2 + 1] > mx) mx = pk[b * 2 + 1]; }
          const y0 = mid - mx / norm * mid * 0.95, y1 = mid - mn / norm * mid * 0.95;
          o.fillRect(px, y0, 1, Math.max(1, y1 - y0));
        }
      }
      waveCache = { key, img: off };
    }
    // unplayed in muted, played in accent (tinted by compositing the cached white shape)
    const accent = css.getPropertyValue('--accent').trim(), muted = css.getPropertyValue('--muted').trim();
    wctx.save(); wctx.drawImage(waveCache.img, 0, 0); wctx.globalCompositeOperation = 'source-in'; wctx.fillStyle = muted; wctx.fillRect(0, 0, W, H); wctx.restore();
    wctx.save(); wctx.beginPath(); wctx.rect(0, 0, x(pos), H); wctx.clip(); wctx.drawImage(tint(waveCache.img, accent), 0, 0); wctx.restore();
    // trimmed-off parts
    wctx.fillStyle = 'rgba(0,0,0,.45)';
    if (effStart(t) > 0) wctx.fillRect(0, 0, x(effStart(t)), H);
    if (effEnd(t) < dur) wctx.fillRect(x(effEnd(t)), 0, W - x(effEnd(t)), H);
    // the song's own fades: a ramp up from its start and down to its end
    const fIn = Math.min(+t.fadeIn || 0, effLen(t)), fOut = Math.min(+t.fadeOut || 0, effLen(t));
    if (fIn > 0 || fOut > 0) {
      wctx.fillStyle = 'rgba(0,0,0,.35)';
      if (fIn > 0) { wctx.beginPath(); wctx.moveTo(x(effStart(t)), 0); wctx.lineTo(x(effStart(t) + fIn), 0); wctx.lineTo(x(effStart(t)), H); wctx.closePath(); wctx.fill(); }
      if (fOut > 0) { wctx.beginPath(); wctx.moveTo(x(effEnd(t) - fOut), 0); wctx.lineTo(x(effEnd(t)), 0); wctx.lineTo(x(effEnd(t)), H); wctx.closePath(); wctx.fill(); }
      wctx.strokeStyle = 'rgba(245,184,61,.9)'; wctx.lineWidth = 1.5 * dpr; wctx.beginPath();
      if (fIn > 0) { wctx.moveTo(x(effStart(t)), H); wctx.lineTo(x(effStart(t) + fIn), 0); }
      if (fOut > 0) { wctx.moveTo(x(effEnd(t) - fOut), 0); wctx.lineTo(x(effEnd(t)), H); }
      wctx.stroke();
    }
    if (t.transition === 'crossfade' && nextAfter(t.id)) { wctx.fillStyle = 'rgba(245,184,61,.16)'; wctx.fillRect(x(effEnd(t) - (+t.xfade || 0)), 0, x(+t.xfade || 0), H); }
    // cues
    // Each cue's name sits in a flag; flags that would overlap drop to the next row (up to 3 rows),
    // and if all 3 rows are taken there, the flag shrinks to what fits before the next one.
    wctx.font = `600 ${11 * dpr}px Inter`;
    const laneH = 15 * dpr, lanes = [-1e9, -1e9, -1e9], gap = 3 * dpr;
    for (const c of [...t.cues].sort((a, b) => a.t - b.t)) {
      const cx = x(c.t), col = css.getPropertyValue(`--c-${c.type}`).trim() || '#fff', txt = c.text || CT[c.type];
      wctx.fillStyle = col; wctx.fillRect(cx - dpr / 2, 0, Math.max(1, dpr * 1.5), H);
      let w = Math.min(140 * dpr, wctx.measureText(txt).width + 8 * dpr);
      let lane = lanes.findIndex(end => end + gap <= cx);
      if (lane < 0) { // all 3 rows are busy here: shrink to fit before the next cue's line
        lane = lanes.indexOf(Math.min(...lanes));
        const next = t.cues.filter(o => o !== c && o.t > c.t).reduce((m, o) => Math.min(m, x(o.t)), W);
        w = Math.max(6 * dpr, Math.min(w, next - cx - gap));
      }
      const y = lane * laneH;
      wctx.fillRect(cx, y, w, laneH - dpr);
      wctx.save(); wctx.beginPath(); wctx.rect(cx, y, w - 2 * dpr, laneH); wctx.clip();
      wctx.fillStyle = '#111'; wctx.fillText(txt, cx + 4 * dpr, y + 11 * dpr); wctx.restore();
      lanes[lane] = cx + w;
    }
    // the time ruler, then the playhead down through it
    if (tcH) SIMotion.timeRuler(wctx, { t0: 0, span: dur, W, y: H, h: tcH, d: dpr });
    wctx.fillStyle = css.getPropertyValue('--ink').trim(); wctx.fillRect(x(pos) - dpr, 0, 2 * dpr, H0);
  }
  /** The time ruler's height in CSS pixels (none on a very short waveform, or without the studio kit). */
  const rulerH = () => (window.SIMotion && SIMotion.timeRuler && wave.clientHeight >= 60 ? 16 : 0);
  const tintCache = { src: null, color: '', c: null };
  function tint(img, color) {
    if (tintCache.src === img && tintCache.color === color) return tintCache.c;
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const o = c.getContext('2d');
    o.drawImage(img, 0, 0); o.globalCompositeOperation = 'source-in'; o.fillStyle = color; o.fillRect(0, 0, c.width, c.height);
    Object.assign(tintCache, { src: img, color, c }); return c;
  }
  const waveTime = e => { const wt = waveTrack(); if (!wt) return null; const r = wave.getBoundingClientRect(); return { t: wt.t, at: clamp((e.clientX - r.left) / r.width, 0, 1) * (wt.t.duration || 0) }; };
  let scrub = null;
  function scrubTo(e) {
    if (!scrub) return;
    const r = wave.getBoundingClientRect(), t = scrub.t, L = S.live;
    const at = clamp(clamp((e.clientX - r.left) / r.width, 0, 1) * (t.duration || 0), effStart(t), Math.max(effStart(t), effEnd(t) - 0.5));
    if (scrub.active) {
      if (!(active && active.track === t)) { scrub = null; return; }
      active.el.currentTime = at; L.lastPos = at; stall.t = at; stall.at = performance.now();
    } else {
      if (L.standbyId !== t.id) { L.standbyId = t.id; L.played.delete(t.id); if (L.state === 'idle' || L.state === 'ended') L.state = 'standby'; renderListsSoon(); }
      L.cueFrom = at - effStart(t) < 0.3 ? null : { id: t.id, at };
    }
    renderTransport();
  }
  // Which cue is under the pointer: its line (within 5 px) or its label along the top.
  function cueAt(e) {
    const wt = waveTrack(); if (!wt) return null;
    const r = wave.getBoundingClientRect(), dur = wt.t.duration || 0; if (!dur || !r.width) return null;
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    wctx.save(); wctx.font = '600 11px Inter';
    let hit = null;
    for (const c of wt.t.cues) {
      const cx = c.t / dur * r.width, lw = Math.min(140, wctx.measureText(c.text || CT[c.type]).width + 8);
      if (Math.abs(mx - cx) <= 5 || (my <= 16 && mx >= cx && mx <= cx + lw)) hit = { t: wt.t, c, grab: mx - cx };
    }
    wctx.restore();
    return hit;
  }
  let cueDrag = null;
  function cueDragTo(e) {
    const { t, c, grab } = cueDrag, r = wave.getBoundingClientRect();
    const at = clamp((e.clientX - r.left - grab) / r.width * (t.duration || 0), effStart(t), Math.max(effStart(t), effEnd(t) - 0.1));
    const v = Math.round(at * 10) / 10;
    if (v !== c.t) { c.t = v; cueDrag.moved = true; if (S.selectedId === t.id) renderCues(); }
  }
  on(wave, 'mousedown', e => {
    if (e.button !== 0) return;
    waveHeld = true;
    const wt = waveTrack(); if (!wt) return;
    const L = S.live, isActive = !!(active && active.track === wt.t && (L.state === 'playing' || L.state === 'paused'));
    // Paused or stopped: a cue can be dragged to a new time. (Not while playing, so a slip can't move one mid-show.)
    if (L.state !== 'playing') { const hit = cueAt(e); if (hit) { cueDrag = { ...hit, moved: false, from: hit.c.t }; e.preventDefault(); return; } }
    if (isActive && L.state === 'playing' && !e.shiftKey) { toast('While a song plays, hold Shift and click to jump. When it is stopped or paused, just drag.'); return; }
    if (L.busy) return;
    scrub = { t: wt.t, active: isActive };
    scrubTo(e);
  });
  window.addEventListener('mousemove', safe(e => { if (cueDrag) cueDragTo(e); else if (scrub) scrubTo(e); }));
  on(wave, 'mousemove', e => { if (!cueDrag && !scrub) wave.style.cursor = S.live.state !== 'playing' && cueAt(e) ? 'ew-resize' : ''; });
  window.addEventListener('mouseup', () => { waveHeld = false; });
  window.addEventListener('blur', () => { waveHeld = false; });
  window.addEventListener('mouseup', safe(() => {
    if (!cueDrag) return;
    const d = cueDrag; cueDrag = null;
    if (!d.moved) return;
    d.t.cues.sort((a, b) => a.t - b.t);
    changed(); renderInspector(); pushStatus(true);
    toast(`Cue “${d.c.text || CT[d.c.type]}” moved from ${fmt(d.from, true)} to ${fmt(d.c.t, true)}.`);
    log('cue moved', label(d.t), d.c.text, d.from, d.c.t);
  }));
  window.addEventListener('mouseup', safe(() => {
    if (!scrub) return;
    const sc = scrub; scrub = null;
    if (!sc.active && S.live.cueFrom) toast(`GO will start “${label(sc.t)}” at ${fmt(fromOffset(sc.t))}. Press R to go back to the top.`);
    pushStatus(true);
  }));
  on(wave, 'dblclick', e => { if (cueAt(e)) return; const w = waveTime(e); if (w) addCue(w.t, w.at); });

  // ---- the Output panel's pictures: level meters and the live frequency display (canvas, in the theme's colours) ----
  // Canvas pixels follow the element's size on screen (and the screen's sharpness), so they stay crisp at any width.
  function fitCanvas(c) {
    const r = window.devicePixelRatio || 1, w = Math.round(c.clientWidth * r), h = Math.round(c.clientHeight * r);
    if (!w || !h) return 0;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return r;
  }
  const vizCol = n => themeCss.getPropertyValue(n).trim() || '';
  // Three colours for the frequency display. A theme can set --viz-1/2/3; otherwise they're made from its accent,
  // turned round the colour wheel (purple -> pink -> orange in the standard look).
  const hueCache = new Map();
  function hueTurn(css, deg, light = 0) {
    const k = css + '|' + deg + '|' + light; if (hueCache.has(k)) return hueCache.get(k);
    const x = document.createElement('canvas').getContext('2d'); x.fillStyle = '#888'; x.fillStyle = css;
    const m = /^#([0-9a-f]{6})$/i.exec(x.fillStyle) || [0, '8a7bff'], v = parseInt(m[1], 16);
    let r = (v >> 16) / 255, g = ((v >> 8) & 255) / 255, b = (v & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    let h = 0, sat = 0;
    if (d) { sat = d / (1 - Math.abs(2 * l - 1)); h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; }
    const out = `hsl(${Math.round((h + deg + 360) % 360)} ${Math.round(Math.max(sat, 0.55) * 100)}% ${Math.round(clamp(l + light, 0.35, 0.8) * 100)}%)`;
    hueCache.set(k, out); return out;
  }
  function vizColours() {
    const acc = vizCol('--accent') || '#8a7bff';
    return [vizCol('--viz-1') || acc, vizCol('--viz-2') || hueTurn(acc, 60, 0.04), vizCol('--viz-3') || hueTurn(acc, 125, 0.08)];
  }

  // Live frequency response: 32 bars (the room EQ's bands) of what is going to the speakers. The bars rise fast and
  // fall gently, peak caps hang for a moment and then drop, and a glowing line joins the tops.
  const spec = { peak: new Array(32).fill(-120), peakT: new Array(32).fill(0), fall: new Array(32).fill(0), sm: new Array(32).fill(-120), last: null, drawn: 0 };
  function drawSpectrum() {
    const c = $('spec'); if (!c || !S.settings.specOn) return;
    const b = E.spectrum(E.GEQ_FREQS); spec.last = b;
    const r = fitCanvas(c); if (!r) return;
    const W = c.width, H = c.height, g = c.getContext('2d'), n = b.length, now = performance.now();
    const lo = -80, hi = -14, top = 4 * r, y = db => H - clamp((db - lo) / (hi - lo), 0, 1) * (H - top);
    const [c1, c2, c3] = vizColours(), line = vizCol('--line') || '#444', ink = vizCol('--text') || vizCol('--ink') || '#fff', mute = vizCol('--muted') || '#888';
    for (let i = 0; i < n; i++) {
      const v = Math.max(lo - 6, b[i]), sm = spec.sm[i];
      spec.sm[i] = v > sm ? sm + (v - sm) * 0.65 : Math.max(v, sm - 2.4);
      const s = spec.sm[i];
      if (s >= spec.peak[i]) { spec.peak[i] = s; spec.peakT[i] = now; spec.fall[i] = 0; }
      else if (now - spec.peakT[i] > 700) { spec.fall[i] += 0.25; spec.peak[i] = Math.max(s, spec.peak[i] - spec.fall[i]); }
    }
    g.clearRect(0, 0, W, H);
    // grid, with its levels written small on the left
    g.font = `${Math.round(7.5 * r)}px ${vizCol('--f-mono') || 'monospace'}`; g.textBaseline = 'bottom';
    for (const d of [-24, -48, -72]) {
      const yy = Math.round(y(d)) + 0.5;
      g.strokeStyle = line; g.globalAlpha = 0.5; g.lineWidth = 1; g.setLineDash([2 * r, 3 * r]);
      g.beginPath(); g.moveTo(0, yy); g.lineTo(W, yy); g.stroke(); g.setLineDash([]);
      g.globalAlpha = 0.55; g.fillStyle = mute; g.fillText(String(d), 2 * r, yy - 1);
    }
    const bw = W / n, gap = Math.max(1, Math.round(bw * 0.22)), grad = g.createLinearGradient(0, H, 0, top);
    grad.addColorStop(0, c1); grad.addColorStop(0.55, c2); grad.addColorStop(1, c3);
    // soft glow under the bars
    g.globalAlpha = 0.22; g.fillStyle = grad;
    for (let i = 0; i < n; i++) { const t = y(spec.sm[i]); g.fillRect(i * bw - gap, t - 2 * r, bw + 2 * gap, H - t + 2 * r); }
    // the bars, cut into LED steps
    g.globalAlpha = 1;
    for (let i = 0; i < n; i++) { const t = y(spec.sm[i]); if (t < H - 0.5) g.fillRect(i * bw + gap / 2, t, bw - gap, H - t); }
    g.globalCompositeOperation = 'destination-out';
    const step = Math.max(3, Math.round(3 * r)), cut = Math.max(1, Math.round(r));
    for (let yy = H - step; yy > 0; yy -= step) g.fillRect(0, yy, W, cut);
    g.globalCompositeOperation = 'source-over';
    // a glowing line over the tops
    const pts = spec.sm.map((v, i) => [i * bw + bw / 2, y(v)]);
    const path = () => { g.beginPath(); g.moveTo(0, pts[0][1]); for (let i = 0; i < n - 1; i++) { const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2; g.quadraticCurveTo(pts[i][0], pts[i][1], mx, my); } g.lineTo(W, pts[n - 1][1]); };
    g.lineJoin = 'round'; g.strokeStyle = c3;
    path(); g.globalAlpha = 0.28; g.lineWidth = 5 * r; g.stroke();
    path(); g.globalAlpha = 0.9; g.lineWidth = 1.2 * r; g.strokeStyle = hueTurn(c3, 0, 0.18); g.stroke();
    // peak caps
    for (let i = 0; i < n; i++) {
      if (spec.peak[i] <= lo) continue;
      const py = Math.round(y(spec.peak[i])) - 2 * r;
      g.globalAlpha = 0.3; g.fillStyle = c3; g.fillRect(i * bw + gap / 2 - r, py - r, bw - gap + 2 * r, 4 * r);
      g.globalAlpha = 0.9; g.fillStyle = spec.peak[i] > -18 ? (vizCol('--warn') || c3) : ink; g.fillRect(i * bw + gap / 2, py, bw - gap, Math.max(1, 1.5 * r));
    }
    g.globalAlpha = 1;
    spec.drawn++;
  }
  function renderSpecToggle() { $('specBox').classList.toggle('off', !S.settings.specOn); if (!S.settings.specOn) { const c = $('spec'); c.getContext('2d').clearRect(0, 0, c.width, c.height); } }
  on('specBox', 'click', () => { S.settings.specOn = !S.settings.specOn; saveSettings(); renderSpecToggle(); });

  // Phase scope: a goniometer (the stereo picture: mono stands straight up, left-only leans left, out of phase lies
  // on its side) with a glowing trail, and a correlation meter from -1 (out of phase) to +1 (mono). The trace is
  // scaled to its own loudness, so quiet passages still show their shape. Below 0 for a while turns the reading red.
  const scope = { gain: 1, last: null, drawn: 0, badT: 0 };
  function scopeVerdict(sc) {
    if (sc.side) return { cls: 'bad', txt: `${sc.side === 'L' ? 'Left' : 'Right'} only` };
    if (sc.slow == null) return { cls: '', txt: 'Quiet' };
    const v = sc.slow;
    if (v < -0.15) return { cls: 'bad', txt: 'Out of phase' };
    if (v < 0.1) return { cls: 'warn', txt: 'Very wide' };
    if (v > 0.93) return { cls: '', txt: 'Mono' };
    return { cls: '', txt: 'In phase' };
  }
  function drawScope() {
    const c = $('gonio'); if (!c || !S.settings.scopeOn) return;
    const sc = E.scope(S.settings.scopeSrc); scope.last = sc;
    const r = fitCanvas(c); if (!r) return;
    const W = c.width, H = c.height, g = c.getContext('2d'), n = sc.L.length;
    const [c1, , c3] = vizColours(), line = vizCol('--line') || '#444', mute = vizCol('--muted') || '#888';
    const ok = vizCol('--ok') || '#3c9', amb = vizCol('--amber') || '#fb3', hot = vizCol('--warn') || '#f45';
    // trail: what was drawn fades away
    g.globalCompositeOperation = 'destination-out'; g.globalAlpha = 0.42; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    const cx = W / 2, cy = H / 2, rad = Math.min(W, H) / 2 - 3 * r;
    // guides: the L and R diagonals, the mono line and a circle at full scale
    g.strokeStyle = line; g.lineWidth = Math.max(1, r * 0.8); g.globalAlpha = 0.35;
    g.beginPath(); g.moveTo(cx, cy - rad); g.lineTo(cx, cy + rad); g.moveTo(cx - rad, cy); g.lineTo(cx + rad, cy);
    const d = rad * Math.SQRT1_2; g.moveTo(cx - d, cy - d); g.lineTo(cx + d, cy + d); g.moveTo(cx + d, cy - d); g.lineTo(cx - d, cy + d); g.stroke();
    g.beginPath(); g.arc(cx, cy, rad, 0, 7); g.stroke();
    g.globalAlpha = 0.6; g.fillStyle = mute; g.font = `700 ${Math.round(7.5 * r)}px ${vizCol('--f-mono') || 'monospace'}`; g.textBaseline = 'middle'; g.textAlign = 'center';
    g.fillText('L', cx - d - 1 * r, cy - d - 1 * r); g.fillText('R', cx + d + 1 * r, cy - d - 1 * r); g.textAlign = 'left';
    // the trace: x = side (R - L), y = mid (L + R), scaled to the recent peak
    const want = sc.peak > 0.001 ? 0.85 / sc.peak : scope.gain;
    scope.gain = want < scope.gain ? want : scope.gain + (Math.min(want, 40) - scope.gain) * 0.08;
    const k = rad * Math.SQRT1_2 * Math.min(scope.gain, 40), dot = Math.max(1, Math.round(1.3 * r));
    if (sc.peak > 0.0005) {
      g.globalCompositeOperation = 'lighter';
      for (const [col, a, sz] of [[c1, 0.18, dot * 3], [c3, 0.4, dot]]) {
        g.fillStyle = col; g.globalAlpha = a; g.beginPath();
        for (let i = 0; i < n; i += sz > dot ? 2 : 1) {
          const L = sc.L[i], R = sc.R[i], x = cx + (R - L) * k, y = cy - (L + R) * k;
          g.rect(x - sz / 2, y - sz / 2, sz, sz);
        }
        g.fill();
      }
      g.globalCompositeOperation = 'source-over';
    }
    g.globalAlpha = 1;
    // correlation meter
    const m = $('corrCv'), rr = m && fitCanvas(m);
    if (rr) {
      const mw = m.width, mh = m.height, q = m.getContext('2d'), pos = v => (clamp(v, -1, 1) + 1) / 2 * mw;
      q.clearRect(0, 0, mw, mh);
      const grad = q.createLinearGradient(0, 0, mw, 0); grad.addColorStop(0, hot); grad.addColorStop(0.42, hot); grad.addColorStop(0.5, amb); grad.addColorStop(0.62, ok); grad.addColorStop(1, ok);
      const by = Math.round(4 * rr), bh = mh - 2 * by;
      q.fillStyle = grad; q.globalAlpha = 0.14; q.fillRect(0, by, mw, bh);
      q.globalAlpha = 0.5; q.fillStyle = mute; q.fillRect(Math.round(pos(0)) - rr / 2, 0, Math.max(1, rr), mh);
      if (sc.corr != null) {
        const x0 = pos(0), x1 = pos(sc.corr);
        q.fillStyle = grad; q.globalAlpha = 0.95; q.fillRect(Math.min(x0, x1), by, Math.abs(x1 - x0) || rr, bh);
        q.globalAlpha = 0.3; q.fillRect(Math.min(x0, x1), by - 2 * rr, Math.abs(x1 - x0) || rr, bh + 4 * rr);
      }
      if (sc.slow != null) {
        const x = Math.round(pos(sc.slow)), col = sc.slow < -0.15 ? hot : sc.slow < 0.1 ? amb : (vizCol('--text') || '#fff');
        q.globalAlpha = 0.35; q.fillStyle = col; q.fillRect(x - 2.5 * rr, 0, 5 * rr, mh);
        q.globalAlpha = 1; q.fillRect(x - rr, 0, Math.max(2, 2 * rr), mh);
      }
      q.globalAlpha = 1;
    }
    if (frameN % 12 === 1) {
      const v = scopeVerdict(sc), t = $('scopeTxt');
      const num = sc.slow == null || sc.side ? '' : ` ${sc.slow >= 0 ? '+' : '−'}${Math.abs(sc.slow).toFixed(2)}`;
      const mono = sc.monoDb == null || sc.side ? '' : ` · mono ${sc.monoDb < -24 ? 'lost' : (sc.monoDb > -0.05 ? '0.0' : sc.monoDb.toFixed(1)) + ' dB'}`;
      const html = `<b>${v.txt}</b>${num}${mono}`;
      if (t._v !== html) { t._v = html; t.innerHTML = html; t.className = 'mono scope-txt ' + v.cls; }
    }
    scope.drawn++;
  }
  function renderScope() {
    $('scopeBox').classList.toggle('off', !S.settings.scopeOn);
    $('scopeSrc').textContent = S.settings.scopeSrc === 'speakers' ? 'Speakers' : 'Program';
    if (!S.settings.scopeOn) { for (const id of ['gonio', 'corrCv']) { const c = $(id); c.getContext('2d').clearRect(0, 0, c.width, c.height); } $('scopeTxt').textContent = ''; $('scopeTxt')._v = ''; }
  }
  on('gonio', 'click', () => { S.settings.scopeOn = !S.settings.scopeOn; saveSettings(); renderScope(); });
  on('scopeSrc', 'click', () => { S.settings.scopeSrc = S.settings.scopeSrc === 'speakers' ? 'program' : 'speakers'; saveSettings(); renderScope(); });

  // Level meters: LED segments, green to amber to red. The bright part is the average (what the ear hears), the
  // dimmer part above it the peaks; a glowing mark holds the highest peak, and the light on the right shows a clip.
  const vu = { rms: [-90, -90], clipT: [0, 0], drawn: 0 };
  const vuPos = db => Math.pow(clamp((db + 60) / 60, 0, 1), 1.6); // more room near the top, where it matters
  function drawMeters() {
    const m = E.meters();
    if (frameN % 12 === 0) $('meterTxt').textContent = `Peak ${Math.max(m.holdL, m.holdR).toFixed(1)} dBFS · limiter ${m.gr < -0.1 ? m.gr.toFixed(1) + ' dB' : 'idle'}${E.duckGain.gain.value < 0.95 ? ' · ducked' : ''}`;
    const c = $('meterCv'); if (!c) return;
    const r = fitCanvas(c); if (!r) return;
    const W = c.width, H = c.height, g = c.getContext('2d'), now = performance.now();
    const ok = vizCol('--ok') || '#3c9', amb = vizCol('--amber') || '#fb3', hot = vizCol('--warn') || '#f45', ink = vizCol('--text') || vizCol('--ink') || '#fff', mute = vizCol('--muted') || '#888';
    const font = vizCol('--f-mono') || 'monospace';
    g.clearRect(0, 0, W, H);
    const lx = 13 * r, led = 9 * r, bwid = W - lx - led - 6 * r, rowH = Math.round(8 * r), rowGap = Math.round(5 * r), y0 = Math.round(2 * r);
    const seg = Math.max(2, Math.round(2.6 * r)), sgap = Math.max(1, Math.round(1.2 * r)), stepW = seg + sgap, nSeg = Math.floor(bwid / stepW), full = nSeg * stepW;
    const grad = g.createLinearGradient(lx, 0, lx + full, 0);
    grad.addColorStop(0, ok); grad.addColorStop(vuPos(-18), ok); grad.addColorStop(vuPos(-9), amb); grad.addColorStop(vuPos(-3), hot); grad.addColorStop(1, hot);
    const segs = (yy, k) => { g.beginPath(); for (let i = 0; i < k; i++) g.rect(lx + i * stepW, yy, seg, rowH); g.fill(); };
    g.font = `700 ${Math.round(9 * r)}px ${font}`; g.textBaseline = 'middle';
    const peaks = [m.peakL, m.peakR], rms = [m.rmsL, m.rmsR], holds = [m.holdL, m.holdR];
    for (let ch = 0; ch < 2; ch++) {
      const yy = y0 + ch * (rowH + rowGap), mid = yy + rowH / 2;
      vu.rms[ch] = rms[ch] > vu.rms[ch] ? rms[ch] : Math.max(rms[ch], vu.rms[ch] - 0.9);
      const pk = Math.round(vuPos(peaks[ch]) * nSeg), av = Math.min(pk, Math.round(vuPos(vu.rms[ch] + 3) * nSeg));
      g.fillStyle = mute; g.globalAlpha = 0.8; g.fillText(ch ? 'R' : 'L', 0, mid);
      g.fillStyle = grad;
      g.globalAlpha = 0.12; segs(yy, nSeg);                       // unlit
      if (av > 0) { g.globalAlpha = 0.2; g.fillRect(lx - r, yy - 2 * r, av * stepW + r, rowH + 4 * r); } // glow
      g.globalAlpha = 0.5; segs(yy, pk);                          // peaks
      g.globalAlpha = 1; segs(yy, av);                            // average
      if (holds[ch] > -59) {                                      // peak hold
        const hx = lx + Math.round(vuPos(holds[ch]) * nSeg) * stepW - sgap;
        g.fillStyle = holds[ch] > -3 ? hot : ink;
        g.globalAlpha = 0.3; g.fillRect(hx - 2 * r, yy - 2 * r, 5 * r, rowH + 4 * r);
        g.globalAlpha = 1; g.fillRect(hx, yy - r, Math.max(2, Math.round(1.6 * r)), rowH + 2 * r);
      }
      if (holds[ch] >= -0.5) vu.clipT[ch] = now;                  // clip light, on for 2 s
      const lit = now - vu.clipT[ch] < 2000, cx = W - led / 2 - r, rad = 3.2 * r;
      if (lit) { g.globalAlpha = 0.35; g.fillStyle = hot; g.beginPath(); g.arc(cx, mid, rad * 2, 0, 7); g.fill(); }
      g.globalAlpha = lit ? 1 : 0.22; g.fillStyle = lit ? hot : mute; g.beginPath(); g.arc(cx, mid, rad, 0, 7); g.fill();
    }
    // scale
    const sy = y0 + 2 * rowH + rowGap + Math.round(3 * r);
    g.globalAlpha = 0.75; g.fillStyle = mute; g.font = `${Math.round(7.5 * r)}px ${font}`; g.textBaseline = 'top'; g.textAlign = 'center';
    for (const d of [-48, -24, -12, -6, -3, 0]) {
      const x = lx + vuPos(d) * full;
      g.fillRect(Math.round(x) - 0.5 * r, sy, Math.max(1, r), 2 * r);
      g.fillText(d === 0 ? '0' : String(-d), Math.min(x, W - led - 4 * r), sy + 2.5 * r);
    }
    g.textAlign = 'left'; g.globalAlpha = 1;
    vu.drawn++;
  }

  /* ---------- system utilisation ---------- */
  const HIST = 120; // two minutes of history
  const sys = { cpu: [], app: [], lag: [], ram: [], appMem: [], gpu: [], last: null, maxLag: 0, lagNow: 0, battery: null, heap0: null };
  let lagT = performance.now();
  setInterval(() => { const n = performance.now(); const lag = Math.max(0, n - lagT - 250); lagT = n; if (lag > sys.maxLag) sys.maxLag = lag; if (lag > 300 && n - (sys.lagLogged || 0) > 10000) { sys.lagLogged = n; log('event loop lag', Math.round(lag)); } }, 250);
  const mb = b => `${Math.round(b / 1048576)} MB`, gb = b => `${(b / 1073741824).toFixed(1)} GB`;
  const ramUsedPct = s => 100 * (1 - s.freeMem / s.totalMem);
  function sparkline(canvas, series, max = 100) {
    const x = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
    x.clearRect(0, 0, W, H);
    for (const { arr, color, fill } of series) {
      if (!arr.length) continue;
      x.beginPath();
      arr.forEach((v, i) => { const px = W - (arr.length - 1 - i) * (W / (HIST - 1)), py = H - 2 - clamp((v || 0) / max, 0, 1) * (H - 4); i ? x.lineTo(px, py) : x.moveTo(px, py); });
      x.strokeStyle = color; x.lineWidth = 1.5; x.stroke();
      if (fill) { x.lineTo(W, H); x.lineTo(W - (arr.length - 1) * (W / (HIST - 1)), H); x.closePath(); x.globalAlpha = 0.15; x.fillStyle = color; x.fill(); x.globalAlpha = 1; }
    }
  }
  desk.onStats(safe(s => {
    sys.last = s; sys.lagNow = Math.max(sys.maxLag, s.mainLag || 0); sys.maxLag = 0;
    const push = (k, v) => { sys[k].push(v); if (sys[k].length > HIST) sys[k].shift(); };
    push('cpu', s.cpu); push('app', s.appCpu); push('lag', sys.lagNow); push('ram', ramUsedPct(s)); push('appMem', s.appMem / 1048576); push('gpu', s.gpu);
    const col = n => themeCss.getPropertyValue(n).trim();
    sparkline($('sysGraph'), [{ arr: sys.cpu.slice(-60).concat(), color: col('--muted') }, { arr: sys.app.slice(-60), color: col('--accent') }]);
    setTxt('sysCpu', `CPU ${Math.round(s.cpu)}%${s.gpu != null ? ` · GPU ${Math.round(s.gpu)}%` : ` · app ${Math.round(s.appCpu)}%`}`);
    setTxt('sysMem', `RAM ${Math.round(ramUsedPct(s))}% · app ${mb(s.appMem)}`);
    if (reh.running) rehSample();
    runHealth();
    if ($('dlgSys').open) renderSys();
  }));
  desk.onPower(safe(p => {
    if (p.what === 'on-battery') banner('power', 'The computer is running on battery. Plug the charger back in.', 'warn');
    if (p.what === 'on-ac') { unbanner('power'); toast('Back on mains power.'); }
    if (p.what === 'resume') { glitchQuiet(5000); log('computer woke from sleep'); E.ctx.resume().catch(() => {}); checkOutput(); }
    runHealth();
  }));
  if (navigator.getBattery) navigator.getBattery().then(b => { sys.battery = b; }).catch(() => {});

  /* ---------- audio dropouts ----------
     Counts the times the sound card ran dry (a click or gap in the room). Chromium reports this directly where it
     can (playoutStats). Otherwise it is measured: the sound clock and the computer clock move together, and a
     dropout makes the sound clock fall behind by the length of the gap. Measured four times a second. */
  const glitch = { count: 0, ms: 0, last: 0, base: null, quietUntil: 0, events: [], src: '', ps: null };
  function glitchQuiet(ms = 3000) { glitch.quietUntil = performance.now() + ms; glitch.base = null; glitch.ps = null; }
  function recordGlitch(n, ms) {
    glitch.count += n; glitch.ms += ms; glitch.last = Date.now();
    const where = active && active.track && S.live.state === 'playing' ? `during “${label(active.track)}” at ${fmt(active.time)}` : 'between songs';
    glitch.events.push({ t: Date.now(), ms: Math.round(ms), where }); if (glitch.events.length > 50) glitch.events.shift();
    log('audio dropout', Math.round(ms) + ' ms', where);
  }
  function glitchStep(ctxTime, perfMs, nowMs) { // one measurement; returns ms lost (0 if none). Kept separate so it can be tested.
    if (!ctxTime || !perfMs) return 0;
    const off = ctxTime - perfMs / 1000;
    if (glitch.base == null || nowMs < glitch.quietUntil) { glitch.base = off; return 0; }
    const lost = glitch.base - off;
    if (lost > 0.015) { glitch.base = off; return lost * 1000; }
    glitch.base = off > glitch.base ? off : glitch.base * 0.9 + off * 0.1; // follows the two clocks' slow drift
    return 0;
  }
  setInterval(safe(() => {
    const ctx = E.ctx; if (ctx.state !== 'running') { glitch.base = null; glitch.ps = null; return; }
    if (performance.now() < glitch.quietUntil) { glitch.base = null; glitch.ps = null; return; }
    const ps = ctx.playoutStats;
    if (ps && typeof ps.fallbackFramesEvents === 'number') {
      glitch.src = 'reported by the sound system';
      const ev = ps.fallbackFramesEvents, dur = +ps.fallbackFramesDuration || 0;
      if (glitch.ps && ev > glitch.ps.ev) recordGlitch(ev - glitch.ps.ev, Math.max(0, dur - glitch.ps.dur));
      glitch.ps = { ev, dur };
      return;
    }
    if (typeof ctx.getOutputTimestamp !== 'function') return;
    glitch.src = 'measured from the sound clock';
    const ts = ctx.getOutputTimestamp();
    const lost = glitchStep(ts.contextTime, ts.performanceTime, performance.now());
    if (lost) recordGlitch(1, lost);
  }), 250);

  /* ---------- live health checks ----------
     Every second, from numbers already collected (nothing here does heavy work). A file check for the
     current, standing-by and next songs runs every 5 s. Problems show in the top bar and the System window;
     new serious ones also raise a banner. */
  const health = { items: [], fileAt: 0, missing: new Map(), announced: new Set(), hot: { cpu: 0, gpu: 0, lag: 0 } };
  function avg(arr, n) { const a = arr.slice(-n).filter(v => v != null); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
  async function checkFiles() {
    const L = S.live, cur = byId(L.currentId), sb = byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null), nx = cur ? nextAfter(cur.id) : (sb ? nextAfter(sb.id) : null);
    const list = [...new Set([cur, sb, nx].filter(Boolean))];
    if (!list.length) { health.missing.clear(); return; }
    const st = await desk.statMedia(list.map(t => t.path));
    health.missing.clear();
    list.forEach((t, i) => { const gone = !st[i].exists; if (gone) health.missing.set(t.id, t); if (!!t.missing !== gone) { t.missing = gone; renderListsSoon(); } });
  }
  function runHealth() {
    const s = sys.last; if (!s) return;
    const L = S.live, items = [], add = (level, id, text, fix) => items.push({ level, id, text, fix });
    const live = L.state === 'playing' || L.state === 'paused';
    if (Date.now() - health.fileAt > 5000) { health.fileAt = Date.now(); checkFiles().catch(err => log('file check failed', String(err))); }
    // sound
    if (E.ctx.state !== 'running') add('bad', 'audio', `The sound engine is ${E.ctx.state}.`, 'It restarts by itself; if not, use Restart the app in the banner.');
    if (checkOutput.lost) add('warn', 'output', `The main sound output isn't working; playing through the backup (${checkOutput.backup || 'system default'}).`, 'Reconnect the main output.');
    if (audioDog.stuck >= 3) add('bad', 'audiodog', 'The sound card stopped responding.', 'Check the cable or USB audio box.');
    // files
    for (const t of [byId(L.currentId), byId(L.standbyId), byId(L.currentId) ? nextAfter(L.currentId) : null]) if (t && cantShow(t) && !items.some(i => i.id === 'codec-' + t.id)) add('bad', 'codec-' + t.id, `“${label(t)}” is ${CODEC_NAMES[t.vcodec] || t.vcodec} video, which this computer can't play.`, 'Convert it to H.264 in Preflight.');
    for (const t of health.missing.values()) add('bad', 'file-' + t.id, `The file for “${label(t)}” can't be found${t.id === L.currentId ? ' (it is playing from memory and may stop)' : ''}.`, 'Reconnect the drive, or use Preflight → Find missing files.');
    // computer
    if (glitch.last && Date.now() - glitch.last < 20000) { const e = glitch.events[glitch.events.length - 1]; add('warn', 'dropout', `The sound dropped out for ${e ? e.ms : '?'} ms ${e ? e.where : ''} (${glitch.count} time${glitch.count === 1 ? '' : 's'} since the app started).`, 'Close other programs, plug in the charger and set Power mode to Best performance. Run Preflight to check.'); }
    // the processor slowed down under load (heat or a power-saving setting)
    health.hot.perf = s.cpuPerf != null && s.cpuPerf < 75 && s.cpu > 40 ? (health.hot.perf || 0) + 1 : 0;
    if (health.hot.perf >= 15) add('warn', 'cpuperf', `The processor has slowed to ${s.cpuPerf}% of its normal speed while busy.`, 'It may be too hot or on a power-saving setting: give it air, plug it in, set Power mode to Best performance.');
    health.hot.cpu = s.cpu > 90 ? health.hot.cpu + 1 : 0;
    if (health.hot.cpu >= 10) add('warn', 'cpu', `The computer has been at ${Math.round(avg(sys.cpu, 10))}% CPU for 10 seconds.`, 'Close other programs.');
    health.hot.gpu = s.gpu != null && s.gpu > 95 ? health.hot.gpu + 1 : 0;
    if (health.hot.gpu >= 15) add('warn', 'gpu', `The graphics card has been at ${Math.round(s.gpu)}% for 15 seconds.`, 'Close other programs that show video, or lower the stream quality.');
    const freeMb = s.freeMem / 1048576;
    if (s.platform !== 'darwin' && (freeMb < 400 || ramUsedPct(s) > 95)) add(freeMb < 200 ? 'bad' : 'warn', 'ram', `Only ${mb(s.freeMem)} of memory is free.`, 'Close other programs, especially web browsers.');
    if (s.appMem > 2.5 * 1073741824) add('warn', 'appmem', `This app is using ${gb(s.appMem)} of memory.`, 'Restart the app at the next break.');
    health.hot.lag = sys.lagNow > 250 ? health.hot.lag + 3 : Math.max(0, health.hot.lag - 1);
    if (health.hot.lag >= 6) add('warn', 'lag', `The app keeps pausing (up to ${Math.round(Math.max(...sys.lag.slice(-10)))} ms).`, 'Close other programs. The music itself is not affected by short pauses.');
    if (s.disk != null && s.disk < 1e9) add(s.disk < 2e8 ? 'bad' : 'warn', 'disk', `Only ${gb(s.disk)} of disk space is free.`, 'Free some space so autosave and logs keep working.');
    const bat = sys.battery;
    if (s.onBattery) add(bat && bat.level < 0.2 ? 'bad' : 'warn', 'battery', `Running on battery${bat ? ` (${Math.round(bat.level * 100)}%)` : ''}.`, 'Plug the charger in.');
    if (s.thermal && !/nominal|fair/.test(s.thermal)) add('warn', 'thermal', `The computer is hot and slowing down (${s.thermal}).`, 'Give it air; close other programs.');
    // show equipment
    const cur = byId(L.currentId), nxt = cur ? nextAfter(cur.id) : byId(L.standbyId);
    if ((cur && cur.type === 'video' || nxt && nxt.type === 'video') && !videoOpen()) add('warn', 'video', `${cur && cur.type === 'video' ? 'This' : 'The next'} number has video, but the video output window is closed.`, 'Click Video output.');
    if (S.settings.wpOn && parseWpCode(S.settings.wpCode) && wpState.fails >= 3) add('warn', 'phones', "Phones aren't getting updates (the website can't be reached).", 'Check the internet. The show is not affected.');
    if (S.settings.camOn && !camLiveNow() && !cam.starting) add('warn', 'camera', `The camera isn't showing (${cam.err || 'waiting for it'}).`, 'Check its cable, or pick it again in Video output → Camera.');
    if (streamer.want && !(streamer.state.live && streamer.state.gen === streamer.gen)) add('warn', 'stream', 'The live stream is reconnecting.', 'Check the internet. The show is not affected.');
    else if (streamer.want && streamer.slowSince && Date.now() - streamer.slowSince > 8000) add('warn', 'streamslow', `The live stream is falling behind (${streamer.state.health && streamer.state.health.speed != null ? streamer.state.health.speed.toFixed(2) + '×' : 'slow'}).`, S.settings.stAuto !== false ? 'It lowers the quality by itself if this goes on. The show is not affected.' : 'Lower the stream quality in Settings → Streaming. The show is not affected.');
    health.items = items;
    // top bar
    const bad = items.filter(i => i.level === 'bad').length, warn = items.length - bad;
    const el = $('sysHealth');
    setTxt('sysHealth', items.length ? `${items.length} ${items.length === 1 ? 'thing' : 'things'} to check` : 'All systems OK');
    el.className = 'sys-health ' + (bad ? 'bad' : warn ? 'warn' : 'ok');
    $('sysBox').classList.toggle('hot', items.length > 0);
    // new serious problems get a banner once; cleared problems are logged
    for (const i of items) if (!health.announced.has(i.id)) { health.announced.add(i.id); log('health', i.level, i.text); if (i.level === 'bad' && live && !i.id.startsWith('audio')) banner('health-' + i.id, i.text + ' ' + i.fix, 'warn'); }
    for (const id of [...health.announced]) if (!items.some(i => i.id === id)) { health.announced.delete(id); unbanner('health-' + id); log('health cleared', id); }
  }
  function renderSys() {
    const s = sys.last; if (!s) return;
    const col = n => themeCss.getPropertyValue(n).trim();
    $('syHealth').replaceChildren(...(health.items.length ? health.items.map(i => h('li', { class: 'pf ' + i.level }, h('span', { class: 'ic' }, i.level === 'bad' ? '✕' : '!'), h('div', null, h('div', null, i.text), h('div', { class: 'd' }, i.fix)), h('span')))
      : [h('li', { class: 'pf ok' }, h('span', { class: 'ic' }, '✓'), h('div', null, 'All systems OK'), h('span'))]));
    sparkline($('syCpuG'), [{ arr: sys.cpu, color: col('--muted'), fill: true }, { arr: sys.app, color: col('--accent') }]);
    $('syCpuT').textContent = `Computer ${Math.round(s.cpu)}% · this app ${Math.round(s.appCpu)}% (${Math.round(s.appCpuCores)}% of one core) · ${s.coreCount} cores`;
    $('syCores').replaceChildren(...s.cores.map((v, i) => h('i', { title: `Core ${i + 1}: ${Math.round(v)}%`, style: `--v:${Math.round(v)}%`, class: v > 90 ? 'hot' : '' })));
    sparkline($('syRamG'), [{ arr: sys.ram, color: col('--muted'), fill: true }]);
    $('syRamT').textContent = `${gb(s.totalMem - s.freeMem)} of ${gb(s.totalMem)} in use (${Math.round(ramUsedPct(s))}%) · this app ${mb(s.appMem)}`;
    const hasGpu = sys.gpu.some(v => v != null);
    sparkline($('syGpuG'), [{ arr: sys.gpu.map(v => v == null ? 0 : v), color: col('--ok'), fill: true }]);
    const gp = s.procs.Graphics || { cpu: 0, mem: 0 };
    $('syGpuT').textContent = hasGpu ? `Graphics card ${s.gpu != null ? Math.round(s.gpu) + '%' : '–'} · graphics process ${Math.round(gp.cpu)}% of a core, ${mb(gp.mem)}`
      : `This computer doesn't report graphics-card load. Graphics process: ${Math.round(gp.cpu)}% of a core, ${mb(gp.mem)}`;
    $('syProcs').replaceChildren(...Object.entries(s.procs).map(([k, v]) => h('tr', null, h('td', null, k + (v.n > 1 ? ` ×${v.n}` : '')), h('td', { class: 'mono' }, `${v.cpu.toFixed(1)}%`), h('td', { class: 'mono' }, mb(v.mem)))));
    const heap = performance.memory ? performance.memory.usedJSHeapSize : 0;
    const ps = E.ctx.playoutStats; // sound-card glitches, where the browser engine reports them
    const up = s.uptime, upTxt = up >= 3600 ? `${Math.floor(up / 3600)} h ${Math.floor(up % 3600 / 60)} min` : `${Math.floor(up / 60)} min`;
    const rows = [
      ['Sound engine', `${E.ctx.state}, ${E.ctx.sampleRate} Hz, about ${Math.round((E.ctx.baseLatency + (E.ctx.outputLatency || 0)) * 1000)} ms delay`],
      ['Sound dropouts', glitch.src ? `${glitch.count} since start (${Math.round(glitch.ms)} ms lost) · ${glitch.src}${glitch.events.length ? ` · last ${glitch.events[glitch.events.length - 1].where}` : ''}` : (ps ? 'measuring…' : 'not measurable on this system')],
      ['Processor speed', s.cpuPerf != null ? `${s.cpuPerf}% of normal${s.cpuPerf > 100 ? ' (turbo)' : ''}` : 'not reported by this system'],
      ['Screen pauses', `now ${Math.round(sys.lagNow)} ms · worst in 2 min ${Math.round(Math.max(0, ...sys.lag))} ms`],
      ['Page memory', heap ? mb(heap) : '–'],
      ['Disk space free', s.disk != null ? gb(s.disk) : '–'],
      ['Power', s.onBattery ? `battery${sys.battery ? ` ${Math.round(sys.battery.level * 100)}%` : ''}` : 'mains' + (s.thermal ? ` · ${s.thermal}` : '')],
      ['Running for', upTxt],
      ['Phones', !S.settings.wpOn ? 'off' : wpState.fails ? `retrying (${wpState.error || 'no answer'})` : `live, ${wpState.latency || 0} ms`],
      ['Stream', !streamer.want ? 'off' : streamer.state.live ? `${streamer.dry ? 'practice stream (not online)' : 'live on ' + streamTarget().name} · ${streamHealthText() || streamer.state.stats || ''}` : 'reconnecting']
    ];
    $('syFacts').replaceChildren(...rows.map(([k, v]) => h('tr', null, h('td', null, k), h('td', null, v))));
  }
  on('sysBox', 'click', () => { renderSys(); $('dlgSys').showModal(); });
  on('syLogs', 'click', () => desk.openLogFolder());
  on('syPre', 'click', () => { $('dlgSys').close(); openPreflight(); });

  /* ---------- hot sounds ---------- */
  const hotBuffers = new Map();
  async function loadHotBuffer(hc) {
    try { hotBuffers.set(hc.id, await E.decode(mediaUrl(hc.path))); hc.bad = false; }
    catch (err) { hc.bad = true; log('hot sound failed', hc.path, err.message); }
    renderHots();
  }
  function renderHots() {
    $('hots').replaceChildren(...S.show.hotCues.map((hc, i) => {
      if (!hc) return h('button', { class: 'hot empty', 'data-i': i, title: 'Click to choose a sound, or drop a file here' }, h('span', { class: 'k' }, i + 1), h('span', { class: 'l' }, '+ Add'));
      return h('button', { class: 'hot has' + (E.hotPlaying(hc.id) ? ' on' : '') + (hc.bad ? ' bad' : ''), 'data-i': i, style: `--hc:var(--tape-${hc.color || 1})`, title: `${hc.label} (${i + 1})` + (hc.bad ? '\nThis file can\'t be played' : '') },
        h('span', { class: 'k' }, i + 1), h('span', { class: 'l' }, hc.label), h('span', { class: 'edit', 'data-a': 'edit', title: 'Edit' }, '✎'), h('span', { class: 'prog' }));
    }));
  }
  function hotProgress() {
    document.querySelectorAll('#hots .hot.has').forEach(b => {
      const hc = S.show.hotCues[+b.dataset.i]; if (!hc) return;
      const playing = E.hotPlaying(hc.id);
      b.classList.toggle('on', playing);
      b.querySelector('.prog').style.width = playing ? (100 - E.hotProgress(hc.id) * 100) + '%' : '0';
    });
  }
  function fireHot(i) {
    const hc = S.show.hotCues[i];
    if (!hc) return chooseHot(i);
    if (E.hotPlaying(hc.id)) { E.stopHot(hc.id); renderHots(); return; }
    const buf = hotBuffers.get(hc.id);
    if (!buf) { toast(hc.bad ? `“${hc.label}” can't be played. Choose another file.` : 'Still loading that sound…'); return; }
    let g = (+hc.levelDb || 0);
    if (S.settings.normalize && hc.an && hc.an.lufs > -70) g += clamp(S.settings.targetLufs - hc.an.lufs, -30, S.settings.maxBoost);
    E.playHot(hc.id, buf, g, () => renderHots(), hc.duck !== false);
    renderHots();
    log('hot', i + 1, hc.label);
  }
  async function chooseHot(i, existing) {
    const [info] = await desk.chooseMedia('Choose a sound effect or voice-over');
    if (!info) return;
    setHotFile(i, info, existing);
  }
  function setHotFile(i, info, existing) {
    const hc = existing || { id: uid(), label: info.name.replace(/\.[^.]+$/, '').slice(0, 24), color: (i % 6) + 1, levelDb: 0, duck: true };
    Object.assign(hc, { path: info.path, name: info.name, sig: { size: info.size, mtime: info.mtime }, an: null, bad: false });
    S.show.hotCues[i] = hc; changed(); renderHots();
    queueAnalysis(hc, { buffer: true });
  }
  let hotEditing = -1;
  function editHot(i) {
    const hc = S.show.hotCues[i]; if (!hc) return;
    hotEditing = i;
    $('hNum').textContent = i + 1; $('hLabel').value = hc.label; $('hColor').value = hc.color || 1; $('hLevel').value = hc.levelDb || 0; $('hDuck').checked = hc.duck !== false;
    $('hFile').textContent = hc.path + (hc.an ? ` · ${hc.an.lufs} LUFS · ${fmt(hc.an.duration, true)}` : '');
    $('dlgHot').showModal();
  }
  on('dlgHot', 'close', () => {
    const hc = S.show.hotCues[hotEditing];
    if ($('dlgHot').returnValue === 'ok' && hc) { hc.label = $('hLabel').value.trim() || hc.label; hc.color = +$('hColor').value; hc.levelDb = +$('hLevel').value || 0; hc.duck = $('hDuck').checked; changed(); renderHots(); }
  });
  on('hChange', 'click', () => { const i = hotEditing; $('dlgHot').close(); chooseHot(i, S.show.hotCues[i]); });
  on('hRemove', 'click', () => { const hc = S.show.hotCues[hotEditing]; if (hc) { E.stopHot(hc.id); hotBuffers.delete(hc.id); } S.show.hotCues[hotEditing] = null; $('dlgHot').close(); changed(); renderHots(); });
  on('hots', 'click', e => {
    const b = e.target.closest('.hot'); if (!b) return;
    const i = +b.dataset.i;
    if (e.target.closest('[data-a="edit"]')) return editHot(i);
    fireHot(i);
  });
  on('hots', 'contextmenu', e => { const b = e.target.closest('.hot'); if (b) { e.preventDefault(); if (S.show.hotCues[+b.dataset.i]) editHot(+b.dataset.i); } });
  on('hots', 'dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  on('hots', 'drop', async e => {
    const b = e.target.closest('.hot'); if (!b || !e.dataTransfer.files.length) return; e.preventDefault();
    const [info] = await pathsToInfos([desk.pathForFile(e.dataTransfer.files[0])]);
    if (info) setHotFile(+b.dataset.i, info, S.show.hotCues[+b.dataset.i]);
  });

  /* ---------- pre-show / intermission music ---------- */
  const fillerState = { playing: false, id: null, sel: null, fading: false, ticket: 0 };
  async function fillerPlay(id) {
    const list = S.show.filler.filter(t => !t.missing);
    if (!list.length) { toast('Add pre-show music first (Pre-show & intermission tab).'); return; }
    let t = S.show.filler.find(x => x.id === (id || fillerState.sel)) || (S.show.fillerOpts.shuffle ? list[Math.floor(Math.random() * list.length)] : list[0]);
    // Each request gets a ticket. A fade-out or stop takes a new one, so a request still loading when GO is
    // pressed (a slow drive, a big file) can't start the music afterwards.
    const ticket = ++fillerState.ticket;
    log('filler start', t.name);
    try {
      await fillerDeck.load(t, mediaUrl(t.path), gainFor(t), 0);
      if (ticket !== fillerState.ticket) { log('filler start cancelled', t.name); return; }
      if (!t.duration) t.duration = fillerDeck.el.duration;
      fillerState.fading = false;
      await fillerDeck.play(1, fillerState.playing ? 0 : 1.5);
      if (ticket !== fillerState.ticket) { fillerDeck.stop(0.3); log('filler start cancelled', t.name); return; }
      fillerState.playing = true; fillerState.id = t.id;
      log('filler', t.name);
    } catch (err) { log('filler failed', t.name, err.message); t.missing = true; toast(`Couldn't play “${t.title}”. Skipping it.`); setTimeout(safe(fillerNext), 300); }
    renderLists(); pushStatus(true);
  }
  function fillerNext() {
    const list = S.show.filler.filter(t => !t.missing);
    if (!list.length) { fillerStop(); return; }
    let i = list.findIndex(t => t.id === fillerState.id), n;
    if (S.show.fillerOpts.shuffle && list.length > 1) { do { n = list[Math.floor(Math.random() * list.length)]; } while (n.id === fillerState.id); }
    else if (i + 1 < list.length) n = list[i + 1];
    else if (S.show.fillerOpts.loop) n = list[0];
    if (!n) { fillerStop(); return; }
    fillerState.sel = null;
    fillerPlay(n.id);
  }
  function fillerFadeOut(sec = 3) {
    fillerState.ticket++; // cancels a request still loading
    if (!fillerState.playing) return;
    fillerState.fading = true; fillerDeck.fade(0, sec, 'out');
    setTimeout(safe(() => { if (fillerState.fading) fillerStop(); }), sec * 1000 + 50);
    pushStatus(true);
  }
  function fillerStop() { fillerState.ticket++; fillerDeck.stop(0.05); fillerState.playing = false; fillerState.fading = false; renderLists(); pushStatus(true); }
  fillerDeck.el.addEventListener('ended', safe(() => { if (fillerState.playing && !fillerState.fading) fillerNext(); }));
  function renderFillerStrip() {
    const t = S.show.filler.find(x => x.id === fillerState.id);
    const txt = fillerState.playing && t ? `${fillerState.fading ? 'Fading: ' : '♪ '}${t.title} · ${fmt((t.duration || 0) - fillerDeck.time)} left` : 'Stopped';
    if ($('fillNow').textContent !== txt) $('fillNow').textContent = txt;
  }
  on('fPlay', 'click', () => fillerState.playing && !fillerState.fading ? fillerNext() : fillerPlay());
  on('fNext', 'click', () => fillerNext());
  on('fStop', 'click', () => fillerFadeOut(3));
  on('fLevel', 'input', e => { S.show.fillerOpts.levelDb = +e.target.value; E.ramp(fillerBus.gain, E.db2g(+e.target.value), 0.1); $('fLevelTxt').textContent = `${e.target.value} dB`; changed(); });
  on('fillLoop', 'change', e => { S.show.fillerOpts.loop = e.target.checked; changed(); });
  on('fillShuffle', 'change', e => { S.show.fillerOpts.shuffle = e.target.checked; changed(); });
  on('flist', 'click', e => {
    const row = e.target.closest('.row'); if (!row) return;
    const id = row.dataset.id;
    if (e.target.closest('[data-a="del"]')) { if (fillerState.id === id && fillerState.playing) fillerNext(); S.show.filler = S.show.filler.filter(t => t.id !== id); changed(); renderLists(); return; }
    fillerState.sel = id; renderLists();
  });
  on('flist', 'dblclick', e => { const row = e.target.closest('.row'); if (row) fillerPlay(row.dataset.id); });

  /* ---------- playlist interactions: select, drag to reorder, drop files ---------- */
  on('plist', 'click', e => { const row = e.target.closest('.row'); if (!row) return; S.selectedId = row.dataset.id; renderLists(); renderInspector(); });
  /* ---------- playlist right-click menu ----------
     Play now, play next, what happens after the song, move to the top or bottom, leave out, show the file,
     replace the file, delete. Pre-show music has its own shorter menu. Opens with a right-click, or the menu
     key / Shift+F10 on the selected song. Escape, a click elsewhere or scrolling closes it. */
  const ctx = { el: null, open: false, list: null, id: null, at: 0 };
  function ctxClose() { if (!ctx.open) return; ctx.open = false; ctx.el.hidden = true; ctx.el.replaceChildren(); }
  function ctxOpen(x, y, head, items) {
    if (!ctx.el) { ctx.el = h('div', { class: 'ctx', role: 'menu', hidden: true }); document.body.append(ctx.el); }
    const el = ctx.el;
    el.replaceChildren(h('div', { class: 'ctx-head' }, head), ...items.map(it => {
      if (it === '-') return h('hr');
      if (it.head) return h('div', { class: 'ctx-head' }, it.head);
      const b = h('button', { type: 'button', role: it.check != null ? 'menuitemradio' : 'menuitem', class: it.danger ? 'danger' : '', 'data-act': it.act || '', 'aria-checked': it.check != null ? String(!!it.check) : null },
        it.check != null ? h('span', { class: 'ck' }, it.check ? '●' : '') : null, it.label, it.key ? h('span', { class: 'k' }, it.key) : null);
      if (it.disabled) b.disabled = true;
      b.onclick = safe(async () => { ctxClose(); await it.fn(); });
      return b;
    }));
    el.hidden = false; ctx.open = true; ctx.at = performance.now();
    const r = el.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    el.style.left = Math.max(6, Math.min(x, vw - r.width - 6)) + 'px';
    el.style.top = Math.max(6, Math.min(y, vh - r.height - 6)) + 'px';
    const first = el.querySelector('button:not([disabled])'); if (first) first.focus();
  }
  document.addEventListener('mousedown', e => { if (ctx.open && !ctx.el.contains(e.target)) ctxClose(); }, true);
  window.addEventListener('blur', ctxClose); window.addEventListener('resize', ctxClose);
  // the person scrolling closes the menu; the list scrolling itself to the song (which can take a moment on a busy
  // computer) doesn't, or the menu vanished under the pointer
  for (const ev of ['wheel', 'touchmove']) document.addEventListener(ev, e => { if (ctx.open && !(ctx.el && ctx.el.contains(e.target))) ctxClose(); }, { capture: true, passive: true });
  document.addEventListener('keydown', e => {
    if (!ctx.open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); ctxClose(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopImmediatePropagation();
      const bs = [...ctx.el.querySelectorAll('button:not([disabled])')], i = bs.indexOf(document.activeElement);
      const j = (i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length; if (bs[j]) bs[j].focus();
      return;
    }
    if (e.key === ' ' || e.key === 'Enter') { e.stopImmediatePropagation(); return; } // activates the focused item, never GO
    e.stopImmediatePropagation(); e.preventDefault(); // nothing else reaches the show while the menu is open
  }, true);
  const TR_NAMES = { stop: 'Wait for GO', straight: 'Straight on', crossfade: 'Crossfade' };
  function moveTrack(t, where) {
    const arr = S.show.tracks, i = arr.indexOf(t); if (i < 0) return;
    arr.splice(i, 1); where === 'top' ? arr.unshift(t) : arr.push(t);
    if (S.live.state === 'playing' || S.live.state === 'paused') preload = { deck: null, id: null, promise: null }; // the next song may have changed
    log('moved', label(t), where);
    changed(); renderLists(); renderTransport(); pushProgram(); pushStatus(true);
    toast(`“${label(t)}” moved to the ${where}.`);
  }
  async function playNow(t) {
    const L = S.live;
    if (!t.enabled) { t.enabled = true; changed(); }
    if (L.state === 'playing' || L.state === 'paused') {
      if (L.currentId === t.id) { toast('That song is already playing.'); return; }
      const cur = byId(L.currentId);
      if (!(await ask(`Fade out “${label(cur)}” and play “${label(t)}” now?`, 'Play now', 'Keep playing'))) return;
      if (L.busy || L.xfade) { toast('A change is already happening. Try again in a moment.'); return; }
      if (S.live.currentId === t.id) return;
      L.played.delete(t.id); L.nextId = null; L.cueFrom = null;
      log('play now', label(t));
      await startTrack(t, { xfade: S.settings.fadeSec });
      return;
    }
    if (L.busy) return;
    if (fillerState.playing && S.settings.fillerAuto) fillerFadeOut(2.5);
    L.played.delete(t.id); L.cueFrom = null;
    log('play now', label(t));
    await startTrack(t);
  }
  async function replaceFile(t) {
    const L = S.live;
    if ((L.state === 'playing' || L.state === 'paused') && (t.id === L.currentId || (preload.id === t.id))) { toast("You can't replace the file of the song that's playing (or about to)."); return; }
    const picked = await desk.chooseMedia(`Replace the file for “${label(t)}”`);
    const info = picked && picked.find(p => p.exists); if (!info) return;
    Object.assign(t, { path: info.path, name: info.name, sig: { size: info.size, mtime: info.mtime }, an: null, anError: '', duration: 0, missing: false, vcodec: null, type: isVideo(info.name) ? 'video' : 'audio' });
    log('replaced file', label(t), info.name);
    queueAnalysis(t); changed(); renderLists(); renderInspector();
    toast(`“${label(t)}” now plays ${info.name}. Its cues, props and settings are kept; check the cue times if the new file is different.`, 7000);
  }
  function trackMenu(t, x, y) {
    const L = S.live, live = L.state === 'playing' || L.state === 'paused', isCur = live && L.currentId === t.id;
    const isNext = live ? (L.nextId === t.id || (nextAfter(L.currentId) || {}).id === t.id) : L.standbyId === t.id;
    S.selectedId = t.id; renderLists(); renderInspector();
    ctxOpen(x, y, label(t), [
      { act: 'now', label: live ? 'Play now (fade into it)' : 'Play now', disabled: isCur, fn: () => playNow(t) },
      { act: 'next', label: live ? 'Play next' : 'Stand by on this (play on GO)', key: 'dbl-click', disabled: isCur || isNext, fn: () => cueNext(t.id) },
      '-', { head: 'After this song' },
      ...['stop', 'straight', 'crossfade'].map(v => ({ act: 'tr-' + v, label: TR_NAMES[v] + (v === 'crossfade' ? ` (${t.xfade || S.settings.xfade} s)` : ''), check: t.transition === v, fn: () => { t.transition = v; changed(); renderLists(); renderInspector(); renderTransport(); } })),
      '-',
      { act: 'top', label: 'Send to top', disabled: tracks()[0] === t, fn: () => moveTrack(t, 'top') },
      { act: 'bottom', label: 'Send to bottom', disabled: tracks()[tracks().length - 1] === t, fn: () => moveTrack(t, 'bottom') },
      { act: 'skip', label: t.enabled ? 'Leave out of the show' : 'Put back in the show', disabled: isCur, fn: () => { t.enabled = !t.enabled; changed(); renderLists(); renderInspector(); renderTransport(); } },
      breakAfter(t.id) ? { act: 'unbreak', label: 'Remove the intermission after this', fn: () => removeBreak(breakAfter(t.id)) } : { act: 'break', label: 'Add intermission after this song', fn: () => addBreak(t) },
      '-',
      { act: 'reveal', label: 'Show file in folder', disabled: !t.path, fn: async () => { if (!(await desk.revealMedia(t.path))) toast("The file can't be found. Use Preflight → Find missing files."); } },
      { act: 'replace', label: 'Replace file…', disabled: isCur, fn: () => replaceFile(t) },
      '-',
      { act: 'delete', label: 'Delete from playlist', danger: true, disabled: isCur, fn: async () => { if (await ask(`Remove “${label(t)}” from the playlist? Its cues and props go too.`, 'Remove')) removeTrack(t); } }
    ]);
  }
  function fillerMenu(t, x, y) {
    fillerState.sel = t.id; renderLists();
    const arr = S.show.filler;
    const move = where => { const i = arr.indexOf(t); if (i < 0) return; arr.splice(i, 1); where === 'top' ? arr.unshift(t) : arr.push(t); changed(); renderLists(); };
    ctxOpen(x, y, t.title || t.name, [
      { act: 'now', label: 'Play now', disabled: fillerState.playing && fillerState.id === t.id, fn: () => { fillerState.sel = t.id; fillerPlay(t.id); } },
      '-',
      { act: 'top', label: 'Send to top', disabled: arr[0] === t, fn: () => move('top') },
      { act: 'bottom', label: 'Send to bottom', disabled: arr[arr.length - 1] === t, fn: () => move('bottom') },
      '-',
      { act: 'reveal', label: 'Show file in folder', fn: async () => { if (!(await desk.revealMedia(t.path))) toast("The file can't be found."); } },
      { act: 'delete', label: 'Remove from pre-show music', danger: true, fn: () => { if (fillerState.id === t.id && fillerState.playing) fillerNext(); S.show.filler = S.show.filler.filter(x => x.id !== t.id); changed(); renderLists(); } }
    ]);
  }
  function breakMenu(b, x, y) {
    const t = byId(b.afterId), live = S.live.inBreak === b.id;
    ctxOpen(x, y, `Intermission${t ? ` after “${label(t)}”` : ''}`, [
      ...(live ? [{ act: 'endbreak', label: 'End the intermission now', fn: () => endBreak() }, '-'] : [{ act: 'startbreak', label: 'Start the intermission now', disabled: S.live.state === 'playing' || S.live.state === 'paused', fn: () => startBreak(b) }, '-']),
      { head: 'Length' },
      ...[10, 15, 20, 25, 30].map(m => ({ act: 'len-' + m, label: `${m} minutes`, check: b.minutes === m, fn: () => { b.minutes = m; if (live) { S.phones.intermissionEnds = Date.now() + m * 60000; pushStatus(true); } changed(); renderLists(); renderTransport(); } })),
      '-',
      { act: 'msg', label: b.message ? 'Clear the custom message' : 'Use the phone message box text as its message', disabled: !b.message && !S.phones.message, fn: () => { b.message = b.message ? '' : S.phones.message; changed(); renderLists(); } },
      { act: 'delete', label: 'Remove intermission', danger: true, fn: () => removeBreak(b) }
    ]);
  }
  on('plist', 'contextmenu', e => { if (S.settings.showMode) { e.preventDefault(); toast('Show mode is on: turn it off (Ctrl+Shift+M) to change the playlist.'); return; } const br = e.target.closest('.brk'); if (br) { e.preventDefault(); const b = (S.show.breaks || []).find(x => x.id === br.dataset.brk); if (b) breakMenu(b, e.clientX, e.clientY); return; } const row = e.target.closest('.row'); if (!row) return; e.preventDefault(); const t = byId(row.dataset.id); if (t) trackMenu(t, e.clientX, e.clientY); });
  on('flist', 'contextmenu', e => { const row = e.target.closest('.row'); if (!row) return; e.preventDefault(); const t = S.show.filler.find(x => x.id === row.dataset.id); if (t) fillerMenu(t, e.clientX, e.clientY); });
  on('plist', 'dblclick', e => { const row = e.target.closest('.row'); if (row) cueNext(row.dataset.id); });
  function setupDrag(listId, getArr, setArr, where) {
    const list = $(listId);
    let dragId = null;
    const clear = () => list.querySelectorAll('.drop-before,.drop-after').forEach(r => r.classList.remove('drop-before', 'drop-after'));
    const target = e => { const rows = [...list.querySelectorAll('.row')]; for (const r of rows) { const b = r.getBoundingClientRect(); if (e.clientY < b.top + b.height / 2) return { row: r, before: true }; } return rows.length ? { row: rows[rows.length - 1], before: false } : null; };
    on(list, 'dragstart', e => { if (S.settings.showMode) { e.preventDefault(); return; } const row = e.target.closest('.row'); if (!row) return; dragId = row.dataset.id; e.dataTransfer.setData('text/x-sp-' + where, dragId); e.dataTransfer.effectAllowed = 'move'; });
    on(list, 'dragend', () => { dragId = null; clear(); list.classList.remove('over'); });
    on(list, 'dragover', e => {
      const types = e.dataTransfer.types;
      if (S.settings.showMode) return; // show mode: nothing dropped in by accident
      if (!(types.includes('text/x-sp-' + where) || types.includes('Files'))) return;
      e.preventDefault(); clear();
      const tg = target(e); if (tg) tg.row.classList.add(tg.before ? 'drop-before' : 'drop-after'); else list.classList.add('over');
    });
    on(list, 'dragleave', e => { if (!list.contains(e.relatedTarget)) { clear(); list.classList.remove('over'); } });
    on(list, 'drop', async e => {
      e.preventDefault(); const tg = target(e); clear(); list.classList.remove('over');
      const arr = getArr();
      let idx = tg ? arr.findIndex(t => t.id === tg.row.dataset.id) + (tg.before ? 0 : 1) : arr.length;
      const moving = e.dataTransfer.getData('text/x-sp-' + where);
      if (moving) {
        const from = arr.findIndex(t => t.id === moving); if (from < 0) return;
        const [item] = arr.splice(from, 1); if (from < idx) idx--;
        arr.splice(idx, 0, item); setArr(arr);
        preload = preload.id ? { deck: null, id: null, promise: null } : preload; // the next song may have changed
        changed(); renderLists(); renderTransport(); pushStatus(true);
      } else if (e.dataTransfer.files.length) {
        const infos = await pathsToInfos([...e.dataTransfer.files].map(f => desk.pathForFile(f)).filter(Boolean));
        await addFiles(infos, where, idx);
      }
    });
  }
  setupDrag('plist', () => S.show.tracks, a => { S.show.tracks = a; }, 'show');
  setupDrag('flist', () => S.show.filler, a => { S.show.filler = a; }, 'filler');
  for (const [zone, where] of [['dropShow', 'show'], ['dropFill', 'filler']]) {
    on(zone, 'dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); $(zone).classList.add('over'); } });
    on(zone, 'dragleave', () => $(zone).classList.remove('over'));
    on(zone, 'drop', async e => { e.preventDefault(); $(zone).classList.remove('over'); await addFiles(await pathsToInfos([...e.dataTransfer.files].map(f => desk.pathForFile(f)).filter(Boolean)), where); });
  }
  // Files dropped anywhere else go to the show playlist instead of opening in the window.
  document.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', safe(async e => { if (e.defaultPrevented) return; e.preventDefault(); if (e.dataTransfer.files.length) await addFiles(await pathsToInfos([...e.dataTransfer.files].map(f => desk.pathForFile(f)).filter(Boolean)), $('panelFiller').hidden ? 'show' : 'filler'); }));
  function moveSelected(dir) {
    const arr = tracks(), i = arr.findIndex(t => t.id === S.selectedId); if (i < 0) return;
    const j = clamp(i + dir, 0, arr.length - 1); if (i === j) return;
    [arr[i], arr[j]] = [arr[j], arr[i]]; preload = { deck: null, id: null, promise: null };
    changed(); renderLists(); renderTransport(); pushStatus(true);
  }

  /* ---------- inspector bindings ---------- */
  const bind = (id, ev, fn) => on(id, ev, e => { const t = sel(); if (!t) return; fn(t, e.target); changed(); renderListsSoon(); renderNowText(); });
  bind('iDance', 'input', (t, el) => { t.dance = el.value; });
  bind('iTitle', 'input', (t, el) => { t.title = el.value; });
  bind('iClass', 'input', (t, el) => { t.cls = el.value; });
  bind('iNotes', 'input', (t, el) => { t.notes = el.value; });
  bind('iTrans', 'change', (t, el) => { t.transition = el.value; $('iXfade').disabled = t.transition !== 'crossfade'; renderTransport(); });
  bind('iXfade', 'change', (t, el) => { t.xfade = clamp(+el.value || 5, 0.5, 30); });
  bind('iStart', 'change', (t, el) => { const v = parseTime(el.value); t.startAt = isNaN(v) ? t.startAt : clamp(v, 0, Math.max(0, (t.duration || 0) - 1)); renderInspector(); });
  bind('iEnd', 'change', (t, el) => { const v = el.value.trim() ? parseTime(el.value) : 0; t.endAt = isNaN(v) ? t.endAt : (v > 0 ? clamp(v, (t.startAt || 0) + 1, t.duration || v) : 0); renderInspector(); });
  bind('iFadeIn', 'change', (t, el) => { t.fadeIn = clamp(Math.round((+el.value || 0) * 10) / 10, 0, Math.min(30, effLen(t))); renderInspector(); });
  bind('iFadeOut', 'change', (t, el) => { t.fadeOut = clamp(Math.round((+el.value || 0) * 10) / 10, 0, Math.min(30, effLen(t))); renderInspector(); });
  // the song editor: a big zoomable waveform (js/song-editor.js)
  const songEd = window.SongEditor({
    mediaUrl: t => mediaUrl(t.path),
    peaks: t => { if (!t.an || !t.an.peaks) return null; let pk = peakCache.get(t.an.peaks); if (!pk) { pk = i8FromB64(t.an.peaks); peakCache.set(t.an.peaks, pk); } return pk; },
    changed: t => { changed(); renderListsSoon(); if (S.selectedId === t.id) renderInspector(); pushStatus(true); },
    addCue: (t, at) => { const c = { id: uid(), t: Math.round(clamp(at, 0, t.duration || at) * 10) / 10, type: $('cueType').value, text: '' }; t.cues.push(c); t.cues.sort((a, b) => a.t - b.t); changed(); if (S.selectedId === t.id) renderInspector(); },
    // Listening goes out of the show's output, so it's only allowed while nothing else is playing there.
    canPreview: () => { const L = S.live; return L.state === 'playing' || L.state === 'paused' ? 'Listening is off while a song is playing or paused, so nothing extra goes out to the speakers.' : fillerState.playing ? 'Listening is off while the pre-show music plays.' : ''; },
    sinkId: () => S.settings.outputId || '', volume: t => clamp(E.db2g(gainFor(t)), 0, 1),
    fmt, parseTime, log: (...a) => log(...a)
  });
  on('iEditWave', 'click', () => { const t = sel(); if (!t) return; if (!t.path || t.missing) { toast('The file is missing, so there is no waveform to edit.'); return; } songEd.open(t); });
  bind('iTrim', 'change', (t, el) => { t.trimDb = clamp(+el.value || 0, -20, 12); if (active && active.track === t) E.ramp(active.trim.gain, E.db2g(gainFor(t)), 0.3); renderInspector(); });
  bind('iShowProps', 'change', (t, el) => { t.showProps = el.checked; renderPropsBox(); });
  bind('iEnabled', 'change', (t, el) => { if (!el.checked && t.id === S.live.currentId && S.live.state === 'playing') { el.checked = true; toast("The song that's playing stays in the show."); return; } t.enabled = el.checked; renderInspector(); });
  on('iRemove', 'click', async () => {
    const t = sel(); if (!t) return;
    if (t.id === S.live.currentId && (S.live.state === 'playing' || S.live.state === 'paused')) { toast("You can't remove the song that's playing."); return; }
    if (!(await ask(`Remove “${label(t)}” from the playlist? Its cues and props go too.`, 'Remove'))) return;
    removeTrack(t);
  });
  function removeTrack(t) {
    const L = S.live;
    if (t.id === L.currentId && (L.state === 'playing' || L.state === 'paused')) { toast("You can't remove the song that's playing."); return false; }
    const after = nextAfter(t.id); // worked out before it's gone
    const i = tracks().indexOf(t); if (i < 0) return false;
    const b = breakAfter(t.id); // its intermission stays where it was: after the song before
    if (b) { const prev = tracks()[i - 1]; if (prev && !breakAfter(prev.id)) b.afterId = prev.id; else S.show.breaks = S.show.breaks.filter(x => x !== b); }
    S.show.tracks.splice(i, 1);
    if (L.standbyId === t.id) { L.standbyId = after && after.id !== t.id ? after.id : null; if (!L.standbyId && L.state === 'standby') L.state = 'idle'; }
    if (L.nextId === t.id) L.nextId = null;
    L.played.delete(t.id);
    if (S.selectedId === t.id) S.selectedId = (tracks()[i] || tracks()[i - 1] || {}).id || null;
    log('removed', label(t));
    changed(); renderLists(); renderInspector(); renderTransport(); pushProgram(); pushStatus(true);
    return true;
  }
  on('iCueNext', 'click', () => { const t = sel(); if (t) { cueNext(t.id); renderInspector(); } });
  on('bRestart', 'click', restart);
  on('bResetShow', 'click', resetShow);
  on('bAddCue', 'click', () => {
    const t = sel(); if (!t) return;
    const L = S.live, isCur = active && active.track === t && (L.state === 'playing' || L.state === 'paused');
    addCue(t, isCur ? active.time : (t.cues.length ? Math.max(...t.cues.map(c => c.t)) + 5 : effStart(t)));
  });
  const addProp = () => { const t = sel(), v = $('propNew').value.trim(); if (!t || !v) return; t.props.push({ id: uid(), text: v }); $('propNew').value = ''; changed(); renderInspector(); renderPropsBox(); };
  on('bAddProp', 'click', addProp);
  on('propNew', 'keydown', e => { if (e.key === 'Enter') addProp(); });
  on('segTrans', 'click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const L = S.live, t = active && active.track && (L.state === 'playing' || L.state === 'paused') ? active.track : byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null);
    if (!t) return;
    t.transition = b.dataset.v; changed(); renderTransport(); renderLists(); renderInspector();
  });

  /* ---------- transport buttons + keys ---------- */
  on('bGo', 'click', go);
  on('bFade', 'click', fadeToNext);
  on('bFadeOut', 'click', fadeOut);
  on('bPause', 'click', pause);
  on('bStop', 'click', () => stopNow(true));
  document.addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.closest('dialog')) b.blur(); }, true);
  document.addEventListener('keydown', safe(e => {
    const tg = e.target;
    if (tg.closest && tg.closest('input:not([type=range]):not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable="true"]')) { if (e.key === 'Escape') tg.blur(); return; }
    if (tg.matches && tg.matches('input[type=range]') && /^Arrow/.test(e.key)) return; // arrows still nudge a slider
    if (document.querySelector('dialog:modal')) return;
    if (e.ctrlKey || e.metaKey) return;
    const k = e.key;
    if ((k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) && sel()) { e.preventDefault(); const row = document.querySelector(`#plist .row[data-id="${sel().id}"]`); const r = row ? row.getBoundingClientRect() : { left: 200, bottom: 200 }; trackMenu(sel(), r.left + 40, r.bottom); return; }
    if (k === ' ' || k === 'Spacebar') { e.preventDefault(); if (!e.repeat) go(); }
    else if (k === 'Escape') { e.preventDefault(); e.shiftKey ? stopNow(true) : fadeOut(); }
    else if (k === 'f' || k === 'F') fadeToNext();
    else if (k === 'p' || k === 'P') pause();
    else if (k === 'c' || k === 'C') { e.preventDefault(); /* the C itself must not be typed into the New cue box */ const L = S.live; if (active && active.track && (L.state === 'playing' || L.state === 'paused')) addCue(active.track, active.time); else if (sel()) $('bAddCue').click(); }
    else if (k === 'r' || k === 'R') restart();
    else if (k === 'b' || k === 'B') fillerState.playing && !fillerState.fading ? fillerFadeOut(3) : fillerPlay();
    else if (/^[1-8]$/.test(k) && !e.repeat) fireHot(+k - 1);
    else if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) { e.preventDefault(); moveSelected(k === 'ArrowUp' ? -1 : 1); }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); const arr = tracks(), i = arr.findIndex(t => t.id === S.selectedId); const j = clamp(i + (k === 'ArrowUp' ? -1 : 1), 0, arr.length - 1); if (arr[j]) { S.selectedId = arr[j].id; renderLists(); renderInspector(); } }
    else if (k === 'Enter' && sel()) cueNext(S.selectedId);
  }), true);

  /* ---------- backup laptop (hot standby) ----------
     Main: sends the show when it changes and where it is twice a second (to any backup that connected with the code).
     Backup: loads the main's show (finding the files on this laptop), shows what the main is doing, keeps GO locked,
     and on Take over starts the same song at the same moment. */
  const sbS = { status: {}, following: false, m: null, recvAt: 0, showKey: '', lostAt: 0, took: false };
  const sbCodeGen = () => String(Math.floor(100000 + Math.random() * 900000));
  function sbSendShow() { if (S.settings.sbRole === 'main') { try { desk.standbySend({ t: 'show', show: S.show, name: S.show.name }); } catch (_) {} } }
  function sbLive() {
    const L = S.live;
    return { t: 'live', state: L.state, currentId: L.currentId, standbyId: L.standbyId, nextId: L.nextId, pos: active ? active.time : 0, played: [...L.played],
      filler: fillerState.playing && !fillerState.fading ? fillerState.id : null, intermissionLeft: S.phones.intermissionEnds > Date.now() ? (S.phones.intermissionEnds - Date.now()) / 1000 : 0, inBreak: L.inBreak || null, sentAt: Date.now() };
  }
  setInterval(() => { if (S.settings.sbRole === 'main' && sbS.status.peers) { try { desk.standbySend(sbLive()); } catch (_) {} } }, 500);
  async function sbApply(start) {
    const r = S.settings.sbRole;
    if (r === 'main' && !/^\d{6}$/.test(S.settings.sbCode || '')) { S.settings.sbCode = sbCodeGen(); saveSettings(); }
    sbS.following = false; sbS.m = null; sbS.showKey = ''; unbanner('standby');
    if (!start && r === 'backup') { await desk.standbyConfig({ role: 'off' }); renderSb(); return; }
    await desk.standbyConfig(r === 'main' ? { role: 'main', code: S.settings.sbCode } : r === 'backup' ? { role: 'backup', host: S.settings.sbHost, code: S.settings.sbCode } : { role: 'off' });
    if (r === 'main') setTimeout(sbSendShow, 300);
    renderSb();
  }
  // The main's show, with each file found on this laptop: the same path, or the same name in the chosen music folder.
  async function sbLoadShow(show) {
    const key = JSON.stringify([show.id, show.name, show.tracks.map(t => [t.id, t.path, t.enabled, t.transition, t.xfade, t.startAt, t.endAt, t.fadeIn, t.fadeOut, t.dance, t.cues.length, (t.props || []).length]), show.filler.map(t => t.path), (show.breaks || []).map(b => [b.afterId, b.minutes, b.message]), (show.hotCues || []).map(h => h && h.path)]);
    if (key === sbS.showKey) return;
    sbS.showKey = key;
    const items = [...show.tracks, ...show.filler, ...(show.hotCues || []).filter(Boolean)];
    const infos = await desk.statMedia(items.map(t => t.path)).catch(() => []);
    const missing = items.filter((t, i) => !(infos[i] && infos[i].exists));
    let found = {};
    if (missing.length && S.settings.sbDir) found = await desk.findMediaIn(S.settings.sbDir, missing.map(t => t.name || t.path.split(/[\\/]/).pop())).catch(() => ({}));
    let still = 0;
    for (const t of missing) { const p = found[String(t.name || t.path.split(/[\\/]/).pop()).toLowerCase()]; if (p) t.path = p; else still++; }
    loadShow(show, null, false);
    sbS.missing = still;
    log('backup: loaded the main laptop\'s show', show.name, still ? `${still} files not found here` : 'all files found');
    sbMirror();
  }
  function sbMirror() {
    const m = sbS.m; if (!m) return;
    const L = S.live;
    L.played = new Set(m.played || []);
    const t = byId(m.currentId) || byId(m.standbyId);
    if (t && L.standbyId !== t.id) { L.standbyId = t.id; if (L.state === 'idle' || L.state === 'ended') L.state = 'standby'; renderListsSoon(); renderTransport(); }
  }
  function sbBannerText() {
    const m = sbS.m, st = sbS.status;
    if (!st.connected) return `BACKUP · not connected to the main laptop (${S.settings.sbHost || 'no address'}). Trying again…`;
    if (!m) return 'BACKUP · connected, waiting for the main laptop…';
    const t = byId(m.currentId), age = (Date.now() - sbS.recvAt) / 1000;
    const what = (m.state === 'playing' || m.state === 'paused') && t ? `${m.state === 'paused' ? 'Paused' : 'Playing'} #${numberOf(t)} ${label(t)} · ${fmt(m.pos - effStart(t) + (m.state === 'playing' ? age : 0))} of ${fmt(effLen(t))}` : m.intermissionLeft > 0 ? `Intermission · ${fmt(m.intermissionLeft - age)} left` : byId(m.standbyId) ? `Standing by on #${numberOf(byId(m.standbyId))} ${label(byId(m.standbyId))}` : m.state;
    return `BACKUP · following ${st.mainName || 'the main laptop'}: ${what}${sbS.missing ? ` · ⚠ ${sbS.missing} file${sbS.missing === 1 ? '' : 's'} not found on this laptop` : ''}`;
  }
  desk.onStandbyStatus(st => {
    sbS.status = st;
    if (S.settings.sbRole === 'backup') sbS.following = !!st.connected || !!sbS.m;
    if (st.lost && S.settings.sbRole === 'backup') { sbS.lostAt = Date.now(); log('backup: the main laptop went away'); }
    renderSb();
  });
  desk.onStandbyMsg(safe(async m => {
    if (m.t === 'tookover' && S.settings.sbRole === 'main') { banner('standby', 'The BACKUP laptop has taken over the show. Stop this laptop\'s sound so the music isn\'t doubled.', 'warn', [{ label: 'Stop the sound now', fn: () => { stopNow(true); fillerStop(); } }]); return; }
    if (S.settings.sbRole !== 'backup' || sbS.took) return;
    if (m.t === 'show') { sbS.following = true; await sbLoadShow(m.show); }
    else if (m.t === 'live') { sbS.following = true; sbS.m = m; sbS.recvAt = Date.now(); sbS.lostAt = 0; sbMirror(); }
    else if (m.t === 'denied') { toast('The main laptop refused the code. Check it in Settings → Reliability on the main laptop.', 7000); }
  }));
  // While following: the banner, and taking over by itself if asked to and the main goes quiet mid-song.
  setInterval(safe(() => {
    if (S.settings.sbRole !== 'backup' || sbS.took) return;
    const quiet = sbS.m && Date.now() - sbS.recvAt > 3000;
    banner('standby', quiet ? `⚠ The MAIN laptop has stopped answering (${Math.round((Date.now() - sbS.recvAt) / 1000)} s). Take over now?` : sbBannerText(), quiet ? 'warn' : 'info', [{ label: 'Take over now', fn: () => sbTakeOver('by hand') }]);
    if (quiet && S.settings.sbAuto && sbS.m.state === 'playing' && Date.now() - sbS.recvAt > 5000) sbTakeOver('the main laptop stopped answering');
  }), 1000);
  async function sbTakeOver(why) {
    if (S.settings.sbRole !== 'backup' || sbS.took) { if (why === 'by hand') toast('This laptop isn\'t set up as a backup (Settings → Reliability → Backup laptop).'); return; }
    const m = sbS.m;
    if (!m) { toast('There is nothing to take over yet: the main laptop hasn\'t sent where it is.'); return; }
    sbS.took = true; sbS.following = false;
    const age = (Date.now() - sbS.recvAt) / 1000, L = S.live, t = byId(m.currentId);
    log('backup: taking over', why, m.state, t ? label(t) : '', m.pos, `+${age.toFixed(2)} s`);
    try { desk.standbyTellMain({ t: 'tookover' }); } catch (_) {}
    S.settings.sbRole = 'off'; saveSettings(); await desk.standbyConfig({ role: 'off' });
    L.played = new Set(m.played || []);
    if (m.intermissionLeft > age) S.phones.intermissionEnds = Date.now() + (m.intermissionLeft - age) * 1000;
    if (m.inBreak) L.inBreak = m.inBreak;
    if (m.state === 'playing' && t) {
      const at = m.pos + (m.state === 'playing' ? age : 0) + 0.12;
      if (at < effEnd(t) - 0.5) await startTrack(t, { at, fadeIn: 0.25 });
      else { const n = nextAfter(t.id); L.standbyId = n ? n.id : null; setState(n ? 'standby' : 'ended'); }
    } else if (m.state === 'paused' && t) { L.standbyId = t.id; L.cueFrom = { id: t.id, at: m.pos }; setState('standby'); }
    else { const s2 = byId(m.standbyId); if (s2) { L.standbyId = s2.id; setState('standby'); } }
    if (m.filler) fillerPlay(m.filler);
    banner('standby', `This laptop has taken over the show (${why}). It is now the main laptop.`, 'info');
    renderSb(); renderTransport(); renderLists();
    sbS.took = false;
  }
  function renderSb() {
    const r = S.settings.sbRole || 'off', st = sbS.status || {};
    document.querySelectorAll('#sbRole button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === r)));
    $('sbMain').hidden = r !== 'main'; $('sbBackup').hidden = r !== 'backup';
    $('sbAddr').textContent = (st.ips && st.ips.length ? st.ips.join(' or ') : 'this laptop\'s network address');
    $('sbCodeTxt').textContent = S.settings.sbCode || '–';
    $('sbMainMsg').textContent = r !== 'main' ? '' : st.error ? st.error : st.peers ? `${st.peers} backup laptop${st.peers === 1 ? ' is' : 's are'} following this one.` : 'No backup laptop is connected yet. (If Windows asks whether to allow Recital Show Player on the network, choose Allow.)';
    $('sbHost').value = S.settings.sbHost || ''; if (r === 'backup') $('sbCode').value = S.settings.sbCode || '';
    $('sbDirTxt').textContent = S.settings.sbDir || 'Same place as on the main laptop';
    $('sbAuto').checked = !!S.settings.sbAuto;
    $('sbBackMsg').textContent = r !== 'backup' ? '' : st.error ? st.error : st.connected ? `Following ${st.mainName || 'the main laptop'}.${sbS.missing ? ` ${sbS.missing} file(s) aren't on this laptop: choose the music folder.` : ''}` : st.role === 'backup' ? 'Connecting…' : 'Not following.';
  }
  document.querySelectorAll('#sbRole button').forEach(b => b.addEventListener('click', safe(async () => {
    S.settings.sbRole = b.dataset.v; if (b.dataset.v === 'backup') S.settings.sbCode = '';
    unbanner('standby');
    saveSettings(); await sbApply(false);
  })));
  on('sbNewCode', 'click', async () => { S.settings.sbCode = sbCodeGen(); saveSettings(); await sbApply(true); });
  on('sbHost', 'change', () => { S.settings.sbHost = $('sbHost').value.trim(); saveSettings(); });
  on('sbCode', 'change', () => { S.settings.sbCode = $('sbCode').value.replace(/\D/g, '').slice(0, 6); saveSettings(); });
  on('sbAuto', 'change', () => { S.settings.sbAuto = $('sbAuto').checked; saveSettings(); });
  on('sbDirPick', 'click', async () => { const d = await desk.chooseFolder('Choose the folder with the show\'s music on this laptop'); if (d) { S.settings.sbDir = d; saveSettings(); sbS.showKey = ''; renderSb(); } });
  on('sbConnect', 'click', async () => {
    S.settings.sbHost = $('sbHost').value.trim(); S.settings.sbCode = $('sbCode').value.replace(/\D/g, '').slice(0, 6); saveSettings();
    if (!S.settings.sbHost || S.settings.sbCode.length !== 6) { toast('Enter the main laptop\'s address and its 6-digit code (shown on the main laptop under Settings → Reliability).', 6000); return; }
    await sbApply(true);
  });
  on('sbTake', 'click', () => sbTakeOver('by hand'));

  /* ---------- updates ----------
     A newer build on GitHub is offered in a banner, only when no show is running (nothing playing, nothing played
     yet, or the show is over). Download, then Install; installing is refused while music plays. */
  const upd = { last: null, file: '', checking: false };
  const showBusy = () => S.live.state === 'playing' || S.live.state === 'paused' || (S.live.played.size > 0 && S.live.state !== 'ended') || fillerState.playing;
  async function checkUpdates(byHand) {
    if (upd.checking) return; upd.checking = true;
    try {
      const r = await desk.updateCheck(); upd.last = r;
      const msg = !r.ok ? r.error : r.available ? `Version ${r.version} (build ${r.build}) is available.` : `You have the newest version${appVersion ? ` (${appVersion})` : ''}.`;
      $('sUpdMsg').textContent = msg;
      if (r.ok && r.available && (byHand || !showBusy())) offerUpdate(r);
      if (byHand && !r.ok) toast(r.error, 6000);
    } catch (err) { $('sUpdMsg').textContent = String(err.message || err); }
    finally { upd.checking = false; }
    await checkEffects(false);
  }
  function offerUpdate(r) {
    const acts = r.canDownload ? [{ label: 'Download', fn: () => downloadUpdate() }] : [];
    acts.push({ label: 'What\'s new', fn: () => desk.updatePage() });
    banner('update', `A new version of Recital Show Player is out: ${r.version} (build ${r.build}). You have ${r.current}.`, 'info', acts);
  }
  async function downloadUpdate() {
    banner('update', 'Downloading the new version…', 'info');
    const r = await desk.updateDownload();
    if (!r.ok) { banner('update', `The download didn't finish: ${r.error}`, 'warn', [{ label: 'Try again', fn: () => downloadUpdate() }]); return; }
    upd.file = r.file;
    banner('update', `The new version is downloaded. ${navigator.platform.startsWith('Mac') ? 'Install opens it: drag the app into Applications.' : 'Install closes Recital Show Player and runs the installer.'} Not during a show.`, 'info', [{ label: 'Install', fn: () => installUpdate() }]);
  }
  async function installUpdate() {
    if (showBusy()) { toast('Install it after the show: the show is running.', 5000); return; }
    if (S.dirty) await save().catch(() => {});
    const r = await desk.updateInstall();
    if (!r.ok) toast(`Couldn't install: ${r.error}`, 6000);
  }
  /* Effects updates: newer Audio Fixer and Mid Verb modules from the StreamingIdiot plugins' latest release, offered
     like app updates (in a banner, never during a show). Updating swaps them in at once, with a short crossfade. */
  async function checkEffects(byHand) {
    try {
      const r = await desk.fxCheck();
      if (!r.ok) { if (byHand) toast(r.error, 6000); return r; }
      if (!r.available) { if (byHand) toast(`The effects are up to date (${fxVersions()}).`, 4000); return r; }
      if (byHand || !showBusy()) banner('effects', `New StreamingIdiot effects are out: ${r.names.length > 1 ? r.names.slice(0, -1).join(', ') + ' and ' + r.names[r.names.length - 1] : r.names[0]} ${r.version}. You have ${fxVersions()}.`, 'info',
        [{ label: 'Update effects', fn: () => updateEffects() }, { label: 'What\'s new', fn: () => desk.fxPage() }]);
      return r;
    } catch (err) { if (byHand) toast(String(err.message || err), 6000); return { ok: false, error: String(err.message || err) }; }
  }
  async function updateEffects() {
    if (showBusy()) { toast('Update the effects after the show: the show is running.', 5000); return false; }
    banner('effects', 'Downloading the new effects…', 'info');
    const r = await desk.fxDownload();
    if (!r.ok) { banner('effects', `The effects update didn't finish: ${r.error}`, 'warn', [{ label: 'Try again', fn: () => updateEffects() }]); return false; }
    await E.loadEffects(); applySettings();
    unbanner('effects'); fxModRender();
    toast(`Effects updated: ${fxVersions()}.`, 5000);
    return true;
  }
  desk.onUpdateProgress(p => { const b = document.querySelector('.banner[data-id="update"] span'); if (b && p) b.textContent = `Downloading the new version… ${Math.round(p * 100)}%`; });
  on('sUpdCheck', 'click', () => checkUpdates(true));
  on('sUpdOn', 'change', () => { S.settings.updOn = $('sUpdOn').checked; saveSettings(); });
  setTimeout(safe(() => { if (S.settings.updOn !== false && !showBusy()) checkUpdates(false); }), 20000);
  setInterval(safe(() => { if (S.settings.updOn !== false && !showBusy()) checkUpdates(false); }), 6 * 3600 * 1000);

  /* ---------- run sheet ----------
     The running order on paper, for crew clipboards and the booth: each number with when it starts (from the top of
     the show), its length, class, what happens after it, its cues with times, props and notes; intermissions in
     place. Printed to a PDF by the main process. */
  function runSheetHTML() {
    const E2 = escH, list = enabled(), CTC = { light: '#F2C200', prop: '#F07B24', spot: '#19A7BC', sound: '#9A6BF7', stage: '#45A852', note: '#97A0B8' };
    const TR = { stop: 'Wait for GO', straight: 'Straight on', crossfade: 'Crossfade' };
    let at = 0, rows = '';
    list.forEach((t, i) => {
      const cues = t.cues.slice().sort((a, b) => a.t - b.t);
      const props = t.showProps !== false ? t.props.map(p => p.text).filter(Boolean) : [];
      const after = i === list.length - 1 ? 'End of show' : t.transition === 'crossfade' ? `Crossfade ${+t.xfade || 0}s` : TR[t.transition] || 'Wait for GO';
      rows += `<tr class="num"><td class="n">${i + 1}</td><td class="at">${fmt(at)}</td><td><div class="dance">${E2(t.dance || t.title || t.name)}</div>${t.dance && t.title ? `<div class="sub">${E2(t.title)}</div>` : ''}${t.cls ? `<div class="sub">${E2(t.cls)}</div>` : ''}</td><td class="len">${fmt(effLen(t))}${t.type === 'video' ? '<div class="sub">video</div>' : ''}</td><td class="after">${E2(after)}</td></tr>`;
      if (cues.length || props.length || t.notes) {
        rows += `<tr class="det"><td></td><td></td><td colspan="3">`;
        if (cues.length) rows += `<table class="cues">${cues.map(c => `<tr><td class="ct">${fmt(Math.max(0, c.t - effStart(t)))}</td><td><span class="tag" style="background:${CTC[c.type] || '#999'}">${E2(CT[c.type] || 'Cue')}</span></td><td>${E2(c.text)}</td></tr>`).join('')}</table>`;
        if (props.length) rows += `<div class="props"><b>Props:</b> ${props.map(E2).join(', ')}</div>`;
        if (t.notes) rows += `<div class="notes"><b>Notes:</b> ${E2(t.notes)}</div>`;
        rows += `</td></tr>`;
      }
      at += effLen(t) - (t.transition === 'crossfade' && i < list.length - 1 ? Math.min(+t.xfade || 0, effLen(t)) : 0);
      const b = breakAfter(t.id);
      if (b && i < list.length - 1) { rows += `<tr class="brk"><td class="n">☕</td><td class="at">${fmt(at)}</td><td colspan="2"><b>Intermission</b> · ${b.minutes} min${b.message ? ` · ${E2(b.message)}` : ''}</td><td></td></tr>`; at += b.minutes * 60; }
    });
    const d = new Date(), date = d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    return `<!doctype html><html><head><meta charset="utf-8"><title>${E2(S.show.name)} run sheet</title><style>
      body{font:11px/1.35 Arial,Helvetica,sans-serif;color:#111;margin:0}
      h1{font-size:20px;margin:0 0 2px} .meta{color:#555;margin-bottom:10px}
      table.sheet{width:100%;border-collapse:collapse} .sheet th{text-align:left;font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:#555;border-bottom:2px solid #111;padding:4px 6px}
      .sheet td{padding:5px 6px;vertical-align:top} tr.num td{border-top:1px solid #bbb} tr.num{break-inside:avoid}
      .n{width:24px;font-weight:700;font-size:13px} .at,.len,.ct{font-variant-numeric:tabular-nums;white-space:nowrap} .at{width:52px} .len{width:52px} .after{width:110px;color:#333}
      .dance{font-weight:700;font-size:13px} .sub{color:#555;font-size:10px}
      tr.det td{padding-top:0} table.cues{border-collapse:collapse;margin:0 0 4px} .cues td{padding:1px 8px 1px 0} .ct{color:#333;width:40px} .cues td:nth-child(2){width:62px}
      .tag{display:inline-block;color:#000;font-size:8.5px;font-weight:700;padding:1px 5px;border-radius:3px;text-transform:uppercase;letter-spacing:.04em}
      .props,.notes{margin:2px 0} tr.brk td{background:#f1f1f1;border-top:1px solid #bbb;border-bottom:1px solid #bbb;padding:7px 6px}
    </style></head><body>
      <h1>${E2(S.show.name)}</h1>
      <div class="meta">Run sheet · ${E2(date)} · ${list.length} numbers · running time ${fmt(at)} including intermissions</div>
      <table class="sheet"><thead><tr><th>#</th><th>Starts</th><th>Number</th><th>Length</th><th>After it</th></tr></thead><tbody>${rows}</tbody></table>
    </body></html>`;
  }
  async function printRunSheet() {
    if (!enabled().length) { toast('Add songs to the show first.'); return; }
    const r = await desk.runSheetPdf(runSheetHTML(), `${S.show.name || 'Show'} run sheet`);
    if (r.ok) toast('Run sheet saved and opened.'); else if (!r.canceled) toast(`The run sheet couldn't be saved: ${r.error}`, 6000);
  }
  on('bRunSheet', 'click', () => printRunSheet());

  /* ---------- folding boxes ----------
     The boxes in the right-hand column (Output, Pre-show / intermission, Message to phones, Crew chat, Hot sounds, Song details)
     fold down to their heading: click the heading or its arrow. Remembered between runs. */
  const FOLDS = [['meters', '#desk > .meters'], ['filler', '#desk > .fillstrip'], ['phones', '#desk > .phonebox'], ['chat', '#chatBox'], ['hots', '#desk > .hotbox']];
  function setFold(key, folded) {
    const box = key === 'details' ? $('insp') : document.querySelector(FOLDS.find(f => f[0] === key)[1]);
    box.classList.toggle(key === 'details' ? 'details-folded' : 'folded', folded);
    const btn = document.querySelector(`.fold[data-fold="${key}"]`);
    if (btn) { btn.setAttribute('aria-expanded', String(!folded)); btn.title = folded ? 'Show this box' : 'Fold this box away'; }
  }
  function foldToggle(key) { const f = S.settings.folds || (S.settings.folds = {}); f[key] = !f[key]; setFold(key, f[key]); saveSettings(); }
  function makeFold(key, head) {
    const b = h('button', { type: 'button', class: 'fold', 'data-fold': key, 'aria-expanded': 'true', 'aria-label': 'Fold or show this box' }, '');
    b.onclick = e => { e.stopPropagation(); foldToggle(key); };
    head.append(b); head.classList.add('fold-head');
    head.addEventListener('click', e => { if (!e.target.closest('button,input,a') ) foldToggle(key); });
  }
  for (const [key, sel] of FOLDS) {
    const box = document.querySelector(sel); if (!box) continue;
    let head = box.firstElementChild;
    if (head.matches('span.label')) { const w = h('div', {}); head.replaceWith(w); w.append(head); head = w; }
    makeFold(key, head);
  }
  { const t = document.querySelector('#insp > .insp-title'); if (t) makeFold('details', t); }
  function applyFolds() { const f = S.settings.folds || {}; for (const k of ['meters', 'filler', 'phones', 'chat', 'details']) setFold(k, !!f[k]); }

  /* ---------- tabs ---------- */
  on('tabShow', 'click', () => setTab('show'));
  on('tabFiller', 'click', () => setTab('filler'));
  function setTab(t) { $('tabShow').setAttribute('aria-selected', t === 'show'); $('tabFiller').setAttribute('aria-selected', t === 'filler'); $('panelShow').hidden = t !== 'show'; $('panelFiller').hidden = t !== 'filler'; }

  /* ---------- show files ---------- */
  function cleanForSave() { return JSON.parse(JSON.stringify(S.show, (k, v) => (k === 'missing' || k === 'bad' || k === '_wantBuffer' || k === '_fresh') ? undefined : v)); }
  async function save(saveAs = false) {
    try {
      const r = await desk.saveShow(S.filePath, cleanForSave(), saveAs);
      if (!r) return false;
      S.filePath = r.path; S.dirty = false; $('dirty').hidden = true; autosave();
      toast(`Saved ${r.path.split(/[\\/]/).pop()}`);
      return true;
    } catch (err) { toast(`Couldn't save: ${err.message}`, 6000); log('save failed', err.message); return false; }
  }
  async function confirmLoseChanges() {
    if (S.live.state === 'playing' || S.live.state === 'paused') { toast('Stop the show before opening or starting another one.'); return false; }
    if (!S.dirty || !S.show.tracks.length) return true;
    const r = await ask('Save the changes to this show first?', 'Save', "Don't save");
    if (r) return save();
    return true;
  }
  async function openShow(filePath) {
    if (!(await confirmLoseChanges())) return;
    try {
      const r = await desk.openShow(filePath); if (!r) return;
      loadShow(r.show, r.path, false);
      toast(`Opened ${r.path.split(/[\\/]/).pop()}`);
    } catch (err) { toast(`Couldn't open the show: ${err.message}`, 6000); }
  }
  function loadShow(show, filePath, dirty) {
    const base = newShow();
    S.show = { ...base, ...show, fillerOpts: { ...base.fillerOpts, ...(show.fillerOpts || {}) } };
    S.show.hotCues = Array.from({ length: 8 }, (_, i) => (show.hotCues || [])[i] || null);
    S.show.breaks = (Array.isArray(show.breaks) ? show.breaks : []).filter(b => b && S.show.tracks.some(t => t.id === b.afterId)).map(b => ({ id: b.id || uid(), afterId: b.afterId, minutes: clamp(+b.minutes || 15, 1, 90), message: String(b.message || '') }));
    for (const t of [...S.show.tracks, ...S.show.filler]) { t.props = t.props || []; t.cues = t.cues || []; if (t.enabled == null) t.enabled = true; }
    S.filePath = filePath; S.dirty = !!dirty; $('dirty').hidden = !S.dirty;
    S.selectedId = S.show.tracks[0] ? S.show.tracks[0].id : null;
    const L = S.live; Object.assign(L, { state: 'idle', currentId: null, standbyId: null, nextId: null, lastId: null, cueFrom: null, lastCue: null, inBreak: null, breakPending: null }); L.played = new Set();
    active = null; decks.forEach(d => d.unload()); hotBuffers.clear(); fillerStop(); peakCache.clear();
    $('showName').value = S.show.name;
    $('fLevel').value = S.show.fillerOpts.levelDb; $('fLevelTxt').textContent = `${S.show.fillerOpts.levelDb} dB`;
    applySettings();
    renderLists(); renderInspector(); renderTransport(); renderHots();
    // check files, re-measure anything that changed, load hot sounds
    [...S.show.tracks, ...S.show.filler].forEach(t => queueAnalysis(t));
    S.show.hotCues.filter(Boolean).forEach(hc => queueAnalysis(hc, { buffer: true }));
    changed({ quiet: true }); pushProgram();
    web.known = S.show.wp ? S.show.wp.rev || 0 : 0; web.dismissed = 0; web.lastPoll = 0; web.undo = null; unbanner('web'); webPaint();
  }
  on('bNew', 'click', async () => { if (await confirmLoseChanges()) { loadShow(newShow(), null, false); } });
  on('bOpen', 'click', () => openShow());
  on('bSave', 'click', () => save());
  on('showName', 'input', e => { S.show.name = e.target.value; changed(); });
  on('bAdd', 'click', async () => addFiles(await desk.chooseMedia(), 'show'));
  on('bAddDance', 'click', () => addDance());
  on('bAddFill', 'click', async () => addFiles(await desk.chooseMedia('Add pre-show and intermission music'), 'filler'));
  desk.onIncomingShow(safe(p => openShow(p)));
  /* ---------- help guide ----------
     Opens in its own window (main.js). F1 opens it at the part you're looking at: the open window, or Settings' page. */
  const HELP_FOR = { dlgTest: 'test', dlgVideo: 'video', dlgSys: 'system-monitor', dlgPreflight: 'preflight-check', dlgWeb: 'website', dlgReh: 'rehearsal',
    dlgHot: 'hot-setup', dlgWave: 'song-editor', dlgKeys: 'shortcuts', dlgCue: 'cues' };
  const HELP_PANES = { output: 'settings-output', volume: 'settings-volume', tone: 'settings-eq', fixer: 'settings-fixer', playback: 'settings-playback', phones: 'settings-phones', stream: 'settings-stream', reliability: 'settings-reliability' };
  function helpTopic() {
    const open = [...document.querySelectorAll('dialog[open]')].map(d => d.id);
    if (open.includes('dlgSettings')) return HELP_PANES[setPane] || 'settings';
    for (const id of open) if (HELP_FOR[id]) return HELP_FOR[id];
    return tracks().length ? 'welcome' : 'tutorial';
  }
  function openHelp(topic) { desk.openHelp(topic || helpTopic()); }
  on('bHelp', 'click', () => openHelp());
  document.addEventListener('keydown', e => { if (e.key === 'F1') { e.preventDefault(); if (!e.repeat) openHelp(); } }, true);
  desk.onMenu(safe(name => {
    const acts = { new: () => $('bNew').click(), open: () => openShow(), save: () => save(), saveas: () => save(true), add: () => $('bAdd').click(),
      preflight: () => openPreflight(), runsheet: () => printRunSheet(), takeover: () => sbTakeOver('by hand'), test: () => openTest(), settings: () => openSettings(), video: () => toggleVideo(), collect: () => collectFiles(), website: () => openWeb(), showmode: () => setShowMode(), keys: () => $('dlgKeys').showModal(), help: () => openHelp() };
    (acts[name] || (() => {}))();
  }));

  /* ---------- video output ---------- */
  let outWin = null;
  // The video window shows the playing deck's picture through a capture stream. Each deck keeps ONE capture
  // stream for good (held here, so it can't be garbage-collected, which used to make the projector go black
  // after a while), and a watchdog counts the frames the video window actually shows and reconnects if they stop.
  const outFeed = { cap: null, frames: 0, lastFrames: -1, still: 0, reconnects: [], counting: null };
  function captureOf(deck, fresh) {
    const ended = deck.capture && !deck.capture.getVideoTracks().some(t => t.readyState === 'live') && deck.el.videoWidth > 0;
    if (fresh || !deck.capture || ended) {
      const old = deck.capture;
      deck.capture = deck.el.captureStream();
      if (old && old !== deck.capture) { old.onaddtrack = null; old.getTracks().forEach(t => { try { t.stop(); } catch (_) {} }); }
    }
    return deck.capture;
  }
  function countFrames(v) {
    if ((outFeed.counting && outFeed.counting.v === v) || !v.requestVideoFrameCallback) return;
    const token = outFeed.counting = { v }; // one counter at a time: an older one stops at its next frame
    const tick = () => { if (outFeed.counting !== token) return; outFeed.frames++; v.requestVideoFrameCallback(tick); };
    v.requestVideoFrameCallback(tick);
  }
  // Graphics for the video window. While streaming, it's the stream's own picture, so the two match exactly.
  // Otherwise the same card is drawn here (without the LIVE badge), only while it's needed.
  const gfx = { canvas: null, g: null, timer: 0, streams: new WeakMap() };
  function gfxStream() {
    let c;
    if (streamer.want && streamer.canvas) { c = streamer.canvas; clearInterval(gfx.timer); gfx.timer = 0; }
    else {
      if (!gfx.canvas) { gfx.canvas = document.createElement('canvas'); gfx.canvas.width = 1280; gfx.canvas.height = 720; gfx.g = gfx.canvas.getContext('2d'); }
      c = gfx.canvas;
      if (!gfx.timer) { const draw = () => { try { drawCard(gfx.g, 1280, 720, { live: false }); } catch (err) { if (!gfx.logged) { gfx.logged = true; log('graphics error', String(err)); } } }; draw(); gfx.timer = setInterval(draw, 33); }
    }
    let st = gfx.streams.get(c); if (!st) { st = c.captureStream(30); gfx.streams.set(c, st); }
    gfx.source = c;
    return st;
  }
  function gfxIdle() { clearInterval(gfx.timer); gfx.timer = 0; gfx.source = null; }
  function renderGfxButton() {
    const on = !!S.settings.outGraphics, b = $('bGfx');
    b.setAttribute('aria-pressed', String(on));
    b.textContent = on ? 'Graphics are live' : 'Take graphics live';
    b.title = on ? 'The video output shows the title graphics when there is no video. Click to go back to black.' : 'Show the title graphics on the video output instead of black when there is no video';
  }
  on('bGfx', 'click', async () => {
    S.settings.outGraphics = !S.settings.outGraphics; saveSettings(); renderGfxButton();
    if (S.settings.outGraphics && !videoOpen()) { toast('Graphics will show on the video output. Choose its screen to open it.', 5000); await openVideoDialog(); }
    showVideo();
    log('graphics on video output', S.settings.outGraphics);
  });
  // small copy of what's going out, in the preview box
  setInterval(safe(() => {
    const p = $('gfxPrev'), showing = !!(gfx.source && videoOpen() && S.settings.outGraphics && !(active && active.track && active.track.type === 'video' && (S.live.state === 'playing' || S.live.state === 'paused')));
    p.hidden = !showing;
    if (showing) p.getContext('2d').drawImage(gfx.source, 0, 0, p.width, p.height);
  }), 200);
  function showVideo(fresh) {
    const t = active && active.track;
    const isVid = !!(t && t.type === 'video');
    decks.forEach(d => d.el.classList.toggle('show', d === active && isVid));
    $('vprev').hidden = !(isVid || (outWin && !outWin.closed));
    if (isVid || !S.settings.outGraphics || !(outWin && !outWin.closed)) gfxIdle();
    if (outWin && !outWin.closed) {
      try {
        const v = outWin.document.getElementById('v'), slate = outWin.document.getElementById('slate');
        if (!v) return; // still loading; showVideo runs again when it has
        const camLive = S.settings.camOn && camLiveNow();
        if (isVid && !(camLive && S.settings.camVid === 'camera')) {
          const cap = captureOf(active, fresh);
          if (v.srcObject !== cap) {
            v.srcObject = cap;
            cap.onaddtrack = () => { try { if (v.srcObject === cap) { v.srcObject = null; v.srcObject = cap; v.play().catch(() => {}); } } catch (_) {} };
          }
          outFeed.cap = cap;
          v.play().catch(() => {});
          countFrames(v);
          slate.hidden = true;
        } else if (camLive) {
          // the stage camera, with the show overlay drawn over it
          if (v.srcObject !== cam.stream) v.srcObject = cam.stream;
          outFeed.cap = null; v.play().catch(() => {});
          slate.hidden = true;
        } else if (S.settings.camOn) {
          v.srcObject = null; outFeed.cap = null; slate.hidden = false; slate.textContent = cam.err ? `Camera: ${cam.err}` : 'Waiting for the camera…';
        } else if (S.settings.outGraphics) {
          // "Take graphics live": the same title card the stream shows, instead of black.
          const st = gfxStream();
          if (v.srcObject !== st) v.srcObject = st;
          outFeed.cap = null; v.play().catch(() => {});
          slate.hidden = true;
        } else { v.srcObject = null; outFeed.cap = null; slate.hidden = false; slate.textContent = ''; }
        updateOverlay(true);
      } catch (err) { log('video output error', String(err)); }
    }
  }
  setInterval(safe(() => {
    const v = outWin && !outWin.closed ? outWin.document.getElementById('v') : null;
    const playingVideo = v && active && active.track && active.track.type === 'video' && !active.el.paused && active.el.readyState >= 2 && S.live.state === 'playing';
    if (!playingVideo) { outFeed.still = 0; outFeed.lastFrames = outFeed.frames; return; }
    const live = v.srcObject && v.srcObject.getVideoTracks().some(tr => tr.readyState === 'live');
    if (!live || outFeed.frames === outFeed.lastFrames) outFeed.still++; else outFeed.still = 0;
    outFeed.lastFrames = outFeed.frames;
    if (outFeed.still >= 2) {
      outFeed.still = 0;
      const now = Date.now();
      outFeed.reconnects = outFeed.reconnects.filter(x => now - x < 60000).concat(now);
      log('video output stopped showing frames; reconnecting', { live, tries: outFeed.reconnects.length });
      outFeed.counting = null;
      showVideo(true);
      if (outFeed.reconnects.length >= 4) banner('video', "The video window keeps losing the picture. If it stays black, close and reopen Video output, or turn on Software drawing in Settings → Reliability.", 'warn', [{ label: 'Reopen video output', fn: async () => { closeVideo(); await toggleVideo(); unbanner('video'); } }]);
    }
  }), 1500);
  // Screens are numbered in the order the computer lists them, the same numbers "Identify screens" shows.
  const screenName = (d, i) => `${i + 1} · ${d.label}`;
  function savedScreen(ds) {
    const v = S.settings.videoDisplay; if (!v) return null;
    return ds.find(d => d.id === v.id) || ds.find(d => d.label === v.label && d.width === v.width && d.height === v.height) || null;
  }
  function rememberScreen(d) { S.settings.videoDisplay = { id: d.id, label: d.label, width: d.width, height: d.height }; saveSettings(); }
  const videoOpen = () => !!(outWin && !outWin.closed);
  async function openVideoOn(d, ds) {
    rememberScreen(d);
    if (videoOpen()) {
      await desk.moveVideo(d.id);
      toast(`Video moved to screen ${screenName(d, ds.indexOf(d))}.`);
    } else {
      await desk.chooseDisplay(d.id);
      outWin = window.open('output.html', 'videoout');
      if (!outWin) { toast("Couldn't open the video window."); return; }
      outWin.addEventListener('load', safe(() => { showVideo(); updateOutTimes(); updateOverlay(true); }));
      const watch = setInterval(() => { if (!videoOpen()) { clearInterval(watch); outWin = null; videoButton(); showVideo(); } }, 1000);
      toast(d.primary ? 'The video opened in a window on the main screen. Choose another screen for full screen.' : `Video output is full screen on ${screenName(d, ds.indexOf(d))} (${d.width}×${d.height}).`, 5000);
    }
    videoButton(d, ds);
    showVideo();
  }
  function closeVideo() { if (videoOpen()) outWin.close(); outWin = null; videoButton(); showVideo(); }
  function videoButton(d, ds) { $('bVideo').textContent = videoOpen() && d ? `Video: screen ${ds.indexOf(d) + 1}` : 'Video output'; }
  // Ctrl+Shift+O: open straight on the remembered screen, or close it.
  async function toggleVideo() {
    if (videoOpen()) return closeVideo();
    const ds = await desk.displays(), d = savedScreen(ds);
    if (d) return openVideoOn(d, ds);
    return openVideoDialog();
  }
  let vChoice = null;
  /* ---------- times on the video screen ----------
     A strip along the bottom of the video output: the clock, when the next number is expected (if the show runs
     straight on from now) and how long until the playlist ends. Always, only between numbers, or off. */
  function outTimesData() {
    const L = S.live, playing = !!(active && active.track && (L.state === 'playing' || L.state === 'paused'));
    let next = null, nextAt = null, nextLbl = 'Next';
    if (playing) {
      next = nextAfter(L.currentId);
      if (next) { nextAt = etaTimes().get(next.id) || null; if (active.track.transition === 'stop') nextLbl = 'Next (after GO)'; }
    } else {
      next = byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null);
      nextLbl = 'Standing by';
    }
    const left = enabled().length ? showRemaining() : 0;
    return { now: clockTxt(Date.now()), next, nextLbl, nextAt, left, endsAt: left ? Date.now() + left * 1000 : 0, playing,
      video: playing && active.track.type === 'video' && L.state === 'playing' };
  }
  function updateOutTimes() {
    if (!videoOpen()) return null;
    let doc; try { doc = outWin.document; } catch (_) { return null; }
    const box = doc && doc.getElementById('times'); if (!box) return null;
    const mode = S.settings.outTimes || 'always', d = outTimesData();
    // the intermission countdown card
    const ic = doc.getElementById('inter'), iLeft = S.phones.intermissionEnds - Date.now();
    const showInter = !!ic && S.settings.intScreen !== false && S.phones.intermissionEnds > 0 && iLeft > -60000 && !d.playing;
    if (ic) {
      ic.hidden = !showInter;
      if (showInter) {
        const setI = (id, v) => { const el = doc.getElementById(id); if (el && el.textContent !== v) el.textContent = v; };
        setI('iLeft', iLeft > 0 ? fmt(iLeft / 1000) : '0:00');
        setI('iMsg', iLeft > 0 ? (S.phones.message || '') : 'The show will continue shortly');
        setI('iNext', d.next ? `Up next: ${label(d.next)}` : '');
      }
    }
    const show = mode !== 'off' && enabled().length > 0 && !(mode === 'between' && d.video) && !S.settings.camOn && !showInter;
    box.hidden = !show;
    doc.body.classList.toggle('with-times', show && !showInter); // the picture moves up into the space above the strip
    // the same colours as the stream picture (Settings → Streaming → Stream picture), or the LCARS look
    const root = doc.documentElement, acc = accent();
    if (root.style.getPropertyValue('--acc') !== acc) root.style.setProperty('--acc', acc);
    root.classList.toggle('lcars', !!S.settings.lcars);
    if (!show) return d;
    const set = (id, v) => { const el = doc.getElementById(id); if (el && el.textContent !== v) el.textContent = v; };
    set('tNow', d.now);
    set('tNextLbl', d.next ? d.nextLbl : 'Next');
    set('tNext', d.next ? (d.nextAt ? clockTxt(d.nextAt) : 'On GO') : (d.playing ? 'Last number' : '–'));
    set('tNextName', d.next ? label(d.next) : '');
    set('tLeft', d.left ? fmt(d.left) : '–');
    set('tEnds', d.endsAt ? `about ${clockTxt(d.endsAt)}` : '');
    return d;
  }
  setInterval(safe(updateOutTimes), 1000);
  on('vTimes', 'change', () => { S.settings.outTimes = $('vTimes').value; saveSettings(); updateOutTimes(); });
  /* ---------- camera input ----------
     A USB camera or capture device shown on the video output, for teachers and crew backstage. It is opened
     once, here; the video output and the preview in the Video output window both show the same picture.
     If it is unplugged, the output says so and it reconnects when it comes back. It never falls back to a
     different camera by itself (a laptop's own webcam on the projector would be a surprise). */
  const cam = { stream: null, err: '', starting: null, label: '', lastTry: 0 };
  const camLiveNow = () => !!(cam.stream && cam.stream.getVideoTracks().some(t => t.readyState === 'live'));
  async function camList() {
    try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput').map(d => ({ id: d.deviceId, label: d.label || 'Camera ' + d.deviceId.slice(0, 6) })); }
    catch (_) { return []; }
  }
  function camStop() { if (cam.el) { cam.el.pause(); cam.el.srcObject = null; } if (cam.stream) { cam.stream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} }); } cam.stream = null; }
  function camStart() {
    if (camLiveNow()) return Promise.resolve(true);
    if (cam.starting) return cam.starting;
    cam.lastTry = Date.now();
    return (cam.starting = (async () => {
      try {
        const id = S.settings.camId;
        const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
        if (!S.settings.camOn) { st.getTracks().forEach(t => t.stop()); return false; }
        camStop();
        cam.stream = st; cam.err = '';
        const tr = st.getVideoTracks()[0], set = tr.getSettings ? tr.getSettings() : {};
        cam.label = `${tr.label || 'Camera'}${set.width ? ` · ${set.width}×${set.height}${set.frameRate ? ` at ${Math.round(set.frameRate)} fps` : ''}` : ''}`;
        tr.addEventListener('ended', safe(() => { if (cam.stream !== st) return; log('camera disconnected'); cam.stream = null; cam.err = 'disconnected'; banner('camera', 'The camera was disconnected. The video output says so; it reconnects by itself when the camera is back.', 'warn'); showVideo(); renderCam(); }));
        unbanner('camera'); log('camera on', cam.label);
        return true;
      } catch (err) {
        cam.err = err && err.name === 'OverconstrainedError' ? "the chosen camera isn't connected" : err && err.name === 'NotAllowedError' ? 'access to the camera was refused' : err && err.name === 'NotFoundError' ? 'no camera found' : err && err.name === 'NotReadableError' ? 'the camera is in use by another program' : String(err && err.message || err);
        log('camera failed', cam.err);
        return false;
      } finally { cam.starting = null; showVideo(); renderCam(); }
    })());
  }
  function camApply() { if (S.settings.camOn) camStart(); else { camStop(); cam.err = ''; unbanner('camera'); } showVideo(); updateOutTimes(); renderCam(); }
  navigator.mediaDevices.addEventListener('devicechange', safe(() => { if (S.settings.camOn && !camLiveNow()) camStart(); if ($('dlgVideo').open) fillCams(); }));
  setInterval(safe(() => { if (S.settings.camOn && !camLiveNow() && !cam.starting && Date.now() - cam.lastTry > 10000) camStart(); }), 2000); // keeps trying while it's wanted
  async function fillCams() {
    const list = await camList(), sel = $('camSel'), cur = S.settings.camId;
    sel.replaceChildren(h('option', { value: '' }, 'Default camera'), ...list.map(c => h('option', { value: c.id }, c.label)));
    if (cur && !list.some(c => c.id === cur)) sel.append(h('option', { value: cur }, '(not connected) chosen camera'));
    sel.value = cur || '';
  }
  function renderCam() {
    if (!$('camMsg')) return;
    $('camOn').checked = !!S.settings.camOn;
    $('camMsg').textContent = !S.settings.camOn ? 'Off.' : camLiveNow() ? `Live: ${cam.label}` : cam.starting ? 'Starting the camera…' : `Not showing: ${cam.err || 'waiting for the camera'}.`;
    const pv = $('camPrev');
    const want = camLiveNow() && $('dlgVideo').open ? cam.stream : null; // the preview only runs while the window is open
    if (pv.srcObject !== want) { pv.srcObject = want; if (want) pv.play().catch(() => {}); }
    pv.classList.toggle('on', !!want);
    $('ovlPh').hidden = !!want;
    updateOverlay(true);
  }
  on('camOn', 'change', async () => {
    S.settings.camOn = $('camOn').checked; saveSettings(); camApply();
    if (S.settings.camOn) { await camStart(); fillCams(); if (!videoOpen()) toast('The camera shows on the video output. Open it on a screen above.'); }
  });
  on('camSel', 'change', () => { S.settings.camId = $('camSel').value; saveSettings(); camStop(); camApply(); });
  on('camRefresh', 'click', () => { fillCams(); if (S.settings.camOn && !camLiveNow()) camStart(); });
  on('dlgVideo', 'close', () => { const pv = $('camPrev'); pv.srcObject = null; pv.classList.remove('on'); });
  on('camVid', 'change', () => { S.settings.camVid = $('camVid').value; saveSettings(); showVideo(); });

  /* ---------- camera overlay ----------
     Chosen in the Video output window, like the layout builder: layout, size, corner, see-through, and which
     items show (for teachers: who's on, next, the one after, "to the wings", the running order; for crew: song
     countdown, progress, clock, the next number's start time, show end, next cue). Updated twice a second. */
  const OVL_ITEMS = [
    { k: 'now', g: 'teachers', label: 'On stage now' }, { k: 'next', g: 'teachers', label: 'Next number' }, { k: 'after', g: 'teachers', label: 'Number after that' },
    { k: 'wings', g: 'teachers', label: '"To the wings" prompt' }, { k: 'list', g: 'teachers', label: 'Running order (side list)' },
    { k: 'left', g: 'crew', label: 'Song countdown' }, { k: 'bar', g: 'crew', label: 'Progress bar' }, { k: 'clock', g: 'crew', label: 'Clock' },
    { k: 'nextAt', g: 'crew', label: 'Next number start time' }, { k: 'ends', g: 'crew', label: 'Show ends' }, { k: 'cue', g: 'crew', label: 'Next cue' }
  ];
  const OVL_PRESETS = {
    teachers: { layout: 'corner', size: 's', pos: 'tl', op: 90, show: ['now', 'next', 'after', 'wings'] },
    crew: { layout: 'corner', size: 's', pos: 'tr', op: 90, show: ['left', 'bar', 'clock', 'nextAt', 'ends', 'cue'] },
    minimal: { layout: 'corner', size: 'xs', pos: 'br', op: 85, show: ['now', 'left', 'next'] },
    all: { layout: 'split', size: 's', pos: 'tr', op: 90, show: ['now', 'next', 'after', 'wings', 'left', 'bar', 'clock', 'nextAt', 'ends', 'cue'] }
  };
  const OVL_SIZE = { xs: .6, s: .72, m: .85, l: 1 };
  function ovl() {
    const o = S.settings.ovl && typeof S.settings.ovl === 'object' ? S.settings.ovl : (S.settings.ovl = { layout: 'split', size: 's', pos: 'tr', op: 90, wings: 5, show: ['now', 'next', 'wings', 'left', 'bar', 'clock', 'ends', 'cue'] });
    if (!Array.isArray(o.show)) o.show = [];
    if (!o.wings) o.wings = 5;
    return o;
  }
  const escH = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function overlayData() {
    const L = S.live, playing = !!(active && active.track && (L.state === 'playing' || L.state === 'paused'));
    const cur = playing ? active.track : null;
    const next = playing ? nextAfter(cur.id) : (byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null));
    const after = next ? nextAfter(next.id) : null;
    const etas = etaTimes();
    const nextAt = next && playing ? etas.get(next.id) || null : null;
    const left = playing ? Math.max(0, effEnd(cur) - active.time) : 0;
    const prog = playing ? clamp((active.time - effStart(cur)) / Math.max(0.1, effLen(cur)), 0, 1) : 0;
    const ci = cueInfo(), cue = ci.nextCue ? { text: ci.nextCue.text || CT[ci.nextCue.type] || 'Cue', in: ci.nextIn } : null;
    const rem = enabled().length ? showRemaining() : 0;
    const o = ovl(), wingsSoon = !!next && (!playing || (nextAt != null && nextAt - Date.now() <= o.wings * 60000));
    const en = enabled(), anchor = cur || next, ai = anchor ? en.indexOf(anchor) : -1;
    const list = ai < 0 ? [] : en.slice(Math.max(0, ai - 2), ai + 5).map(t => ({ n: numberOf(t), name: label(t), st: cur && t.id === cur.id ? 'now' : L.played.has(t.id) ? 'done' : '', at: etas.get(t.id) || null }));
    return { playing, state: L.state, cur: cur && { n: numberOf(cur), name: label(cur) }, next: next && { n: numberOf(next), name: label(next) }, after: after && { n: numberOf(after), name: label(after) },
      nextAt, left, prog, cue, clock: clockTxt(Date.now()), rem, endsAt: rem ? Date.now() + rem * 1000 : 0, wingsSoon, list };
  }
  function overlayHTML(o, d) {
    const s = new Set(o.show), size = OVL_SIZE[o.size] || .72, E2 = escH;
    const nowName = d.cur ? `#${d.cur.n} ${E2(d.cur.name)}` : '';
    const nowBlock = s.has('now') ? `<div><span class="ox-lbl">${d.cur ? `On stage · #${d.cur.n}` : d.state === 'paused' ? 'Paused' : 'Nothing on stage'}</span><span class="ox-mid">${d.cur ? E2(d.cur.name) : '–'}</span></div>` : '';
    const nextLbl = d.next ? `${d.playing ? 'Next' : 'Standing by'} · #${d.next.n}${s.has('nextAt') && d.nextAt ? ' · ' + clockTxt(d.nextAt) : ''}` : 'Next';
    const nextBlock = s.has('next') ? `<div><span class="ox-lbl">${nextLbl}</span><span class="ox-mid">${d.next ? E2(d.next.name) : (d.playing ? 'Last number' : '–')}</span></div>` : '';
    const afterBlock = s.has('after') && d.after ? `<span class="ox-sm">Then #${d.after.n} ${E2(d.after.name)}</span>` : '';
    const wingsBlock = s.has('wings') && d.next && d.wingsSoon ? `<span class="ox-ready">${E2(d.next.name)} to the wings now</span>` : '';
    const leftBlock = s.has('left') ? `<div class="ox-row"><span class="ox-lbl">Song left</span><span class="ox-big${d.playing && d.left < 15 ? ' ox-soon' : ''}">${d.playing ? fmt(d.left) : '–'}</span></div>` : '';
    const barBlock = s.has('bar') ? `<div class="ox-bar"><i style="width:${Math.round(d.prog * 100)}%"></i></div>` : '';
    const clockBits = [s.has('clock') ? d.clock : '', s.has('nextAt') && !s.has('next') && d.nextAt ? 'Next ' + clockTxt(d.nextAt) : ''].filter(Boolean);
    const clockBlock = clockBits.length ? `<div class="ox-row">${clockBits.map(x => `<span class="ox-sm">${E2(x)}</span>`).join('')}</div>` : '';
    const endsBlock = s.has('ends') && d.rem ? `<div class="ox-row"><span class="ox-sm">Show ends ${clockTxt(d.endsAt)}</span><span class="ox-sm">${fmt(d.rem)}</span></div>` : '';
    const cueBlock = s.has('cue') && d.cue ? `<div class="ox-row"><span class="ox-lbl">Next cue</span><span class="ox-sm" style="color:#fff">${E2(d.cue.text)}${d.cue.in != null ? ` · <b>${fmt(Math.max(0, d.cue.in))}</b>` : ''}</span></div>` : '';
    const teach = nowBlock + nextBlock + afterBlock + wingsBlock, crew = leftBlock + barBlock + clockBlock + endsBlock;
    const w = c => `width:${c}cqw`;
    let out = '';
    if (o.layout === 'corner') {
      const inner = teach + crew + cueBlock;
      if (inner) out = `<div class="ox ox-glass ox-${['tl', 'tr', 'bl', 'br'].includes(o.pos) ? o.pos : 'tr'}" style="${w(26 * size + 4)}">${inner}</div>`;
    } else if (o.layout === 'split') {
      if (teach) out += `<div class="ox ox-glass ox-tl" style="${w(26 * size + 4)}">${teach}</div>`;
      if (crew) out += `<div class="ox ox-glass ox-tr" style="${w(20 * size + 3)}">${crew}</div>`;
      if (s.has('cue') && d.cue) out += `<div class="ox ox-glass ox-chip ox-botc"><span class="ox-lbl">Next cue</span><span class="ox-sm" style="color:#fff">${E2(d.cue.text)}</span>${d.cue.in != null ? `<span class="ox-mid">${fmt(Math.max(0, d.cue.in))}</span>` : ''}</div>`;
    } else if (o.layout === 'bar') {
      const cells = [];
      if (s.has('now')) cells.push(`<div>${nowBlock.slice(5, -6)}${barBlock}</div>`);
      if (s.has('left')) cells.push(`<div><span class="ox-lbl">Song left</span><span class="ox-big${d.playing && d.left < 15 ? ' ox-soon' : ''}">${d.playing ? fmt(d.left) : '–'}</span></div>`);
      if (s.has('next')) cells.push(`<div>${nextBlock.slice(5, -6)}${afterBlock}</div>`);
      if (wingsBlock) cells.push(`<div>${wingsBlock}</div>`);
      if (cueBlock) cells.push(`<div><span class="ox-lbl">Next cue${d.cue.in != null ? ' · ' + fmt(Math.max(0, d.cue.in)) : ''}</span><span class="ox-sm">${E2(d.cue.text)}</span></div>`);
      if (s.has('clock') || (s.has('ends') && d.rem)) cells.push(`<div class="ox-right"><span class="ox-lbl">${s.has('clock') ? d.clock : 'Show'}</span>${s.has('ends') && d.rem ? `<span class="ox-sm">ends ${clockTxt(d.endsAt)} (${fmt(d.rem)})</span>` : ''}</div>`);
      if (cells.length) out = `<div class="ox ox-lbar">${cells.join('')}</div>`;
    } else { // side list
      const rows = d.list.filter(r => s.has('list') || (s.has('now') && r.st === 'now') || (s.has('next') && d.next && r.n === d.next.n) || (s.has('after') && d.after && r.n === d.after.n));
      const ol = rows.length ? `<ol>${rows.map(r => `<li class="${r.st}"><span class="tm">${r.n}</span><span class="t">${E2(r.name)}</span><span class="tm">${r.st === 'now' ? 'now' : r.st === 'done' ? '✓' : (s.has('nextAt') || s.has('list')) && r.at ? clockTxt(r.at) : ''}</span></li>`).join('')}</ol>` : '';
      out = `<div class="ox ox-rail">${s.has('left') ? `<div><span class="ox-lbl">Song left</span><span class="ox-big${d.playing && d.left < 15 ? ' ox-soon' : ''}">${d.playing ? fmt(d.left) : '–'}</span></div>` : ''}${barBlock}${ol}${wingsBlock}${cueBlock}<div class="foot">${s.has('clock') ? `<span class="ox-sm">${d.clock}</span>` : ''}${s.has('ends') && d.rem ? `<span class="ox-sm">Ends ${clockTxt(d.endsAt)} · ${fmt(d.rem)}</span>` : ''}</div></div>`;
    }
    return out;
  }
  // Draws the overlay into an element (.ovx) and sets its size, see-through, colour and LCARS look.
  function paintOverlay(el, holder, o, d, html) {
    if (!el) return;
    el.style.setProperty('--s', OVL_SIZE[o.size] || .72); el.style.setProperty('--op', (o.op || 90) / 100); el.style.setProperty('--acc', accent());
    el.classList.toggle('lcars', !!S.settings.lcars);
    if (holder) holder.classList.toggle('ovx-railed', o.layout === 'rail');
    if (el._html !== html) { el._html = html; el.innerHTML = html; }
  }
  let ovlLast = 0;
  function updateOverlay(force) {
    if (!force && Date.now() - ovlLast < 400) return; ovlLast = Date.now();
    const o = ovl(), want = !!S.settings.camOn, previewing = $('dlgVideo').open;
    if (!want && !previewing) { if (videoOpen()) { try { const d = outWin.document, el = d.getElementById('ovl'); if (el && !el.hidden) { el.hidden = true; d.body.classList.remove('ovx-railed'); } } catch (_) {} } return; }
    const data = overlayData(), html = overlayHTML(o, data);
    if (videoOpen()) {
      try { const d = outWin.document, el = d.getElementById('ovl'); if (el) { el.hidden = !want; if (want) paintOverlay(el, d.body, o, data, html); else d.body.classList.remove('ovx-railed'); } } catch (_) {}
    }
    if (previewing) { paintOverlay($('ovlPrev'), $('ovlFrame'), o, data, html); requestAnimationFrame(() => { const F = $('ovlFrame').getBoundingClientRect(); let a = 0; $('ovlPrev').querySelectorAll('.ox').forEach(x => { const r = x.getBoundingClientRect(); a += r.width * r.height; }); $('ovlCover').textContent = o.layout === 'rail' ? 'Covers nothing: the picture makes room for the list.' : F.width ? `Covers about ${Math.round(a / (F.width * F.height) * 100)}% of the picture.` : ''; }); }
  }
  setInterval(safe(() => updateOverlay(false)), 500);
  function renderOvlControls() {
    const o = ovl();
    document.querySelectorAll('#ovlBox .seg').forEach(seg => seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(o[seg.dataset.ok] === b.dataset.v))));
    $('ovlPosF').hidden = o.layout !== 'corner';
    $('ovlOp').value = o.op || 90; $('ovlOpTxt').textContent = `${o.op || 90}%`; $('ovlWings').value = o.wings;
    if (!$('ovlChecks').children.length) $('ovlChecks').replaceChildren(...['teachers', 'crew'].flatMap(g => [h('h4', null, g === 'teachers' ? 'For teachers' : 'For crew'), ...OVL_ITEMS.filter(i => i.g === g).map(i => h('label', null, h('input', { type: 'checkbox', value: i.k, id: 'ovl-' + i.k }), i.label))]));
    document.querySelectorAll('#ovlChecks input').forEach(i => { i.checked = o.show.includes(i.value); });
    updateOverlay(true);
  }
  on('ovlBox', 'click', e => {
    const b = e.target.closest('.seg button'), p = e.target.closest('[data-preset]'), o = ovl();
    if (b) { o[b.closest('.seg').dataset.ok] = b.dataset.v; if (b.closest('.seg').dataset.ok === 'layout' && b.dataset.v === 'rail' && !o.show.includes('list')) o.show.push('list'); }
    else if (p) { Object.assign(o, JSON.parse(JSON.stringify(OVL_PRESETS[p.dataset.preset]))); }
    else return;
    saveSettings(); renderOvlControls(); showVideo();
  });
  on('ovlChecks', 'change', e => { const o = ovl(), v = e.target.value; o.show = e.target.checked ? [...new Set([...o.show, v])] : o.show.filter(x => x !== v); if (v === 'list' && e.target.checked) o.layout = 'rail'; saveSettings(); renderOvlControls(); });
  on('ovlOp', 'input', () => { ovl().op = +$('ovlOp').value; saveSettings(); renderOvlControls(); });
  on('ovlWings', 'change', () => { ovl().wings = clamp(Math.round(+$('ovlWings').value || 5), 1, 30); saveSettings(); renderOvlControls(); });
  async function openVideoDialog() {
    $('vTimes').value = S.settings.outTimes || 'always';
    $('camVid').value = S.settings.camVid === 'camera' ? 'camera' : 'number';
    fillCams(); renderCam(); renderOvlControls();
    const ds = await desk.displays();
    const here = videoOpen() ? await desk.videoScreen() : null;
    const pick = ds.find(d => d.id === vChoice) || ds.find(d => d.id === here) || savedScreen(ds) || ds.find(d => !d.primary) || ds[0];
    vChoice = pick ? pick.id : null;
    $('vScreens').replaceChildren(...ds.map((d, i) => h('li', null, h('label', { class: 'screen' },
      h('input', { type: 'radio', name: 'vscreen', value: d.id, checked: d.id === vChoice, onchange: () => { vChoice = d.id; videoDialogButtons(ds, here); } }),
      h('span', { class: 'num' }, i + 1),
      h('span', null, h('span', { class: 'nm' }, d.label, d.id === here ? h('span', { class: 'here' }, 'Video is here') : null),
        h('div', { class: 'sz' }, `${d.width}×${d.height} · ${d.primary ? 'main screen (the controls): opens as a window' : 'full screen'}`))))));
    $('vMsg').textContent = ds.length > 1 ? 'Choose the screen or projector the video plays on. Not sure which is which? Click Identify screens.' : 'Only one screen is connected. Connect the projector, and it appears here.';
    videoDialogButtons(ds, here);
    if (!$('dlgVideo').open) $('dlgVideo').showModal();
  }
  function videoDialogButtons(ds, here) {
    $('vClose').hidden = !videoOpen();
    $('vOpen').textContent = videoOpen() ? (vChoice === here ? 'Video is on this screen' : 'Move video here') : 'Open on this screen';
    $('vOpen').disabled = videoOpen() && vChoice === here;
  }
  on('vOpen', 'click', async () => { const ds = await desk.displays(), d = ds.find(x => x.id === vChoice); if (!d) return openVideoDialog(); await openVideoOn(d, ds); await openVideoDialog(); });
  on('vClose', 'click', async () => { closeVideo(); await openVideoDialog(); });
  on('vIdentify', 'click', () => desk.identifyDisplays());
  // A projector unplugged or plugged back in during the show.
  desk.onDisplaysChanged(safe(async () => {
    const ds = await desk.displays(), want = savedScreen(ds);
    if ($('dlgVideo').open) openVideoDialog();
    if (!videoOpen()) return;
    const here = await desk.videoScreen();
    if (!want && S.settings.videoDisplay) banner('screen', `The video screen “${S.settings.videoDisplay.label}” was disconnected. The video window moved to another screen. Reconnect it, or choose another screen.`, 'warn', [{ label: 'Choose screen', fn: openVideoDialog }]);
    else if (want && here !== want.id) { unbanner('screen'); banner('screen', `Screen “${want.label}” is connected again.`, 'info', [{ label: 'Move video back', fn: async () => { await openVideoOn(want, await desk.displays()); unbanner('screen'); } }]); }
    else unbanner('screen');
  }));
  on('bVideo', 'click', openVideoDialog);

  /* ---------- settings dialog ---------- */
  // Adds the ▲ recommended mark under a slider and a "recommended …" note, once. Returns an updater.
  function recSetup(el, key, fmtv) {
    if (!(key in REC)) return () => {};
    const rec = REC[key];
    if (!el._recHint) {
      const lab = el.closest('label');
      if (el.type === 'range') {
        let box = el.parentElement.classList.contains('rangebox') ? el.parentElement : null;
        if (!box) { box = h('div', { class: 'rangebox' }); el.replaceWith(box); box.append(el); }
        const pct = (rec - +el.min) / (+el.max - +el.min);
        box.append(h('span', { class: 'recmark', style: `left:calc(${pct} * (100% - 16px) + 8px)`, title: `Recommended: ${fmtv(rec)}` }, '▲'));
      }
      const hint = h('span', { class: 'rec-hint' });
      if (el.type === 'checkbox') lab.append(hint);
      else { const txt = lab.querySelector('span.mono'); if (txt) { const row = h('span', { class: 'valrow' }); txt.replaceWith(row); row.append(txt, hint); } else (el.closest('.rangebox') || el).before(hint); }
      el._recHint = hint;
    }
    const hint = el._recHint;
    return v => {
      const same = typeof rec === 'boolean' ? !!v === rec : Math.abs(+v - rec) < 1e-6;
      hint.textContent = same ? '✓ recommended' : `recommended ${fmtv(rec)}`;
      hint.classList.toggle('rec-ok', same);
    };
  }
  const sl = (id, key, txt, fmtv, apply = true) => {
    const el = $(id); el.value = S.settings[key];
    const show = () => { if (txt) $(txt).textContent = fmtv(+el.value); };
    const upd = recSetup(el, key, fmtv);
    show(); upd(+el.value);
    el.oninput = safe(() => { S.settings[key] = +el.value; show(); upd(+el.value); if (apply) applySettings(); saveSettings(); renderListsSoon(); });
  };
  const onOff = v => v ? 'on' : 'off';
  const ck = (id, key, after) => {
    const el = $(id); el.checked = !!S.settings[key];
    const upd = recSetup(el, key, onOff); upd(el.checked);
    el.onchange = safe(() => { S.settings[key] = el.checked; upd(el.checked); applySettings(); saveSettings(); renderListsSoon(); if (after) after(); });
  };
  const nm = (id, key, min, max, unit = '') => {
    const el = $(id); el.value = S.settings[key];
    const upd = recSetup(el, key, v => `${v}${unit}`); upd(+el.value);
    el.onchange = safe(() => { S.settings[key] = clamp(+el.value || 0, min, max); el.value = S.settings[key]; upd(S.settings[key]); applySettings(); saveSettings(); });
  };
  async function fillOutputs(selectId) {
    const s = $(selectId);
    let outs = await E.outputs();
    if (outs.length && outs.every(o => !o.label || /^Output /.test(o.label))) { try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach(t => t.stop()); outs = await E.outputs(); } catch (_) {} }
    s.replaceChildren(...outs.map(o => h('option', { value: o.id, selected: o.id === (S.settings.outputId || 'default') }, o.label)));
    if (!outs.length) s.append(h('option', { value: '' }, 'System default'));
    if (S.settings.outputId && !outs.some(o => o.id === S.settings.outputId)) s.prepend(h('option', { value: S.settings.outputId, selected: true }, '(not connected) previous output'));
    s.onchange = safe(async () => { await chooseOutput(s.value); });
    if (selectId === 'sOut') {
      const b = $('sOutBackup');
      b.replaceChildren(h('option', { value: 'default' }, 'System default'), ...outs.filter(o => o.id !== 'default').map(o => h('option', { value: o.id }, o.label)));
      if (S.settings.outBackup && S.settings.outBackup !== 'default' && !outs.some(o => o.id === S.settings.outBackup)) b.append(h('option', { value: S.settings.outBackup }, '(not connected) previous backup'));
      b.value = S.settings.outBackup || 'default';
      b.onchange = safe(() => { S.settings.outBackup = b.value; saveSettings(); $('sOutMsg').textContent = b.value === S.settings.outputId ? 'The backup is the same as the main output; pick a different one.' : 'Backup output saved.'; });
    }
  }
  async function chooseOutput(id) {
    try { glitchQuiet(); await E.setOutput(id); S.settings.outputId = id; checkOutput.lost = false; saveSettings(); $('sOutMsg').textContent = 'Sound is going to the chosen output.'; unbanner('output'); }
    catch (err) { $('sOutMsg').textContent = `Couldn't switch: ${err.message}`; log('setSinkId failed', err.message); }
  }
  // Settings sections (list on the left). Remembers the last one opened.
  let setPane = 'output';
  function showPane(k) {
    setPane = k;
    document.querySelectorAll('.set-tab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.pane === k)));
    document.querySelectorAll('.set-pane').forEach(p => { p.hidden = p.dataset.pane !== k; });
    if (k === 'fixer') fxLoop(); // the live picture and readouts run only while this pane is showing
  }
  on(document.querySelector('.set-nav'), 'click', e => { const b = e.target.closest('.set-tab'); if (b) showPane(b.dataset.pane); });
  function openSettings(pane) {
    showPane(typeof pane === 'string' ? pane : setPane);
    fillOutputs('sOut');
    ck('sNorm', 'normalize', () => { if (active && active.track) E.ramp(active.trim.gain, E.db2g(gainFor(active.track)), 0.5); });
    sl('sTarget', 'targetLufs', 'sTargetTxt', v => `${v} LUFS`);
    sl('sBoost', 'maxBoost', 'sBoostTxt', v => `+${v} dB`);
    ck('sLimiter', 'limiterOn'); sl('sCeil', 'ceiling', 'sCeilTxt', v => `${v} dBFS`);
    sl('sMaster', 'masterDb', 'sMasterTxt', v => `${v > 0 ? '+' : ''}${v} dB`);
    sl('sBal', 'balance', 'sBalTxt', v => v === 0 ? 'centre' : v < 0 ? `${Math.round(-v * 100)}% left` : `${Math.round(v * 100)}% right`);
    nm('sTrimL', 'trimL', -12, 12, ' dB'); nm('sTrimR', 'trimR', -12, 12, ' dB');
    ck('sEqOn', 'eqOn'); ck('sHpf', 'hpf');
    renderGeqSettings();
    smOpen();
    $('sEq').replaceChildren(...E.EQ_BANDS.map((b, i) => {
      const val = h('span', null, `${S.settings.eq[i] > 0 ? '+' : ''}${S.settings.eq[i]} dB`);
      const inp = h('input', { type: 'range', min: -12, max: 12, step: 0.5, value: S.settings.eq[i], 'aria-label': `EQ ${b.f} Hz` });
      inp.oninput = safe(() => { S.settings.eq[i] = +inp.value; val.textContent = `${inp.value > 0 ? '+' : ''}${inp.value} dB`; applySettings(); saveSettings(); });
      return h('label', null, val, inp, b.f >= 1000 ? `${b.f / 1000}k` : `${b.f}`);
    }));
    if (!$('sEq').nextElementSibling || !$('sEq').nextElementSibling.classList.contains('eq-rec')) $('sEq').after(h('p', { class: 'eq-rec' }, '▲ Recommended: all at 0 dB (flat). Only change them if the room needs it, for example −2 dB at 250 Hz for a boomy hall.'));
    fxRender();
    $('sDefTrans').value = S.settings.defTrans; $('sDefTrans').onchange = safe(() => { S.settings.defTrans = $('sDefTrans').value; saveSettings(); });
    nm('sXfade', 'xfade', 0.5, 30, ' s'); nm('sFade', 'fadeSec', 0.5, 20, ' s'); nm('sFadeOut', 'fadeOutSec', 0.5, 20, ' s'); nm('sCueWarn', 'cueWarn', 0, 60, ' s');
    ck('sFillAuto', 'fillerAuto'); ck('sResume', 'autoResume'); ck('sTrimNew', 'trimNew');
    sl('sDuck', 'duckDb', 'sDuckTxt', v => `${v} dB`); sl('sHot', 'hotDb', 'sHotTxt', v => `${v > 0 ? '+' : ''}${v} dB`);
    $('sWpCode').value = S.settings.wpCode; $('sWpOn').checked = S.settings.wpOn;
    $('sWpCode').onchange = safe(() => { S.settings.wpCode = $('sWpCode').value.trim(); saveSettings(); configureWp(); showWpLink(); });
    $('sWpOn').onchange = safe(() => { S.settings.wpOn = $('sWpOn').checked; saveSettings(); configureWp(); });
    showWpLink(); $('sWpMsg').textContent = '';
    openStreamSettings(); openReliabilitySettings();
    if (!$('dlgSettings').open) $('dlgSettings').showModal();
  }
  on('bSettings', 'click', () => openSettings());
  on('bPhones', 'click', () => openSettings('phones'));

  /* ---------- phones: WordPress ---------- */
  function parseWpCode(code) {
    if (!code) return null;
    try { const j = JSON.parse(decodeURIComponent(escape(atob(code.replace(/\s+/g, ''))))); if (j.url && j.show && j.key) return j; } catch (_) {}
    return null;
  }
  function showWpLink() { const c = parseWpCode(S.settings.wpCode); $('sWpLink').textContent = c ? `Phones open: ${c.url.replace(/\/+$/, '')}/recital/${c.show}/` : (S.settings.wpCode ? "That doesn't look like a connection code." : ''); }
  function configureWp() {
    const c = parseWpCode(S.settings.wpCode);
    desk.wpConfigure(S.settings.wpOn && c ? c : null);
    if (S.settings.wpOn && c) { pushProgram(); pushStatus(true); }
    renderWp();
  }
  on('sWpTest', 'click', async () => {
    const c = parseWpCode($('sWpCode').value.trim());
    if (!c) { $('sWpMsg').textContent = "That doesn't look like a connection code."; return; }
    $('sWpMsg').textContent = 'Testing…';
    const r = await desk.wpTest(c);
    $('sWpMsg').textContent = r.ok ? `Connected (Recital Live ${r.version}, ${r.latency} ms).` : r.error;
    if (r.ok) { pushProgram(); pushStatus(true); }
  });
  let wpState = { configured: false };
  desk.onWpState(safe(s => { wpState = s; renderWp(); }));

  /* ---------- crew chat (phones ↔ desk) ----------
     New messages arrive with the replies to the status updates the desk already sends. Alerts are silent:
     a badge, a highlight and a short on-screen note. Nothing plays through the sound system. */
  const chat = { messages: [], unread: 0, on: false, loaded: false };
  function renderChat() {
    const list = $('chatList');
    if (!chat.messages.length) list.replaceChildren(h('li', { class: 'muted' }, !S.settings.wpOn ? 'Turn on phones in Settings to chat with crew.' : chat.on || !chat.loaded ? 'Crew with the crew code can message you from their phones.' : 'Chat needs a crew code on the show. Set one in WordPress under Recital Live.'));
    else list.replaceChildren(...chat.messages.slice(-40).map(m => h('li', { class: 'msg ' + (m.role === 'desk' ? 'desk' : 'crew') + (m.fresh ? ' fresh' : '') }, h('b', null, `${m.from} · ${new Date(m.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`), m.text)));
    list.scrollTop = list.scrollHeight;
    $('chatBadge').hidden = !chat.unread; $('chatBadge').textContent = chat.unread;
    $('chatBox').classList.toggle('unread', chat.unread > 0);
  }
  desk.onWpChat(safe(c => {
    const onChanged = chat.on !== c.on; chat.on = c.on;
    const known = new Set(chat.messages.map(m => m.id));
    const fresh = c.messages.filter(m => !known.has(m.id));
    const first = !chat.loaded; chat.loaded = true;
    const hadFresh = chat.messages.some(m => m.fresh);
    chat.messages.forEach(m => { m.fresh = false; });
    for (const m of fresh) { const fromCrew = m.role !== 'desk'; chat.messages.push({ ...m, fresh: fromCrew && !first }); if (fromCrew && !first) chat.unread++; }
    if (chat.messages.length > 80) chat.messages.splice(0, chat.messages.length - 80);
    const last = fresh.filter(m => m.role !== 'desk').pop();
    if (last && !first) { toast(`${last.from}: ${last.text}`, 7000); log('chat in', last.from, last.text); }
    if (fresh.length || hadFresh || onChanged || first) renderChat(); // nothing new: leave the list alone (this arrives every 2 s)
  }));
  async function chatSend() {
    const el = $('chatReply'), text = el.value.trim(); if (!text) return;
    el.disabled = true;
    const r = await desk.wpChatSend({ text });
    el.disabled = false;
    if (r.ok) { el.value = ''; log('chat out', text); } else toast(r.error, 6000);
    el.focus();
  }
  on('chatSend', 'click', chatSend);
  on('chatReply', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); chatSend(); } });
  const chatRead = () => { if (chat.unread) { chat.unread = 0; renderChat(); } };
  on('chatBox', 'click', chatRead); on('chatReply', 'focus', chatRead);
  on('chatClear', 'click', async () => { if (!(await ask('Clear the chat for everyone?', 'Clear'))) return; const r = await desk.wpChatSend({ clear: true }); if (r.ok) { chat.messages = []; chat.unread = 0; renderChat(); } else toast(r.error, 6000); });
  renderChat();
  function renderWp() {
    const dot = $('wpDot'), txt = $('wpText');
    if (!S.settings.wpOn || !parseWpCode(S.settings.wpCode)) { dot.className = 'dot'; txt.textContent = 'Phones off'; return; }
    const age = wpState.lastOk ? (Date.now() - wpState.lastOk) / 1000 : Infinity;
    if (wpState.fails >= 3 || age > 30) { dot.className = 'dot bad'; txt.textContent = wpState.lastOk ? `Phones: last sent ${fmt(age)} ago` : 'Phones: not connected'; $('bPhones').title = wpState.error || ''; }
    else if (wpState.fails > 0) { dot.className = 'dot warn'; txt.textContent = 'Phones: retrying'; $('bPhones').title = wpState.error || ''; }
    else { dot.className = 'dot ok'; txt.textContent = 'Phones live'; $('bPhones').title = `Sent ${Math.round(age)} s ago (${wpState.latency} ms)`; }
  }
  setInterval(safe(renderWp), 2000);
  const cueOut = c => c ? { t: Math.round(c.t * 10) / 10, type: c.type, text: c.text } : null;
  function buildProgram() {
    return { show: S.show.name, updated: Date.now(), tracks: enabled().map((t, i) => ({
      id: t.id, n: i + 1, title: t.title, dance: t.dance, class: t.cls, duration: Math.round(effLen(t) * 10) / 10, type: t.type, transition: t.transition,
      notes: t.notes, show_props: t.showProps !== false, props: t.showProps !== false ? t.props.map(p => p.text).filter(Boolean) : [],
      cues: t.cues.slice().sort((a, b) => a.t - b.t).map(c => ({ t: Math.round((c.t - effStart(t)) * 10) / 10, type: c.type, text: c.text })) })),
      // intermission markers, for the running order on phones (only those after a song that's in the show)
      breaks: (S.show.breaks || []).filter(b => { const t = byId(b.afterId); return t && t.enabled; }).map(b => ({ after_id: b.afterId, minutes: b.minutes, message: b.message || '' })) };
  }
  function buildStatus() {
    const L = S.live, ci = cueInfo();
    const playing = active && active.track && (L.state === 'playing' || L.state === 'paused');
    const t = playing ? active.track : byId(L.standbyId);
    const nx = t ? (playing ? nextAfter(t.id) : t) : (L.state === 'idle' ? firstTrack() : null);
    let state = L.state;
    if (!playing && S.phones.intermissionEnds > Date.now()) state = 'intermission';
    const off = t ? effStart(t) : 0;
    const shift = c => c ? { ...cueOut(c), t: Math.round((c.t - (ci.nextTrack ? effStart(ci.nextTrack) : off)) * 10) / 10 } : null;
    const st = {
      state, sent_at: Date.now(), index: t && t.enabled ? numberOf(t) - 1 : -1, track_id: t ? t.id : null,
      position: playing ? Math.round((active.time - off) * 10) / 10 : 0, duration: t ? Math.round(effLen(t) * 10) / 10 : 0, rate: 1,
      show_remaining: Math.round(showRemaining()), next_track_id: playing ? (nx ? nx.id : null) : (t ? t.id : nx ? nx.id : null),
      cue: L.lastCue && t && L.lastCue.trackId === t.id ? { ...cueOut(L.lastCue.cue), t: Math.round((L.lastCue.cue.t - off) * 10) / 10 } : null,
      next_cue: ci.nextCue ? { ...shift(ci.nextCue), track_id: ci.nextTrack ? ci.nextTrack.id : null, in: ci.nextIn != null ? Math.round(ci.nextIn * 10) / 10 : null } : null,
      upcoming_cues: ci.upcoming.map(c => ({ ...cueOut(c), t: Math.round((c.t - off) * 10) / 10 })),
      props: t && t.showProps !== false ? t.props.map(p => p.text).filter(Boolean) : [],
      filler: { playing: fillerState.playing && !fillerState.fading, title: (S.show.filler.find(x => x.id === fillerState.id) || {}).title || '' },
      message: S.phones.message || ''
    };
    if (S.phones.intermissionEnds > Date.now()) st.countdown_left = Math.round((S.phones.intermissionEnds - Date.now()) / 1000);
    return st;
  }
  let lastStatus = 0;
  function pushStatus(force) {
    if (!S.settings.wpOn || reh.running || sbS.following) return; // the dress rehearsal test is not the show; a following backup leaves phones to the main
    if (!force && Date.now() - lastStatus < 1900) return;
    lastStatus = Date.now();
    try { desk.wpStatus(buildStatus()); } catch (err) { log('status build failed', String(err)); }
  }
  function pushProgram() { if (S.settings.wpOn && !sbS.following) { try { desk.wpProgram(buildProgram()); } catch (err) { log('program build failed', String(err)); } } }
  setInterval(safe(() => pushStatus(false)), 2000);
  on('phoneMsg', 'input', e => { S.phones.message = e.target.value; clearTimeout(on.msgT); on.msgT = setTimeout(() => pushStatus(true), 600); });
  on('intGo', 'click', () => {
    if (S.phones.intermissionEnds > Date.now()) { if (S.live.inBreak) { endBreak(); return; } S.phones.intermissionEnds = 0; $('intGo').textContent = 'Start intermission timer'; $('intLeft').textContent = ''; }
    else { S.phones.intermissionEnds = Date.now() + clamp(+$('intMin').value || 15, 1, 60) * 60000; $('intGo').textContent = 'Stop timer'; }
    pushStatus(true); updateOutTimes();
  });
  on('intScreen', 'change', () => { S.settings.intScreen = $('intScreen').checked; saveSettings(); updateOutTimes(); });

  /* ---------- show from the website (Recital Live playlist) ----------
     The studio builds the show in WordPress and publishes it; the desk downloads it. The website owns the show's
     content (order, names, notes, props, music, intermissions, lobby music, hot sounds); the desk owns the sound
     (levels, trims, fades, EQ). Cues can be changed in both places. A linked show keeps
     S.show.wp = { code, rev, base, info }, where base is the website version last applied here, so a three-way
     comparison can tell website changes from changes made at the desk. Nothing is ever applied by itself. */
  function webLinked() { return !!(S.show.wp && S.show.wp.code && S.show.wp.base); }
  function webCfg() { return webLinked() ? parseWpCode(S.show.wp.code) : null; }
  const WEB_FIELDS = ['title', 'dance', 'class', 'notes', 'transition', 'xfade', 'enabled', 'show_props', 'props'];
  const WEB_WORDS = { title: 'song title', dance: 'dance', class: 'class', notes: 'notes', transition: 'what happens after it', xfade: 'crossfade length', enabled: 'in or out of the show', show_props: 'props on phones', props: 'props' };
  const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
  const r1 = n => Math.round((+n || 0) * 10) / 10;
  const shaOf = (doc, id) => id && doc.files && doc.files[id] ? doc.files[id].sha256 : '';
  const cueSnap = c => ({ id: c.id, t: r1(c.t), type: c.type, text: c.text || '' });
  // A published playlist reduced to what's compared: file fingerprints instead of file ids.
  function webSnap(doc) {
    const item = it => it.kind === 'break' ? { id: it.id, kind: 'break', minutes: it.minutes, message: it.message || '' }
      : { id: it.id, kind: 'track', title: it.title || '', dance: it.dance || '', class: it.class || '', notes: it.notes || '', transition: it.transition, xfade: it.xfade, enabled: it.enabled !== false, show_props: it.show_props !== false, props: (it.props || []).slice(), cues: (it.cues || []).map(cueSnap), sha: shaOf(doc, it.file) };
    return { show: { ...(doc.show || {}) }, items: (doc.items || []).map(item), lobby: (doc.lobby || []).map(l => ({ id: l.id, title: l.title || '', sha: shaOf(doc, l.file) })),
      hots: Array.from({ length: 8 }, (_, i) => { const hc = (doc.hots || [])[i]; return hc ? { id: hc.id, label: hc.label || '', color: hc.color || 1, sha: shaOf(doc, hc.file) } : null; }) };
  }
  // The same view of the show as it is here.
  const fileSha = x => x.wp ? (x.wp.path === x.path ? x.wp.sha : 'here:' + x.path) : '';
  function webOurs() {
    const items = [];
    for (const t of S.show.tracks) {
      items.push({ id: t.id, kind: 'track', title: t.title || '', dance: t.dance || '', class: t.cls || '', notes: t.notes || '', transition: t.transition, xfade: r1(t.xfade), enabled: t.enabled !== false, show_props: t.showProps !== false,
        props: t.props.map(p => p.text).filter(Boolean), cues: t.cues.slice().sort((a, b) => a.t - b.t).map(cueSnap), sha: fileSha(t), here: !t.wp });
      const b = breakAfter(t.id); if (b) items.push({ id: b.id, kind: 'break', minutes: b.minutes, message: b.message || '' });
    }
    return { show: { ...((S.show.wp && S.show.wp.info) || {}), title: S.show.name }, items, lobby: S.show.filler.map(f => ({ id: f.id, title: f.title || '', sha: fileSha(f), here: !f.wp })),
      hots: S.show.hotCues.map(hc => hc ? { id: hc.id, label: hc.label || '', color: hc.color || 1, sha: fileSha(hc), here: !hc.wp } : null) };
  }
  const tracksOf = snap => snap.items.filter(i => i.kind === 'track');
  const nameOf = (it, n) => `${n ? `#${n} ` : ''}${it.title || 'Untitled song'}${it.dance ? ` (${it.dance})` : ''}`;
  const numIn = (snap, id) => { let n = 0; for (const it of snap.items) { if (it.kind === 'track' && it.enabled) n++; if (it.id === id) return it.enabled ? n : 0; } return 0; };
  const show1 = v => v === true ? 'yes' : v === false ? 'no' : Array.isArray(v) ? (v.join(', ') || 'none') : (v === '' || v == null ? 'empty' : String(v).length > 60 ? String(v).slice(0, 57) + '…' : String(v));

  // Turns website item fields into the desk's track fields.
  function webApplyFields(t, it, fields) {
    for (const f of fields) {
      if (f === 'class') t.cls = it.class;
      else if (f === 'show_props') t.showProps = it.show_props;
      else if (f === 'props') { const old = t.props; t.props = it.props.map(text => old.find(p => p.text === text) || { id: uid(), text }); }
      else t[f] = it[f];
    }
  }
  // The three-way comparison: one row per change, each with what it does if ticked.
  function webRows(base, theirs, ours) {
    const rows = [], L = S.live, live = L.state === 'playing' || L.state === 'paused' || (L.state === 'standby' && L.played.size > 0);
    const busyIds = new Set([L.currentId, L.standbyId, active && active.track ? active.track.id : null].filter(Boolean));
    const B = new Map(base.items.map(i => [i.id, i])), T = new Map(theirs.items.map(i => [i.id, i])), O = new Map(ours.items.map(i => [i.id, i]));
    const lockIf = id => live && busyIds.has(id) ? 'Playing or standing by now. Apply this after the song.' : '';
    // Show details
    const infoKeys = ['title', 'date', 'time', 'doors', 'venue', 'notes'];
    const infoChanged = infoKeys.filter(k => !same(base.show[k] || '', theirs.show[k] || ''));
    if (infoChanged.length) {
      const nameClash = infoChanged.includes('title') && S.show.name !== (base.show.title || '') && S.show.name !== theirs.show.title;
      rows.push({ key: 'info', label: 'Show details changed', detail: infoChanged.map(k => `${k === 'title' ? 'show name' : k}: ${show1(base.show[k])} → ${show1(theirs.show[k])}`).join('\n'),
        conflict: nameClash ? `The show is called “${S.show.name}” here.` : '', apply: (ctx, useMine) => {
          S.show.wp.info = { date: theirs.show.date || '', time: theirs.show.time || '', doors: theirs.show.doors || '', venue: theirs.show.venue || '', notes: theirs.show.notes || '' };
          if (infoChanged.includes('title') && !(nameClash && useMine)) S.show.name = theirs.show.title;
        } });
    }
    // Songs added, changed and removed on the website
    for (const it of tracksOf(theirs)) {
      const b = B.get(it.id), o = O.get(it.id), n = numIn(theirs, it.id);
      if (!b && !o) { rows.push({ key: 'add:' + it.id, kind: 'add', id: it.id, label: `Added ${nameOf(it, n)}`, detail: it.sha ? '' : 'No music on the website yet.', file: it.sha, apply: ctx => ctx.add(it) }); continue; }
      if (!b && o) continue; // already here
      if (b && !o) {
        if (!same(b, it)) rows.push({ key: 'readd:' + it.id, kind: 'add', id: it.id, off: true, label: `Changed on the website: ${nameOf(it, n)}`, detail: 'It was removed here. Tick to add it back.', file: it.sha, apply: ctx => ctx.add(it) });
        continue;
      }
      // Fields
      const take = [], clash = [];
      for (const f of WEB_FIELDS) {
        if (same(it[f], b[f]) || same(o[f], it[f])) continue;
        (same(o[f], b[f]) ? take : clash).push(f);
      }
      if (take.length || clash.length) {
        rows.push({ key: 'edit:' + it.id, id: it.id, label: `Changed ${nameOf(it, n)}: ${[...take, ...clash].map(f => WEB_WORDS[f]).join(', ')}`,
          detail: [...take, ...clash].map(f => `${WEB_WORDS[f]}: ${show1(b[f])} → ${show1(it[f])}${clash.includes(f) ? `   (here: ${show1(o[f])})` : ''}`).join('\n'),
          conflict: clash.length ? `Also changed here: ${clash.map(f => WEB_WORDS[f]).join(', ')}.` : '',
          apply: (ctx, useMine) => { const t = byId(it.id); if (t) webApplyFields(t, it, useMine ? take : [...take, ...clash]); } });
      }
      // Music
      if (it.sha !== b.sha) {
        const mine = o.sha !== b.sha;
        rows.push({ key: 'music:' + it.id, id: it.id, label: it.sha ? `New music for ${nameOf(it, n)}` : `Music removed from ${nameOf(it, n)} on the website`, file: it.sha,
          detail: it.sha ? 'Downloaded before anything changes. Trims and the loudness measurement start fresh.' : 'The song stays here with its current music.',
          conflict: mine ? 'The music was also replaced here.' : '', locked: lockIf(it.id),
          apply: (ctx, useMine) => { if (mine && useMine) return; const t = byId(it.id); if (t && it.sha) ctx.music(t, it.sha); } });
      }
      // Cues: compared one by one, so cues added here are kept.
      const bc = new Map(b.cues.map(c => [c.id, c])), tc = new Map(it.cues.map(c => [c.id, c])), oc = new Map(o.cues.map(c => [c.id, c]));
      const cueTake = [], cueClash = [];
      let added = 0, changedN = 0, removed = 0;
      for (const c of it.cues) {
        const was = bc.get(c.id), here = oc.get(c.id);
        if (!was) { if (!here) { cueTake.push({ op: 'add', c }); added++; } else if (!same(here, c)) cueClash.push({ op: 'set', c }); continue; }
        if (same(was, c)) continue;
        if (!here) continue; // deleted here: stays deleted
        if (same(here, was)) { cueTake.push({ op: 'set', c }); changedN++; } else if (!same(here, c)) cueClash.push({ op: 'set', c });
      }
      for (const c of b.cues) {
        if (tc.has(c.id)) continue;
        const here = oc.get(c.id); if (!here) continue;
        if (same(here, c)) { cueTake.push({ op: 'del', c }); removed++; } else cueClash.push({ op: 'del', c });
      }
      if (cueTake.length || cueClash.length) {
        const parts = [added && `${added} added`, changedN && `${changedN} changed`, removed && `${removed} removed`, cueClash.length && `${cueClash.length} also changed here`].filter(Boolean);
        rows.push({ key: 'cues:' + it.id, id: it.id, label: `Cues for ${nameOf(it, n)}: ${parts.join(', ')}`,
          detail: [...cueTake, ...cueClash].slice(0, 8).map(x => `${x.op === 'del' ? 'remove' : x.op === 'add' ? 'add' : 'change'} ${fmt(x.c.t, true)} ${x.c.type}: ${x.c.text}`).join('\n') + (cueTake.length + cueClash.length > 8 ? '\n…' : ''),
          conflict: cueClash.length ? 'Some of these cues were also changed here.' : '', locked: lockIf(it.id),
          apply: (ctx, useMine) => {
            const t = byId(it.id); if (!t) return;
            for (const x of useMine ? cueTake : [...cueTake, ...cueClash]) {
              const i = t.cues.findIndex(c => c.id === x.c.id);
              if (x.op === 'del') { if (i >= 0) t.cues.splice(i, 1); }
              else if (i >= 0) Object.assign(t.cues[i], { t: x.c.t, type: x.c.type, text: x.c.text });
              else t.cues.push({ id: x.c.id, t: x.c.t, type: x.c.type, text: x.c.text });
            }
            t.cues.sort((a, c) => a.t - c.t);
          } });
      }
    }
    for (const b of tracksOf(base)) {
      if (T.has(b.id) || !O.has(b.id)) continue;
      rows.push({ key: 'del:' + b.id, id: b.id, label: `Removed ${nameOf(O.get(b.id), numIn(ours, b.id))}`, detail: 'Its music stays in the show folder.', locked: lockIf(b.id),
        apply: () => { S.show.tracks = S.show.tracks.filter(t => t.id !== b.id); S.show.breaks = (S.show.breaks || []).filter(x => x.afterId !== b.id); if (S.selectedId === b.id) S.selectedId = null; } });
    }
    // Running order (songs from the website only; songs added here keep their place)
    const orderOf = (snap, keep) => tracksOf(snap).map(i => i.id).filter(id => keep(id));
    const common = id => T.has(id) && B.has(id);
    if (!same(orderOf(base, common), orderOf(theirs, common))) {
      const now = S.show.tracks.map(t => t.id), next = webOrder(now, theirs);
      const watch = [...busyIds].map(id => [now.indexOf(id), now[now.indexOf(id) + 1]]);
      const moved = live && [...busyIds].some((id, i) => next.indexOf(id) !== watch[i][0] || next[next.indexOf(id) + 1] !== watch[i][1]);
      rows.push({ key: 'order', kind: 'order', label: 'Running order changed', detail: tracksOf(theirs).filter(i => i.enabled).map((i, k) => `${k + 1}. ${i.title || 'Untitled'}`).slice(0, 30).join('\n'),
        locked: moved ? 'It would change what plays next. Apply it after this song, or in the intermission.' : '', apply: ctx => { ctx.reorder = true; } });
    }
    // Intermissions
    const brk = snap => snap.items.reduce((acc, it, i) => { if (it.kind === 'break') { const prev = snap.items.slice(0, i).reverse().find(x => x.kind === 'track'); acc.push([prev ? prev.id : '', it.minutes, it.message]); } return acc; }, []);
    if (!same(brk(base), brk(theirs))) {
      rows.push({ key: 'breaks', label: 'Intermissions changed', detail: brk(theirs).map(([after, m, msg]) => `${m} min after ${(T.get(after) || {}).title || 'the start'}${msg ? ` · ${msg}` : ''}`).join('\n') || 'No intermissions now.',
        apply: () => {
          const fromWeb = new Set(tracksOf(theirs).map(i => i.id));
          const keep = (S.show.breaks || []).filter(x => !fromWeb.has(x.afterId));
          S.show.breaks = keep.concat(brk(theirs).filter(([after]) => after && S.show.tracks.some(t => t.id === after)).map(([after, minutes, message], k) => ({ id: theirs.items.filter(i => i.kind === 'break')[k].id, afterId: after, minutes, message: message || '' })));
        } });
    }
    // Lobby music
    if (!same(base.lobby, theirs.lobby)) {
      const add = theirs.lobby.filter(l => !base.lobby.some(x => x.id === l.id)).length, gone = base.lobby.filter(l => !theirs.lobby.some(x => x.id === l.id)).length;
      rows.push({ key: 'lobby', label: `Lobby music changed${add || gone ? `: ${[add && `${add} added`, gone && `${gone} removed`].filter(Boolean).join(', ')}` : ''}`, detail: theirs.lobby.map(l => l.title).slice(0, 12).join('\n'),
        files: theirs.lobby.map(l => l.sha).filter(Boolean), locked: fillerState.playing && base.lobby.some(l => l.id === fillerState.id && !theirs.lobby.some(x => x.id === l.id && x.sha === l.sha)) ? 'That music is playing now.' : '',
        apply: ctx => ctx.lobby(theirs.lobby) });
    }
    // Hot sounds
    theirs.hots.forEach((hc, i) => {
      const b = base.hots[i], o = ours.hots[i];
      if (same(b, hc) || same(o && { id: o.id, label: o.label, color: o.color, sha: o.sha }, hc)) return;
      const mine = !same(o && { id: o.id, label: o.label, color: o.color, sha: o.sha }, b);
      rows.push({ key: 'hot:' + i, label: hc ? `Hot sound ${i + 1}: ${hc.label || 'changed'}` : `Hot sound ${i + 1} removed`, file: hc && hc.sha, conflict: mine ? 'This button was also changed here.' : '',
        locked: o && E.hotPlaying(o.id) ? 'It is playing now.' : '', apply: (ctx, useMine) => { if (!(mine && useMine)) ctx.hot(i, hc); } });
    });
    return rows;
  }
  // The new order: songs from the website in its order; songs added here stay after the song they followed.
  function webOrder(now, theirs) {
    const want = tracksOf(theirs).map(i => i.id), inWeb = new Set(want);
    const slots = now.filter(id => inWeb.has(id)), sorted = slots.slice().sort((a, b) => want.indexOf(a) - want.indexOf(b));
    let k = 0; return now.map(id => inWeb.has(id) ? sorted[k++] : id);
  }

  // Makes a desk track from a website song.
  function webTrack(it, info, doc) {
    const t = makeTrack(info && info.exists ? info : { path: '', name: it.title || 'Untitled', size: 0, mtime: 0 });
    t.id = it.id;
    webApplyFields(t, { ...it, props: it.props || [] }, WEB_FIELDS);
    t.title = it.title || t.title;
    t.cues = (it.cues || []).map(c => ({ id: c.id, t: c.t, type: c.type, text: c.text }));
    t.wp = { sha: it.sha || shaOf(doc, it.file) || '', path: t.path };
    if (!t.wp.sha) delete t.wp.sha;
    return t;
  }
  // Downloads the files a set of fingerprints needs, into the show folder. Returns sha -> media info.
  async function webFetchFiles(doc, shas, folder) {
    const want = [...new Set(shas.filter(Boolean))];
    const list = Object.values(doc.files || {}).filter(f => want.includes(f.sha256));
    if (!list.length) return { got: {}, errors: [] };
    web.prog = { done: 0, total: list.length, bytes: 0, totalBytes: list.reduce((a, f) => a + f.size, 0), name: '' }; webPaint();
    const r = await desk.plDownload(folder, list.map(f => ({ id: f.id, url: f.url, size: f.size, sha256: f.sha256, name: f.name })));
    web.prog = null;
    const byId2 = r.files || {}, paths = Object.values(byId2), infos = paths.length ? await desk.statMedia(paths) : [];
    const got = {}; list.forEach(f => { const p = byId2[f.id]; if (p) got[f.sha256] = infos[paths.indexOf(p)]; });
    return { got, errors: r.errors || [], cancelled: r.cancelled, error: r.error };
  }
  const webFolder = async () => S.filePath ? S.filePath.replace(/[\\/][^\\/]+$/, '') : (await desk.plFolder(S.show.name)).folder;

  // Applies the ticked rows: files first, then everything at once, with a copy of the show kept before.
  async function webApply(doc, rows) {
    const theirs = webSnap(doc), picked = rows.filter(r => r.on && !r.locked);
    const shas = picked.flatMap(r => [r.file, ...(r.files || [])]);
    web.busy = true; webPaint();
    try {
      const { got, errors, cancelled, error } = await webFetchFiles(doc, shas, await webFolder());
      if (cancelled) { toast('Download cancelled. Nothing was changed.'); return false; }
      if (error) throw new Error(error);
      const before = cleanForSave();
      if (S.filePath) { try { await desk.showBackup(S.filePath, before, `before website version ${doc.rev}`); } catch (err) { log('backup failed', err.message); } }
      const ctx = {
        reorder: false,
        add(it) {
          if (byId(it.id)) return;
          const info = got[it.sha || shaOf(doc, it.file)], t = webTrack(it, info, doc);
          // After the song it follows on the website (or first).
          const prev = theirs.items.slice(0, theirs.items.findIndex(x => x.id === it.id)).reverse().find(x => x.kind === 'track' && byId(x.id));
          const at = prev ? S.show.tracks.findIndex(x => x.id === prev.id) + 1 : 0;
          S.show.tracks.splice(at, 0, t);
          queueAnalysis(t);
        },
        music(t, sha) {
          const info = got[sha]; if (!info || !info.exists) return;
          Object.assign(t, { path: info.path, name: info.name, sig: { size: info.size, mtime: info.mtime }, an: null, startAt: 0, endAt: 0, duration: 0, missing: false });
          t.wp = { ...(t.wp || {}), sha, path: info.path };
          queueAnalysis(t);
        },
        lobby(list) {
          const old = new Map(S.show.filler.filter(f => f.wp).map(f => [f.id, f]));
          const made = list.map(l => {
            const f = old.get(l.id), info = got[l.sha];
            if (f && f.wp.sha === l.sha) { f.title = l.title || f.title; return f; }
            if (!info || !info.exists) return f || null;
            const t = makeTrack(info); t.id = l.id; t.title = l.title || t.title; t.transition = 'straight'; t.wp = { sha: l.sha, path: info.path }; queueAnalysis(t); return t;
          }).filter(Boolean);
          S.show.filler = made.concat(S.show.filler.filter(f => !f.wp));
        },
        hot(i, hc) {
          if (!hc) { S.show.hotCues[i] = null; return; }
          const cur = S.show.hotCues[i], info = got[hc.sha];
          if (cur && cur.wp && cur.wp.sha === hc.sha) { cur.label = hc.label || cur.label; cur.color = hc.color; return; }
          if (!info || !info.exists) return;
          const slot = { id: hc.id, label: hc.label || info.name.replace(/\.[^.]+$/, '').slice(0, 24), color: hc.color || (i % 6) + 1, levelDb: cur ? cur.levelDb || 0 : 0, duck: cur ? cur.duck !== false : true };
          Object.assign(slot, { path: info.path, name: info.name, sig: { size: info.size, mtime: info.mtime }, an: null, bad: false, wp: { sha: hc.sha, path: info.path } });
          S.show.hotCues[i] = slot; queueAnalysis(slot, { buffer: true });
        }
      };
      // Adds first (so the order can place them), then the rest, then the order.
      const firstAdds = picked.filter(r => r.kind === 'add'), rest = picked.filter(r => r.kind !== 'add');
      firstAdds.forEach(r => r.apply(ctx, false));
      rest.forEach(r => r.apply(ctx, r.choice === 'mine'));
      if (ctx.reorder) { const ids = webOrder(S.show.tracks.map(t => t.id), theirs); S.show.tracks = ids.map(id => byId(id)); }
      // The website version is now the base, whatever was left unticked.
      S.show.wp.rev = doc.rev; S.show.wp.base = theirs; web.known = Math.max(web.known, doc.rev); web.undo = { show: before, rev: doc.rev };
      changed(); renderLists(); renderInspector(); renderHots(); pushProgram();
      if (S.filePath) await save();
      unbanner('web');
      const n = picked.length;
      banner('web-done', `Applied ${n} change${n === 1 ? '' : 's'} from website version ${doc.rev}.${errors.length ? ` ${errors.length} file${errors.length === 1 ? '' : 's'} couldn't be downloaded: ${errors.map(e => e.name).join(', ')}.` : ''}${S.filePath ? ' A copy of the show from before is next to the show file.' : ''}`, errors.length ? 'warn' : 'info', [{ label: 'Undo', fn: webUndo }]);
      log('website changes applied', { rev: doc.rev, rows: picked.map(r => r.key), errors: errors.length });
      return true;
    } catch (err) { toast(`Couldn't apply the website changes: ${err.message}`, 7000); log('website apply failed', err.message); return false; }
    finally { web.busy = false; webPaint(); }
  }
  function webUndo() {
    if (!web.undo) return;
    if (S.live.state === 'playing' || S.live.state === 'paused') { toast('Stop the music before undoing the website changes.'); return; }
    const u = web.undo; web.undo = null;
    loadShow(u.show, S.filePath, true);
    unbanner('web-done');
    toast(`Went back to before website version ${u.rev}. Save to keep it.`, 5000);
    webCheck(true);
  }

  // A new show from the website: download everything, build the show, save it in its own folder.
  async function webImport(doc, code, where) {
    if (!(await confirmLoseChanges())) return false;
    const folder = where.folder;
    web.busy = true; webPaint();
    try {
      const snap = webSnap(doc);
      const shas = [...snap.items.map(i => i.sha), ...snap.lobby.map(l => l.sha), ...snap.hots.map(hc => hc && hc.sha)];
      const { got, errors, cancelled, error } = await webFetchFiles(doc, shas, folder);
      if (cancelled) { toast('Download cancelled.'); return false; }
      if (error) throw new Error(error);
      const show = newShow();
      show.name = doc.show.title || 'Recital';
      for (const it of doc.items) if (it.kind === 'track') show.tracks.push(webTrack(it, got[shaOf(doc, it.file)], doc));
      doc.items.forEach((it, i) => {
        if (it.kind !== 'break') return;
        const prev = doc.items.slice(0, i).reverse().find(x => x.kind === 'track');
        if (prev && !show.breaks.some(b => b.afterId === prev.id)) show.breaks.push({ id: it.id, afterId: prev.id, minutes: it.minutes, message: it.message || '' });
      });
      for (const l of doc.lobby || []) { const info = got[shaOf(doc, l.file)]; if (!info || !info.exists) continue; const t = makeTrack(info); t.id = l.id; t.title = l.title || t.title; t.transition = 'straight'; t.wp = { sha: info && shaOf(doc, l.file), path: info.path }; show.filler.push(t); }
      (doc.hots || []).forEach((hc, i) => {
        if (!hc || i > 7) return; const info = got[shaOf(doc, hc.file)]; if (!info || !info.exists) return;
        show.hotCues[i] = { id: hc.id, label: hc.label || info.name.replace(/\.[^.]+$/, '').slice(0, 24), color: hc.color || (i % 6) + 1, levelDb: 0, duck: true, path: info.path, name: info.name, sig: { size: info.size, mtime: info.mtime }, an: null, wp: { sha: shaOf(doc, hc.file), path: info.path } };
      });
      show.wp = { code, rev: doc.rev, base: snap, info: { date: doc.show.date || '', time: doc.show.time || '', doors: doc.show.doors || '', venue: doc.show.venue || '', notes: doc.show.notes || '' } };
      // Save first, in the show folder, then open it like any show.
      const r = await desk.saveShow(where.showPath, JSON.parse(JSON.stringify(show, (k, v) => k === '_fresh' ? undefined : v)), false);
      loadShow(show, r ? r.path : null, !r);
      web.known = doc.rev; web.dismissed = 0;
      // Phones can use the same connection code.
      if (!S.settings.wpCode) { S.settings.wpCode = code; saveSettings(); configureWp(); }
      const missing = doc.items.filter(it => it.kind === 'track' && it.enabled !== false && !it.file).length;
      toast(`Downloaded “${show.name}” from the website (version ${doc.rev}).`, 5000);
      if (errors.length || missing) banner('web-done', [errors.length && `${errors.length} file${errors.length === 1 ? '' : 's'} couldn't be downloaded (${errors.map(e => e.name).join(', ')}). Open Website to try again.`, missing && `${missing} song${missing === 1 ? ' has' : 's have'} no music on the website yet.`].filter(Boolean).join(' '), 'warn', errors.length ? [{ label: 'Try again', fn: webFetchMissing }] : []);
      log('show from website', { rev: doc.rev, tracks: show.tracks.length, errors: errors.length, folder });
      return true;
    } catch (err) { toast(`Couldn't get the show: ${err.message}`, 7000); log('website import failed', err.message); return false; }
    finally { web.busy = false; webPaint(); }
  }
  // Songs of a linked show whose music is missing (a failed download): fetch them again.
  async function webFetchMissing() {
    const cfg = webCfg(); if (!cfg) return;
    const r = await desk.plGet(cfg); if (!r.ok) { toast(r.error, 6000); return; }
    const all = [...S.show.tracks, ...S.show.filler, ...S.show.hotCues.filter(Boolean)];
    const st = await desk.statMedia(all.map(t => t.path || ''));
    const need = all.filter((t, i) => t.wp && t.wp.sha && !st[i].exists);
    if (!need.length) { toast('No music is missing.'); return; }
    web.busy = true; webPaint();
    try {
      const { got, errors } = await webFetchFiles(r.doc, need.map(t => t.wp.sha), await webFolder());
      let fixed = 0;
      for (const t of need) { const info = got[t.wp.sha]; if (!info || !info.exists) continue; Object.assign(t, { path: info.path, name: info.name, sig: { size: info.size, mtime: info.mtime }, missing: false }); t.wp.path = info.path; queueAnalysis(t, S.show.hotCues.includes(t) ? { buffer: true } : {}); fixed++; }
      changed(); renderLists(); renderHots();
      if (S.filePath && fixed) await save();
      unbanner('web-done');
      toast(errors.length ? `Got ${fixed}; ${errors.length} still couldn't be downloaded.` : `Downloaded ${fixed} missing file${fixed === 1 ? '' : 's'}.`, 5000);
    } finally { web.busy = false; webPaint(); }
  }

  // Cues changed at the desk go back to the website (only when the desk has the newest version).
  function webCueChanges() {
    if (!webLinked()) return {};
    const base = new Map(tracksOf(S.show.wp.base).map(i => [i.id, i])), out = {};
    for (const t of S.show.tracks) {
      const b = base.get(t.id); if (!b || !t.wp) continue;
      const mine = t.cues.slice().sort((a, c) => a.t - c.t).map(cueSnap);
      if (!same(mine, b.cues)) out[t.id] = mine;
    }
    return out;
  }
  async function webSendCues() {
    const cfg = webCfg(), items = webCueChanges(), n = Object.keys(items).length;
    if (!cfg || !n) return;
    web.busy = true; webPaint();
    try {
      const r = await desk.plCues(cfg, S.show.wp.rev, items);
      if (!r.ok) { if (r.stale) { web.known = Math.max(web.known, r.rev || 0); } toast(r.error, 7000); return; }
      S.show.wp.rev = r.rev; web.known = Math.max(web.known, r.rev);
      for (const it of S.show.wp.base.items) if (items[it.id]) it.cues = items[it.id];
      changed(); if (S.filePath) await save();
      toast(`Sent the cues for ${n} song${n === 1 ? '' : 's'} to the website (version ${r.rev}).${r.kept && r.kept.length ? ' The studio has unpublished cue edits for some of them, which were kept on the website.' : ''}`, 6000);
      log('cues sent to website', { rev: r.rev, songs: n });
    } finally { web.busy = false; webPaint(); }
  }

  // Is there a newer version on the website? Asked every minute, and told by the phones status reply.
  async function webCheck(force) {
    if (!webLinked() || sbS.following || web.busy || (!force && Date.now() - web.lastPoll < 55000)) return;
    web.lastPoll = Date.now();
    const r = await desk.plGet(webCfg(), S.show.wp.rev);
    if (!r.ok) { web.error = r.error; webPaint(); return; }
    web.error = '';
    web.known = r.doc.rev;
    if (r.doc.rev <= S.show.wp.rev) { webPaint(); return; }
    const rows = webRows(S.show.wp.base, webSnap(r.doc), webOurs());
    if (!rows.length) {
      // Nothing to do here (for example the website took the desk's own cues): just move on to that version.
      S.show.wp.rev = r.doc.rev; S.show.wp.base = webSnap(r.doc); changed({ quiet: true }); webPaint(); return;
    }
    web.doc = r.doc;
    webPaint();
    if (r.doc.rev > web.dismissed) {
      const h1 = (r.doc.history || []).filter(x => x.rev > S.show.wp.rev).flatMap(x => x.changes || []);
      const sum = (h1.length ? h1 : rows.map(x => x.label)).slice(0, 3).join('; ');
      banner('web', `The show on the website changed (version ${r.doc.rev}): ${sum}${(h1.length || rows.length) > 3 ? '…' : ''}`, 'info', [{ label: 'Review', fn: () => openWeb('review') }]);
      const b = document.querySelector('.banner[data-id="web"] .btn:last-child');
      if (b) b.addEventListener('click', () => { web.dismissed = r.doc.rev; });
    }
  }
  setInterval(safe(() => webCheck(false)), 5000);
  desk.onPlRev(safe(p => {
    const c = webCfg();
    if (!c || p.url.replace(/\/+$/, '') !== c.url.replace(/\/+$/, '') || p.show !== c.show) return;
    if (p.rev > S.show.wp.rev && p.rev !== web.known) { web.known = p.rev; webCheck(true); }
  }));
  desk.onPlProgress(safe(p => { web.prog = p; webPaint(); }));

  /* The Website dialog: get a show, or (for a linked show) check for changes, send cues, unlink. */
  let webMode = 'start', webPreview = null;
  function openWeb(mode) {
    webMode = mode || (webLinked() ? 'linked' : 'start');
    if (!$('dlgWeb').open) $('dlgWeb').showModal();
    if (webMode === 'review') webReview();
    else webPaint();
  }
  async function webReview() {
    webMode = 'review'; web.rows = null; webPaint();
    const r = await desk.plGet(webCfg(), S.show.wp.rev);
    if (!r.ok) { web.error = r.error; webMode = 'linked'; webPaint(); return; }
    web.doc = r.doc; web.known = r.doc.rev;
    web.rows = webRows(S.show.wp.base, webSnap(r.doc), webOurs()).map(x => ({ ...x, on: !x.off && !x.locked, choice: 'web' }));
    webPaint();
  }
  const fmtMb = b => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;
  function webProgress() {
    const p = web.prog; if (!p) return null;
    const pct = p.totalBytes ? Math.min(100, Math.round(100 * p.bytes / p.totalBytes)) : 0;
    return h('div', { class: 'web-sum', id: 'webProg' }, h('span', null, `Downloading ${Math.min(p.done + 1, p.total)} of ${p.total}: ${p.name || ''}`),
      h('div', { class: 'web-prog', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${pct}%` })),
      h('span', { class: 'muted' }, `${fmtMb(p.bytes)} of ${fmtMb(p.totalBytes)}`), h('div', null, h('button', { class: 'btn small', type: 'button', onclick: () => desk.plCancel() }, 'Cancel')));
  }
  function webPaint() {
    const dot = $('webDot'); if (dot) dot.hidden = !(webLinked() && web.known > S.show.wp.rev);
    const dlg = $('dlgWeb'); if (!dlg || !dlg.open) return;
    if (web.prog && $('webProg')) { $('webProg').replaceWith(webProgress()); return; }
    const body = $('webBody'), kids = [];
    $('webTitle').textContent = webMode === 'review' ? 'Changes from the website' : webLinked() && webMode !== 'start' ? 'Show from the website' : 'Get the show from the website';
    if (web.prog) kids.push(webProgress());
    if (webMode === 'review') {
      if (!web.rows) kids.push(h('p', { class: 'muted' }, 'Checking the website…'));
      else if (!web.rows.length) kids.push(h('p', null, `Nothing to change: the show here already matches website version ${web.doc.rev}.`));
      else {
        const L = S.live, live = L.state === 'playing' || L.state === 'paused';
        kids.push(h('p', { class: 'muted' }, `Website version ${web.doc.rev} (this show has version ${S.show.wp.rev}). Untick anything you don't want. Levels, trims, fades and EQ set here are never changed. A copy of the show is kept before anything changes.${live ? ' The show is running: changes to the song playing and the one standing by wait until they are done.' : ''}`));
        kids.push(h('ul', { class: 'web-list' }, web.rows.map(row => h('li', { class: (row.locked ? 'locked' : '') + (row.conflict ? ' conflict' : '') },
          h('label', { class: 'web-main' }, h('input', { type: 'checkbox', 'data-key': row.key, checked: row.on && !row.locked, disabled: !!row.locked || web.busy, onchange: e => { row.on = e.target.checked; } }), row.label),
          row.detail ? h('div', { class: 'web-detail' }, row.detail) : null,
          row.conflict ? h('div', { class: 'web-choice' }, h('span', { class: 'web-note', style: 'margin:0' }, row.conflict),
            h('label', null, h('input', { type: 'radio', name: 'wc-' + row.key, value: 'web', checked: row.choice === 'web', onchange: () => { row.choice = 'web'; } }), ' Use the website\'s'),
            h('label', null, h('input', { type: 'radio', name: 'wc-' + row.key, value: 'mine', checked: row.choice === 'mine', onchange: () => { row.choice = 'mine'; } }), ' Keep mine')) : null,
          row.locked ? h('div', { class: 'web-note' }, row.locked) : null))));
        kids.push(h('div', { class: 'web-row-btns' },
          h('button', { class: 'btn primary', type: 'button', id: 'webApply', disabled: web.busy, onclick: async () => { if (await webApply(web.doc, web.rows)) { webMode = 'linked'; webPaint(); } } }, 'Apply the ticked changes'),
          h('button', { class: 'btn', type: 'button', disabled: web.busy, onclick: () => { web.dismissed = web.doc.rev; unbanner('web'); $('dlgWeb').close(); } }, 'Not now')));
      }
    } else if (webLinked() && webMode !== 'start') {
      const c = webCfg(), cueN = Object.keys(webCueChanges()).length, newer = web.known > S.show.wp.rev;
      kids.push(h('div', { class: 'web-sum' }, h('b', null, S.show.name), h('span', null, `From ${c ? c.url.replace(/^https?:\/\//, '').replace(/\/+$/, '') : 'the website'} · version ${S.show.wp.rev}${newer ? ` · the website has version ${web.known}` : ''}`),
        S.show.wp.info && (S.show.wp.info.date || S.show.wp.info.venue) ? h('span', { class: 'muted' }, [S.show.wp.info.date, S.show.wp.info.time && `starts ${S.show.wp.info.time}`, S.show.wp.info.doors && `doors ${S.show.wp.info.doors}`, S.show.wp.info.venue].filter(Boolean).join(' · ')) : null));
      if (web.error) kids.push(h('p', { class: 'web-err' }, web.error));
      kids.push(h('div', { class: 'web-row-btns' },
        h('button', { class: 'btn primary', type: 'button', id: 'webCheck', disabled: web.busy, onclick: () => webReview() }, newer ? 'Review the changes' : 'Check for changes'),
        h('button', { class: 'btn', type: 'button', id: 'webSendCues', disabled: web.busy || !cueN, title: newer ? 'Review the website changes first' : '', onclick: () => webSendCues() }, cueN ? `Send cues to the website (${cueN} song${cueN === 1 ? '' : 's'})` : 'Cues match the website'),
        h('button', { class: 'btn', type: 'button', disabled: web.busy, onclick: () => webFetchMissing() }, 'Download missing music'),
        h('button', { class: 'btn', type: 'button', disabled: web.busy, onclick: async () => { if (await ask('Stop following the website for this show? The show and its music stay as they are.', 'Unlink', 'Cancel')) { delete S.show.wp; changed(); webMode = 'start'; webPaint(); } } }, 'Unlink')));
      kids.push(h('p', { class: 'muted' }, 'The studio changes the show on the website and clicks Publish. The desk then says what changed and asks before applying anything. Cues entered here can be sent back so the website has them too.'));
      kids.push(h('div', null, h('button', { class: 'btn small', type: 'button', onclick: () => { webMode = 'start'; webPreview = null; webPaint(); } }, 'Get a different show…')));
    } else {
      const ta = h('textarea', { id: 'webCode', spellcheck: 'false', placeholder: 'Paste the connection code from the show in WordPress (Recital Live → the show → Connection code)' });
      ta.value = webPreview ? webPreview.code : (S.settings.wpCode || '');
      kids.push(h('p', { class: 'muted' }, 'The studio builds the show on its website (Recital Live → the show → Playlist) and clicks “Publish to the show player”. Paste the show\'s connection code here to download the music and the running order.'));
      kids.push(h('label', { class: 'fields' }, h('span', { class: 'wide' }, ta)));
      if (web.error) kids.push(h('p', { class: 'web-err' }, web.error));
      if (!webPreview) {
        kids.push(h('div', { class: 'web-row-btns' }, h('button', { class: 'btn primary', type: 'button', id: 'webLook', disabled: web.busy, onclick: async () => {
          const code = $('webCode').value.trim(), cfg = parseWpCode(code);
          if (!cfg) { web.error = "That doesn't look like a connection code. Copy it from the show in WordPress."; webPaint(); return; }
          web.error = ''; web.busy = true; webPaint();
          const r = await desk.plGet(cfg); web.busy = false;
          if (!r.ok) { web.error = r.error; webPaint(); return; }
          webPreview = { code, doc: r.doc, where: await desk.plFolder(r.doc.show.title || 'Recital') };
          webPaint();
        } }, 'Look up the show')));
      } else {
        const d = webPreview.doc, songs = d.items.filter(i => i.kind === 'track' && i.enabled !== false), files = Object.values(d.files || {});
        const breaks = d.items.filter(i => i.kind === 'break').length, noMusic = songs.filter(i => !i.file).length;
        kids.push(h('div', { class: 'web-sum', id: 'webPreview' }, h('b', null, d.show.title || 'Recital'),
          h('span', null, `${songs.length} song${songs.length === 1 ? '' : 's'}${breaks ? ` · ${breaks} intermission${breaks === 1 ? '' : 's'}` : ''} · ${files.length} file${files.length === 1 ? '' : 's'} (${fmtMb(files.reduce((a, f) => a + f.size, 0))}) · version ${d.rev}`),
          [d.show.date, d.show.venue].some(Boolean) ? h('span', { class: 'muted' }, [d.show.date, d.show.time && `starts ${d.show.time}`, d.show.venue].filter(Boolean).join(' · ')) : null,
          noMusic ? h('span', { class: 'web-note', style: 'margin:0' }, `${noMusic} song${noMusic === 1 ? ' has' : 's have'} no music on the website yet.`) : null,
          h('span', { class: 'muted' }, `Saves to ${webPreview.where.folder}`), webPreview.where.exists ? h('span', { class: 'web-note', style: 'margin:0' }, 'A show is already saved there; it will be replaced (music already downloaded is reused).') : null));
        kids.push(h('div', { class: 'web-row-btns' },
          h('button', { class: 'btn primary', type: 'button', id: 'webGet', disabled: web.busy, onclick: async () => { if (await webImport(webPreview.doc, webPreview.code, webPreview.where)) { webPreview = null; webMode = 'linked'; webPaint(); } } }, 'Download and open'),
          h('button', { class: 'btn', type: 'button', disabled: web.busy, onclick: async () => { const w = await desk.plFolder(webPreview.doc.show.title || 'Recital', true); if (w) { webPreview.where = w; webPaint(); } } }, 'Choose another folder…'),
          h('button', { class: 'btn', type: 'button', disabled: web.busy, onclick: () => { webPreview = null; webPaint(); } }, 'Back')));
      }
    }
    body.replaceChildren(...kids.filter(Boolean));
  }
  on('bWeb', 'click', () => openWeb());

  /* ---------- crash recovery snapshot ---------- */
  function snapshot() {
    if (reh.running) return; // after a crash mid-test, recovery goes back to before the test
    const L = S.live;
    try { desk.snapshot({ state: L.state, currentId: L.currentId, standbyId: L.standbyId, nextId: L.nextId, pos: active ? active.time : 0, t: Date.now(), played: [...L.played], showId: S.show.id, filler: fillerState.playing ? fillerState.id : null, streaming: streamer.want,
      autoResume: !!S.settings.autoResume, video: videoOpen(), inShow: L.played.size > 0 && L.state !== 'ended' && L.state !== 'idle' }); } catch (_) {}
  }
  setInterval(snapshot, 500);
  async function recover() {
    const r = await desk.recovery();
    // Any stream left over from before a crash is closed; it's started again fresh if it was on.
    await desk.streamStop().catch(() => {});
    if (r && r.crashed && r.streaming) setTimeout(safe(streamStart), 1500);
    // The video screen was open: open it again on the same screen (the projector shouldn't stay dark).
    if (r && r.crashed && r.video && !videoOpen()) setTimeout(safe(async () => { const ds = await desk.displays(), d = savedScreen(ds); if (d && !videoOpen()) { await openVideoOn(d, ds); log('video output opened again after the restart'); } }), 800);
    if (!r || r.showId !== S.show.id) return;
    const L = S.live; L.played = new Set(r.played || []); L.nextId = r.nextId;
    const t = byId(r.currentId);
    if (r.crashLoop && t) {
      L.standbyId = t.id; setState('standby');
      banner('recovered', `The app restarted several times in a few minutes, so it is standing by on “${label(t)}” instead of carrying on. If this keeps happening, turn on Software drawing (Settings → Reliability) or check that song's file.`, 'warn');
      log('crash loop: standing by');
      return;
    }
    // On a main laptop with a backup, a restart that took more than a moment may already have been covered by the
    // backup taking over: stand by rather than play the song twice.
    if (r.crashed && r.state === 'playing' && t && S.settings.sbRole === 'main' && (r.restarted || r.now - r.t > 4000)) {
      L.standbyId = t.id; setState('standby');
      banner('recovered', `The app restarted during “${label(t)}”. This is the main laptop: if the backup took over, leave it playing. Otherwise press GO to carry on.`, 'warn');
      log('restarted on the main laptop: standing by in case the backup took over');
      return;
    }
    if (r.crashed && r.state === 'playing' && t && S.settings.autoResume) {
      const at = r.pos + (r.now - r.t) / 1000 + 0.3;
      log('recovering after crash', label(t), at);
      if (at < effEnd(t) - 1) { await startTrack(t, { at, fadeIn: 0.4 }); banner('recovered', `The app restarted and carried on playing “${label(t)}”.`, 'info'); }
      else { L.standbyId = (nextAfter(t.id) || {}).id || null; setState(L.standbyId ? 'standby' : 'ended'); banner('recovered', 'The app restarted. Standing by on the next song.', 'info'); }
      if (r.filler) fillerPlay(r.filler);
      return;
    }
    const where = t || byId(r.standbyId);
    if (where && (r.state === 'playing' || r.state === 'paused' || r.state === 'standby')) {
      L.standbyId = where.id; setState('standby');
      banner('recovered', r.state === 'standby' ? `Picked up where you left off: standing by on “${label(where)}”.` : `Last time the app closed during “${label(where)}” (at ${fmt(r.pos - effStart(where))}). It's standing by. Press GO to start it again.`, 'info');
    }
  }

  /* ---------- output device watch ---------- */
  // If the main output disappears (or the sound card stops responding), sound switches to the backup chosen in
  // Settings at once, so the music carries on. When the main one comes back it switches back by itself if
  // nothing is playing; mid-song it asks, so the sound doesn't jump between speakers during a dance.
  const outName = (outs, id) => { const o = outs.find(x => x.id === id); return o ? o.label : 'the system default output'; };
  async function switchToBackup(why) {
    if (checkOutput.lost) return;
    checkOutput.lost = true; glitchQuiet();
    const outs = await E.outputs().catch(() => []);
    const b = S.settings.outBackup && S.settings.outBackup !== 'default' && S.settings.outBackup !== S.settings.outputId && outs.some(o => o.id === S.settings.outBackup) ? S.settings.outBackup : '';
    checkOutput.backup = b ? outName(outs, b) : 'the system default output';
    log('main output lost; switching to backup', why, b ? 'chosen backup' : 'system default');
    try { await E.setOutput(b); } catch (err) { log('backup output failed', err.message); try { await E.setOutput(''); } catch (_) {} }
    banner('output', `The main sound output ${why}. Sound switched to the backup: ${checkOutput.backup}. Reconnect the main output to switch back.`);
    runHealth();
  }
  async function switchBack() {
    try { await E.setOutput(S.settings.outputId); glitchQuiet(); checkOutput.lost = false; unbanner('output'); log('back on the main output'); toast('Sound is back on the main output.'); }
    catch (err) { log('switch back failed', err.message); }
    runHealth();
  }
  async function checkOutput() {
    if (!S.settings.outputId || S.settings.outputId === 'default') return;
    const outs = await E.outputs();
    const present = outs.some(o => o.id === S.settings.outputId);
    if (!present && !checkOutput.lost) await switchToBackup('was disconnected');
    else if (present && checkOutput.lost) {
      const playing = S.live.state === 'playing' || S.live.state === 'paused';
      if (!playing) await switchBack();
      else if (!checkOutput.offered) { checkOutput.offered = true; log('main output back (still on backup while music plays)'); banner('output', `The main sound output is connected again. The music is still playing through the backup (${checkOutput.backup}).`, 'info', [{ label: 'Switch back now', fn: () => { checkOutput.offered = false; switchBack(); } }]); }
    }
    if (!checkOutput.lost) checkOutput.offered = false;
  }
  // Switch back automatically at the next pause between songs.
  setInterval(safe(() => { if (checkOutput.lost && checkOutput.offered && !['playing', 'paused'].includes(S.live.state)) { checkOutput.offered = false; checkOutput().catch(() => {}); } }), 2000);
  // Where the browser engine reports a sound-card error, treat it like a disconnect.
  try { E.ctx.addEventListener('error', safe(() => { log('sound card error event'); if (S.settings.outputId && S.settings.outputId !== 'default') switchToBackup('stopped working'); })); } catch (_) {}
  navigator.mediaDevices.addEventListener('devicechange', safe(checkOutput));

  /* ---------- preflight ---------- */
  async function openPreflight() { $('dlgPreflight').showModal(); await runPreflight(); }
  on('bPreflight', 'click', openPreflight);
  on('pfRun', 'click', () => runPreflight());
  on('pfFind', 'click', async () => {
    const all = [...S.show.tracks, ...S.show.filler, ...S.show.hotCues.filter(Boolean)];
    const missing = []; const st = await desk.statMedia(all.map(t => t.path));
    all.forEach((t, i) => { if (!st[i].exists) missing.push(t); });
    if (!missing.length) { toast('No files are missing.'); return; }
    const found = await desk.findMedia([...new Set(missing.map(t => (t.name || t.path.split(/[\\/]/).pop())))]);
    if (!found) return;
    let n = 0;
    for (const t of missing) { const p = found[(t.name || t.path.split(/[\\/]/).pop()).toLowerCase()]; if (p) { t.path = p; t.missing = false; n++; queueAnalysis(t, { buffer: S.show.hotCues.includes(t) }); } }
    changed(); renderLists(); renderInspector();
    toast(n ? `Found ${n} of ${missing.length} missing file${missing.length > 1 ? 's' : ''}.` : 'None of the missing files were in that folder.', 5000);
    runPreflight();
  });
  async function runPreflight() {
    const list = $('pfList'); list.replaceChildren(h('li', { class: 'muted' }, 'Checking…'));
    const items = [];
    const add = (level, title, detail = '', action = null) => items.push({ level, title, detail, action });
    const group = g => items.push({ group: g });
    // Sound
    group('Sound');
    const outs = await E.outputs().catch(() => []);
    const chosen = S.settings.outputId && S.settings.outputId !== 'default' ? outs.find(o => o.id === S.settings.outputId) : null;
    if (S.settings.outputId && S.settings.outputId !== 'default' && !chosen) add('bad', "The chosen sound output isn't connected", 'Connect it, or pick another output in Settings.');
    else add('ok', `Playing through ${chosen ? chosen.label : 'the system default output'}`, `${outs.length} output${outs.length === 1 ? '' : 's'} found`);
    if (S.settings.outputId && S.settings.outputId !== 'default') {
      const bk = S.settings.outBackup && S.settings.outBackup !== 'default' ? outs.find(o => o.id === S.settings.outBackup) : null;
      if (S.settings.outBackup && S.settings.outBackup !== 'default' && !bk) add('warn', "The backup sound output isn't connected", 'If the main output fails, sound will go to the system default instead.', { label: 'Open Settings', fn: () => openSettings('output') });
      else add('ok', `Backup output: ${bk ? bk.label : 'system default'}`, 'If the main output disconnects or stops, the music switches to it and keeps playing.');
    }
    if (checkOutput.lost) add('warn', `Playing through the backup output (${checkOutput.backup})`, 'The main output is disconnected or stopped working.');
    add(glitch.count ? 'warn' : 'ok', glitch.count ? `The sound has dropped out ${glitch.count} time${glitch.count === 1 ? '' : 's'} since the app started` : 'No sound dropouts so far', glitch.count ? glitch.events.slice(-3).map(e => `${e.ms} ms ${e.where}`).join('; ') : (glitch.src || ''));
    add(E.ctx.state === 'running' ? 'ok' : 'bad', E.ctx.state === 'running' ? 'Audio engine is running' : `Audio engine is ${E.ctx.state}`, `${E.ctx.sampleRate} Hz, about ${Math.round((E.ctx.baseLatency + (E.ctx.outputLatency || 0)) * 1000)} ms output delay`);
    add(S.settings.limiterOn ? 'ok' : 'warn', S.settings.limiterOn ? `Safety limiter on (ceiling ${S.settings.ceiling} dBFS)` : 'Safety limiter is off', S.settings.limiterOn ? '' : 'Turn it on in Settings so a loud file can\'t blast the room.');
    add(S.settings.normalize ? 'ok' : 'warn', S.settings.normalize ? `Song volumes evened out to ${S.settings.targetLufs} LUFS` : 'Volume evening-out is off');
    { const r = rq(); if (r.fit && r.on) add('ok', `Room EQ correction is on: ${rqStateText().replace(/^The correction is on: /, '')}`, r.mic ? `Measured with ${r.mic}.` : '');
      else if (r.fit) add('warn', 'Room EQ correction is off', 'It was measured but is switched off. Turn it on in Settings → EQ.', { label: 'Room EQ', fn: () => { $('dlgPreflight').close(); openSettings('tone'); } });
      else add('ok', 'The room hasn\'t been measured', 'Optional: Room EQ in Test & calibrate tunes the speakers to this room with a microphone.', { label: 'Room EQ', fn: () => { $('dlgPreflight').close(); rqOpenMeasure(); } });
      { const m = smS(); if (m.on) {
        if (!sm.running) add('warn', 'Show mic is on but isn\'t listening', sm.err || 'It may still be starting. Check the microphone in Settings → EQ → Show mic.', { label: 'Show mic', fn: () => { $('dlgPreflight').close(); openSettings('tone'); } });
        else if (!smBaseline()) add('warn', 'Show mic hasn\'t learned the room yet', 'At sound check, play a song at show level and click Learn the room now (Settings → EQ → Show mic). Otherwise it learns from the first minute of the show.', { label: 'Show mic', fn: () => { $('dlgPreflight').close(); openSettings('tone'); } });
        else add('ok', 'Show mic is listening', `Room learned ${new Date(smBaseline().at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}. Touch-ups: ${{ ask: 'ask between numbers', auto: 'automatic between numbers', off: 'only tell me' }[m.touch]}${m.ride ? `; crowd ride up to +${m.rideMax} dB` : ''}.`);
      } }
      if (S.settings.sdUsbOn !== false && sdu.devices.length) add('ok', `${sdu.devices.map(d => d.name).join(' and ')} connected (USB)`, 'Its keys run the show. Stop needs a half-second hold.');
      if (S.settings.sdOn !== false && sdS.clients) add('ok', 'Stream Deck connected', 'Its keys run the show. Stop needs a half-second hold.');
      if (S.settings.lpOn !== false && lp.devices.length) add('ok', `${lp.devices.join(' and ')} connected`, 'The pads run the show. Stop needs a half-second hold.');
      const pol = rqPolarity(r);
      if (pol.mismatch) add('warn', `The ${pol.wrong ? 'right' : 'left'} speaker seems wired backwards`, 'The two speakers cancel each other in the bass. Swap its + and − wires, or flip it in Settings → EQ → Room EQ → Polarity.', { label: 'Flip it', fn: () => { rqFlip(pol.wrong); runPreflight(); } });
      else if (r.flip[0] || r.flip[1]) add('ok', `Polarity: ${r.flip[0] && r.flip[1] ? 'both speakers are' : r.flip[0] ? 'the left speaker is' : 'the right speaker is'} flipped in the app`, 'To make up for backwards wiring. Saved with the room.'); }
    if (S.settings.geqOn) { const m = geqMarkText(); add('ok', `32-band EQ is on${m.text ? `: ${m.text}` : ''}`); }
    // Files
    group('Show playlist');
    const all = S.show.tracks;
    const stats = await desk.statMedia(all.map(t => t.path));
    let probs = 0;
    const en = enabled();
    if (!en.length) add('bad', 'The show playlist is empty');
    await findCodec(all.filter(t => t.enabled && isVideo(t.name || t.path) && !t.vcodec));
    if (videoCaps.avc === null) await testVideoCaps();
    // A few files at a time: opening hundreds at once swamps the media system (slow, and files time out on a slow computer).
    const probes = new Array(all.length).fill(null); let nextP = 0;
    await Promise.all(Array.from({ length: Math.min(6, all.length) }, async () => {
      while (nextP < all.length) { const i = nextP++, t = all[i]; if (t.enabled && stats[i].exists) probes[i] = await probe(t.path).then(p => p, e => ({ error: e.message })); }
    }));
    all.forEach((t, i) => {
      if (!t.enabled) return;
      const name = `#${numberOf(t)} ${label(t)}`;
      const st = stats[i], pr = probes[i];
      if (!st.exists) { probs++; t.missing = true; add('bad', `${name}: file is missing`, `${t.path}. Use “Find missing files…”.`); return; }
      if (cantShow(t)) { probs++; add('bad', `${name}: ${CODEC_NAMES[t.vcodec] || t.vcodec} video, which this computer can't play`, 'Click “Convert HEVC videos to H.264” above (it makes a copy and keeps the original), or use a computer that plays it.'); return; }
      if (pr && pr.error) { probs++; add('bad', `${name}: won't play (${pr.error})`, t.path); return; }
      if (pr && pr.duration) t.duration = t.duration || pr.duration;
      if (!sigOk(t, st)) { add('warn', `${name}: file changed since it was measured`, 'Measuring it again now.'); t.an = null; queueAnalysis(t); }
      else if (!t.an) add('warn', `${name}: loudness not measured`, t.anError || 'Still measuring.');
      else if (gainFor(t) >= S.settings.maxBoost - 0.1 && S.settings.normalize) add('warn', `${name}: very quiet recording`, `Turned up the most allowed (+${S.settings.maxBoost} dB). Check it sounds right.`);
      if (t.endAt && t.endAt <= effStart(t) + 1) { probs++; add('bad', `${name}: end point is before the start point`); }
      const lateCues = t.cues.filter(c => c.t > effEnd(t) || c.t < effStart(t));
      if (lateCues.length) add('warn', `${name}: ${lateCues.length} cue${lateCues.length > 1 ? 's' : ''} outside the part that plays`, lateCues.map(c => `${fmt(c.t)} ${c.text}`).join(', '));
      const blank = t.cues.filter(c => !c.text.trim()).length;
      if (blank) add('warn', `${name}: ${blank} cue${blank > 1 ? 's have' : ' has'} no text`);
      if (t.transition === 'crossfade' && +t.xfade > effLen(t) / 2) add('warn', `${name}: crossfade is longer than half the song`);
      if ((+t.fadeIn || 0) + (+t.fadeOut || 0) > effLen(t)) add('warn', `${name}: its fade in and fade out together are longer than the song`, 'It never reaches full volume. Shorten one of them in the song details.');
      if (t.type === 'video' && pr && !pr.video) add('warn', `${name}: marked as video but has no picture`);
    });
    if (en.length && !probs) add('ok', `All ${en.length} songs found and playable`, `Total ${fmt(en.reduce((a, t) => a + effLen(t), 0))}${en.some(t => t.transition === 'stop') ? ' plus waits for GO' : ''}`);
    const remote = en.filter(t => /^(\\\\|\/\/)/.test(t.path) || /^\/Volumes\//.test(t.path) || /^\/media\//.test(t.path));
    if (remote.length) add('warn', `${remote.length} song${remote.length > 1 ? 's are' : ' is'} on a network or external drive`, 'If it disconnects, the music stops. Use File → Copy all files into the show folder.');
    const noName = en.filter(t => !t.dance).length;
    if (noName) add('warn', `${noName} song${noName > 1 ? 's have' : ' has'} no dance name`, 'Phones and the Up next box show the song title instead.');
    const dupes = en.filter((t, i) => en.findIndex(x => x.path === t.path) !== i);
    if (dupes.length) add('warn', `${dupes.length} song${dupes.length > 1 ? 's are' : ' is'} in the show twice`, dupes.map(label).join(', '));
    if (en.some(t => t.vcodec && t.vcodec !== 'none')) add(videoCaps.avc === false ? 'bad' : 'ok', videoCaps.avc === false ? "This computer couldn't play the H.264 test clip" : `Video this computer can play: H.264${videoCaps.hevc ? ' and HEVC' : ' (not HEVC)'}`, videoCaps.avc === false ? 'Try Software drawing in Settings → Reliability, or update the graphics driver.' : 'From the video display test (Test & calibrate).');
    $('pfConvert').hidden = !all.some(t => t.enabled && cantShow(t));
    // Filler + hot
    group('Pre-show music and hot sounds');
    const fst = await desk.statMedia(S.show.filler.map(t => t.path));
    const fMiss = S.show.filler.filter((t, i) => !fst[i].exists);
    fMiss.forEach(t => { t.missing = true; });
    if (!S.show.filler.length) add('warn', 'No pre-show or intermission music', 'Add some on the Pre-show & intermission tab.');
    else add(fMiss.length ? 'bad' : 'ok', fMiss.length ? `${fMiss.length} pre-show file${fMiss.length > 1 ? 's are' : ' is'} missing` : `${S.show.filler.length} pre-show songs ready`, fMiss.map(t => t.name).join(', '));
    const hcs = S.show.hotCues.filter(Boolean);
    const hst = await desk.statMedia(hcs.map(x => x.path));
    hcs.forEach((x, i) => { if (!hst[i].exists) add('bad', `Hot sound “${x.label}” is missing`, x.path); else if (x.bad || !hotBuffers.has(x.id)) add('warn', `Hot sound “${x.label}” isn't loaded yet`, x.bad ? "The file can't be played." : 'Still loading.'); });
    if (hcs.length && hcs.every((x, i) => hst[i].exists && hotBuffers.has(x.id))) add('ok', `${hcs.length} hot sound${hcs.length > 1 ? 's' : ''} loaded`);
    // Video
    if (en.some(t => t.type === 'video')) {
      group('Video');
      const ds = await desk.displays();
      if (ds.length < 2) add('warn', 'The show has video but only one screen is connected', 'Connect the projector, then open Video output.');
      else add('ok', `${ds.length} screens connected`, ds.map(d => `${d.label} ${d.width}×${d.height}${d.primary ? ' (main)' : ''}`).join(', '));
      const want = savedScreen(ds);
      if (S.settings.videoDisplay && !want) add('warn', `The chosen video screen “${S.settings.videoDisplay.label}” isn't connected`, 'Connect it, or choose another screen with Video output.');
      else if (want) add('ok', `Video goes to screen ${ds.indexOf(want) + 1}: ${want.label}`);
      add(outWin && !outWin.closed ? 'ok' : 'warn', outWin && !outWin.closed ? 'Video output window is open' : 'Video output window is closed', outWin && !outWin.closed ? '' : 'Click “Video output” in the top bar.');
    }
    if (S.settings.camOn) { group('Camera'); if (!camLiveNow()) await camStart(); add(camLiveNow() ? 'ok' : 'bad', camLiveNow() ? `Camera live: ${cam.label}` : `The camera isn't showing: ${cam.err || 'not started'}`, camLiveNow() ? `Overlay: ${({ corner: 'one corner', split: 'teachers left, crew right', bar: 'bottom bar', rail: 'side list' })[ovl().layout]}, ${ovl().show.length} items.` : 'Check the cable, or choose the camera in Video output → Camera.', camLiveNow() ? null : { label: 'Video output', fn: () => { $('dlgPreflight').close(); openVideoDialog(); } }); }
    // Computer
    group('Computer');
    const info = await desk.systemInfo();
    let bat = null; try { bat = navigator.getBattery ? await navigator.getBattery() : null; } catch (_) {}
    if (info.onBattery || (bat && !bat.charging && bat.level < 1)) add('warn', `Running on battery${bat ? ` (${Math.round(bat.level * 100)}%)` : ''}`, 'Plug the computer in for the show.');
    else add('ok', 'Plugged in');
    add(info.powerBlocked ? 'ok' : 'warn', info.powerBlocked ? 'Screen and computer will stay awake' : 'Sleep prevention is off');
    if (info.disk != null) add(info.disk < 1e9 ? 'warn' : 'ok', `${(info.disk / 1e9).toFixed(1)} GB free disk space`, info.disk < 1e9 ? 'Low space can stop autosave and logs.' : '');
    const freeMb = info.freeMem / 1048576;
    add(freeMb < 500 ? 'warn' : 'ok', `${(info.freeMem / 1073741824).toFixed(1)} GB of ${(info.totalMem / 1073741824).toFixed(0)} GB memory free`, freeMb < 500 ? 'Close other apps.' : '');
    // Against the minimum and recommended computer (README → Computer requirements; measured with test/lowend-lab.sh).
    const gbTotal = info.totalMem / 1073741824, heavy = !!(S.settings.camOn || streamer.want || S.settings.stYtKey);
    if (info.cpus < 2 || gbTotal < 3.5) add('warn', `This computer is below the minimum for a show (${info.cpus} processor core${info.cpus === 1 ? '' : 's'}, ${gbTotal.toFixed(0)} GB memory)`, 'The minimum is 2 cores and 4 GB of memory. Run the Dress rehearsal test, and keep a backup laptop ready.');
    else if (heavy && (info.cpus < 4 || gbTotal < 7.5)) add('warn', `Streaming or the camera on a smaller computer (${info.cpus} cores, ${gbTotal.toFixed(0)} GB memory)`, 'The music comes first and will be fine; the stream may drop to a lower quality. 4 cores and 8 GB are recommended for streaming. Run the Dress rehearsal test.');
    else add('ok', `${info.cpus} processor cores, ${gbTotal.toFixed(0)} GB memory: meets the ${info.cpus >= 4 && gbTotal >= 7.5 ? 'recommended' : 'minimum'} computer`);
    const avgCpu = sys.cpu.length ? sys.cpu.slice(-10).reduce((a, b) => a + b, 0) / Math.min(10, sys.cpu.length) : 0;
    add(avgCpu > 70 ? 'warn' : 'ok', `Computer load ${Math.round(avgCpu)}%`, avgCpu > 70 ? 'Close other apps, especially browsers and video calls.' : '');
    // "Show mode": settings that can spoil a show
    const sc = await desk.showCheck().catch(() => null);
    const pwr = { label: 'Open power settings', fn: () => desk.openSettingsPage('power') };
    if (sc && sc.platform === 'win32') {
      const saving = sc.plan === 'Power saver' || sc.mode === 'Best power efficiency';
      const fast = sc.mode === 'Best performance' || sc.plan === 'High performance' || sc.plan === 'Ultimate performance';
      if (saving) add('bad', `Windows is set to save power (${sc.mode === 'Best power efficiency' ? 'Power mode: Best power efficiency' : 'Power plan: Power saver'})`, 'It slows the processor and can cause dropouts. Set Power mode to Best performance.', pwr);
      else if (fast) add('ok', `Power mode: ${sc.mode || sc.plan}`);
      else add('warn', `Power mode: ${sc.mode || sc.plan || 'not known'}`, 'For the show, set Power mode to Best performance (Settings → System → Power & battery).', pwr);
      if (sc.updateRestart) add('warn', 'Windows is waiting to restart for an update', 'Restart the computer before the show (never during it), then pause updates for a week in Windows Update.', { label: 'Open Windows Update', fn: () => desk.openSettingsPage('update') });
      else add('ok', 'No Windows Update restart waiting', 'To be safe, pause updates for a week before the show (Settings → Windows Update).');
      if (sc.notifications === 'on') add('warn', 'Windows notifications are on', 'Turn on Do not disturb so pop-ups can\'t appear on the screen or projector during the show.', { label: 'Open notifications', fn: () => desk.openSettingsPage('notifications') });
      else if (sc.notifications === 'off') add('ok', 'Windows notifications are off');
    } else if (sc && sc.platform === 'darwin') {
      if (sc.lowPower) add('bad', 'Low Power Mode is on', 'It slows the computer. Turn it off in System Settings → Battery.', pwr);
      if (sc.speedLimit != null && sc.speedLimit < 100) add('warn', `The processor is limited to ${sc.speedLimit}% (too hot)`, 'Give the computer air and let it cool down.');
      add('ok', 'Turn on Do Not Disturb (Focus) before the show', 'So notifications can\'t pop up on the screen or projector.');
    }
    if (sys.last && sys.last.cpuPerf != null) {
      const p = sys.last.cpuPerf;
      add(p < 60 && avgCpu > 30 ? 'warn' : 'ok', `Processor running at ${p}% of its normal speed`, p < 60 && avgCpu > 30 ? 'It is slowed down: plug in, give it air, set Power mode to Best performance.' : (p > 100 ? 'Turbo is working.' : 'It speeds up when the show needs it.'));
    }
    // How fast the drive with the show's files is (writes a short test file next to them). Not while music plays.
    const playingNow = S.live.state === 'playing' || S.live.state === 'paused' || streamer.want;
    const enTracks = S.show.tracks.filter(t => t.enabled && t.path);
    if (enTracks.length && !playingNow) {
      const dirs = [...new Set(enTracks.map(t => t.path.replace(/[\\/][^\\/]*$/, '')))];
      const need = Math.max(0, ...enTracks.map(t => t.sig && t.sig.size && t.duration ? t.sig.size / t.duration / 1048576 : 0)); // MB per second the biggest file needs
      const sp = await desk.driveSpeed(dirs).catch(() => []);
      for (const r of sp) {
        if (r.error) continue;
        const slow = r.mbps < Math.max(15, need * 6);
        add(slow ? 'warn' : 'ok', slow ? `The drive with the show files is slow (${r.mbps} MB/s)` : `Show files' drive: ${r.mbps} MB/s`, slow ? `${r.dir}. Copy the show to the computer's own drive (File → Copy all files into the show folder, with the show saved on the internal drive).` : (dirs.length > 1 ? r.dir : 'Fast enough for every file in the show.'));
      }
    } else if (enTracks.length) add('ok', 'Drive speed test skipped while music or the stream is running');
    if (S.settings.lastRehearsal) { const lr = S.settings.lastRehearsal; add(lr.level === 'bad' ? 'warn' : 'ok', `Dress rehearsal test: ${lr.verdict}`, `${new Date(lr.at).toLocaleString()} · ${lr.summary || ''}`, { label: 'Run again', fn: openRehearsal }); }
    else add('warn', 'The dress rehearsal test hasn\'t been run on this computer', 'It plays through the show as a stress test and says whether this computer can handle it.', { label: 'Run it', fn: openRehearsal });
    const maxLag = Math.max(0, ...sys.lag.slice(-30));
    add(maxLag > 200 ? 'warn' : 'ok', maxLag > 200 ? `The app paused for ${Math.round(maxLag)} ms recently` : 'App is responsive');
    // Phones + saved
    group('Phones, streaming and saving');
    if (webLinked()) {
      await webCheck(true);
      if (web.error) add('warn', "Couldn't check the website for changes", web.error, { label: 'Website', fn: () => { $('dlgPreflight').close(); openWeb(); } });
      else if (web.known > S.show.wp.rev) add('warn', `The show on the website has newer changes (version ${web.known})`, `This show has version ${S.show.wp.rev}. Review them, or leave them for after the show.`, { label: 'Review', fn: () => { $('dlgPreflight').close(); openWeb('review'); } });
      else add('ok', `Matches the show on the website (version ${S.show.wp.rev})`, Object.keys(webCueChanges()).length ? 'Cues changed here haven\'t been sent to the website yet (optional).' : '');
    }
    if (streamTarget().ready) {
      const chk = await desk.streamCheck();
      add(chk.ok ? 'ok' : 'bad', chk.ok ? (streamer.want ? `Live on ${streamTarget().name}` : `Live streaming to ${streamTarget().name} is set up (not started)`) : chk.error, chk.ok ? (streamer.want ? (streamHealthText() || streamer.state.stats || '') : 'Start it a few minutes before the show and check it on a phone.') : '');
      await loadEncoders();
      const encId = chosenEncoder();
      add('ok', `Stream video encoding: ${(enc.names || {})[encId] || encId}`, encId === 'libx264' ? (S.settings.stEnc === 'cpu' ? 'Set to the processor in Settings → Streaming.' : 'No graphics-chip encoder was found, so the processor does the work.') : 'The graphics chip does the heavy work, so the processor stays free for the show.');
      const sr = S.settings.speed, needMbps = { 1080: 7, 720: 4, 480: 2.1 }[S.settings.stQ] || 4;
      const speedAct = { label: 'Open Streaming settings', fn: () => openSettings('stream') };
      if (!sr || !sr.up) add('warn', "The internet upload speed hasn't been tested", 'Test it at the venue: Settings → Streaming → Test internet speed.', speedAct);
      else if (sr.up < needMbps) add('warn', `${S.settings.stQ}p needs about ${needMbps} Mbps upload; the last test measured ${sr.up} Mbps`, `${recommendQ(sr.up) ? `Use ${recommendQ(sr.up)}p.` : 'This connection is too slow to stream reliably.'} Tested ${new Date(sr.at).toLocaleString()}.`, speedAct);
      else add('ok', `Upload speed ${sr.up} Mbps: enough for ${S.settings.stQ}p`, `Tested ${new Date(sr.at).toLocaleString()}${Date.now() - sr.at > 6 * 3600000 ? '. Test again at the venue if this was somewhere else.' : ''}`);
    }
    if (S.settings.wpOn) {
      const c = parseWpCode(S.settings.wpCode);
      if (!c) add('bad', 'Phones are on but the connection code is missing or wrong');
      else { const r = await desk.wpTest(c); add(r.ok ? 'ok' : 'bad', r.ok ? `Phones connected: ${c.url.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/recital/${c.show}/` : `Phones can't connect: ${r.error}`, r.ok ? `${r.latency} ms` : 'The show still runs; phones just won\'t update.'); if (r.ok) { pushProgram(); pushStatus(true); } }
    } else add('warn', 'Phones are off', 'Turn on in Settings to show the running order and cues on phones.');
    add(S.filePath && !S.dirty ? 'ok' : 'warn', S.filePath ? (S.dirty ? 'The show has unsaved changes' : 'The show is saved') : 'The show has never been saved', S.filePath || 'It is autosaved, but save a copy (Ctrl+S) to keep it.');
    // draw
    renderLists();
    const bad = items.filter(i => i.level === 'bad').length, warn = items.filter(i => i.level === 'warn').length;
    $('pfSummary').textContent = bad ? `${bad} problem${bad > 1 ? 's' : ''} to fix and ${warn} warning${warn === 1 ? '' : 's'}.` : warn ? `Ready, with ${warn} warning${warn === 1 ? '' : 's'} to look at.` : 'All clear. Ready for the show.';
    $('pfDot').className = 'dot ' + (bad ? 'bad' : warn ? 'warn' : 'ok');
    $('bPreflight').title = `Last check ${new Date().toLocaleTimeString()}: ${$('pfSummary').textContent}`;
    list.replaceChildren(...items.map(i => i.group ? h('li', { class: 'pf group' }, i.group) : h('li', { class: 'pf ' + i.level }, h('span', { class: 'ic' }, i.level === 'ok' ? '✓' : i.level === 'warn' ? '!' : '✕'), h('div', null, h('div', null, i.title), i.detail ? h('div', { class: 'd' }, i.detail) : null), i.action ? h('button', { class: 'btn small act', type: 'button', onclick: safe(i.action.fn) }, i.action.label) : h('span'))));
    log('preflight', { bad, warn });
    return { bad, warn, items };
  }

  /* ---------- dress rehearsal test ----------
     Runs the show as a stress test: the first and last few seconds of every song and every real transition,
     with the video output and (optionally) a practice stream that is encoded at full quality but sent nowhere.
     Meanwhile it records the processor, memory, graphics, screen pauses, sound dropouts, dropped video frames
     and whether the stream kept up, then says whether this computer is ready for this show. Phones aren't told,
     and the show goes back exactly to where it was afterwards. */
  const reh = { running: false, abort: false, R: null, report: null };
  function openRehearsal() {
    if ($('dlgPreflight').open) $('dlgPreflight').close();
    if ($('dlgSys').open) $('dlgSys').close();
    $('rhGo').textContent = reh.running ? 'Stop test' : 'Start test';
    $('rhStream').disabled = !streamTarget().ready && false;
    $('dlgReh').showModal();
  }
  on('pfReh', 'click', openRehearsal);
  on('rhGo', 'click', () => { if (reh.running) { reh.abort = true; $('rhNow').textContent = 'Stopping…'; } else rehearse({ seg: +$('rhSeg').value, vol: +$('rhVol').value, stream: $('rhStream').checked }); });
  on('dlgReh', 'close', () => { if (reh.running) { reh.abort = true; toast('Dress rehearsal test stopped.'); } });
  on('rhCopy', 'click', () => { if (reh.report) { navigator.clipboard.writeText(reh.report).then(() => toast('Report copied.')).catch(() => toast("Couldn't copy.")); } });
  const wait = (ms, stop) => new Promise(res => { const t0 = Date.now(); const iv = setInterval(() => { if (Date.now() - t0 >= ms || (stop && stop())) { clearInterval(iv); res(); } }, 100); });
  function rehSample() { // once a second, from the numbers already collected
    const R = reh.R, s = sys.last; if (!R || !s) return;
    const x = { cpu: s.cpu, app: s.appCpu, mem: s.appMem, free: s.freeMem, gpu: s.gpu, lag: sys.lagNow, perf: s.cpuPerf };
    const hs = streamer.state && streamer.state.health;
    if (streamer.want && streamer.state.live && hs && hs.speed != null && Date.now() - streamer.openedAt > 8000) { x.speed = hs.speed; x.fps = hs.fps; R.streamDrop = hs.drop || 0; }
    for (const d of decks) { // dropped video frames on the players
      const q = d.el.getVideoPlaybackQuality ? d.el.getVideoPlaybackQuality() : null; if (!q) continue;
      const k = d.el.currentSrc, prev = R.vq.get(d) || { src: k, dropped: 0, total: 0 };
      if (prev.src !== k || q.totalVideoFrames < prev.total) { prev.src = k; prev.dropped = 0; prev.total = 0; }
      R.vDropped += Math.max(0, q.droppedVideoFrames - prev.dropped); R.vTotal += Math.max(0, q.totalVideoFrames - prev.total);
      R.vq.set(d, { src: k, dropped: q.droppedVideoFrames, total: q.totalVideoFrames });
    }
    R.samples.push(x);
  }
  async function rehearse({ seg = 8, vol = -20, stream = true } = {}) {
    const L = S.live;
    if (reh.running) return;
    if (L.state === 'playing' || L.state === 'paused' || L.busy) { toast('Stop the music first. The test plays the show itself.'); return; }
    if (streamer.want && !streamer.dry) { toast('Stop the live stream first. The test makes its own practice stream, which doesn\'t go online.', 6000); return; }
    if (fillerState.playing) fillerFadeOut(1.5);
    const list = tracks().filter(t => t.enabled && t.path && !t.missing);
    if (!list.length) { toast('Add songs to the show first.'); return; }
    const saved = { played: new Set(L.played), lastId: L.lastId, standbyId: L.standbyId, nextId: L.nextId, state: L.state };
    const R = reh.R = { t0: Date.now(), samples: [], vq: new Map(), vDropped: 0, vTotal: 0, started: 0, transitions: 0, fails: [], glitch0: glitch.count, glitchMs0: glitch.ms,
      out0: outFeed.reconnects.length, enc: '', q: '', stream, streamDrop: 0, seg, songs: list.length, videoOpen: videoOpen() };
    reh.running = true; reh.abort = false; reh.report = null;
    $('rhGo').textContent = 'Stop test'; $('rhOpts').hidden = true; $('rhProg').hidden = false; $('rhVerdict').hidden = true; $('rhCopy').hidden = true;
    $('rhList').replaceChildren(); $('rhBar').style.width = '0%';
    log('dress rehearsal test start', { songs: list.length, seg, stream });
    E.setMasterDb((+S.settings.masterDb || 0) + vol);
    try {
      if (stream) { await streamStart({ dry: true }); R.enc = (enc.names || {})[chosenEncoder()] || chosenEncoder(); R.q = streamQ(); }
      for (let i = 0; i < list.length && !reh.abort; i++) {
        const t = list[i], next = list[i + 1];
        const step = (what, frac) => { $('rhNow').textContent = `Song ${i + 1} of ${list.length}: “${label(t)}” (${what})`; $('rhBar').style.width = `${Math.round((i + frac) / list.length * 100)}%`; };
        step('start', 0);
        if (L.currentId !== t.id) { // not already playing after an automatic transition from the last song
          if (L.state === 'playing' || L.state === 'paused') stopNow(false);
          L.standbyId = t.id; L.cueFrom = null;
          await startTrack(t);
          if (L.currentId !== t.id) { R.fails.push(`“${label(t)}” didn't start`); unbanner('play-' + t.id); continue; }
        }
        R.started++;
        await wait(seg * 1000, () => reh.abort || L.currentId !== t.id);
        if (reh.abort || L.currentId !== t.id || !active) continue;
        step('end', 0.5);
        const xf = t.transition === 'crossfade' && next ? clamp(+t.xfade || 5, 0.5, Math.max(0.5, effLen(next) / 2)) : 0;
        const to = effEnd(t) - seg - xf;
        if (to > active.time + 1) { active.el.currentTime = to; L.lastPos = to; stall.t = to; stall.at = performance.now(); }
        await wait((seg + xf + 10) * 1000, () => reh.abort || L.currentId !== t.id);
        if (reh.abort) break;
        if (L.currentId === t.id) { R.fails.push(`“${label(t)}” didn't finish on time`); stopNow(false); }
        else if (next && L.currentId === next.id) R.transitions++; // a straight-on or crossfade transition ran by itself
      }
    } catch (err) { log('dress rehearsal error', String(err)); R.fails.push(`The test stopped: ${err.message || err}`); }
    finally {
      const aborted = reh.abort;
      if (L.state === 'playing' || L.state === 'paused') stopNow(false);
      await wait(400);
      if (stream && streamer.dry) await streamStop();
      E.setMasterDb(+S.settings.masterDb || 0);
      L.played = saved.played; L.lastId = saved.lastId; L.nextId = saved.nextId; L.cueFrom = null; L.lastCue = null; L.failed = null;
      L.standbyId = saved.standbyId; reh.running = false;
      setState(saved.state === 'idle' ? 'idle' : saved.standbyId ? 'standby' : saved.state);
      list.forEach(t => unbanner('play-' + t.id));
      renderLists(); pushStatus(true); snapshot();
      $('rhGo').textContent = 'Start test'; $('rhOpts').hidden = false; $('rhProg').hidden = true;
      rehReport(R, aborted);
    }
  }
  function rehReport(R, aborted) {
    const rows = [], add = (level, title, detail = '') => rows.push({ level, title, detail });
    const vals = k => R.samples.map(x => x[k]).filter(v => v != null && isFinite(v));
    const pct = (arr, p) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1)))]; };
    const mins = Math.max(1, Math.round((Date.now() - R.t0) / 60000));
    if (aborted) add('warn', 'The test was stopped before the end', `${R.started} of ${R.songs} songs were played.`);
    add(R.fails.length ? 'bad' : 'ok', R.fails.length ? `${R.fails.length} song${R.fails.length > 1 ? 's' : ''} had a problem` : `All ${R.started} songs started and finished`, R.fails.length ? R.fails.join('; ') : `${R.transitions} automatic transition${R.transitions === 1 ? '' : 's'} tested; ${R.seg} s from the start and end of each song.`);
    const cpu = vals('cpu'), c95 = pct(cpu, 0.95), cMax = cpu.length ? Math.max(...cpu) : null;
    if (c95 != null) add(c95 >= 95 ? 'bad' : c95 >= 80 ? 'warn' : 'ok', `Processor: ${Math.round(c95)}% most of the time, ${Math.round(cMax)}% at the busiest`, c95 >= 80 ? 'Close other programs, plug in, set Power mode to Best performance, or lower the stream quality.' : 'Plenty of room to spare.');
    const perf = R.samples.filter(x => x.perf != null && x.cpu > 30).map(x => x.perf);
    if (perf.length) { const pMin = Math.min(...perf); add(pMin < 70 ? 'bad' : pMin < 90 ? 'warn' : 'ok', `Processor speed under load: never below ${pMin}% of normal`, pMin < 90 ? 'It slowed down: heat or a power-saving setting. Give it air and set Power mode to Best performance.' : 'No slowing down.'); }
    const free = vals('free'), memApp = vals('mem');
    if (free.length) { const fMin = Math.min(...free); add(fMin < 400 * 1048576 ? 'bad' : fMin < 1073741824 ? 'warn' : 'ok', `Memory: at least ${gb(fMin)} free; this app used up to ${mb(Math.max(...memApp))}`, fMin < 1073741824 ? 'Close other programs, especially web browsers.' : ''); }
    const gpu = vals('gpu');
    if (gpu.length) { const g95 = pct(gpu, 0.95); add(g95 >= 95 ? 'bad' : g95 >= 85 ? 'warn' : 'ok', `Graphics: ${Math.round(g95)}% most of the time`, g95 >= 85 ? 'Lower the stream quality or close other programs that show video.' : ''); }
    else add('ok', 'Graphics load is not reported on this computer');
    const lag = vals('lag'), lMax = lag.length ? Math.max(...lag) : 0;
    add(lMax >= 400 ? 'warn' : 'ok', `Screen pauses: at most ${Math.round(lMax)} ms`, lMax >= 400 ? 'The screen paused noticeably (the music itself plays separately and isn\'t affected by short pauses). Close other programs.' : 'The controls stayed responsive.');
    const dn = glitch.count - R.glitch0, dms = Math.round(glitch.ms - R.glitchMs0);
    add(dn > 2 ? 'bad' : dn ? 'warn' : 'ok', dn ? `${dn} sound dropout${dn > 1 ? 's' : ''} (${dms} ms lost)` : 'No sound dropouts', dn ? glitch.events.slice(-Math.min(dn, 3)).map(e => `${e.ms} ms ${e.where}`).join('; ') : (glitch.src ? `Sound ${glitch.src}.` : 'This system can\'t measure dropouts.'));
    if (R.vTotal > 0) { const dp = R.vDropped / R.vTotal * 100; add(dp >= 3 ? 'bad' : dp >= 0.5 ? 'warn' : 'ok', `Video: ${R.vDropped} of ${R.vTotal} frames dropped (${dp.toFixed(1)}%)`, dp >= 0.5 ? 'Convert large or HEVC videos to H.264, close other programs, or lower the stream quality.' : 'Video played smoothly.'); }
    const outN = outFeed.reconnects.length - R.out0;
    if (R.videoOpen || videoOpen()) add(outN ? 'warn' : 'ok', outN ? `The video output lost the picture ${outN} time${outN > 1 ? 's' : ''} (reconnected by itself)` : 'Video output kept its picture');
    else if (S.show.tracks.some(t => t.enabled && t.type === 'video')) add('warn', 'The video output was closed during the test', 'Open Video output and run the test again to check the projector too.');
    if (R.stream) {
      const sp = vals('speed');
      if (!sp.length) add('bad', 'The practice stream didn\'t get going', 'See Settings → Streaming.');
      else { const sMin = pct(sp, 0.05); add(sMin < 0.9 ? 'bad' : sMin < 0.97 ? 'warn' : 'ok', `Stream (${R.q}p, ${R.enc}): kept up at ${sMin.toFixed(2)}× or better${R.streamDrop ? `, ${R.streamDrop} frames dropped` : ''}`, sMin < 0.97 ? 'It struggled: choose a lower stream quality, or set Video encoding to Automatic so the graphics chip helps.' : 'The computer can encode the stream comfortably. (Upload speed is tested separately: Settings → Streaming.)'); }
    }
    const bad = rows.filter(r => r.level === 'bad').length, warn = rows.filter(r => r.level === 'warn').length;
    const level = bad ? 'bad' : warn ? 'warn' : 'ok';
    const verdict = aborted ? 'Stopped before the end' : bad ? 'Not ready: fix the problems below' : warn ? 'Ready, with things to look at' : 'Ready for the show';
    const v = $('rhVerdict'); v.hidden = false; v.className = 'rh-verdict ' + (aborted ? 'warn' : level); v.textContent = `${verdict} (${mins} min test)`;
    $('rhList').replaceChildren(...rows.map(i => h('li', { class: 'pf ' + i.level }, h('span', { class: 'ic' }, i.level === 'ok' ? '✓' : i.level === 'warn' ? '!' : '✕'), h('div', null, h('div', null, i.title), i.detail ? h('div', { class: 'd' }, i.detail) : null), h('span'))));
    reh.report = [`Dress rehearsal test, ${new Date().toLocaleString()}: ${verdict}`, ...rows.map(r => `${r.level === 'ok' ? '✓' : r.level === 'warn' ? '!' : '✕'} ${r.title}${r.detail ? ' (' + r.detail + ')' : ''}`)].join('\n');
    $('rhCopy').hidden = false;
    if (!aborted) { S.settings.lastRehearsal = { at: Date.now(), verdict, level, summary: rows.filter(r => r.level !== 'ok').map(r => r.title).slice(0, 3).join('; ') || 'everything passed' }; saveSettings(); }
    log('dress rehearsal test result', reh.report);
    return { verdict, level, rows };
  }

  /* ---------- 32-band EQ (room) ---------- */
  const GEQ_N = 32;
  const geqGains = () => { const g = S.settings.geq; return Array.isArray(g) && g.length === GEQ_N ? g : (S.settings.geq = Array(GEQ_N).fill(0)); };
  const hzLabel = f => f < 100 ? String(Math.round(f)) : f < 1000 ? String(Math.round(f / 10) * 10) : f < 10000 ? (Math.round(f / 100) / 10) + 'k' : Math.round(f / 1000) + 'k';
  function geqMarkText() {
    const c = S.settings.geqCal;
    if (c && S.settings.geqFlat) return { text: `Set by an older room calibration (${new Date(c.at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}). The Room EQ above now does this per speaker: measure again, then reset this EQ to flat.`, cls: 'edited' };
    return { text: S.settings.geqOn && geqGains().some(v => v) ? 'Set by hand' : '', cls: '' };
  }
  function renderGeqMark() { const m = geqMarkText(), el = $('gqMark'); if (!el) return; el.textContent = m.text; el.className = 'geq-mark ' + m.cls; }
  // The 32-band EQ folds away under the Room EQ; it opens by itself when it's in use
  function geqMoreSync(open) {
    const used = !!S.settings.geqOn && geqGains().some(v => v), el = $('geqMore'); if (!el) return;
    if (open && used) el.open = true;
    $('geqMoreState').textContent = used ? '(on, set by hand)' : S.settings.geqOn ? '(on, flat)' : '(off)';
  }
  function renderGeqSettings() {
    const g = geqGains();
    $('sGeqOn').checked = !!S.settings.geqOn;
    $('sGeqOn').onchange = safe(() => { S.settings.geqOn = $('sGeqOn').checked; applySettings(); saveSettings(); renderGeqSettings(); });
    $('sGeq').classList.toggle('off', !S.settings.geqOn);
    $('sGeq').replaceChildren(...E.GEQ_FREQS.map((f, i) => {
      const val = h('b', null, `${g[i] > 0 ? '+' : ''}${g[i]}`);
      const r = h('input', { type: 'range', min: -12, max: 12, step: 0.5, value: g[i], title: `${hzLabel(f)} Hz`, 'aria-label': `${hzLabel(f)} Hz` });
      r.oninput = safe(() => {
        geqGains()[i] = +r.value; val.textContent = `${+r.value > 0 ? '+' : ''}${+r.value}`;
        if (S.settings.geqFlat) S.settings.geqFlat = false; // changed by hand: no longer the calibrated flat curve
        S.settings.geqCurveOnly = false; if (S.settings.geqRoom && !S.settings.geqRoomEdited) { S.settings.geqRoomEdited = true; renderRooms(); }
        if (!S.settings.geqOn) { S.settings.geqOn = true; $('sGeqOn').checked = true; $('sGeq').classList.remove('off'); }
        applySettings(); renderGeqMark(); drawGeqCurve($('sGeqCurve')); geqMoreSync(false);
      });
      r.onchange = safe(() => saveSettings());
      return h('label', null, val, r, hzLabel(f));
    }));
    renderGeqMark(); drawGeqCurve($('sGeqCurve')); geqMoreSync(true);
    renderRooms(); rqRender();
  }
  on('sRoomSel', 'change', () => {
    const id = $('sRoomSel').value; if (!id) return;
    if (roomLoad(id)) { const r = S.settings.geqRooms.find(x => x.id === id); $('sRoomName').value = r.name; $('sRoomMsg').textContent = ''; renderGeqSettings(); toast(`Loaded "${r.name}": the 32-band EQ, master, balance and trims are set for this room.`, 5000); }
  });
  on('sRoomName', 'input', () => renderRooms());
  on('sRoomSave', 'click', async () => { const r = await roomSave($('sRoomName').value); if (r) { $('sRoomMsg').textContent = `Saved "${r.name}".`; renderRooms(); } });
  on('sRoomDel', 'click', async () => {
    const r = (S.settings.geqRooms || []).find(x => x.id === S.settings.geqRoom); if (!r) return;
    if (!(await ask(`Delete the saved room "${r.name}"? The current settings stay as they are.`, 'Delete'))) return;
    S.settings.geqRooms = S.settings.geqRooms.filter(x => x !== r); S.settings.geqRoom = ''; S.settings.geqRoomEdited = false; $('sRoomName').value = ''; $('sRoomMsg').textContent = `Deleted "${r.name}".`; saveSettings(); renderRooms();
  });
  on('sGeqZero', 'click', () => { S.settings.geq = Array(GEQ_N).fill(0); S.settings.geqCal = null; S.settings.geqFlat = false; S.settings.geqCurveOnly = false; roomChanged(); applySettings(); saveSettings(); renderGeqSettings(); toast('32-band EQ reset to flat (0 dB).'); });
  // Draws curves on a log-frequency grid, 20 Hz to 20 kHz, ±15 dB.
  const CURVE_F = Array.from({ length: 240 }, (_, i) => 20 * Math.pow(1000, i / 239));
  function drawCurves(c, series) {
    if (!c) return;
    const light = c.closest('.afx'), LIGHT = { '--muted': '#bebae2', '--line': 'rgba(255,255,255,.14)', '--accent': '#96f040', '--warn': '#ffc23d', '--ok': '#22d3b0', '--amber': '#ffc23d' };
    const g = c.getContext('2d'), W = c.width, H = c.height, col = n => light ? LIGHT[n] || '#555' : themeCss.getPropertyValue(n).trim() || '#888';
    const X = f => (Math.log10(f / 20) / 3) * (W - 40) + 30, Y = db => H / 2 - clamp(db, -15, 15) / 15 * (H / 2 - 12);
    g.clearRect(0, 0, W, H);
    g.font = '11px ui-monospace, monospace'; g.fillStyle = col('--muted'); g.strokeStyle = col('--line'); g.lineWidth = 1;
    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) { g.beginPath(); g.moveTo(X(f), 4); g.lineTo(X(f), H - 14); g.stroke(); g.fillText(hzLabel(f), X(f) - 8, H - 2); }
    for (const d of [-12, -6, 0, 6, 12]) { g.globalAlpha = d ? 0.5 : 1; g.beginPath(); g.moveTo(30, Y(d)); g.lineTo(W - 10, Y(d)); g.stroke(); g.globalAlpha = 1; g.fillText((d > 0 ? '+' : '') + d, 2, Y(d) + 4); }
    for (const sr of series) {
      if (!sr || !sr.db) continue;
      g.beginPath(); g.strokeStyle = col(sr.color); g.lineWidth = sr.width || 2; g.setLineDash(sr.dash || []);
      let started = false;
      sr.db.forEach((v, i) => { if (v == null || !isFinite(v)) { started = false; return; } const x = X(sr.f[i]), y = Y(v); started ? g.lineTo(x, y) : g.moveTo(x, y); started = true; });
      g.stroke(); g.setLineDash([]);
    }
  }
  function drawGeqCurve(c) {
    const cal = S.settings.geqCal, F = E.GEQ_FREQS;
    drawCurves(c, [
      cal && cal.before ? { f: F, db: cal.before, color: '--warn', width: 1.5, dash: [4, 3] } : null,
      { f: CURVE_F, db: S.settings.geqOn ? E.geqResponse(CURVE_F, geqGains()) : CURVE_F.map(() => 0), color: '--accent', width: 2.5 },
      cal && cal.after && S.settings.geqFlat ? { f: F, db: cal.after, color: '--ok', width: 1.5 } : null,
      S.settings.geqTarget && S.settings.geqTarget !== 'flat' ? { f: CURVE_F, db: targetCurve(S.settings.geqTarget, CURVE_F), color: '--muted', width: 1.5, dash: [2, 3] } : null
    ]);
  }

  /* Microphone calibration profiles. A measurement mic's calibration file lists how far its response is off at
     each frequency; the room measurement takes that off, so the EQ corrects the room and not the mic.
     Built in: the Dayton Audio UMM-6. Each UMM-6 has its own file (by serial number, from Dayton Audio); until
     that is loaded the built-in profile treats it as flat, which the UMM-6 very nearly is. Other files can be
     loaded: the usual text format, one "frequency  dB  [phase]" per line (Dayton, miniDSP, REW, .txt/.cal/.frd/.csv). */
  const MIC_BUILTIN = [{ id: 'umm6', name: 'Dayton Audio UMM-6 (built in, flat until its own file is loaded)', builtin: true, match: 'UMM-?6', points: [] }];
  const micProfiles = () => [...MIC_BUILTIN, ...(S.settings.micProfiles || [])];
  // The file's points are 'frequency, dB off'. Comments (*, ", #, ;, //) and the header are skipped; the
  // "Sens Factor" and serial number in a Dayton header are kept.
  function parseMicCal(text, fileName = '') {
    const points = []; let sens = null, serial = '';
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim(); if (!line) continue;
      const sf = line.match(/Sens(?:itivity)?\s*Factor\s*=\s*(-?[\d.]+)\s*dB/i); if (sf) sens = +sf[1];
      const sn = line.match(/SERNO\s*[:=]?\s*([\w-]+)/i) || line.match(/serial(?:\s*(?:no|number))?\s*[:=]\s*([\w-]+)/i); if (sn) serial = sn[1];
      if (/^(\*|"|#|;|\/\/)/.test(line)) continue;
      const nums = line.split(/[\s,;\t]+/).map(Number);
      if (nums.length < 2 || !isFinite(nums[0]) || !isFinite(nums[1])) continue;
      if (nums[0] < 5 || nums[0] > 48000 || Math.abs(nums[1]) > 40) continue;
      points.push([nums[0], nums[1]]);
    }
    points.sort((a, b) => a[0] - b[0]);
    if (points.length < 8) throw new Error(`That doesn't look like a microphone calibration file (found ${points.length} frequency points; a calibration file has a "frequency  dB" pair on each line).`);
    if (points[0][0] > 200 || points[points.length - 1][0] < 5000) throw new Error(`That file only covers ${Math.round(points[0][0])} Hz to ${Math.round(points[points.length - 1][0])} Hz; a microphone calibration file should cover most of 20 Hz – 20 kHz.`);
    // Dayton's files have a "Sens Factor = …dB, SERNO: …" header; unless it names another model, it's the UMM-6's
    const dayton = sens != null && /SERNO/i.test(text);
    const isUmm6 = /UMM-?6/i.test(text + ' ' + fileName) || (dayton && !/iMM|EMM|OmniMic/i.test(text + ' ' + fileName));
    const deg90 = /(^|[^\d])90\s*(deg|°|_|-|\b)/i.test(fileName);
    const name = (isUmm6 ? 'Dayton Audio UMM-6' : fileName.replace(/\.[^.]+$/, '') || 'Microphone') + (serial ? ` · serial ${serial}` : '') + (deg90 ? ' · 90°' : /(^|[^\d])0\s*(deg|°)/i.test(fileName) ? ' · 0°' : '');
    return { id: 'f' + Date.now().toString(36), name, file: fileName, serial, sens, deg90, match: isUmm6 ? 'UMM-?6' : '', points, at: Date.now() };
  }
  // The profile for this mic: the one chosen, or (on Auto) a loaded file that matches the mic's name, else the built-in one.
  function micProfileFor(label) {
    const all = micProfiles(), pick = S.settings.micProfile || 'auto';
    if (pick === 'none') return null;
    if (pick !== 'auto') return all.find(p => p.id === pick) || null;
    const m = all.filter(p => p.match && new RegExp(p.match, 'i').test(label || ''));
    return m.filter(p => !p.builtin).sort((a, b) => (b.at || 0) - (a.at || 0))[0] || m[0] || null;
  }
  // dB the mic is off at each frequency, averaged over a third of an octave around it (log-interpolated between points)
  // (sharp: the file's own points, log-interpolated, for Room EQ's 1/24-octave grid)
  function micCorrAt(prof, freqs, sharp = false) {
    const P = prof && prof.points && prof.points.length ? prof.points : null;
    if (!P) return freqs.map(() => 0);
    const at = f => { if (f <= P[0][0]) return P[0][1]; if (f >= P[P.length - 1][0]) return P[P.length - 1][1];
      let i = 1; while (P[i][0] < f) i++; const [f0, d0] = P[i - 1], [f1, d1] = P[i]; const k = Math.log(f / f0) / Math.log(f1 / f0); return d0 + (d1 - d0) * k; };
    if (sharp) return freqs.map(at);
    return freqs.map(f => { let t = 0; for (let j = -2; j <= 2; j++) t += at(f * Math.pow(2, j / 15)); return t / 5; });
  }
  const selLabel = id => { const o = $(id).selectedOptions[0]; return o ? o.textContent : ''; };
  function renderMicProfiles() {
    const sel = $('rcProf'), all = micProfiles(), pick = S.settings.micProfile || 'auto';
    sel.replaceChildren(h('option', { value: 'auto' }, 'Auto (match the microphone)'), ...all.map(p => h('option', { value: p.id }, p.name)), h('option', { value: 'none' }, 'None (treat the mic as flat)'));
    sel.value = all.some(p => p.id === pick) || pick === 'none' ? pick : 'auto';
    const prof = micProfileFor(selLabel('rcMic'));
    $('rcProfDel').hidden = !(prof && !prof.builtin && sel.value === prof.id);
    let msg;
    if (!prof) msg = sel.value === 'none' ? 'No correction for the microphone.' : `No profile matches "${selLabel('rcMic') || 'this microphone'}", so it's treated as flat. Choose one, or load its calibration file.`;
    else if (!prof.points.length) msg = `Using the built-in UMM-6 profile (treated as flat). For the most accurate result, load your UMM-6's own calibration file: download it from Dayton Audio with the serial number on the mic.`;
    else { const c = micCorrAt(prof, E.GEQ_FREQS), mx = Math.max(...c.map(Math.abs)); msg = `Using ${prof.name}: ${prof.points.length} points, ${Math.round(prof.points[0][0])} Hz – ${(prof.points[prof.points.length - 1][0] / 1000).toFixed(1)} kHz, corrects up to ${mx.toFixed(1)} dB${prof.sens != null ? `, sensitivity factor ${prof.sens} dB` : ''}.${prof.deg90 ? ' This is the 90° file: point the mic straight up at the ceiling.' : prof.match ? ' Point the mic at the stage (or load the 90° file and point it at the ceiling).' : ''}`; }
    $('rcProfMsg').textContent = msg;
  }
  on('rcProf', 'change', () => { S.settings.micProfile = $('rcProf').value; saveSettings(); renderMicProfiles(); });
  on('rcMic', 'change', renderMicProfiles);
  on('rcProfLoad', 'click', () => $('rcProfFile').click());
  on('rcProfFile', 'change', async e => {
    const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      if (f.size > 2e6) throw new Error('That file is too big to be a calibration file.');
      const prof = parseMicCal(await f.text(), f.name);
      // the same mic loaded again replaces its old file
      S.settings.micProfiles = (S.settings.micProfiles || []).filter(p => !(p.serial && p.serial === prof.serial && p.deg90 === prof.deg90) && p.file !== prof.file).concat(prof);
      S.settings.micProfile = prof.id; saveSettings(); renderMicProfiles();
      log('mic calibration loaded', { name: prof.name, points: prof.points.length });
      toast(`Loaded ${prof.name}.`);
    } catch (err) { $('rcProfMsg').textContent = err.message; }
  });
  on('rcProfDel', 'click', async () => {
    const id = $('rcProf').value, p = (S.settings.micProfiles || []).find(x => x.id === id); if (!p) return;
    if (!(await ask(`Remove the calibration profile "${p.name}"?`, 'Remove'))) return;
    S.settings.micProfiles = S.settings.micProfiles.filter(x => x.id !== id); S.settings.micProfile = 'auto'; saveSettings(); renderMicProfiles();
  });
  const sleepAbort = ms => new Promise(res => { const t0 = Date.now(); const iv = setInterval(() => { if (Date.now() - t0 >= ms || rqs.abort) { clearInterval(iv); res(); } }, 50); });
  const toDb = p => 10 * Math.log10(p + 1e-20), toP = db => Math.pow(10, db / 10);
  async function rcOpenMic() {
    try { await E.micStart($('rcMic').value); return true; }
    catch (err) { $('rcMsg').textContent = `Couldn't open the microphone: ${err.message}`; return false; }
  }
  function rcBusy() {
    if (S.live.state === 'playing' || S.live.state === 'paused' || fillerState.playing || songTest) { $('rcMsg').textContent = 'Stop the music first: the room has to be quiet except for the test noise.'; return true; }
    return rqs.running;
  }
  /* The 32-band EQ's old targets, only to describe a calibration made before Room EQ 2.0 */
  /* Target curves: the sound room calibration aims for (dB against the middle, by frequency). Flat is neutral. */
  const sOct = (f, fc) => 1 / (1 + Math.pow(f / fc, 2)), hOct = (f, fc) => 1 / (1 + Math.pow(fc / f, 2)), bump = (f, fc, w) => Math.exp(-Math.pow(Math.log2(f / fc) / w, 2));
  const GEQ_TARGETS = [
    { id: 'flat', name: 'Flat', desc: 'Neutral: the room evened out, nothing added', db: () => 0 },
    { id: 'warm', name: 'Warm', desc: 'Fuller bass and softer treble; easy on the ears for a long show', db: f => 3 * sOct(f, 180) - 2 * hOct(f, 6000) },
    { id: 'bright', name: 'Bright', desc: 'Crisper, more sparkle and presence; helps a muffled room', db: f => -1 * sOct(f, 150) + 1.5 * bump(f, 3000, 1) + 3 * hOct(f, 7000) },
    { id: 'house', name: 'Natural room', desc: 'A gentle downward slope like good speakers in a hall: a little more bass, a little less top', db: f => 4 * sOct(f, 120) - 0.8 * Math.max(0, Math.log2(f / 1000)) },
    { id: 'vocal', name: 'Speech & vocals', desc: 'Less boom and more clarity for voices, announcements and lyrics', db: f => -3 * sOct(f, 160) + 3 * bump(f, 2500, 0.8) },
    { id: 'bass', name: 'Big bass', desc: 'Extra low end for hip hop and dance numbers', db: f => 6 * sOct(f, 130) }
  ];
  const geqTargetOf = id => GEQ_TARGETS.find(t => t.id === id) || GEQ_TARGETS[0];
  const targetCurve = (id, freqs) => freqs.map(f => geqTargetOf(id).db(f));
  /* Saved rooms: everything set for a venue (the Room EQ correction and its measurement, the 32-band EQ, master, balance, trims),
     so the next show there needs no new test. */
  const ROOM_SAVE_KEYS = ['room', 'geq', 'geqOn', 'geqCal', 'geqFlat', 'geqTarget', 'geqCurveOnly', 'masterDb', 'balance', 'trimL', 'trimR'];
  function roomChanged() { if (S.settings.geqRoom) S.settings.geqRoomEdited = true; }
  function renderRooms() {
    const sel = $('sRoomSel'); if (!sel) return;
    const rooms = S.settings.geqRooms || [], cur = rooms.find(r => r.id === S.settings.geqRoom);
    const when = t => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
    sel.replaceChildren(h('option', { value: '' }, rooms.length ? '— choose a saved room —' : 'No saved rooms yet'),
      ...rooms.map(r => h('option', { value: r.id, selected: r.id === S.settings.geqRoom }, `${r.name}${r.id === S.settings.geqRoom && S.settings.geqRoomEdited ? ' (changed)' : ''} · ${r.s.room && r.s.room.fit ? `Room EQ ${rqTargetOf(r.s.room.target).name}` : r.s.geqCal ? 'older calibration' : 'not measured'} · ${when(r.at)}`)));
    $('sRoomDel').hidden = !cur;
    if (cur && !$('sRoomName').value) $('sRoomName').value = cur.name;
    $('sRoomSave').textContent = cur && $('sRoomName').value.trim() === cur.name ? 'Update room' : 'Save room';
  }
  function roomLoad(id) {
    const r = (S.settings.geqRooms || []).find(x => x.id === id); if (!r) return false;
    const s = JSON.parse(JSON.stringify(r.s));
    for (const k of ROOM_SAVE_KEYS) if (k in s) S.settings[k] = s[k];
    S.settings.geqRoom = r.id; S.settings.geqRoomEdited = false;
    applySettings(); saveSettings();
    return true;
  }
  async function roomSave(name) {
    name = String(name || '').trim().slice(0, 60); if (!name) { $('sRoomMsg').textContent = 'Type a name for this room first.'; $('sRoomName').focus(); return null; }
    const rooms = S.settings.geqRooms || (S.settings.geqRooms = []);
    const same = rooms.find(r => r.name.toLowerCase() === name.toLowerCase());
    if (same && same.id !== S.settings.geqRoom && !(await ask(`Replace the saved room "${same.name}" with the current settings?`, 'Replace'))) return null;
    const s = {}; for (const k of ROOM_SAVE_KEYS) s[k] = JSON.parse(JSON.stringify(S.settings[k] ?? null));
    const room = same || { id: uid() };
    Object.assign(room, { name, at: Date.now(), s });
    if (!same) rooms.push(room);
    rooms.sort((a, b) => a.name.localeCompare(b.name));
    S.settings.geqRoom = room.id; S.settings.geqRoomEdited = false; saveSettings();
    return room;
  }
  /* ---------- Room EQ 2.0 ----------
     The StreamingIdiot Room EQ plugin's measurement and correction (roomeq-worker.js runs the plugin's own code).
     Each speaker plays a log sine sweep in turn after a short silence; the recording is divided by the sweep to give
     each speaker's impulse response, which is read through a frequency-dependent window (long in the bass, short in
     the treble) onto a 1/24-octave grid. Up to 9 spots are averaged (the first, the main listening position, counts
     double). Then up to 20 parametric filters per speaker are fitted to the target: sharp cuts allowed in the bass,
     boosts kept broad, only gentle changes above 300 Hz, and dips EQ can't fix (cancellations) left alone. A level
     trim evens the speakers out and an optional delay lines them up. "Check result" measures again through the
     correction. The engine runs the filters (engine.js, roomApply). */
  const RQ_TARGETS = [
    { id: 'flat', name: 'Flat', code: 0, desc: 'A perfectly even response' },
    { id: 'natural', name: 'Natural', code: 1, desc: 'A little extra bass and a gentle slope down in the treble: how most people like speakers to sound in a real room (a good default)' },
    { id: 'warm', name: 'Warm', code: 2, desc: 'More bass and a softer top: easy on the ears for a long show' },
    { id: 'bright', name: 'Bright', code: 0, custom: f => -1 / (1 + Math.pow(f / 150, 2)) + 1.5 * Math.exp(-Math.pow(Math.log2(f / 3000), 2)) + 3 / (1 + Math.pow(7000 / f, 2)), desc: 'Crisper, more presence and sparkle; helps a muffled room' },
    { id: 'vocal', name: 'Speech & vocals', code: 0, custom: f => -3 / (1 + Math.pow(f / 160, 2)) + 3 * Math.exp(-Math.pow(Math.log2(f / 2500) / 0.8, 2)), desc: 'Less boom and more clarity for voices, announcements and lyrics' }
  ];
  const rqTargetOf = id => RQ_TARGETS.find(t => t.id === id) || RQ_TARGETS[1];
  // Presets for the kind of speakers (the plugin's limits, boost and cut, for a venue's PA)
  const RQ_PRESETS = [
    { id: 'pa', name: 'PA speakers', about: 'natural, the usual choice', v: { target: 'natural', lowLimit: 40, highLimit: 16000, maxBoost: 6, maxCut: 12, amount: 100, bassShelf: 0, decay: 70 } },
    { id: 'small', name: 'Small portable PA', about: 'no bass chasing', v: { target: 'natural', lowLimit: 70, highLimit: 15000, maxBoost: 4, maxCut: 12, amount: 100, bassShelf: 0, decay: 70 } },
    { id: 'subs', name: 'Full range with subwoofers', about: 'flat, full range', v: { target: 'flat', lowLimit: 30, highLimit: 18000, maxBoost: 6, maxCut: 12, amount: 100, bassShelf: 0, decay: 70 } },
    { id: 'boomy', name: 'Boomy hall or gym', about: 'tames bass build-up', v: { target: 'natural', lowLimit: 30, highLimit: 16000, maxBoost: 2, maxCut: 18, amount: 100, bassShelf: 0, decay: 100 } },
    { id: 'cuts', name: 'Cuts only', about: 'never boosts, safest', v: { target: 'natural', lowLimit: 40, highLimit: 16000, maxBoost: 0, maxCut: 12, amount: 100, bassShelf: 0, decay: 70 } },
    { id: 'gentle', name: 'Gentle touch', about: 'light correction', v: { target: 'natural', lowLimit: 40, highLimit: 16000, maxBoost: 3, maxCut: 8, amount: 60, bassShelf: 0, decay: 70 } }
  ];
  const RQ_DEFAULT = { on: false, preset: 'pa', ...RQ_PRESETS[0].v, align: true, flip: [false, false], spots: [], checks: [], fit: null, at: 0, mic: '', notes: null, wrap: null };
  // Surround Wrap (the Room EQ plugin's virtual surround on two speakers): its own settings, kept with the room
  const WRAP_DEFAULT = { amount: 0, rear: 50, height: 30, angle: 30, seat: 1 };
  const wrapOf = r => ({ ...WRAP_DEFAULT, ...(r && r.wrap || {}) });
  const RQ_PRESET_KEYS = ['target', 'lowLimit', 'highLimit', 'maxBoost', 'maxCut', 'amount', 'bassShelf', 'decay'];
  function rq() {
    const r = S.settings.room && typeof S.settings.room === 'object' ? S.settings.room : (S.settings.room = {});
    for (const [k, v] of Object.entries(RQ_DEFAULT)) if (r[k] === undefined) r[k] = Array.isArray(v) ? v.slice() : v;
    if (!Array.isArray(r.flip) || r.flip.length !== 2) r.flip = [false, false];
    return r;
  }
  const rqs = { running: false, abort: false, res: null, resKey: '', view: 'both', grid: null, sec: 5, fitting: null };
  // the worker (made when first needed)
  let rqW = null, rqSeq = 0; const rqWait = new Map();
  function rqCall(op, data = {}, transfer = []) {
    // After an effects update the worker is remade with the new Room EQ module, but only between jobs.
    const want = E.roomEqModule();
    if (rqW && want && rqW._mod !== want.module && !rqWait.size && !rqs.running) { try { rqW.terminate(); } catch (_) {} rqW = null; }
    if (!rqW) {
      if (!want) return Promise.reject(new Error(`the Room EQ module isn't loaded (${(E.effects().find(e => e.id === 'si.roomeq') || {}).error || 'not found'})`));
      rqW = new Worker('js/roomeq-worker.js'); rqW._mod = want.module;
      rqW.onmessage = e => { const p = rqWait.get(e.data.id); if (!p) return; rqWait.delete(e.data.id); if (e.data.ok) p.res(e.data.result); else p.rej(new Error(e.data.error)); };
      rqW.onerror = e => { const err = new Error(e.message || 'the Room EQ worker stopped'); for (const p of rqWait.values()) p.rej(err); rqWait.clear(); try { rqW.terminate(); } catch (_) {} rqW = null; };
      rqW.postMessage({ id: ++rqSeq, op: 'init', module: want.module });   // its answer has no waiter; an error shows on the next call
    }
    return new Promise((res, rej) => { const id = ++rqSeq; rqWait.set(id, { res, rej }); rqW.postMessage({ id, op, ...data }, transfer); });
  }
  async function rqGrid() { if (!rqs.grid) rqs.grid = await rqCall('grid'); return rqs.grid; }
  const r2 = v => Math.round(v * 100) / 100;
  const rqSettings = r => ({ lowLimit: r.lowLimit, highLimit: r.highLimit, maxBoost: r.maxBoost, maxCut: r.maxCut, target: rqTargetOf(r.target).code, bassShelfDb: r.bassShelf || 0, align: r.align !== false, amount: (r.amount == null ? 100 : r.amount) / 100, decay: (r.decay == null ? 70 : r.decay) / 100 });
  // Works the correction out again from the spots (no new measurement). Puts it on unless apply is false.
  async function rqRefit({ apply = true, keepChecks = false } = {}) {
    const r = rq();
    if (!r.spots.length) { rqs.res = null; rqs.resKey = ''; rqRender(); return null; }
    const t = rqTargetOf(r.target), grid = await rqGrid();
    const key = JSON.stringify([rqSettings(r), t.id, r.spots.length, r.spots.map(s => s.at), r.checks.map(s => s.at)]);
    const job = rqCall('fit', { settings: rqSettings(r), spots: r.spots, verify: r.checks, custom: t.custom ? grid.map(t.custom) : null });
    rqs.fitting = job;
    let res;
    try { res = await job; } finally { if (rqs.fitting === job) rqs.fitting = null; }
    if (!res) return null;
    if (apply) {
      const changed = JSON.stringify(res.fit) !== JSON.stringify(r.fit);
      r.fit = res.fit;
      if (changed && !keepChecks && r.checks.length) { r.checks = []; res.check = null; res.dev.check = null; }
      roomChanged(); applySettings(); saveSettings();
    }
    rqs.res = res; rqs.resKey = key;
    rqRender();
    return res;
  }
  let rqRefitT = 0;
  const rqRefitSoon = () => { clearTimeout(rqRefitT); rqRefitT = setTimeout(() => rqRefit().catch(err => rqMsg(`Couldn't work out the correction: ${err.message}`)), 120); };
  const rqMsg = (t, cls = '') => { const m = $('rcMsg'); if (m) { m.textContent = t; m.className = 'rc-msg ' + cls; } };
  const rqCal = async () => { const grid = await rqGrid(), prof = micProfileFor(E.micLabel() || selLabel('rcMic')); return prof && prof.points.length ? Float32Array.from(micCorrAt(prof, grid, true)) : null; };

  // One measurement: kind 'spot' (the room as it is) or 'check' (through the correction)
  async function rqMeasure(kind = 'spot') {
    const r = rq();
    if (rcBusy()) return;
    if (kind === 'spot' && r.spots.length >= 9) { rqMsg('That\'s plenty: 9 spots is the most. Start over to measure again.'); return; }
    if (kind === 'check' && !r.fit) { rqMsg('Measure your room first, then check the result.'); return; }
    if (kind === 'check' && r.checks.length >= 9) { rqMsg('That\'s plenty of checks.'); return; }
    if (!(await rcOpenMic())) return;
    rqs.running = true; rqs.abort = false; $('rcProg').hidden = false; $('rcBar').style.width = '0%';
    ['rcGo', 'rcCheck', 'rcReset'].forEach(id => { $(id).disabled = true; });
    try {
      const fs = E.ctx.sampleRate, levelDb = clamp(+S.settings.targetLufs || -16, -30, -10);
      const sp = await rqCall('spec', { fs, sec: rqs.sec, levelDb });
      const verb = kind === 'check' ? 'Checking' : '';
      rqMsg(kind === 'check' ? 'Checking. Quiet, please…' : 'Quiet, please…');
      let rec;
      try {
        rec = await E.roomMeasure({ ...sp, through: kind === 'check', onProgress: p => {
          $('rcBar').style.width = `${Math.round(p * 92)}%`;
          const at = p * (sp.total + 1.5 * fs);
          if (at > sp.pre && at < sp.pre + sp.sweepLen + sp.gap) rqMsg(verb ? 'Checking the left speaker…' : 'Left speaker…');
          else if (at >= sp.pre + sp.sweepLen + sp.gap && at < sp.total) rqMsg(verb ? 'Checking the right speaker…' : 'Right speaker…');
          else if (at >= sp.total) rqMsg('Working it out…');
        } });
      } catch (err) { rqMsg(`Couldn't record the microphone: ${err.message}`, 'bad'); return; }
      if (!rec || rqs.abort) { rqMsg('Stopped.'); return; }
      if (!rec.rec) { rqMsg(rec.error || 'Something went wrong. Try again.', 'bad'); return; }
      rqMsg('Working it out…');
      const a = await rqCall('analyse', { rec: rec.rec, cal: await rqCal(), spec: { fs, sec: rqs.sec, levelDb } }, [rec.rec.buffer]);
      $('rcBar').style.width = '100%';
      if (a.problem === 2 || rec.peak >= 0.98) { rqMsg('Too loud: the mic clipped. Turn the microphone\'s gain or the amplifier down a little and measure again.', 'bad'); return; }
      if (a.problem === 3) { rqMsg('The speakers\' sound wasn\'t found in the recording. Check that the right microphone is chosen and the speakers are on, then try again.', 'bad'); return; }
      const spot = a.spot;
      let mono = '';
      if (a.problem === 1) {
        const okL = a.ch[0].ok, okR = a.ch[1].ok;
        if (okL === okR) { rqMsg('Too quiet. Turn the speakers up a little (or move the mic closer) and measure again.', 'bad'); return; }
        // one speaker only (a mono PA fed from one side): the same correction goes on both sides
        const g = okL ? 0 : 1, b = 1 - g; mono = g ? 'R' : 'L';
        for (const k of ['db', 'arrivalMs', 'polarity', 'thdPct', 'snrDb', 'modes']) if (spot[k]) spot[k][b] = Array.isArray(spot[k][g]) ? spot[k][g].slice() : spot[k][g];
      }
      const keep = { db: spot.db.map(d => d.map(r2)), arrivalMs: spot.arrivalMs.map(v => Math.round(v * 1000) / 1000), polarity: spot.polarity, thdPct: spot.thdPct.map(r2), snrDb: spot.snrDb.map(v => Math.round(v * 10) / 10), ...(spot.modes ? { modes: spot.modes.map(l => l.map(m => ({ f: Math.round(m.f * 100) / 100, t60: Math.round(m.t60 * 1000) / 1000, promDb: r2(m.promDb) }))) } : {}), mono, flip: r.flip.map(Boolean), at: Date.now() };
      if (kind === 'check') {
        r.checks.push(keep);
        await rqRefit({ apply: false });
        const d = rqs.res && rqs.res.dev.check;
        rqMsg(d ? `Checked. What the mic hears now is within ±${Math.max(d[0], d[1]).toFixed(1)} dB of the target.${r.checks.length < 3 ? ' Check another spot to average it, like the measurement.' : ''}` : 'Checked.');
      } else {
        r.spots.push(keep); r.checks = [];
        if (r.spots.length === 1) { r.on = true; r.mic = E.micLabel(); }
        r.at = Date.now();
        await rqRefit();
        const n = r.spots.length;
        rqMsg(n === 1 ? 'Done. The correction is on. Move the mic about 30 cm (a foot) and add a spot: 5 or more is best.' : n < 5 ? `${n} spots averaged. 5 or more is best.` : n < 9 ? `${n} spots averaged. Looking good.` : `${n} spots averaged. That's plenty.`, 'ok');
      }
      log(kind === 'check' ? 'room EQ check' : 'room EQ spot', { n: kind === 'check' ? r.checks.length : r.spots.length, mic: E.micLabel(), snr: keep.snrDb, thd: keep.thdPct, arrivalMs: keep.arrivalMs, mono, dev: rqs.res && rqs.res.dev });
    } catch (err) {
      rqMsg(`Something went wrong: ${err.message}`, 'bad'); log('room EQ failed', String(err && err.message || err));
    } finally {
      rqs.running = false; $('rcProg').hidden = true; ['rcGo', 'rcCheck', 'rcReset'].forEach(id => { $(id).disabled = false; }); E.testStop(); rqRender();
    }
  }
  function rqStartOver() { const r = rq(); r.spots = []; r.checks = []; saveSettings(); rqs.res = null; rqRender(); rqMsg(r.fit ? 'Spots cleared. The correction stays on until you measure again (or clear it in Settings → EQ).' : 'Spots cleared.'); }
  function rqClear() { const r = rq(); Object.assign(r, { on: false, fit: null, spots: [], checks: [], at: 0, flip: [false, false] }); rqs.res = null; roomChanged(); applySettings(); saveSettings(); rqRender(); }
  function rqOpenMeasure() { if ($('dlgSettings').open) $('dlgSettings').close(); openTest(); setTimeout(() => $('rcBox').scrollIntoView({ block: 'start' }), 50); }
  function rqStateText() {
    const r = rq();
    if (!r.fit) return 'No room measured yet.';
    const d = rqs.res && rqs.res.dev;
    return `${r.on ? 'The correction is on' : 'The correction is off'}: ${r.spots.length || 'an earlier'} spot${r.spots.length === 1 ? '' : 's'}, ${rqTargetOf(r.target).name}${d ? `, predicted ±${Math.max(...d.predicted).toFixed(1)} dB` : ''}.`;
  }
  // The correction's response in dB (the plugin's peaking filters, at 48 kHz), for one speaker
  function rqCorrDb(fit, ch, freqs, amount = 1) {
    return freqs.map(f => {
      let v = (fit.trimDb[ch] || 0) * amount;
      for (const p of fit.pk[ch] || []) {
        const g = p.g * amount; if (Math.abs(g) < 1e-3) continue;
        const fs = 48000, A = Math.pow(10, g / 40), w0 = 2 * Math.PI * Math.min(Math.max(p.f, 5), fs * 0.49) / fs, al = Math.sin(w0) / (2 * p.q), c = Math.cos(w0);
        const b0 = 1 + al * A, b1 = -2 * c, b2 = 1 - al * A, a0 = 1 + al / A, a1 = -2 * c, a2 = 1 - al / A, w = 2 * Math.PI * f / fs;
        const nr = b0 + b1 * Math.cos(w) + b2 * Math.cos(2 * w), ni = -b1 * Math.sin(w) - b2 * Math.sin(2 * w), dr = a0 + a1 * Math.cos(w) + a2 * Math.cos(2 * w), di = -a1 * Math.sin(w) - a2 * Math.sin(2 * w);
        v += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
      }
      return v;
    });
  }
  const hz = f => f >= 1000 ? `${+(f / 1000).toFixed(f >= 10000 ? 0 : 1)} kHz` : `${Math.round(f)} Hz`;
  // Polarity: is one speaker backwards as the speakers play now (with any flip set here)? From each spot's measured
  // polarity, undoing the flip that was on when it was measured and applying today's. Mono-PA spots don't count.
  function rqPolarity(r) {
    const sp = r.spots.filter(s => !s.mono && Array.isArray(s.polarity));
    if (!sp.length) return { mismatch: false, wrong: -1 };
    const eff = sp.map(s => [0, 1].map(c => (s.polarity[c] < 0 ? -1 : 1) * ((s.flip && s.flip[c]) ? -1 : 1) * (r.flip[c] ? -1 : 1)));
    const bad = eff.filter(e => e[0] !== e[1]);
    if (bad.length * 2 <= eff.length) return { mismatch: false, wrong: -1 };
    // the backwards one is the speaker that's upside down against the signal (the other plays it the right way up)
    const neg = [0, 1].map(c => bad.filter(e => e[c] < 0).length);
    return { mismatch: true, wrong: neg[1] >= neg[0] ? 1 : 0 };
  }
  function rqFlip(c) {
    const r = rq(); r.flip[c] = !r.flip[c]; applySettings(); saveSettings(); rqRender();
    toast(r.flip[c] ? `The ${c ? 'right' : 'left'} speaker's polarity is flipped (as if its + and − were swapped back).` : `The ${c ? 'right' : 'left'} speaker's polarity is back to normal.`, 4500);
  }
  // What the measurement noticed, in plain words
  function rqNotes(res, r) {
    const out = [], fit = r.fit;
    if (!fit) return out;
    const side = c => c ? 'right' : 'left';
    out.push({ t: `Left ${fit.pk[0].length} filter${fit.pk[0].length === 1 ? '' : 's'}, right ${fit.pk[1].length}.` });
    const mono = r.spots.find(s => s.mono);
    if (mono) out.push({ t: `Only the ${mono.mono === 'L' ? 'left' : 'right'} speaker was heard (a mono PA?), so both sides get its correction.`, cls: 'info' });
    if (!res) return out;
    const pol = rqPolarity(r), flipped = [0, 1].filter(c => r.flip[c]);
    if (pol.mismatch && !mono) out.push({ t: `The ${side(pol.wrong)} speaker seems wired backwards (+ and − swapped), so the two speakers cancel each other in the bass. Swap its wires, or if you can't rewire this room, flip it here.`, cls: 'bad', btn: { label: `Flip the ${side(pol.wrong)} speaker`, fn: () => rqFlip(pol.wrong) } });
    else if (flipped.length) out.push({ t: `${flipped.length === 2 ? 'Both speakers are' : `The ${side(flipped[0])} speaker is`} flipped here (Polarity), to make up for wiring that's backwards.`, cls: 'info' });
    const tr = fit.trimDb;
    if (Math.abs(res.balanceDb) >= 0.3 && !mono) out.push({ t: `The ${res.balanceDb > 0 ? 'left' : 'right'} speaker was ${Math.abs(res.balanceDb).toFixed(1)} dB louder (evened out${Math.abs(res.balanceDb) > 6 ? ' by up to 3 dB; check the amplifier levels' : ''}).` });
    // Bass decay, as the plugin words it
    const dec = (res.decay || []).filter((k, i, a) => a.findIndex(o => Math.abs(k.f / o.f - 1) < 0.03) === i);
    if (dec.length) {
      const w = (res.decay || []).reduce((a, k) => k.before > a.before ? k : a);
      out.push({ t: dec.length === 1 ? `Bass decay: the ${Math.round(w.f)} Hz boom rang ${w.before.toFixed(2)} s. Now about ${w.after.toFixed(2)} s.` : `Bass decay: ${dec.length} booming notes shortened. Worst: ${Math.round(w.f)} Hz, ${w.before.toFixed(2)} s to ${w.after.toFixed(2)} s.` });
    } else if (!res.modeData && (r.decay == null ? 70 : r.decay) > 0) out.push({ t: 'Measure again to use Bass decay (older measurement).', cls: 'info' });
    const d = res.arrivalDiffMs;
    if (!mono && Math.abs(d) > 0.05) {
      const cm = Math.abs(d) * 34.3, far = d > 0 ? 'right' : 'left', near = d > 0 ? 'left' : 'right';
      const delayed = r.align !== false && (fit.delayMs[0] > 0 || fit.delayMs[1] > 0);
      out.push({ t: `The ${far} speaker is ${cm >= 100 ? `${(cm / 100).toFixed(1)} m` : `${Math.round(cm)} cm`} farther away${delayed ? `, so the ${near} is delayed ${Math.max(...fit.delayMs).toFixed(2)} ms to match` : Math.abs(d) > 10 ? ' (too far apart to line up from here)' : ''}.` });
    }
    for (const c of [0, 1]) {
      const sk = res.skipped.filter(s => s.ch === c).sort((a, b) => a.f - b.f);
      if (mono && c === 1) break;
      if (sk.length === 1) out.push({ t: `${mono ? 'Left' : side(c)[0].toUpperCase() + side(c).slice(1)} one dip alone (${hz(sk[0].f)}). Moving the speakers or the listening area fixes it; EQ can't.`, cls: 'info' });
      else if (sk.length > 1) out.push({ t: `${side(c)[0].toUpperCase() + side(c).slice(1)}: ${sk.length} dips left alone (lowest ${hz(sk[0].f)}). Moving the speakers or the listening area fixes those; EQ can't.`, cls: 'info' });
    }
    if (res.worstSnr < 20) out.push({ t: 'The room was noisy. Measure again when it\'s quieter, or turn the speakers up a little.', cls: 'bad' });
    if (res.worstThd > 5) out.push({ t: 'The speakers distorted during the sweep. Turn the amplifier down a little and measure again.', cls: 'bad' });
    out.push({ t: `Noise margin ${Math.round(res.worstSnr)} dB, distortion ${res.worstThd.toFixed(1)}%.`, cls: 'muted' });
    return out;
  }
  /* The analyzer screen, as in the plugin: where the room is too loud (orange) or too quiet (purple) against the
     target (dashed), the correction (blue), the predicted result (green), the measured result after a check (gold)
     and the dips left alone (hatched). view: both | L | R */
  function rqDraw(c, res, r, view) {
    if (!c) return;
    const dpr = window.devicePixelRatio || 1, cssW = c.clientWidth || 900, cssH = c.clientHeight || 220;
    if (c.width !== Math.round(cssW * dpr)) { c.width = Math.round(cssW * dpr); c.height = Math.round(cssH * dpr); }
    const g = c.getContext('2d'), W = cssW, H = cssH;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const L = 34, Rm = 10, T = 8, B = 18, X = f => L + (Math.log10(f / 20) / 3) * (W - L - Rm), Y = db => T + (H - T - B) * (0.5 - clamp(db, -18, 18) / 36);
    g.font = '10.5px Inter, system-ui, sans-serif'; g.lineWidth = 1;
    g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(L, T, W - L - Rm, H - T - B);
    g.strokeStyle = 'rgba(255,255,255,0.09)'; g.fillStyle = '#bebae2';
    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) { g.beginPath(); g.moveTo(X(f), T); g.lineTo(X(f), H - B); g.stroke(); g.fillText(hzLabel(f), X(f) - 8, H - 5); }
    for (const d of [-12, -6, 0, 6, 12]) { g.strokeStyle = d ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.22)'; g.beginPath(); g.moveTo(L, Y(d)); g.lineTo(W - Rm, Y(d)); g.stroke(); g.fillText((d > 0 ? '+' : '') + d, 6, Y(d) + 4); }
    // the limits
    g.fillStyle = 'rgba(0,0,0,0.22)';
    g.fillRect(L, T, X(Math.max(20, r.lowLimit)) - L, H - T - B); g.fillRect(X(Math.min(20000, r.highLimit)), T, W - Rm - X(Math.min(20000, r.highLimit)), H - T - B);
    const grid = rqs.grid;
    if (!grid) return;
    const chans = view === 'L' ? [0] : view === 'R' ? [1] : [0, 1];
    const avg = arrs => arrs[0].map((_, i) => chans.reduce((s, c) => s + arrs[c][i], 0) / chans.length);
    const line = (ys, color, w, dash) => { g.beginPath(); g.strokeStyle = color; g.lineWidth = w; g.setLineDash(dash || []); ys.forEach((v, i) => { const x = X(grid[i]), y = Y(v); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); g.setLineDash([]); };
    // the plugin's glowing lines: two soft wide passes under the line
    const glow = (ys, color, w, on) => { if (on) { g.save(); g.globalAlpha = 0.16; line(ys, color, w * 3); g.globalAlpha = 0.07; line(ys, color, w * 6); g.restore(); } line(ys, color, w); };
    if (res) {
      const room = avg(res.room), tgt = res.target, skip = grid.map((_, i) => chans.some(c => res.skip[c][i]));
      // too loud / too quiet against the target
      for (let i = 0; i < grid.length - 1; i++) {
        const x0 = X(grid[i]), x1 = X(grid[i + 1]), d = room[i] - tgt[i];
        if (skip[i]) {
          g.save(); g.beginPath(); g.rect(x0, Math.min(Y(room[i]), Y(tgt[i])), x1 - x0 + 0.5, Math.abs(Y(room[i]) - Y(tgt[i])) + 1); g.clip();
          g.strokeStyle = 'rgba(255,255,255,0.16)'; g.lineWidth = 1;
          for (let k = -40; k < 40; k += 5) { g.beginPath(); g.moveTo(x0 + k, H); g.lineTo(x0 + k + H, 0); g.stroke(); }
          g.restore(); continue;
        }
        g.fillStyle = d > 0 ? 'rgba(255,146,64,0.42)' : 'rgba(140,112,255,0.42)';
        g.beginPath(); g.moveTo(x0, Y(room[i])); g.lineTo(x1, Y(room[i + 1])); g.lineTo(x1, Y(tgt[i + 1])); g.lineTo(x0, Y(tgt[i])); g.closePath(); g.fill();
      }
      line(tgt, 'rgba(255,255,255,0.55)', 1.4, [6, 4]);
      line(room, 'rgba(255,255,255,0.38)', 1.2);
    }
    if (r.fit) {
      const amt = (r.amount == null ? 100 : r.amount) / 100, corr = chans.map(c => rqCorrDb(r.fit, c, grid, amt)), cv = grid.map((_, i) => corr.reduce((s, a) => s + a[i], 0) / corr.length);
      glow(cv, r.on ? '#5c96ff' : 'rgba(120,130,150,0.6)', 2.5, r.on);
    }
    if (res) {
      glow(avg(res.predicted), res.check ? 'rgba(90,240,196,0.6)' : '#5af0c4', res.check ? 1.6 : 2.2, !res.check);
      if (res.check) glow(avg(res.check), '#ffd666', 2.2, true);
    }
    // Bass decay: a pink marker at each ringing note it shortens, with the ringing time before and after
    const shown = [];
    if (res && r.fit && (r.amount == null ? 100 : r.amount) > 0)
      for (const d of (res.decay || []).filter(d => chans.includes(d.ch)).sort((a, b) => a.f - b.f)) if (!shown.some(o => Math.abs(d.f / o.f - 1) < 0.03)) shown.push(d);
    let lastX = -1e9, row = 0;
    for (const d of shown) {
      const mx = X(d.f);
      g.strokeStyle = 'rgba(255,150,214,0.5)'; g.lineWidth = 1.2; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(mx, T + 18); g.lineTo(mx, H - B); g.stroke(); g.setLineDash([]);
      row = mx - lastX < 92 ? row ^ 1 : 0; lastX = mx;
      const lb = `${d.before.toFixed(2)} → ${d.after.toFixed(2)} s`, lw = 84, ly = T + 4 + row * 20;
      g.fillStyle = 'rgba(10,13,21,0.82)'; g.strokeStyle = 'rgba(255,150,214,0.35)'; g.lineWidth = 1;
      g.beginPath(); g.roundRect ? g.roundRect(mx - lw / 2, ly, lw, 17, 8.5) : g.rect(mx - lw / 2, ly, lw, 17); g.fill(); g.stroke();
      g.fillStyle = '#ff96d6'; g.textAlign = 'center'; g.fillText(lb, mx, ly + 12); g.textAlign = 'left';
    }
    c.dataset.decay = shown.length;
  }
  const RQ_PANEL = `
    <div class="afx afx-rq">
      <div class="afx-head">
        <div class="afx-title"><b>Room EQ</b><span class="afx-by">By StreamingIdiot.com</span></div>
        <span class="grow"></span>
        <label class="afx-preset">Speakers<select data-rq="preset" title="The kind of speakers: sets how low and high the correction reaches, how much it may boost or cut, and the target"></select></label>
        <label class="afx-on" title="Off sends the sound to the speakers untouched"><input type="checkbox" data-rq="on"> On</label>
      </div>
      <div class="rq-screen">
        <div class="rq-top"><span class="afx-seg rq-view"><button type="button" data-view="both">Both</button><button type="button" data-view="L">Left</button><button type="button" data-view="R">Right</button></span><span class="grow"></span><span class="rq-acc" data-rq="acc"></span></div>
        <canvas class="rq-canvas" aria-label="The room's response, the correction and the result"></canvas>
        <p class="rq-empty" data-rq="empty">Your room will show up here. Measure it in Test &amp; calibrate.</p>
      </div>
      <p class="rq-legend"><span class="k loud"></span>too loud <span class="k quiet"></span>too quiet <span class="k corr"></span>correction <span class="k pred"></span>predicted <span class="k chk"></span>measured after <span class="k skip"></span>dips left alone <span class="k tgt"></span>target<span data-rq="decayKey" hidden> <span class="k decay"></span>bass decay (s)</span></p>
      <div class="rq-ctl">
        <label>Target<select data-rq="target"></select></label>
        <label class="rq-sl">Extra bass <input type="range" min="0" max="8" step="0.5" data-rq="bassShelf"><b data-rq="bassShelfV"></b></label>
        <label class="rq-sl">Strength <input type="range" min="0" max="100" step="5" data-rq="amount"><b data-rq="amountV"></b></label>
        <label class="rq-sl" title="Shortens bass notes that keep ringing in the room after the music moves on (boom). 0% leaves them alone.">Bass decay <input type="range" min="0" max="100" step="5" data-rq="decay"><b data-rq="decayV"></b></label>
        <label class="rq-cb" title="Delays the nearer speaker so both arrive at the same time where you measured"><input type="checkbox" data-rq="align"> Align speakers</label>
        <label title="For a speaker wired backwards (+ and − swapped) when you can't rewire the room: flips it here, like swapping its wires back. Only the speakers; the stream and recordings aren't affected.">Polarity<select data-rq="flip"><option value="none">Normal</option><option value="L">Flip left</option><option value="R">Flip right</option><option value="both">Flip both</option></select></label>
      </div>
      <ul class="rq-notes" data-rq="notes"></ul>
      <div class="rq-wrap" data-rq="wrapBox">
        <div class="rq-wrap-head"><b>Surround Wrap</b><span class="muted">Puts the wide sound (reverb, ambience) beside, behind and above the audience, from the two speakers. Centred sound is untouched.</span></div>
        <div class="rq-ctl">
          <label class="rq-sl" title="How much of the wide sound is wrapped around. 0% is off.">Surround Wrap <input type="range" min="0" max="100" step="5" data-rq="wrapAmount"><b data-rq="wrapAmountV"></b></label>
          <label class="rq-sl" title="How much goes behind the audience">Behind <input type="range" min="0" max="100" step="5" data-rq="wrapRear"><b data-rq="wrapRearV"></b></label>
          <label class="rq-sl" title="How much goes above the audience">Above <input type="range" min="0" max="100" step="5" data-rq="wrapHeight"><b data-rq="wrapHeightV"></b></label>
          <label class="rq-sl" title="How far each speaker is from straight ahead, seen from the middle of the audience">Speaker angle <input type="range" min="5" max="45" step="1" data-rq="wrapAngle"><b data-rq="wrapAngleV"></b></label>
          <label title="Focused: strongest for the middle seats. Wide: gentler, for a wide audience.">Seats<select data-rq="wrapSeat"><option value="0">Focused</option><option value="1">Normal</option><option value="2">Wide</option></select></label>
        </div>
      </div>
      <div class="afx-foot"><span class="muted" data-rq="when"></span><span class="grow"></span><button class="btn small" type="button" data-rq="measure">Measure the room…</button><button class="btn small danger" type="button" data-rq="clear">Clear correction</button></div>
    </div>`;
  function rqBuild(host) {
    if (!host || host.dataset.built) return;
    host.dataset.built = '1'; host.innerHTML = RQ_PANEL;
    const q = k => host.querySelector(`[data-rq="${k}"]`);
    q('preset').replaceChildren(...RQ_PRESETS.map(p => h('option', { value: p.id, title: p.about }, p.name)), h('option', { value: 'custom' }, 'Custom'));
    q('target').replaceChildren(...RQ_TARGETS.map(t => h('option', { value: t.id, title: t.desc }, t.name)));
    q('preset').onchange = safe(() => { const p = RQ_PRESETS.find(x => x.id === q('preset').value); if (!p) return; const r = rq(); Object.assign(r, p.v, { preset: p.id }); saveSettings(); rqRender(); rqRefitSoon(); });
    q('on').onchange = safe(() => { const r = rq(); if (!r.fit) { q('on').checked = false; rqOpenMeasure(); return; } r.on = q('on').checked; roomChanged(); applySettings(); saveSettings(); rqRender(); });
    q('target').onchange = safe(() => { const r = rq(); r.target = q('target').value; rqPresetSync(); saveSettings(); rqRender(); rqRefitSoon(); });
    for (const k of ['bassShelf', 'amount', 'decay']) {
      q(k).oninput = safe(() => { const r = rq(); r[k] = +q(k).value; rqPresetSync(); rqRender(true); if (k === 'amount') { applySettings(); } rqRefitSoon(); });
      q(k).onchange = safe(() => saveSettings());
    }
    for (const [k, key] of [['wrapAmount', 'amount'], ['wrapRear', 'rear'], ['wrapHeight', 'height'], ['wrapAngle', 'angle'], ['wrapSeat', 'seat']]) {
      const el = q(k), set = () => { const r = rq(); r.wrap = { ...wrapOf(r), [key]: +el.value }; applySettings(); rqRender(true); };
      if (el.tagName === 'SELECT') el.onchange = safe(() => { set(); saveSettings(); });
      else { el.oninput = safe(set); el.onchange = safe(() => saveSettings()); }
    }
    q('align').onchange = safe(() => { const r = rq(); r.align = q('align').checked; applySettings(); saveSettings(); rqRefitSoon(); });
    q('flip').onchange = safe(() => { const r = rq(), v = q('flip').value; r.flip = [v === 'L' || v === 'both', v === 'R' || v === 'both']; applySettings(); saveSettings(); rqRender(); });
    q('measure').onclick = safe(() => rqOpenMeasure());
    q('clear').onclick = safe(async () => { if (!(await ask('Clear the Room EQ correction and its measurement? The speakers then play untouched until you measure again.', 'Clear'))) return; rqClear(); toast('Room EQ correction cleared.'); });
    host.querySelectorAll('.rq-view button').forEach(b => { b.onclick = safe(() => { rqs.view = b.dataset.view; rqRender(); }); });
  }
  function rqPresetSync() { const r = rq(); const p = RQ_PRESETS.find(x => RQ_PRESET_KEYS.every(k => x.v[k] === r[k])); r.preset = p ? p.id : 'custom'; }
  // Draws every Room EQ panel; light: only the numbers and the graph (while a slider moves)
  function rqRender(light = false) {
    const r = rq(), res = rqs.res;
    if (r.spots.length && !res && !rqs.fitting) rqRefit({ apply: false }).catch(() => {});
    else if (!rqs.grid) rqGrid().then(() => rqRender()).catch(() => {});
    for (const host of [$('rqTest'), $('rqSet')]) {
      if (!host) continue;
      rqBuild(host);
      const q = k => host.querySelector(`[data-rq="${k}"]`);
      q('bassShelfV').textContent = `${r.bassShelf ? '+' : ''}${r.bassShelf} dB`; q('amountV').textContent = `${r.amount}%`;
      const dv = r.decay == null ? 70 : r.decay, w = wrapOf(r);
      q('decayV').textContent = `${dv}%`;
      q('wrapAmountV').textContent = w.amount ? `${w.amount}%` : 'Off'; q('wrapRearV').textContent = `${w.rear}%`; q('wrapHeightV').textContent = `${w.height}%`; q('wrapAngleV').textContent = `${w.angle}°`;
      q('wrapBox').hidden = !E.wrapReady;
      q('wrapBox').classList.toggle('off', !w.amount);
      const cnv = host.querySelector('.rq-canvas');
      if (!light) {
        q('preset').value = r.preset || 'custom'; q('on').checked = !!(r.on && r.fit); q('target').value = rqTargetOf(r.target).id;
        q('bassShelf').value = r.bassShelf; q('amount').value = r.amount; q('align').checked = r.align !== false; q('decay').value = dv;
        q('wrapAmount').value = w.amount; q('wrapRear').value = w.rear; q('wrapHeight').value = w.height; q('wrapAngle').value = w.angle; q('wrapSeat').value = String(w.seat);
        host.querySelector('.afx').classList.toggle('off', !(r.on && r.fit));
        host.querySelectorAll('.rq-view button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === rqs.view)));
        q('empty').hidden = !!(res || r.fit);
        q('clear').hidden = !r.fit; q('measure').hidden = host.id === 'rqTest';
        q('notes').replaceChildren(...rqNotes(res, r).map(n => h('li', { class: n.cls || '' }, n.t, n.btn ? h('button', { class: 'btn small rq-fix', type: 'button', onclick: safe(n.btn.fn) }, n.btn.label) : null)));
        q('flip').value = r.flip[0] && r.flip[1] ? 'both' : r.flip[0] ? 'L' : r.flip[1] ? 'R' : 'none';
        q('when').textContent = r.fit && r.at ? `Measured ${new Date(r.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${r.mic ? ` with ${r.mic}` : ''}` : '';
      }
      let acc = '';
      if (res) {
        const ch = rqs.view === 'L' ? [0] : rqs.view === 'R' ? [1] : [0, 1], mx = a => Math.max(...ch.map(c => a[c]));
        const range = `${hz(Math.max(20, r.lowLimit))} to ${hz(Math.min(20000, r.highLimit))}`;
        acc = `Before ±${mx(res.dev.before).toFixed(1)} dB · Predicted ±${mx(res.dev.predicted).toFixed(1)} dB${res.dev.check ? ` · Measured (${r.checks.length} spot${r.checks.length === 1 ? '' : 's'}) ±${mx(res.dev.check).toFixed(1)} dB` : ''}, ${range}`;
      } else if (r.fit) acc = 'Measured earlier';
      q('acc').textContent = acc;
      rqDraw(cnv, res, r, rqs.view);
      q('decayKey').hidden = !(+cnv.dataset.decay > 0);
    }
    // Test & calibrate: the buttons and the spots
    const go = $('rcGo'); if (!go) return;
    go.textContent = r.spots.length ? '+ Add a spot' : 'Measure my room';
    $('rcCheck').hidden = !r.fit; $('rcCheck').textContent = r.checks.length ? 'Check another spot' : 'Check result';
    $('rcReset').hidden = !r.spots.length;
    const box = $('rcSpots'); box.hidden = !r.spots.length;
    box.replaceChildren(...(r.spots.length ? [h('b', null, r.spots.length === 1 ? 'Spot measured' : `Average of ${r.spots.length} spots`)] : []), ...r.spots.map((s, k) => {
      const rm = h('button', { type: 'button', title: `Remove spot ${k + 1}`, 'aria-label': `Remove spot ${k + 1}` }, '×');
      rm.onclick = safe(() => { if (rqs.running) return; r.spots.splice(k, 1); r.checks = []; if (!r.spots.length) { rqs.res = null; saveSettings(); rqRender(); return; } rqRefit().catch(err => rqMsg(err.message, 'bad')); });
      return h('span', { class: 'rc-spot', title: k === 0 && r.spots.length > 1 ? 'The main listening position: counts double' : '' }, `Spot ${k + 1}${k === 0 && r.spots.length > 1 ? ' ×2' : ''}${s.mono ? ` (${s.mono} only)` : ''}`, rm);
    }));
  }
  on('rcGo', 'click', () => rqMeasure('spot'));
  on('rcCheck', 'click', () => rqMeasure('check'));
  on('rcReset', 'click', () => rqStartOver());
  on('rcStop', 'click', () => { if (rqs.running) rqs.abort = true; E.sweepStop(); E.testStop(); });
  window.addEventListener('resize', () => { if ($('dlgTest').open || $('dlgSettings').open) rqRender(true); });

  /* ---------- show mic (live room monitoring) ----------
     The Room EQ microphone left where the audience sits, during the show. The analysis (showmic-dsp.js, in its
     own worker; the audio reaches it straight from the audio thread) reports twice a second; this decides what
     to do about it, always gently:
       watch     the room against sound check (learned once, kept with the room); a touch-up of five broad
                 filters, at most ±3 dB, offered or applied only between numbers, gliding in over 4 s;
       ride      the music raised at most rideMax dB, half a dB per 10 s at most, while the crowd is loud against
                 it, and back down when they quiet; held while the speaker limiter is working;
       ring      a microphone on the mixer starting to feed back: a banner with its pitch;
       speakers  one speaker gone quiet, both much quieter, the two now cancelling (one rewired): a banner.
     It gives way before the music: an audio dropout pauses it for a minute; a busy computer (screen pauses,
     a busy processor, or the analysis itself taking long) makes it look at every 2nd, 4th or 8th frame. Each
     part has its own switch; touch-up and ride glide back to nothing when turned off. */
  const SM_DEFAULT = { on: false, mic: '', watch: true, touch: 'ask', ride: true, rideMax: 3, ring: true, spk: true };
  const SM_BANDS = Array.from({ length: 25 }, (_, i) => 1000 * Math.pow(2, (i - 13) / 3));
  const SM_TARGET_SNR = 20; // how far the music should stay above the crowd at the mic (dB)
  function smS() {
    const s = S.settings.showMic && typeof S.settings.showMic === 'object' ? S.settings.showMic : (S.settings.showMic = {});
    for (const [k, v] of Object.entries(SM_DEFAULT)) if (s[k] === undefined) s[k] = v;
    return s;
  }
  const sm = { running: false, starting: null, rep: null, label: '', err: '', every: 1, pauseUntil: 0, pauseWhy: '', calmSince: 0, glitchSeen: 0,
    ride: 0, snr: null, driftSince: 0, offeredKey: '', snoozeKey: '', cnt: { L: 0, R: 0, both: 0, pol: 0, ok: 0, silent: 0 }, ringOffAt: 0, ringLogged: {}, learnAuto: false, lastRep: 0, busy: 0, lastingMs: 30000 };
  const smBaseline = () => rq().live || null;
  const smPlaying = () => S.live.state === 'playing';
  async function smStart() {
    const s = smS(); if (sm.running || sm.starting) return sm.starting;
    sm.starting = (async () => {
      try {
        const r = await E.showMicStart({ deviceId: s.mic || undefined, baseline: smBaseline(), onReport: safe(smOnMsg) });
        Object.assign(sm, { running: true, label: r.label, err: '', every: 1, lastRep: performance.now(), learnAuto: !smBaseline() });
        unbanner('showmic-mic');
        log('show mic on', r.label, smBaseline() ? 'room learned ' + new Date(smBaseline().at).toISOString() : 'room not learned yet');
      } catch (err) { sm.err = String(err && err.message || err); sm.errAt = performance.now(); log('show mic failed', sm.err); }
      finally { sm.starting = null; smRender(); }
    })();
    return sm.starting;
  }
  function smStop(why = '') {
    if (!sm.running) return;
    E.showMicStop(); sm.running = false; sm.rep = null; sm.snr = null;
    smRideTo(0, 8); if (E.touchNow.some(g => g)) E.touchSet([0, 0, 0, 0, 0], 8);
    ['showmic-ring', 'showmic-spk', 'showmic-room', 'showmic-mic'].forEach(unbanner);
    log('show mic off', why); smRender();
  }
  function smRideTo(db, sec = 1) { sm.ride = db; E.rideSet(db, sec); }
  function smOnMsg(d) {
    if (d.error) { sm.err = d.error; log('show mic analysis error', d.error); smRender(); return; }
    if (!d.report) return;
    sm.lastRep = performance.now();
    const rep = sm.rep = d.report, s = smS();
    if (rep.learned) {
      rq().live = rep.learned; roomChanged(); saveSettings(); sm.learnAuto = false;
      log('show mic learned the room', { delayMs: rep.delayMs, during: smPlaying() ? 'show' : 'sound check' });
      toast('The show mic has learned how the room sounds. It will watch for changes from now on.', 5000);
    }
    smBackoff(rep);
    // nothing learned yet: learn from the first minute of music
    if (sm.learnAuto && rep.music && !rep.baseline && !rep.learning && rep.delayMs != null) { E.showMicCmd({ op: 'learn', sec: 60 }); sm.learnAuto = false; log('show mic learning the room'); }
    const t = performance.now();
    // --- the room: a touch-up between numbers ---
    if (s.watch && rep.drift && rep.touch) {
      sm.driftSince = rep.driftMax >= 2 ? sm.driftSince || t : 0;
      const target = rep.touch.gains.map(g => clamp(g, -3, 3)), cur = E.touchNow, diff = Math.max(...target.map((g, i) => Math.abs(g - cur[i])));
      const key = target.map(g => Math.round(g)).join(',');
      sm.target = target;
      const lasting = (sm.driftSince && t - sm.driftSince > sm.lastingMs) || (rep.driftMax < 1.5 && cur.some(g => Math.abs(g) >= 1)); // a real change in the room, or it's back to how it was
      if (diff >= 1 && lasting && !smPlaying() && key !== sm.snoozeKey) {
        if (s.touch === 'auto') { smApplyTouch(target, 'automatic'); }
        else if (s.touch === 'ask' && key !== sm.offeredKey) {
          sm.offeredKey = key;
          banner('showmic-room', `The room sounds different from sound check: ${smDriftWords(rep.drift)}. A gentle touch-up (at most 3 dB) would bring it back.`, 'info',
            [{ label: 'Touch up', fn: safe(() => { unbanner('showmic-room'); smApplyTouch(sm.target || target, 'asked'); }) }, { label: 'Not now', fn: () => { sm.snoozeKey = key; unbanner('showmic-room'); } }]);
        }
      }
      if (diff < 1) unbanner('showmic-room');
    }
    // --- the crowd: ride the music a little ---
    if (s.ride && rep.crowd && rep.music && rep.delayMs != null) {
      sm.snr = sm.snr == null ? rep.crowd.snrDb : sm.snr + (rep.crowd.snrDb - sm.snr) * 0.07;
      let want = sm.ride;
      if (sm.snr < SM_TARGET_SNR - 3) want = Math.min(s.rideMax, sm.ride + 0.025);
      else if (sm.snr > SM_TARGET_SNR + 5 && sm.ride > 0) want = Math.max(0, sm.ride - 0.025);
      if (want > sm.ride && E.speakerLimiterGr() < -1) want = sm.ride; // the limiter is already working: no louder
      want = Math.min(want, s.rideMax);
      if (Math.abs(want - sm.ride) > 1e-6) { smRideTo(+want.toFixed(3), 0.6); if (Math.abs(Math.round(want * 2) - Math.round(sm.loggedRide * 2 || 0)) >= 1) { sm.loggedRide = want; log('show mic ride', want.toFixed(1) + ' dB', 'crowd ' + sm.snr.toFixed(1) + ' dB below the music'); } }
    } else if (!s.ride && sm.ride) smRideTo(0, 8);
    // --- feedback ---
    if (s.ring && rep.ringing && rep.ringing.length) {
      const f = rep.ringing[0].f, txt = hz(f);
      banner('showmic-ring', `Feedback starting: a steady ${txt} tone. A microphone on the mixer is ringing: pull it down, or cut ${txt} on its EQ.`, 'warn');
      sm.ringOffAt = t + 4000;
      if (!sm.ringLogged[Math.round(f / 20)] || t - sm.ringLogged[Math.round(f / 20)] > 30000) { sm.ringLogged[Math.round(f / 20)] = t; log('show mic feedback', f + ' Hz', rep.ringing[0]); }
    } else if (sm.ringOffAt && t > sm.ringOffAt) { unbanner('showmic-ring'); sm.ringOffAt = 0; }
    // --- the speakers and the mic ---
    const c = sm.cnt;
    c.silent = rep.micSilent ? c.silent + 1 : 0;
    if (c.silent === 2) { banner('showmic-mic', 'The show mic has gone silent (unplugged, or muted?). Room watching is paused until it hears again.', 'warn'); log('show mic silent'); }
    if (!rep.micSilent && c.silent === 0) unbanner('showmic-mic');
    if (s.spk && rep.spk && rep.music && !rep.micSilent) {
      const k = rep.spk, L = k.L, R = k.R;
      c.L = L != null && L < -12 && (R == null || R > -6) ? c.L + 1 : 0;
      c.R = R != null && R < -12 && (L == null || L > -6) ? c.R + 1 : 0;
      c.both = k.both != null && k.both < -15 && !(c.L || c.R) ? c.both + 1 : 0;
      c.pol = k.pol != null && k.pol < -0.5 ? c.pol + 1 : k.pol != null && k.pol > 0 ? 0 : c.pol;
      const side = c.L >= 4 ? 'left' : c.R >= 4 ? 'right' : '';
      if (side) { banner('showmic-spk', `The ${side} speaker has gone quiet (${Math.abs(side === 'left' ? L : R).toFixed(0)} dB below sound check). Check its cable, power and amplifier.`, 'warn'); if (c.L === 4 || c.R === 4) log('show mic speaker quiet', side, k); c.ok = 0; }
      else if (c.both >= 6) { banner('showmic-spk', `The mic hears far less music than at sound check (${Math.abs(k.both).toFixed(0)} dB). Are both speakers on, or was the mic moved?`, 'warn'); if (c.both === 6) log('show mic speakers quiet', k); c.ok = 0; }
      else if (c.pol >= 6) { banner('showmic-spk', 'The two speakers now cancel each other in the bass: one was rewired backwards since sound check. Swap its + and − wires, or flip one here.', 'warn', [{ label: 'Flip the right speaker', fn: safe(() => { rqFlip(1); unbanner('showmic-spk'); c.pol = 0; }) }]); if (c.pol === 6) log('show mic polarity changed', k); c.ok = 0; }
      else if (++c.ok >= 10) unbanner('showmic-spk');
    }
    if ($('dlgSettings').open && setPane === 'tone') smRender(true);
  }
  // Gives way before the music: a dropout pauses the analysis for a minute; a busy computer thins it out.
  function smBackoff(rep) {
    const t = performance.now(), busy = [];
    if (glitch.count > sm.glitchSeen) { sm.glitchSeen = glitch.count; smPause(60000, 'the sound card ran dry'); return; }
    if (sys.lagNow > 250) busy.push('screen pauses');
    if (sys.last && sys.last.cpu > 90) busy.push('processor busy');
    sm.cost = sm.cost == null ? rep.costMsPerSec : sm.cost + (rep.costMsPerSec - sm.cost) * 0.15; // smoothed: finding the delay now and then takes a moment
    if (sm.cost > 40) busy.push('analysis slow');
    if (busy.length) {
      sm.calmSince = 0;
      if (t - (sm.busyAt || 0) > 5000) { sm.busyAt = t; if (sm.every < 8) { sm.every *= 2; E.showMicCmd({ op: 'every', n: sm.every }); log('show mic lighter', sm.every, busy.join(', ')); } else smPause(30000, busy.join(', ')); }
    } else {
      sm.calmSince = sm.calmSince || t;
      if (sm.every > 1 && t - sm.calmSince > 30000) { sm.every /= 2; sm.calmSince = t; E.showMicCmd({ op: 'every', n: sm.every }); log('show mic back up', sm.every); }
    }
  }
  function smPause(ms, why) { sm.pauseUntil = Math.max(sm.pauseUntil, performance.now() + ms); sm.pauseWhy = why; E.showMicPause(true); log('show mic paused', Math.round(ms / 1000) + ' s', why); smRender(true); }
  // once a second: start or stop with the switch, resume after a pause, step aside for test sounds and room measuring
  setInterval(safe(() => {
    const s = smS();
    // starts a few seconds after the app is up (never slowing the start), and tries again every half minute if
    // the mic isn't there
    if (s.on && !sm.running && !sm.starting && loopsStarted && performance.now() > 10000 && (!sm.err || performance.now() - sm.errAt > 30000)) smStart();
    if (!s.on && sm.running) smStop('switched off');
    if (!sm.running) return;
    if (!E.showMicInfo().live) { // unplugged: stop, say so, and keep trying
      smStop('microphone unplugged'); sm.err = 'the microphone was unplugged'; sm.errAt = performance.now();
      banner('showmic-mic', 'The show mic was unplugged. Room watching is off until it\'s back (the app keeps trying).', 'warn'); return;
    }
    const testing = E.testRunning() || rqs.running;
    const paused = testing || performance.now() < sm.pauseUntil;
    if (!testing && sm.pauseUntil && performance.now() >= sm.pauseUntil) { sm.pauseUntil = 0; sm.pauseWhy = ''; log('show mic resumed'); }
    E.showMicPause(paused);
    if (glitch.count > sm.glitchSeen && !paused) { sm.glitchSeen = glitch.count; smPause(60000, 'the sound card ran dry'); }
  }), 1000);
  function smApplyTouch(gains, how) {
    E.touchSet(gains, smPlaying() ? 8 : 4);
    sm.snoozeKey = ''; sm.offeredKey = gains.map(g => Math.round(g)).join(',');
    log('show mic touch-up', how, gains.join(' '));
    toast(gains.every(g => !g) ? 'Touch-up taken off: the room sounds as it did at sound check.' : `Room touch-up applied (${smTouchWords(gains)}).`, 4500);
    smRender();
  }
  const smSign = v => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
  function smDriftWords(drift) {
    const parts = [['bass', 60, 250], ['low mids', 250, 800], ['middle', 800, 2500], ['presence', 2500, 6000], ['treble', 6000, 12500]].map(([n, a, b]) => {
      const v = drift.filter((d, i) => d != null && SM_BANDS[i] >= a && SM_BANDS[i] < b); return [n, v.length ? v.reduce((x, y) => x + y, 0) / v.length : 0];
    }).filter(([, v]) => Math.abs(v) >= 1.5).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 2);
    return parts.length ? parts.map(([n, v]) => `${n} ${smSign(v)}`).join(', ') : 'small changes';
  }
  function smTouchWords(g) { const n = ['bass', 'low mids', 'middle', 'presence', 'treble']; return g.map((v, i) => Math.abs(v) >= 0.5 ? `${n[i]} ${smSign(v)}` : '').filter(Boolean).join(', ') || 'none'; }
  function smStateText() {
    const s = smS(), r = sm.rep, bl = smBaseline();
    if (!s.on) return ['Off.', ''];
    if (sm.err) return [`Couldn't listen: ${sm.err}`, 'bad'];
    if (!sm.running) return ['Starting…', ''];
    if (performance.now() < sm.pauseUntil) return [`Paused for a moment: ${sm.pauseWhy}. The music comes first.`, 'warn'];
    if (E.testRunning() || rqs.running) return ['Paused while test sounds play.', ''];
    if (!r) return [`Listening with ${sm.label || 'the microphone'}…`, ''];
    if (r.micSilent) return ['The microphone is silent.', 'bad'];
    const light = sm.every > 1 ? ` · light mode (the computer is busy)` : '';
    if (r.learning) return [`Learning the room: ${Math.round(r.learning.done * 100)}%. Keep the song playing at show level.${light}`, ''];
    if (r.delayMs == null) return [`Listening with ${sm.label}. Play some music so it can find the speakers.${light}`, ''];
    if (!bl) return [`Listening with ${sm.label} (sound ${r.delayMs.toFixed(0)} ms away). Not learned yet: it learns from the next minute of music, or click Learn the room now at sound check.${light}`, 'warn'];
    return [`Listening with ${sm.label} · sound ${r.delayMs.toFixed(0)} ms away · room learned ${new Date(bl.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${light}`, 'ok'];
  }
  // The panel in Settings → EQ. light: only the readouts
  let smBound = false;
  function smRender(light) {
    const box = $('smBox'); if (!box) return;
    const s = smS(), r = sm.rep;
    if (!light) {
      $('smOn').checked = !!s.on; $('smWatch').checked = !!s.watch; $('smRide').checked = !!s.ride; $('smRing').checked = !!s.ring; $('smSpk').checked = !!s.spk;
      $('smTouch').value = s.touch; $('smRideMax').value = s.rideMax; $('smRideMaxTxt').textContent = `+${s.rideMax} dB`;
      $('smForget').hidden = !smBaseline();
      box.classList.toggle('off', !s.on);
    }
    const [st, cls] = smStateText(); $('smState').textContent = st; $('smState').className = 'sm-state ' + cls;
    const cur = E.touchNow, on = cur.some(g => Math.abs(g) >= 0.05);
    $('smUndo').hidden = !on;
    $('smApply').hidden = !(r && r.touch && sm.target && Math.max(...sm.target.map((g, i) => Math.abs(g - cur[i]))) >= 0.5);
    $('smDrift').textContent = !s.watch ? 'Off.' : !r || !r.drift ? (smBaseline() ? 'Waiting for a few seconds of music…' : '') : `Since sound check: ${smDriftWords(r.drift)}.${on ? ` Touch-up on: ${smTouchWords(cur)}.` : ''}`;
    $('smCrowd').textContent = !s.ride ? '' : sm.snr == null ? (sm.ride ? `Music raised ${smSign(sm.ride)}.` : '') : `The music is ${Math.round(sm.snr)} dB above the crowd at the mic${sm.ride ? `; raised ${smSign(sm.ride)}` : ''}.`;
    $('smRingTxt').textContent = !s.ring || !r ? '' : r.ringing && r.ringing.length ? `Ringing now at ${hz(r.ringing[0].f)}.` : 'No ringing heard.';
    $('smSpkTxt').textContent = !s.spk || !r || !r.spk ? '' : `Against sound check: left ${r.spk.L == null ? '?' : smSign(r.spk.L)}, right ${r.spk.R == null ? '?' : smSign(r.spk.R)}${r.spk.pol != null ? r.spk.pol > 0.5 ? ', polarity as it was' : r.spk.pol < -0.5 ? ', polarity CHANGED' : '' : ''}.`;
    smDraw();
  }
  function smDraw() {
    const c = $('smCv'); if (!c || !c.getContext) return;
    const g = c.getContext('2d'), W = c.width, H = c.height, r = sm.rep;
    const X = f => 6 + (W - 12) * Math.log(f / 50) / Math.log(12500 / 50), Y = d => H / 2 - d * (H / 2 - 8) / 6;
    g.clearRect(0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 1;
    for (const d of [-6, -3, 0, 3, 6]) { g.beginPath(); g.moveTo(0, Y(d)); g.lineTo(W, Y(d)); g.stroke(); }
    g.fillStyle = 'rgba(255,255,255,.45)'; g.font = '10px Inter, sans-serif';
    for (const f of [100, 1000, 10000]) g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, X(f) + 2, H - 3);
    const line = (vals, color, dash = []) => { g.strokeStyle = color; g.lineWidth = 2; g.setLineDash(dash); g.beginPath(); let pen = false; vals.forEach((v, i) => { if (v == null) { pen = false; return; } const x = X(SM_BANDS[i]), y = Y(clamp(v, -6, 6)); pen ? g.lineTo(x, y) : g.moveTo(x, y); pen = true; }); g.stroke(); g.setLineDash([]); };
    if (r && r.drift) line(r.drift, '#F5B83D');
    if (sm.target && r && r.touch) line(r.touch.resp, 'rgba(92,150,255,.9)', [5, 4]);
    const cur = E.touchNow; if (cur.some(v => v)) line(E.touchResponse(SM_BANDS), '#5af0c4');
  }
  function smBind() {
    if (smBound) return; smBound = true;
    const s = () => smS(), set = (k, v) => { s()[k] = v; saveSettings(); smRender(); };
    on('smOn', 'change', () => { set('on', $('smOn').checked); sm.err = ''; if ($('smOn').checked) smStart(); else smStop('switched off'); });
    on('smWatch', 'change', () => { set('watch', $('smWatch').checked); if (!$('smWatch').checked) { unbanner('showmic-room'); if (E.touchNow.some(g => g)) smApplyTouch([0, 0, 0, 0, 0], 'watch off'); } });
    on('smTouch', 'change', () => set('touch', $('smTouch').value));
    on('smRide', 'change', () => { set('ride', $('smRide').checked); if (!$('smRide').checked) { sm.snr = null; smRideTo(0, 8); } });
    on('smRideMax', 'input', () => { set('rideMax', +$('smRideMax').value); if (sm.ride > s().rideMax) smRideTo(s().rideMax, 4); });
    on('smRing', 'change', () => { set('ring', $('smRing').checked); unbanner('showmic-ring'); });
    on('smSpk', 'change', () => { set('spk', $('smSpk').checked); unbanner('showmic-spk'); });
    on('smMic', 'change', async () => { set('mic', $('smMic').value); sm.err = ''; if (sm.running) { smStop('microphone changed'); await smStart(); } });
    on('smLearn', 'click', async () => {
      if (!s().on) { s().on = true; saveSettings(); }
      if (!sm.running) await smStart();
      if (!sm.running) return;
      E.showMicCmd({ op: 'learn', sec: 60 }); sm.learnAuto = false; log('show mic learning the room (asked)');
      toast('Learning the room: play a song at show level for about a minute.', 5000); smRender();
    });
    on('smForget', 'click', async () => {
      if (!(await ask('Forget how the room sounded at sound check? The show mic then learns it again from the next minute of music.', 'Forget'))) return;
      delete rq().live; roomChanged(); saveSettings(); sm.learnAuto = true; if (sm.running) { smStop('forgot the room'); await smStart(); } smRender();
    });
    on('smApply', 'click', () => { if (sm.target) smApplyTouch(sm.target, 'clicked'); });
    on('smUndo', 'click', () => smApplyTouch([0, 0, 0, 0, 0], 'taken off'));
  }
  function smOpen() {
    smBind();
    E.inputs().then(ins => {
      const s = smS();
      $('smMic').replaceChildren(h('option', { value: '' }, 'System default microphone'), ...ins.filter(i => i.id && i.id !== 'default').map(i => h('option', { value: i.id }, i.label)));
      if (!s.mic) { const umm = ins.find(i => /UMM-?6/i.test(i.label)); if (umm) { s.mic = umm.id; saveSettings(); } }
      $('smMic').value = s.mic || '';
      if ($('smMic').value !== (s.mic || '')) $('smMic').value = '';
    }).catch(() => {});
    smRender();
  }

  /* ---------- test & calibrate ---------- */
  let calTimer = 0, autoLevel = null;
  function openTest() {
    renderVideoCaps();
    fillOutputs('tOut');
    $('tOut').onchange = safe(async () => { await chooseOutput($('tOut').value); });
    $('tLevelTxt').textContent = `${$('tLevel').value} dBFS`;
    $('cTarget').value = S.settings.calTarget;
    E.inputs().then(ins => {
      for (const id of ['cMic', 'rcMic']) { $(id).replaceChildren(...ins.map(i => h('option', { value: i.id }, i.label))); if (!ins.length) $(id).append(h('option', { value: '' }, 'No microphone found')); }
      // a UMM-6 plugged in is chosen for room calibration straight away
      const umm = ins.find(i => /UMM-?6/i.test(i.label)); if (umm) { $('rcMic').value = umm.id; $('cMic').value = umm.id; }
      renderMicProfiles();
    });
    renderMicProfiles();
    rqRender();
    $('cMsg').textContent = S.settings.micOffset == null ? 'The mic isn\'t calibrated yet, so readings are relative. Type a sound meter reading once and click Calibrate mic for real dB.' : 'Mic is calibrated.';
    $('dlgTest').showModal();
  }
  on('bTest', 'click', openTest);
  on('tLevel', 'input', e => { $('tLevelTxt').textContent = `${e.target.value} dBFS`; });
  on('dlgTest', 'click', async e => {
    const b = e.target.closest('[data-test]'); if (!b) return;
    if (S.live.state === 'playing' && !(await ask('The show is playing. Play a test sound over it?', 'Play test sound'))) return;
    E.testStart($('tKind').value, b.dataset.test, +$('tLevel').value);
    $('tMsg').textContent = `Playing ${$('tKind').selectedOptions[0].text.toLowerCase()} — ${b.textContent.toLowerCase()} at ${$('tLevel').value} dBFS.`;
  });
  on('tStop', 'click', () => { E.testStop(); $('tMsg').textContent = 'Stopped.'; });
  let songTest = null;
  on('tSong', 'click', async () => {
    const t = sel();
    if (!t) { $('tSongMsg').textContent = 'Select a song in the playlist first.'; return; }
    if (S.live.state === 'playing' || S.live.state === 'paused') { $('tSongMsg').textContent = 'Not while the show is playing.'; return; }
    if (songTest) { songTest.stop(0.3); songTest = null; $('tSong').textContent = 'Play selected song'; $('tSongMsg').textContent = ''; return; }
    let at = effStart(t);
    if (t.an && t.an.peaks) { // loudest 20 seconds from the waveform outline
      const pk = i8FromB64(t.an.peaks), nb = pk.length / 2, per = (t.duration || t.an.duration) / nb, win = Math.max(1, Math.round(20 / per));
      let best = 0, bi = 0, sum = 0; const amp = i => pk[i * 2 + 1] - pk[i * 2];
      for (let i = 0; i < nb; i++) { sum += amp(i); if (i >= win) sum -= amp(i - win); if (i >= win - 1 && sum > best) { best = sum; bi = i - win + 1; } }
      at = clamp(bi * per, effStart(t), Math.max(effStart(t), effEnd(t) - 20));
    }
    const d = decks[1];
    await loadDeck(d, t, at); await d.play(1, 0.3);
    songTest = d; $('tSong').textContent = 'Stop'; $('tSongMsg').textContent = `“${label(t)}” from ${fmt(at)}, at ${gainFor(t) >= 0 ? '+' : ''}${gainFor(t).toFixed(1)} dB`;
    setTimeout(safe(() => { if (songTest === d) { d.stop(1); songTest = null; $('tSong').textContent = 'Play selected song'; } }), 20000);
  });
  const roomDb = raw => S.settings.micOffset == null ? raw : raw + S.settings.micOffset;
  async function calStart() {
    try { await E.micStart($('cMic').value); }
    catch (err) { $('cMsg').textContent = `Couldn't open the microphone: ${err.message}`; return false; }
    // Pink noise at the loudness songs are evened out to, so the room level matches the show.
    E.testStart('pink', 'both', S.settings.targetLufs);
    clearInterval(calTimer);
    const target = () => +$('cTarget').value || 85;
    calTimer = setInterval(safe(() => {
      const l = E.micLevel(); if (!l) return;
      const v = roomDb(l.avg), cal = S.settings.micOffset != null;
      $('cRead').textContent = cal ? `${v.toFixed(1)} dB` : `${v.toFixed(1)} dBFS`;
      $('cRaw').textContent = cal ? `(mic ${l.avg.toFixed(1)} dBFS)` : '(not calibrated)';
      const lo = cal ? 50 : -80, hi = cal ? 110 : 0;
      $('cBar').style.width = clamp((v - lo) / (hi - lo) * 100, 0, 100) + '%';
      $('cTargetMark').style.left = cal ? clamp((target() - lo) / (hi - lo) * 100, 0, 100) + '%' : '-10px';
      if (cal && !autoLevel) { const d = target() - v; $('cMsg').textContent = Math.abs(d) < 1.5 ? 'On target.' : d > 0 ? `${d.toFixed(1)} dB too quiet: turn the amplifier up, or use Auto-level.` : `${(-d).toFixed(1)} dB too loud: turn the amplifier down, or use Auto-level.`; }
    }), 200);
    return true;
  }
  function calStop() { clearInterval(calTimer); E.micStop(); E.testStop(); autoLevel = null; }
  on('cStart', 'click', calStart);
  on('cStop', 'click', () => { calStop(); $('cMsg').textContent = 'Stopped.'; });
  on('cCal', 'click', () => {
    const l = E.micLevel(), m = +$('cMeter').value;
    if (!l) { $('cMsg').textContent = 'Click Start first, then type what your sound meter reads.'; return; }
    if (!m) { $('cMsg').textContent = 'Type the sound meter reading first.'; return; }
    S.settings.micOffset = Math.round((m - l.avg) * 10) / 10; saveSettings();
    $('cMsg').textContent = `Mic calibrated (${S.settings.micOffset > 0 ? '+' : ''}${S.settings.micOffset} dB).`;
  });
  on('cTarget', 'change', e => { S.settings.calTarget = clamp(+e.target.value || 85, 60, 105); saveSettings(); });
  on('cAuto', 'click', async () => {
    if (S.settings.micOffset == null) { $('cMsg').textContent = 'Calibrate the mic with a sound meter reading first, so the app knows real dB.'; return; }
    if (S.live.state === 'playing') { $('cMsg').textContent = 'Not while the show is playing.'; return; }
    if (!calTimer || !E.micLevel()) { if (!(await calStart())) return; }
    const run = autoLevel = { steps: 0 };
    $('cMsg').textContent = 'Auto-levelling…';
    await new Promise(r => setTimeout(r, 2500));
    while (autoLevel === run && run.steps < 14) {
      const l = E.micLevel(); if (!l) break;
      const d = (+$('cTarget').value || 85) - roomDb(l.avg);
      if (Math.abs(d) < 1) { $('cMsg').textContent = `Done: Master is ${S.settings.masterDb > 0 ? '+' : ''}${S.settings.masterDb} dB and the room is on target.`; break; }
      const next = clamp(Math.round((S.settings.masterDb + clamp(d, -6, 6)) * 2) / 2, -30, 12);
      if (next === S.settings.masterDb) { $('cMsg').textContent = d > 0 ? 'Master is at its maximum and the room is still too quiet: turn the amplifier up.' : 'Master is at its minimum and the room is still too loud: turn the amplifier down.'; break; }
      S.settings.masterDb = next; applySettings(); saveSettings(); run.steps++;
      $('cMsg').textContent = `Auto-levelling… Master ${next > 0 ? '+' : ''}${next} dB`;
      await new Promise(r => setTimeout(r, 1800));
    }
    if (autoLevel === run) autoLevel = null;
  });
  on('dlgTest', 'close', () => { for (const id of ['vtAvc', 'vtHevc']) { const v = $(id); try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {} } if (rqs.running) { rqs.abort = true; E.sweepStop(); } calStop(); if (songTest) { songTest.stop(0.3); songTest = null; $('tSong').textContent = 'Play selected song'; } });

  /* ---------- LCARS mode (Easter egg) ---------- */
  // Themes: Standard, the Show Player's own LCARS look, and the themes adapted from StreamScope (themes.css).
  function applyTheme() {
    const th = S.settings.lcars ? 'lcars' : (S.settings.uiTheme || 'standard'), root = document.documentElement;
    if (S.settings.lcars) root.dataset.theme = 'lcars'; else delete root.dataset.theme;
    if (th !== 'lcars' && th !== 'standard') root.dataset.uiTheme = th; else delete root.dataset.uiTheme;
    root.classList.toggle('si-studio', th === 'standard'); // the studio tools' shared look and motion (si-studio.css)
    if ($('sTheme').value !== th) $('sTheme').value = th;
    if (th === 'rain') digitalRain();
    themeCss.at = 0; waveKey = ''; waveCache.key = ''; // the waveform picks up the new colours now
    $('sLcars').setAttribute('aria-pressed', String(!!S.settings.lcars));
    $('sLcars').textContent = S.settings.lcars ? 'LCARS mode: on' : 'LCARS mode';
  }
  // Show mode: editing out of the way, nothing to drag or delete by accident. Touch: bigger everything.
  function applyModes() {
    const sm = !!S.settings.showMode, b = document.body;
    if (window.SIMotion) SIMotion.calm(sm); // show mode: no looping glows
    b.classList.toggle('show-mode', sm); b.classList.toggle('touch', !!S.settings.touch);
    $('bShowMode').setAttribute('aria-pressed', String(sm));
    $('bShowMode').querySelector('.lbl').textContent = sm ? 'Show mode: on' : 'Show mode';
    $('bShowMode').classList.toggle('on', sm);
    $('showName').readOnly = sm;
    document.querySelectorAll('#plist .row').forEach(r => r.setAttribute('draggable', String(!sm)));
    if ($('sTouch').checked !== !!S.settings.touch) $('sTouch').checked = !!S.settings.touch;
    waveKey = ''; waveCache.key = '';
  }
  function setShowMode(on) {
    S.settings.showMode = on == null ? !S.settings.showMode : !!on; saveSettings(); applyModes();
    toast(S.settings.showMode ? 'Show mode on: editing is hidden. Press Ctrl+Shift+M or the button again to edit.' : 'Show mode off: editing is back.', 4000);
  }
  on('bShowMode', 'click', () => setShowMode());
  on('sTouch', 'change', () => { S.settings.touch = $('sTouch').checked; saveSettings(); applyModes(); });
  on('sTheme', 'change', () => {
    const th = $('sTheme').value;
    S.settings.lcars = th === 'lcars'; if (th !== 'lcars') S.settings.uiTheme = th;
    saveSettings(); applyTheme(); updateOutTimes();
  });
  // Digital rain: one tile of falling code columns, drawn once and used as the background (from StreamScope).
  let rainMade = false;
  function digitalRain() {
    if (rainMade) return; rainMade = true;
    const W = 640, H = 640, c = Object.assign(document.createElement('canvas'), { width: W, height: H }), x = c.getContext('2d');
    const glyphs = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789:=*+-<>|'.split('');
    const size = 16, cols = W / size; x.font = `${size - 2}px "MS Gothic", "Cascadia Mono", Consolas, monospace`; x.textBaseline = 'top';
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < cols; i++) {
      if (rnd() < .35) continue;
      const len = 6 + Math.floor(rnd() * 22), head = Math.floor(rnd() * (H / size));
      for (let k = 0; k < len; k++) {
        const row = (head - k + H / size) % (H / size), a = k === 0 ? .55 : Math.max(.04, .32 * (1 - k / len));
        x.fillStyle = k === 0 ? `rgba(200,255,215,${a})` : `rgba(57,255,106,${a})`;
        x.fillText(glyphs[Math.floor(rnd() * glyphs.length)], i * size + 2, row * size);
      }
    }
    document.documentElement.style.setProperty('--rain-bg', `url(${c.toDataURL('image/png')})`);
  }
  on('sLcars', 'click', () => { S.settings.lcars = !S.settings.lcars; saveSettings(); applyTheme(); updateOutTimes(); toast(S.settings.lcars ? 'LCARS mode engaged.' : 'Back to the standard look.'); });

  /* ---------- video display test: which kinds of video can this computer show? ----------
     Really plays two tiny built-in clips (H.264 and HEVC) and counts decoded frames. Run at start-up and from
     Test & calibrate. Preflight uses the result: a video the computer can't decode is marked unplayable. */
  const videoCaps = { avc: null, hevc: null, at: 0 };
  const CODEC_NAMES = { h264: 'H.264', hevc: 'HEVC (H.265)', vp9: 'VP9', vp8: 'VP8', av1: 'AV1', mpeg4: 'MPEG-4', prores: 'ProRes', mpeg2video: 'MPEG-2' };
  // A video whose picture this computer can't show. Only when the test has actually said so.
  function cantShow(t) { return !!t && ((t.vcodec === 'hevc' && videoCaps.hevc === false) || (t.vcodec === 'h264' && videoCaps.avc === false)); }
  function testClip(url, el, ms = 5000) {
    return new Promise(resolve => {
      const v = el || document.createElement('video');
      v.muted = true; v.playsInline = true; v.loop = !!el;
      let frames = 0, done = false;
      const fin = (ok, why) => { if (done) return; done = true; clearTimeout(timer); v.onerror = null; if (!el) { v.removeAttribute('src'); v.load(); } resolve({ ok, why }); };
      const timer = setTimeout(() => fin(false, v.videoWidth ? 'opened, but no picture came out' : 'could not be opened'), ms);
      v.onerror = () => fin(false, 'not supported by this computer');
      const cb = () => { frames++; if (frames >= 3) fin(true); else if (!done) v.requestVideoFrameCallback(cb); };
      v.requestVideoFrameCallback(cb);
      v.src = `${url}?t=${Date.now()}`;
      v.play().catch(() => {});
    });
  }
  let capsRunning = null;
  function testVideoCaps(show) {
    if (capsRunning) return capsRunning;
    return (capsRunning = (async () => {
      try {
        // A clip that simply ran out of time (a busy computer just after start-up) gets a second, longer try;
        // only an error, or a second timeout, counts as "this computer can't play it".
        const tryClip = async (url, el) => { const r = await testClip(url, el); return r.ok || r.why === 'not supported by this computer' ? r : testClip(url, el, 15000); };
        const a = await tryClip('test-media/avc.mp4', show ? $('vtAvc') : null);
        const hv = await tryClip('test-media/hevc.mp4', show ? $('vtHevc') : null);
        const changed = videoCaps.hevc !== hv.ok || videoCaps.avc !== a.ok;
        Object.assign(videoCaps, { avc: a.ok, hevc: hv.ok, at: Date.now(), avcWhy: a.why, hevcWhy: hv.why });
        if (changed) { log('video display test', { h264: a.ok, hevc: hv.ok }); renderListsSoon(); }
        renderVideoCaps();
        return videoCaps;
      } finally { capsRunning = null; }
    })());
  }
  function renderVideoCaps() {
    const line = (id, vid, ok, why, name) => {
      const el = $(id); el.className = ok ? 'yes' : ok === false ? 'no' : 'muted';
      el.textContent = ok ? '✓ Plays on this computer' : ok === false ? `✕ Can't play here (${why || 'no picture'})` : 'Not tested yet';
      $(vid).className = ok ? 'yes' : ok === false ? 'no' : '';
    };
    line('vtAvcMsg', 'vtAvc', videoCaps.avc, videoCaps.avcWhy); line('vtHevcMsg', 'vtHevc', videoCaps.hevc, videoCaps.hevcWhy);
    $('vtMsg').textContent = videoCaps.avc === null ? '' : videoCaps.avc && videoCaps.hevc ? 'This computer plays both. All video files are allowed.'
      : videoCaps.avc ? 'This computer plays H.264 only. Preflight will mark HEVC videos as unplayable and offer to convert them.'
      : "This computer couldn't play the H.264 clip. Try Software drawing in Settings → Reliability, or update the graphics driver.";
  }
  on('vtRun', 'click', async () => { $('vtMsg').textContent = 'Testing…'; await testVideoCaps(true); });
  async function findCodec(list) {
    const need = list.filter(t => t.path && !t.vcodec); if (!need.length) return;
    const r = await desk.videoCodec(need.map(t => t.path)).catch(() => ({}));
    let any = false;
    for (const t of need) { const c = r[t.path]; if (c) { t.vcodec = c; any = true; if (c !== 'none' && t.type !== 'video') t.type = 'video'; } }
    if (any) { changed({ quiet: true }); renderListsSoon(); if (need.some(cantShow)) toast("One of those videos is HEVC, which this computer can't play. Run Preflight to convert it.", 7000); }
  }
  // Convert every HEVC video the computer can't play to H.264 (a copy next to the original), one at a time.
  desk.onConvertProgress(safe(p => { $('pfSummary').textContent = `Converting “${p.src.split(/[\\/]/).pop()}”… ${p.duration ? Math.min(99, Math.round(p.done / p.duration * 100)) + '%' : fmt(p.done)}`; }));
  on('pfConvert', 'click', async () => {
    if (S.live.state === 'playing' || S.live.state === 'paused') { toast('Stop the music first. Converting uses a lot of the computer.'); return; }
    const list = S.show.tracks.filter(t => t.enabled && cantShow(t)); if (!list.length) return;
    $('pfConvert').disabled = true;
    let done = 0;
    for (const t of list) {
      $('pfSummary').textContent = `Converting “${label(t)}”…`;
      const r = await desk.convertVideo(t.path, t.duration || 0);
      if (!r.ok) { banner('convert', `Couldn't convert “${label(t)}”: ${r.error}`); continue; }
      t.path = r.info.path; t.name = r.info.name; t.sig = { size: r.info.size, mtime: r.info.mtime }; t.vcodec = 'h264'; t.an = null; t.anError = ''; t.duration = 0; t.missing = false;
      queueAnalysis(t); done++;
    }
    $('pfConvert').disabled = false;
    changed(); renderLists(); renderInspector();
    toast(done ? `Converted ${done} video${done > 1 ? 's' : ''} to H.264. The originals are kept.` : 'Nothing was converted.', 6000);
    await new Promise(r => setTimeout(r, 600));
    runPreflight();
  });

  /* ---------- Audio Fixer (Settings ▸ Audio Fixer) ----------
     The StreamingIdiot Audio Fixer plugin's simple view: Weight and Air, Glue, Tone, Width and Volume, with a live
     picture of the four bands. Detailed shows every band's own settings. Glue, Tone and Width scale those settings. */
  function fxClone(f) { return JSON.parse(JSON.stringify(f)); }
  // Old settings (multiband compressor + spatial enhancer) carry over: either one on turns the Fixer on.
  function fxMigrate(s) {
    const d = fxClone(E.FX_DEFAULT);
    if (s && s.fx && typeof s.fx === 'object') {
      const f = { ...d, ...s.fx };
      f.xover = Array.isArray(s.fx.xover) && s.fx.xover.length === 3 ? s.fx.xover.map(Number) : d.xover;
      f.bands = d.bands.map((b, i) => ({ ...b, ...((Array.isArray(s.fx.bands) && s.fx.bands[i]) || {}) }));
      return f;
    }
    if (!s) return d;
    if (s.mbOn || s.spatialOn) {
      d.on = true;
      d.glue = s.mbOn ? clamp((+s.mbAmount || 1) / 2, 0, 1) : 0;
      d.width = s.spatialOn ? clamp(+s.width || 1, 0, 2) : 1;
    }
    if (s.bassCentre === false) d.bassCentre = false;
    return d;
  }
  // Turning a Fixer knob while it's off would change nothing you can hear, so it switches the Fixer on (and says so).
  function fxWake(k) {
    if (S.settings.fx.on || k === 'on' || k === 'lufs') return;
    S.settings.fx.on = true; const cb = $('fxOn'); if (cb) cb.checked = true; const box = $('afx'); if (box) box.classList.remove('off');
    toast('Audio Fixer turned on, so you can hear the change. Untick On to turn it off.', 5000);
  }
  const fxSet = (k, v) => { fxWake(k); S.settings.fx[k] = v; applySettings(); saveSettings(); if (FX_PRESET_KEYS.includes(k)) fxPresetSync(); };
  // Suggested presets: starting points for the simple-view knobs. The detailed band settings, crossovers,
  // volume and ceiling are left as they are (Glue, Tone and Width scale the bands).
  const FX_PRESET_KEYS = ['weight', 'air', 'depth', 'glue', 'tone', 'width', 'clean', 'smooth', 'level'];
  const FX_PRESETS = [
    { id: 'recital', name: 'Dance recital (all-round)', desc: 'A bit of everything: fuller bass, a touch of air, even levels', v: [0.2, 0.25, 0.25, 0.5, 0, 1.1, 0.3, 0.2, 0.4] },
    { id: 'gentle', name: 'Gentle polish', desc: 'Light touch for music that already sounds good', v: [0.1, 0.15, 0.1, 0.3, 0, 1.05, 0.15, 0.1, 0.2] },
    { id: 'small', name: 'Small speakers / portable PA', desc: 'Depth makes the bass heard on speakers that can\'t go low; no sub octave', v: [0, 0.2, 0.6, 0.55, 0.1, 1, 0.3, 0.25, 0.4] },
    { id: 'subs', name: 'Big PA with subwoofers', desc: 'Weight\'s sub octave for speakers that reach 40 Hz', v: [0.35, 0.25, 0.1, 0.5, 0, 1.15, 0.3, 0.2, 0.4] },
    { id: 'gym', name: 'Gym or echoey hall', desc: 'Less boom and sizzle to bounce around, narrower, cleaner', v: [0.1, 0.1, 0.25, 0.45, -0.15, 0.85, 0.5, 0.4, 0.4] },
    { id: 'outdoor', name: 'Outdoor stage', desc: 'Bass and clarity that carry in the open air', v: [0.15, 0.3, 0.45, 0.6, 0.1, 0.9, 0.4, 0.3, 0.5] },
    { id: 'hiphop', name: 'Hip hop / jazz funk', desc: 'Punchy, heavy bass and tight levels', v: [0.45, 0.3, 0.35, 0.65, 0, 1.1, 0.2, 0.2, 0.5] },
    { id: 'ballet', name: 'Ballet / lyrical', desc: 'Natural and open: little compression, wide', v: [0.1, 0.2, 0.1, 0.25, 0, 1.2, 0.2, 0.15, 0.3] },
    { id: 'tap', name: 'Tap / acro', desc: 'Keeps the taps crisp: light compression, more air', v: [0.1, 0.35, 0.15, 0.3, 0.1, 1, 0.2, 0.1, 0.3] },
    { id: 'old', name: 'Old or dull recordings', desc: 'Brings back the top and bottom of tired tracks', v: [0.25, 0.45, 0.3, 0.6, 0.25, 1.1, 0.45, 0.3, 0.6] },
    { id: 'speech', name: 'Announcements & speech', desc: 'Clear voice: no bass extras, narrow, cleaned up', v: [0, 0.1, 0, 0.55, 0.05, 0.6, 0.6, 0.45, 0.6] },
    { id: 'none', name: 'No enhancement (defaults)', desc: 'The Fixer\'s defaults: no Weight, Air or Depth', v: null }
  ];
  const fxPresetVals = p => p.v ? Object.fromEntries(FX_PRESET_KEYS.map((k, i) => [k, p.v[i]])) : Object.fromEntries(FX_PRESET_KEYS.map(k => [k, E.FX_DEFAULT[k]]));
  const fxPresetNow = () => FX_PRESETS.find(p => { const v = fxPresetVals(p); return FX_PRESET_KEYS.every(k => Math.abs((+S.settings.fx[k] || 0) - v[k]) < 0.006); });
  function fxPresetSync() {
    const sel = $('fxPreset'); if (!sel) return;
    const p = fxPresetNow();
    if (!sel.options.length || sel.dataset.n !== String(FX_PRESETS.length)) {
      sel.replaceChildren(h('option', { value: '' }, 'Custom'), ...FX_PRESETS.map(q => h('option', { value: q.id, title: q.desc }, q.name)));
      sel.dataset.n = String(FX_PRESETS.length);
    }
    sel.value = p ? p.id : ''; sel.options[0].textContent = p ? 'Custom' : 'Custom (your settings)';
    sel.title = p ? p.desc : 'Your own settings. Pick a preset as a starting point.';
  }
  function fxPresetApply(id) {
    const p = FX_PRESETS.find(q => q.id === id); if (!p) return;
    Object.assign(S.settings.fx, fxPresetVals(p)); if (p.v) S.settings.fx.on = true;
    applySettings(); saveSettings(); fxRender();
    toast(`Audio Fixer preset: ${p.name}. ${p.desc}. Adjust the knobs to taste.`, 5000);
  }
  const fxBandSet = (i, k, v) => { fxWake(k); S.settings.fx.bands[i][k] = v; applySettings(); saveSettings(); };
  const fxPct = v => `${Math.round(v * 100)}%`;
  const fxHz = v => v >= 1000 ? `${(v / 1000).toFixed(1)}k Hz` : `${Math.round(v)} Hz`;
  // A knob like the plugin's: a ring of ticks (dark up to the value), a navy body and a white pointer.
  // Drag up/down (Shift for fine), wheel, arrow keys, Home/End, double-click for the default.
  function fxKnob(o) {
    const NS = 'http://www.w3.org/2000/svg', N = o.big ? 41 : 31, R = 50;
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('class', 'afx-dial');
    const ticks = [];
    for (let i = 0; i < N; i++) {
      const a = (-135 + 270 * i / (N - 1)) * Math.PI / 180, l = document.createElementNS(NS, 'line');
      const r1 = R - 2, r2 = R - (o.big ? 9 : 10);
      l.setAttribute('x1', 50 + Math.sin(a) * r1); l.setAttribute('y1', 50 - Math.cos(a) * r1);
      l.setAttribute('x2', 50 + Math.sin(a) * r2); l.setAttribute('y2', 50 - Math.cos(a) * r2);
      l.setAttribute('class', 'tk'); svg.append(l); ticks.push(l);
    }
    const body = document.createElementNS(NS, 'circle'); body.setAttribute('cx', 50); body.setAttribute('cy', 50); body.setAttribute('r', 34); body.setAttribute('class', 'bd');
    const disk = document.createElementNS(NS, 'circle'); disk.setAttribute('cx', 47.5); disk.setAttribute('cy', 46.5); disk.setAttribute('r', 27); disk.setAttribute('class', 'dk');
    const ptr = document.createElementNS(NS, 'line'); ptr.setAttribute('x1', 50); ptr.setAttribute('y1', o.big ? 29 : 37); ptr.setAttribute('x2', 50); ptr.setAttribute('y2', 21); ptr.setAttribute('class', 'pt');
    svg.append(body, disk, ptr);
    const val = h('span', { class: 'afx-val' }), cen = o.big ? h('span', { class: 'afx-cen' }) : null;
    const dial = h('div', { class: 'afx-knob', tabindex: '0', role: 'slider', 'aria-label': o.label, 'aria-valuemin': String(o.min), 'aria-valuemax': String(o.max), title: o.desc ? `${o.desc}. Drag, scroll or use the arrow keys; double-click for the default.` : 'Drag, scroll or use the arrow keys; double-click for the default.' }, svg);
    if (cen) dial.append(cen);
    const el = h('div', { class: `afx-k${o.big ? ' big' : ''}${o.cls ? ' ' + o.cls : ''}`, 'data-k': o.key || '' },
      o.ends ? h('div', { class: 'afx-ends' }, h('span', null, o.ends[0]), h('span', null, o.ends[1])) : null,
      dial, h('div', { class: 'afx-name' }, h('b', null, o.label), ' ', val), o.desc ? h('div', { class: 'afx-desc' }, o.desc) : null);
    const step = o.step || (o.max - o.min) / 100, snap = v => clamp(Math.round(v / step) * step, o.min, o.max);
    const pos = v => (v - o.min) / (o.max - o.min);
    function refresh() {
      const v = o.get(), p = pos(v), on = Math.round(p * (N - 1)), mid = o.bipolar ? Math.round((N - 1) / 2) : -1;
      ticks.forEach((t, i) => {
        const lit = o.bipolar ? (on >= mid ? i >= mid && i <= on : i <= mid && i >= on) : i <= on;
        t.classList.toggle('on', lit); t.classList.toggle('zero', o.zeroAt != null && i === Math.round(pos(o.zeroAt) * (N - 1)));
      });
      ptr.setAttribute('transform', `rotate(${-135 + 270 * p} 50 50)`);
      const txt = o.fmt(v); val.textContent = txt; if (cen) cen.textContent = txt;
      dial.setAttribute('aria-valuenow', String(+v.toFixed(4))); dial.setAttribute('aria-valuetext', txt);
    }
    const setv = v => { v = snap(v); if (Math.abs(v - o.get()) < 1e-9) return; o.set(+v.toFixed(6)); refresh(); };
    let drag = null;
    dial.addEventListener('pointerdown', e => { if (e.button) return; dial.focus(); drag = { y: e.clientY, v: o.get() }; dial.setPointerCapture(e.pointerId); el.classList.add('drag'); e.preventDefault(); });
    dial.addEventListener('pointermove', e => { if (!drag) return; const span = o.max - o.min; setv(drag.v + (drag.y - e.clientY) / (e.shiftKey ? 800 : 180) * span); });
    const end = () => { drag = null; el.classList.remove('drag'); };
    dial.addEventListener('pointerup', end); dial.addEventListener('pointercancel', end);
    dial.addEventListener('wheel', e => { e.preventDefault(); setv(o.get() + (e.deltaY < 0 ? step : -step) * (e.shiftKey ? 1 : 2)); }, { passive: false });
    dial.addEventListener('dblclick', () => { o.set(o.def); refresh(); });
    dial.addEventListener('keydown', e => {
      const k = e.key, big = (o.max - o.min) / 10;
      const nv = k === 'ArrowUp' || k === 'ArrowRight' ? o.get() + step : k === 'ArrowDown' || k === 'ArrowLeft' ? o.get() - step
        : k === 'PageUp' ? o.get() + big : k === 'PageDown' ? o.get() - big : k === 'Home' ? o.min : k === 'End' ? o.max : null;
      if (nv == null) return; e.preventDefault(); e.stopPropagation(); setv(nv);
    });
    refresh();
    return { el, refresh, dial };
  }
  const FX_BANDS = [{ name: 'Lows', c: '#b266ff' }, { name: 'Low mids', c: '#4d7cff' }, { name: 'High mids', c: '#22d3b0' }, { name: 'Highs', c: '#ffc23d' }];
  function fxRanges() { const x = S.settings.fx.xover; return [[20, x[0]], [x[0], x[1]], [x[1], x[2]], [x[2], 20000]]; }
  function fxRender() {
    const box = $('afx'); if (!box) return;
    const f = S.settings.fx; fx.knobs = {}; FxArt.clear('sound');
    $('fxOn').checked = !!f.on; box.classList.toggle('off', !f.on);
    fxPresetSync(); $('fxPreset').onchange = safe(() => { if ($('fxPreset').value) fxPresetApply($('fxPreset').value); else fxPresetSync(); });
    $('fxOn').onchange = safe(() => { fxSet('on', $('fxOn').checked); box.classList.toggle('off', !f.on); });
    // simple view: the SI Music Editor's tiles (kit si-fx.js), a moving picture of what each one does over its fader
    const fv = k => () => S.settings.fx[k], fs = k => v => fxSet(k, v);
    const T = (key, art, o) => (fx.knobs[key] = SIFx.tile({ key, art, ...o }));
    $('afxRow').replaceChildren(
      T('weight', 'fixer.sub_amt', { label: 'Weight', desc: 'Deepens and fills out your bass: an octave below plus its harmonics', min: 0, max: 1, step: 0.01, def: 0, get: fv('weight'), set: fs('weight'), fmt: fxPct }).el,
      T('air', 'fixer.air_amt', { label: 'Air', desc: 'An octave up, an exciter and a gentle lift from 6 kHz', min: 0, max: 1, step: 0.01, def: 0, get: fv('air'), set: fs('air'), fmt: fxPct }).el,
      T('glue', 'fixer.glue', { label: 'Glue', desc: 'Evens out loud and quiet parts', min: 0, max: 1, step: 0.01, def: 0.5, get: fv('glue'), set: fs('glue'), fmt: fxPct }).el,
      T('tone', 'fixer.tone', { label: 'Tone', desc: 'Tilts the overall balance', ends: ['Darker', 'Brighter'], min: -1, max: 1, step: 0.02, def: 0, get: fv('tone'), set: fs('tone'), fmt: v => Math.abs(v) < 0.01 ? 'even' : `${v > 0 ? '+' : '−'}${(Math.abs(v) * 4).toFixed(1)} dB` }).el,
      T('width', 'fixer.width', { label: 'Width', desc: 'Spreads the stereo image', min: 0, max: 2, step: 0.01, def: 1, zeroAt: 0, get: fv('width'), set: fs('width'), fmt: v => v === 0 ? 'mono' : fxPct(v) }).el,
      T('depth', 'fixer.depth', { label: 'Depth', desc: 'Deeper bass on small speakers', min: 0, max: 1, step: 0.01, def: 0, get: fv('depth'), set: fs('depth'), fmt: fxPct }).el,
      T('volume', 'fixer.output', { label: 'Volume', desc: 'The master level. Peaks are held under the ceiling', min: -30, max: 12, step: 0.5, def: 0, zeroAt: -30, get: () => S.settings.masterDb, set: v => { S.settings.masterDb = v; applySettings(); saveSettings(); }, fmt: dbTxt }).el);
    // Live tools: Clean, Smooth, Level and the loudness Level aims for, with the loudness right now
    $('afxLive').replaceChildren(h('h4', null, 'Live tools', h('small', null, 'No delay. Each does nothing at 0%.'), h('small', { class: 'afx-lufs', id: 'fxLufsNow', title: 'Loudness right now (after the rider)' }, '')),
      T('clean', 'fixer.clean', { label: 'Clean', desc: 'Removes rumble, hum and room noise', min: 0, max: 1, step: 0.01, def: 0, get: fv('clean'), set: fs('clean'), fmt: fxPct }).el,
      T('smooth', 'fixer.smooth', { label: 'Smooth', desc: 'Softens harsh S sounds', min: 0, max: 1, step: 0.01, def: 0, get: fv('smooth'), set: fs('smooth'), fmt: fxPct }).el,
      T('level', 'fixer.level', { label: 'Level', desc: 'Keeps your loudness on target', min: 0, max: 1, step: 0.01, def: 0, get: fv('level'), set: fs('level'), fmt: fxPct }).el,
      T('lufs', 'fixer.lvl_tgt', { label: 'Level target', desc: 'The loudness Level aims for', options: [-14, -16, -18, -23].map(v => [v, `${v} LUFS`]), get: () => +f.lufs || -16, set: v => fxSet('lufs', +v) }).el);
    { const sel = fx.knobs.lufs.input; sel.id = 'fxLufs'; }
    // detailed view
    const cols = S.settings.fx.bands.map((b, i) => {
      const g = k => () => S.settings.fx.bands[i][k], st = k => v => fxBandSet(i, k, v), d = E.FX_DEFAULT.bands[i];
      const gr = h('div', { class: 'afx-gr', title: 'How much this band is being turned down right now' }, h('i'), h('span', null, '0.0 dB'));
      return h('div', { class: 'afx-band', style: `--bc:${FX_BANDS[i].c}` }, h('h4', null, FX_BANDS[i].name, h('small', { 'data-range': i })), gr,
        h('div', { class: 'afx-grid' },
          fxKnob({ label: 'Threshold', min: -60, max: 0, step: 0.5, def: d.thr, get: g('thr'), set: st('thr'), fmt: v => `${v} dB` }).el,
          fxKnob({ label: 'Ratio', min: 1, max: 20, step: 0.1, def: d.ratio, get: g('ratio'), set: st('ratio'), fmt: v => `${v.toFixed(1)}:1` }).el,
          fxKnob({ label: 'Attack', min: 0.5, max: 100, step: 0.5, def: d.att, get: g('att'), set: st('att'), fmt: v => `${v} ms` }).el,
          fxKnob({ label: 'Release', min: 10, max: 1000, step: 5, def: d.rel, get: g('rel'), set: st('rel'), fmt: v => `${v} ms` }).el,
          fxKnob({ label: 'Gain', min: -12, max: 12, step: 0.5, def: d.gain, bipolar: true, get: g('gain'), set: st('gain'), fmt: dbTxt }).el,
          fxKnob({ label: 'Width', min: 0, max: 2, step: 0.01, def: d.width, zeroAt: 1, get: g('width'), set: st('width'), fmt: fxPct }).el));
    });
    const xo = (i, lo, hi) => fxKnob({ label: `Crossover ${i + 1}`, min: lo, max: hi, step: lo < 200 ? 1 : 10, def: E.FX_DEFAULT.xover[i], get: () => S.settings.fx.xover[i], set: v => { S.settings.fx.xover[i] = v; applySettings(); saveSettings(); fxRanges(); fxRangeText(); }, fmt: fxHz }).el;
    $('afxBands').replaceChildren(...cols);
    $('afxMore').replaceChildren(xo(0, 40, 500), xo(1, 300, 4000), xo(2, 2000, 14000),
      fxKnob({ label: 'Weight from', desc: 'Bass below this makes the sub octave and the harmonics (Weight and Depth)', min: 50, max: 250, step: 1, def: 120, get: () => S.settings.fx.weightSrc, set: fs('weightSrc'), fmt: fxHz }).el,
      fxKnob({ label: 'Air from', desc: 'Highs above this make the octave up and the exciter', min: 2000, max: 10000, step: 50, def: 5000, get: () => S.settings.fx.airSrc, set: fs('airSrc'), fmt: fxHz }).el,
      fxKnob({ label: 'Ceiling', desc: 'The safety limiter', min: -9, max: 0, step: 0.5, def: -1.5, get: () => S.settings.ceiling, set: v => { S.settings.ceiling = v; applySettings(); saveSettings(); }, fmt: v => `${v} dBFS` }).el);
    const humSel = h('select', { id: 'fxHum', 'aria-label': 'Hum' }, ...[['0', 'Off'], ['50', '50 Hz'], ['60', '60 Hz']].map(([v, t]) => h('option', { value: v, selected: String(f.hum || 0) === v }, t)));
    humSel.onchange = safe(() => fxSet('hum', +humSel.value));
    $('afxLiveMore').replaceChildren(
      fxKnob({ label: 'Low cut', desc: 'Rumble below this goes (Clean)', min: 20, max: 200, step: 1, def: 80, get: () => S.settings.fx.lowCut, set: fs('lowCut'), fmt: fxHz }).el,
      h('div', { class: 'afx-pick' }, h('b', null, 'Hum'), humSel, h('span', null, 'Mains hum and its harmonics (Clean)')),
      fxKnob({ label: 'Gate opens', desc: 'Quieter than this is room noise', min: -80, max: -20, step: 1, def: -50, get: () => S.settings.fx.gateThr, set: fs('gateThr'), fmt: v => `${v} dB` }).el,
      fxKnob({ label: 'Gate closes', desc: 'How fast the noise fades out', min: 20, max: 1000, step: 5, def: 150, get: () => S.settings.fx.gateRel, set: fs('gateRel'), fmt: v => `${v} ms` }).el,
      fxKnob({ label: 'S sounds', desc: 'Where the S sounds sit (Smooth)', min: 3000, max: 10000, step: 100, def: 6500, get: () => S.settings.fx.deFreq, set: fs('deFreq'), fmt: fxHz }).el,
      fxKnob({ label: 'Level speed', desc: 'How quickly Level rides', min: 0.5, max: 10, step: 0.5, def: 3, get: () => S.settings.fx.levelSpeed, set: fs('levelSpeed'), fmt: v => `${v} s` }).el);
    verbRender();
    fxModRender();
    $('afxRoomCal').onclick = () => rqOpenMeasure();
    $('afxRoomEq').onclick = () => showPane('tone');
    $('vbRoomState').textContent = rqStateText();
    $('fxBassC').checked = f.bassCentre !== false; $('fxBassC').onchange = safe(() => fxSet('bassCentre', $('fxBassC').checked));
    $('fxReset').onclick = safe(async () => {
      if (!(await ask('Put every Audio Fixer setting back to its default?\n\nIt stays on or off as it is now; the volume and ceiling are left alone.', 'Reset'))) return;
      const was = !!S.settings.fx.on; S.settings.fx = { ...fxClone(E.FX_DEFAULT), on: was }; applySettings(); saveSettings(); fxRender(); toast('Audio Fixer reset.');
    });
    document.querySelectorAll('#afx .afx-seg button').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.view === fx.view));
      b.onclick = () => { fx.view = b.dataset.view; fxRender(); };
    });
    $('afxSimple').hidden = fx.view !== 'simple'; $('afxDetail').hidden = fx.view !== 'detailed';
    fxRangeText(); fxLoop();
  }
  function fxRangeText() {
    const r = fxRanges(), t = ([a, b]) => `${a >= 1000 ? (a / 1000).toFixed(1) + 'k' : Math.round(a)} to ${b >= 1000 ? (b / 1000).toFixed(1) + 'k' : Math.round(b)} Hz`;
    document.querySelectorAll('#afx [data-range]').forEach(el => { el.textContent = t(r[+el.dataset.range]); });
    fx.rangeTxt = r.map(t);
  }
  // The picture: one pill per band. Its height is the band's level, its width the stereo width, and a lid
  // comes down on top while that band is compressing. Runs only while the panel is on screen.
  function fxLoop() {
    if (fx.raf) return;
    const tick = () => {
      fx.raf = 0;
      const cv = $('fxVis');
      if (!cv || !$('dlgSettings').open || $('afx').closest('[hidden]')) return;
      fx.raf = requestAnimationFrame(tick);
      const now = performance.now(); if (now - (fx.last || 0) < 33) return; fx.last = now;
      fxDraw(cv);
      FxArt.frame(now, S.live.state === 'playing' ? SIFx.liveFrom((fx.lastBands || []).map(b => b.level)) : null);
    };
    fx.raf = requestAnimationFrame(tick);
  }
  function fxDraw(cv) {
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth || 600, H = cv.clientHeight || 200, vis = !!cv.clientWidth;
    if (vis && cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const c = vis ? cv.getContext('2d') : document.createElement('canvas').getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    const on = S.settings.fx.on, bands = E.fxBands(); fx.lastBands = bands;
    const smooth = fx.sm || (fx.sm = bands.map(() => ({ l: 0, w: 0, g: 0 })));
    const base = H - 30, cw = W / 4; let loud = false;
    c.strokeStyle = 'rgba(255,255,255,.18)'; c.lineWidth = 1; c.beginPath(); c.moveTo(10, base + 0.5); c.lineTo(W - 10, base + 0.5); c.stroke();
    bands.forEach((b, i) => {
      const s = smooth[i], lv = on ? clamp((b.level + 60) / 60, 0, 1) : 0; if (lv > 0.02) loud = true;
      s.l += (lv - s.l) * 0.35; s.w += ((on ? b.width : 0) - s.w) * 0.2; s.g += ((on ? b.gr : 0) - s.g) * 0.3;
      const x = cw * i + cw / 2, hgt = 16 + s.l * (base - 40), wd = Math.min(cw - 14, 40 + s.w * (cw - 50) * 1.6);
      const col = FX_BANDS[i].c;
      c.fillStyle = col; c.globalAlpha = on ? 0.9 : 0.35;
      const r = Math.min(wd / 2, 8), top = base - hgt - 2;
      c.beginPath(); c.roundRect(x - wd / 2, top, wd, hgt, r); c.fill(); c.globalAlpha = 1;
      if (s.g < -0.3) { // the lid
        const drop = clamp(-s.g / 12, 0, 1) * 10;
        c.fillStyle = '#f1eeff'; c.beginPath(); c.roundRect(x - wd / 2 - 4, top - 7 + drop, wd + 8, 4, 2); c.fill();
      }
      c.fillStyle = '#f1eeff'; c.font = '600 12px "Bai Jamjuree", system-ui'; c.textAlign = 'center';
      c.fillText(FX_BANDS[i].name, x, base + 15);
      c.fillStyle = '#bebae2'; c.font = '10px "Bai Jamjuree", system-ui'; c.fillText((fx.rangeTxt || [])[i] || '', x, base + 26);
    });
    $('fxSilent').textContent = !on ? 'Off' : loud ? '' : 'Output silent';
    const ls = E.liveStats, ln = $('fxLufsNow');
    if (ln) ln.textContent = ls.inLufs > -60 ? `now ${ls.lufs.toFixed(1)} LUFS${on && S.settings.fx.level > 0 ? ` (${ls.rider >= 0 ? '+' : ''}${ls.rider.toFixed(1)} dB)` : ''}` : 'now silent';
    verbDraw();
    document.querySelectorAll('#afx .afx-gr').forEach((g, i) => {
      const v = on && bands[i] ? bands[i].gr : 0; g.querySelector('i').style.width = `${clamp(-v / 12, 0, 1) * 100}%`; g.querySelector('span').textContent = `${v > -0.05 ? '0.0' : v.toFixed(1)} dB`;
    });
  }

  // Which versions of the effects are running, with a check for newer ones and the Effects folder
  const fxVersions = () => E.effects().map(e => `${e.name} ${e.version || '(not loaded)'}`).join(', ');
  function fxModRender() {
    const el = $('fxModInfo'); if (!el) return;
    el.textContent = E.effects().map(e => e.error ? `${e.name}: ${e.error}` : `${e.name} ${e.version}${e.source === 'added' ? ' (updated)' : ''}`).join(', ');
    $('fxModCheck').onclick = safe(() => checkEffects(true));
    $('fxModFolder').onclick = safe(() => desk.fxFolder());
  }

  /* ---------- Mid Verb (on the Audio Fixer page) ---------- */
  const VB_MIN = 20, VB_MAX = 20000, vbX = (f, W) => 12 + (W - 24) * Math.log(f / VB_MIN) / Math.log(VB_MAX / VB_MIN), vbF = (x, W) => VB_MIN * Math.pow(VB_MAX / VB_MIN, clamp((x - 12) / (W - 24), 0, 1));
  const vbSet = (k, v) => { S.settings.verb[k] = v; applySettings(); saveSettings(); };
  function verbRender() {
    const box = $('averb'); if (!box) return;
    const v = S.settings.verb; box.classList.toggle('off', !v.on);
    $('vbOn').checked = !!v.on; $('vbOn').onchange = safe(() => { vbSet('on', $('vbOn').checked); box.classList.toggle('off', !S.settings.verb.on); });
    const g = k => () => S.settings.verb[k], st = k => val => vbSet(k, val);
    fx.vknobs = {};
    const VK = (key, art, o) => (fx.vknobs[key] = SIFx.tile({ key, art, ...o })).el;
    $('averbKnobs').replaceChildren(
      VK('mix', 'verb.mix', { label: 'Mix', desc: 'How much reverb you hear', min: 0, max: 1, step: 0.01, def: 0.2, get: g('mix'), set: st('mix'), fmt: fxPct }),
      VK('length', 'verb.length', { label: 'Length', desc: 'How long it rings out', min: 0.3, max: 10, step: 0.1, def: 1.8, get: g('length'), set: st('length'), fmt: val => `${val.toFixed(1)} s` }),
      VK('predelay', 'verb.predelay', { label: 'Pre-delay', desc: 'The gap before it starts', min: 0, max: 200, step: 1, def: 20, get: g('predelay'), set: st('predelay'), fmt: val => `${val} ms` }),
      VK('width', 'verb.width', { label: 'Width', desc: 'Stereo spread of the reverb', min: 0, max: 1.5, step: 0.01, def: 1, get: g('width'), set: st('width'), fmt: fxPct }),
      VK('lo', 'verb.lowcut', { label: 'Low cut', desc: 'Keeps the bass out of the reverb', log: true, min: 100, max: 1000, step: 1, def: E.VERB_DEFAULT.lo, get: g('lo'), set: st('lo'), fmt: fxHz }),
      VK('hi', 'verb.highcut', { label: 'High cut', desc: 'Darker or brighter reverb', log: true, min: 2000, max: 12000, step: 10, def: E.VERB_DEFAULT.hi, get: g('hi'), set: st('hi'), fmt: fxHz }));
    const cv = $('vbBand');
    if (cv && !cv._wired) {
      cv._wired = true; cv.tabIndex = 0;
      let drag = null;
      const which = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, W = r.width, v2 = S.settings.verb; return Math.abs(x - vbX(v2.lo, W)) <= Math.abs(x - vbX(v2.hi, W)) ? 'lo' : 'hi'; };
      const setF = (k, f) => { const v2 = S.settings.verb; f = k === 'lo' ? clamp(f, 100, 1000) : clamp(f, 2000, 12000); vbSet(k, Math.round(f)); };
      cv.addEventListener('pointerdown', e => { drag = which(e); fx.vbFocus = drag; cv.setPointerCapture(e.pointerId); cv.focus(); e.preventDefault(); });
      cv.addEventListener('pointermove', e => { if (!drag) return; const r = cv.getBoundingClientRect(); setF(drag, vbF(e.clientX - r.left, r.width)); });
      const end = () => { drag = null; }; cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
      cv.addEventListener('dblclick', e => { const k = which(e); vbSet(k, E.VERB_DEFAULT[k]); });
      cv.addEventListener('wheel', e => { e.preventDefault(); const k = which(e); setF(k, S.settings.verb[k] * Math.pow(2, (e.deltaY < 0 ? 1 : -1) / 12)); }, { passive: false });
      cv.addEventListener('keydown', e => { // Tab moves between the handles; arrows nudge a semitone (an octave with Shift)
        const k = fx.vbFocus || 'lo', st2 = e.shiftKey ? 12 : 1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') setF(k, S.settings.verb[k] * Math.pow(2, st2 / 12));
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') setF(k, S.settings.verb[k] * Math.pow(2, -st2 / 12));
        else if (e.key === 'Home') fx.vbFocus = 'lo'; else if (e.key === 'End') fx.vbFocus = 'hi'; else return;
        e.preventDefault(); e.stopPropagation();
      });
    }
    verbDraw();
  }
  const vbHz = f => f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${Math.round(f)}`;
  function verbDraw() {
    const cv = $('vbBand'); if (!cv) return;
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    const v = S.settings.verb, x1 = vbX(v.lo, W), x2 = vbX(v.hi, W), base = H - 18, top = 8;
    // the band: flat between the handles, rolling off 24 dB/octave outside (drawn to −24 dB)
    const yOf = f => { const o = f < v.lo ? Math.log2(v.lo / f) : f > v.hi ? Math.log2(f / v.hi) : 0; return top + clamp(o, 0, 1) * (base - top); };
    c.beginPath(); c.moveTo(12, base);
    for (let x = 12; x <= W - 12; x += 2) c.lineTo(x, yOf(vbF(x, W)));
    c.lineTo(W - 12, base); c.closePath();
    c.fillStyle = v.on ? 'rgba(155,92,255,.35)' : 'rgba(255,255,255,.08)'; c.fill();
    c.strokeStyle = v.on ? '#9b5cff' : 'rgba(255,255,255,.35)'; c.lineWidth = 2; c.beginPath();
    for (let x = 12; x <= W - 12; x += 2) { const y = yOf(vbF(x, W)); x === 12 ? c.moveTo(x, y) : c.lineTo(x, y); } c.stroke();
    c.fillStyle = '#bebae2'; c.font = '10px "Bai Jamjuree", system-ui'; c.textAlign = 'center';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) c.fillText(vbHz(f), vbX(f, W), H - 4);
    for (const [k, x] of [['lo', x1], ['hi', x2]]) {
      c.fillStyle = '#504992'; c.fillRect(x - 1, top - 2, 2, base - top + 2);
      c.beginPath(); c.arc(x, top + (base - top) / 2, 9, 0, Math.PI * 2); c.fill();
      if (document.activeElement === cv && (fx.vbFocus || 'lo') === k) { c.strokeStyle = '#e848c8'; c.lineWidth = 3; c.stroke(); }
      c.fillStyle = '#fff'; c.font = '600 11px "Bai Jamjuree", system-ui'; c.fillText(vbHz(v[k]), x, top + (base - top) / 2 - 14 < top + 10 ? top + 10 : top + (base - top) / 2 - 14);
    }
    const lv = E.verbLevel(), out = $('vbLvl'); if (out) out.textContent = !v.on ? 'Off' : lv > -70 ? `Reverb ${lv.toFixed(1)} dB` : 'Reverb silent';
  }

  /* ---------- master volume on the main page ---------- */
  const dbTxt = v => `${v > 0 ? '+' : ''}${v} dB`;
  function syncMaster() {
    const el = $('mMaster'); if (!el) return;
    if (document.activeElement !== el) el.value = S.settings.masterDb;
    $('mMasterTxt').textContent = dbTxt(S.settings.masterDb);
    if ($('dlgSettings').open && $('sMaster')) { $('sMaster').value = S.settings.masterDb; $('sMasterTxt').textContent = dbTxt(S.settings.masterDb); }
    if (fx.knobs.volume) fx.knobs.volume.refresh();
  }
  {
    const el = $('mMaster');
    el.closest('.rangebox').append(h('span', { class: 'recmark', style: `left:calc(${30 / 42} * (100% - 16px) + 8px)`, title: 'Recommended: 0 dB, with the PA set to the right level' }, '▲'));
    on(el, 'input', () => { S.settings.masterDb = +el.value; applySettings(); saveSettings(); });
    on(el, 'change', () => el.blur()); // so Space goes back to being GO
    on(el, 'dblclick', () => { S.settings.masterDb = 0; el.value = 0; applySettings(); saveSettings(); toast('Master back to 0 dB.'); });
    on('fLevel', 'change', e => e.target.blur());
  }

  /* ---------- Launchpad (USB pad controller) ---------- */
  const lp = window.Launchpad({
    enabled: () => S.settings.lpOn !== false,
    live: () => S.live, tracks: () => enabled(), hots: () => S.show.hotCues, hotPlaying: id => E.hotPlaying(id),
    filler: () => ({ has: S.show.filler.some(t => !t.missing), playing: fillerState.playing && !fillerState.fading }),
    fireHot: i => fireHot(i), cueNext: id => cueNext(id),
    fillerToggle: () => fillerState.playing && !fillerState.fading ? fillerFadeOut(3) : fillerPlay(), fillerNext: () => fillerState.playing ? fillerNext() : fillerPlay(),
    master: d => { S.settings.masterDb = clamp((+S.settings.masterDb || 0) + d, -30, 12); applySettings(); saveSettings(); syncMaster(); toast(`Master ${dbTxt(S.settings.masterDb)}`, 1200); },
    go: () => go(), fadeToNext: () => fadeToNext(), pause: () => pause(), restart: () => restart(), fadeOut: () => fadeOut(), stop: () => stopNow(true),
    toast: (m, ms) => toast(m, ms), log: (...a) => log(...a), changed: () => renderLp(),
    beatOn: () => !!S.settings.lpBeat, beatToggle: () => lpBeatToggle(), beatFlux: () => E.beatFlux(), onBeat: hit => { const b = $('bLp'); if (b) b.classList.toggle('beat', hit); }
  });
  function renderLp() {
    if ($('lpStatus')) $('lpStatus').textContent = S.settings.lpOn === false ? 'Off. The Launchpad is left alone.' : lp.status;
    if ($('sLpOn')) $('sLpOn').checked = S.settings.lpOn !== false;
    if ($('lpDiag')) { const d = S.settings.lpOn === false ? [] : lp.diag(); $('lpDiag').replaceChildren(...d.map(t => { const e = document.createElement('div'); e.textContent = t; return e; })); $('lpDiag').hidden = !d.length; }
    // top bar: shows once a Launchpad has been plugged in; click for the beat light show
    const b = $('bLp'); if (!b) return;
    const on = S.settings.lpOn !== false, here = lp.devices.length > 0, beat = !!S.settings.lpBeat;
    b.hidden = !on || !(here || lp.seen);
    b.setAttribute('aria-pressed', String(beat && here));
    $('lpDot').className = 'dot ' + (here ? 'ok' : 'bad');
    $('lpText').textContent = !here ? 'Launchpad unplugged' : beat ? 'Launchpad: beat' : 'Launchpad';
    b.title = !here ? 'The Launchpad was unplugged. Plug it back in and it carries on.' : beat ? `${lp.devices.join(' and ')} connected. The pads flash and pulse to the beat while music plays. Click to go back to plain lights.` : `${lp.devices.join(' and ')} connected. Click to make the pads flash and pulse to the beat of the music.`;
    if (!beat || !here) b.classList.remove('beat');
  }
  function lpBeatToggle() {
    S.settings.lpBeat = !S.settings.lpBeat; saveSettings(); lp.draw(); renderLp();
    const playing = S.live.state === 'playing';
    toast(S.settings.lpBeat ? (playing ? 'Launchpad: the pads follow the beat.' : 'Launchpad: the pads will follow the beat when the music plays.') : 'Launchpad: plain lights again.', 2500);
  }
  on('bLp', 'click', () => { if (lp.devices.length) lpBeatToggle(); else toast('The Launchpad is unplugged. Plug it back in with its USB cable.', 3000); });
  on('sLpOn', 'change', () => { S.settings.lpOn = $('sLpOn').checked; saveSettings(); if (S.settings.lpOn) lp.start(); lp.draw(); renderLp(); });

  /* ---------- Stream Deck (Elgato): the Recital Show Player plugin ---------- */
  // The plugin runs in Elgato's Stream Deck app and talks to a small server in the main process (main.js). Here: what
  // it's told (sent whenever something it shows changes) and what its keys do.
  const sdS = { on: false, clients: 0, err: '', last: '' };
  function sdSnapshot() {
    const L = S.live, list = enabled(), live = L.state === 'playing' || L.state === 'paused';
    const cur = live && active && active.track ? active.track : null;
    const song = t => t ? { num: numberOf(t), title: label(t), missing: !!t.missing } : null;
    let goT = null;
    if (L.state === 'paused') goT = cur; else if (!live) { goT = byId(L.standbyId); if (!goT || !goT.enabled) goT = L.state === 'idle' ? firstTrack() : null; }
    return {
      v: 1, show: S.show.name || '', state: L.state, ready: !!goT && !sbS.following, go: song(goT), resume: L.state === 'paused',
      current: cur ? { ...song(cur), left: Math.max(0, Math.round(effEnd(cur) - active.time)), len: Math.round(effLen(cur)), pos: Math.max(0, Math.round(active.time - effStart(cur))) } : null,
      next: song(cur ? nextAfter(cur.id) : byId(L.standbyId)), cueNext: L.nextId || null,
      hots: S.show.hotCues.map(h => h ? { name: h.label || '', color: h.color || 1, playing: !!E.hotPlaying(h.id), bad: !!h.bad } : null),
      lobby: { has: S.show.filler.some(t => !t.missing), playing: !!(fillerState.playing && !fillerState.fading) },
      masterDb: Math.round((+S.settings.masterDb || 0) * 10) / 10, count: list.length, following: !!sbS.following,
      intermission: !!L.inBreak || (S.phones.intermissionEnds || 0) > Date.now(),
      cueSoon: (() => { if (L.state !== 'playing') return false; const ci = cueInfo(); return ci.nextIn != null && ci.nextIn >= 0 && ci.nextIn <= (+S.settings.cueWarn || 10); })(),
      clock: clockTxt(Date.now()), ends: (() => { const rem = list.length ? showRemaining() : 0; return rem ? clockTxt(Date.now() + rem * 1000) : ''; })()
    };
  }
  function sdPush() {
    if (!sdS.on) return;
    let st; try { st = sdSnapshot(); } catch (err) { return; }
    const j = JSON.stringify(st); if (j === sdS.last) return;
    sdS.last = j; desk.sdState(st);
  }
  setInterval(safe(sdPush), 250);
  // cue the song before or after the one standing by (or, while a song plays, the one set to play next)
  function sdCueStep(d) {
    const L = S.live, list = enabled(), live = L.state === 'playing' || L.state === 'paused';
    const from = byId(live ? (L.nextId || (nextAfter(L.currentId) || {}).id) : L.standbyId);
    let i = from ? list.indexOf(from) : -1;
    for (let k = 0; k < list.length; k++) {
      i = i < 0 ? (d > 0 ? 0 : list.length - 1) : i + d;
      if (i < 0 || i >= list.length) return toast(d > 0 ? 'That was the last song.' : 'That was the first song.', 1500);
      if (!(live && list[i].id === L.currentId)) return cueNext(list[i].id);
    }
  }
  function sdAction({ action, arg }, usb) {
    if (usb ? S.settings.sdUsbOn === false : S.settings.sdOn === false) return;
    log(usb ? 'stream deck usb' : 'stream deck', action, arg || '');
    const L = S.live;
    switch (action) {
      case 'go': return go();
      case 'fadenext': return fadeToNext();
      case 'pause': return pause();
      case 'restart': return restart();
      case 'fadeout': return fadeOut();
      case 'stop': return stopNow(true); // the plugin makes Stop a half-second hold
      case 'hot': { const i = Math.round(arg); if (i >= 0 && i < 8 && S.show.hotCues[i]) fireHot(i); return; }
      case 'lobby': return fillerState.playing && !fillerState.fading ? fillerFadeOut(3) : fillerPlay();
      case 'lobbynext': return fillerState.playing ? fillerNext() : fillerPlay();
      case 'master': { const d = clamp(+arg || 0, -6, 6); if (!d) return; S.settings.masterDb = clamp((+S.settings.masterDb || 0) + d, -30, 12); applySettings(); saveSettings(); syncMaster(); toast(`Master ${dbTxt(S.settings.masterDb)}`, 1200); return; }
      case 'cueprev': return sdCueStep(-1);
      case 'cuenext': return sdCueStep(1);
      case 'cue': { const t = enabled()[Math.round(arg) - 1]; if (!t) return toast(`There's no number ${Math.round(arg)} in the show.`, 2000); if ((L.state === 'playing' || L.state === 'paused') && t.id === L.currentId) return; return cueNext(t.id); }
    }
  }
  desk.onSdAction(a => { try { sdAction(a); } catch (err) { log('stream deck action failed', String(err)); } });
  desk.onSdStatus(st => { const was = sdS.clients; Object.assign(sdS, st); if (st.clients > was) { sdS.last = ''; sdPush(); toast('Stream Deck connected: its keys run the show.', 3000); } else if (st.clients < was && !st.clients && S.settings.sdOn !== false) toast('The Stream Deck plugin disconnected.', 3000); renderSd(); });
  function renderSd() {
    const on = S.settings.sdOn !== false;
    if ($('sSdOn')) $('sSdOn').checked = on;
    if ($('sdStatus')) $('sdStatus').textContent = !on ? 'Off. The Stream Deck plugin can\'t control the show.' : sdS.err ? `Can't listen for the Stream Deck: ${sdS.err}.` : sdS.clients ? `Stream Deck connected${sdS.clients > 1 ? ` (${sdS.clients})` : ''}: its keys run the show.` : 'Waiting for the Stream Deck. Install the plugin (button below), then drag its actions onto your keys in the Stream Deck app.';
    const usbOn = S.settings.sdUsbOn !== false, devs = usbOn ? sdu.devices : [];
    if ($('sSdUsbOn')) $('sSdUsbOn').checked = usbOn;
    if ($('sdUsbStatus')) $('sdUsbStatus').textContent = !usbOn ? 'Off. A Stream Deck plugged in is left alone.' : sdu.status;
    if ($('sSdBright')) { $('sSdBright').value = S.settings.sdBright; $('sdBrightV').textContent = `${S.settings.sdBright}%`; }
    if ($('sdHeard')) { $('sdHeard').textContent = sdS.heard ? `Last key: ${sdS.heard}` : ''; $('sdHeard').hidden = !sdS.heard; }
    renderSdLayout(devs[0]);
    const b = $('bSd'); if (b) { b.hidden = !((on && sdS.clients) || devs.length); b.title = devs.length ? `${devs.map(d => d.name).join(' and ')} connected over USB. Click for its settings.` : 'Stream Deck connected. Click for its settings.'; }
  }
  // the key layout editor, for the Stream Deck plugged in: one menu per key, laid out like the keys
  function renderSdLayout(dev) {
    const box = $('sdLayout'); if (!box) return;
    const sig = dev ? dev.id + JSON.stringify((S.settings.sdLayouts || {})[dev.id] || null) : '';
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig; box.hidden = !dev; $('sdLayoutReset').hidden = !dev;
    if (!dev) { box.replaceChildren(); return; }
    const lay = sdu.layoutOf(dev);
    box.style.gridTemplateColumns = `repeat(${dev.cols}, minmax(0, 1fr))`;
    box.replaceChildren(...lay.map((job, k) => {
      const sel = h('select', { 'aria-label': `Key ${k + 1}`, 'data-k': k }, ...sdu.JOBS.map(([v, t]) => h('option', { value: v }, t)));
      sel.value = job; return sel;
    }));
  }
  on('sdLayout', 'change', e => {
    const dev = sdu.devices[0]; if (!dev || !e.target.dataset.k) return;
    const lay = sdu.layoutOf(dev); lay[+e.target.dataset.k] = e.target.value;
    S.settings.sdLayouts = { ...(S.settings.sdLayouts || {}), [dev.id]: lay }; saveSettings(); sdu.draw(); renderSd();
  });
  on('sdLayoutReset', 'click', () => { const dev = sdu.devices[0]; if (!dev) return; const l = { ...(S.settings.sdLayouts || {}) }; delete l[dev.id]; S.settings.sdLayouts = l; saveSettings(); sdu.draw(); renderSd(); toast('The Stream Deck is back to the standard layout.', 2500); });
  on('sSdUsbOn', 'change', () => { S.settings.sdUsbOn = $('sSdUsbOn').checked; saveSettings(); if (S.settings.sdUsbOn) sdu.start(); sdu.draw(); renderSd(); });
  on('sSdBright', 'input', () => { S.settings.sdBright = clamp(+$('sSdBright').value || 70, 5, 100); saveSettings(); sdu.draw(); renderSd(); });
  on('sdFind', 'click', async () => { const okd = await sdu.find(); renderSd(); if (!okd) toast('No Stream Deck found. Check its USB cable, and quit Elgato\'s Stream Deck app if it\'s open.', 6000); });
  // a Stream Deck plugged straight in (USB): js/streamdeck-usb.js
  const sdu = window.StreamDeckUSB({
    enabled: () => S.settings.sdUsbOn !== false, snapshot: () => sdSnapshot(), brightness: () => clamp(+S.settings.sdBright || 70, 5, 100), layouts: () => S.settings.sdLayouts || {},
    action: (a, arg) => { try { sdAction({ action: a, arg }, true); } catch (err) { log('stream deck usb action failed', String(err)); } },
    heard: t => { sdS.heard = t; if ($('sdHeard')) { $('sdHeard').textContent = `Last key: ${t}`; $('sdHeard').hidden = false; } },
    toast: (m, ms) => toast(m, ms), log: (...a) => log(...a), changed: () => renderSd()
  });
  on('sSdOn', 'change', () => { S.settings.sdOn = $('sSdOn').checked; saveSettings(); desk.sdEnable(S.settings.sdOn); sdS.on = S.settings.sdOn; sdS.last = ''; renderSd(); });
  on('sdInstall', 'click', async () => {
    const r = await desk.sdInstall();
    if (r && r.ok) toast('The Stream Deck app opens the plugin: click Install there. Then find "Recital Show Player" in its list of actions.', 7000);
    else toast(`Couldn't open the plugin${r && r.error ? ` (${r.error})` : ''}. Is Elgato's Stream Deck app installed? ${r && r.file ? 'The file is in the folder that opened: double-click it.' : ''}`, 9000);
  });
  on('bSd', 'click', () => openSettings('playback'));
  function sdBoot() { sdS.on = S.settings.sdOn !== false; desk.sdEnable(sdS.on); if (S.settings.sdUsbOn !== false) sdu.start().then(renderSd).catch(() => {}); renderSd(); }

  /* ---------- use recommended sound settings ---------- */
  on('sRec', 'click', async () => {
    if (!(await ask('Set the sound settings to the recommended values?\n\nMaster level, balance and left/right trims are left as they are, because they are set for your room.', 'Use recommended'))) return;
    for (const [k, v] of Object.entries(REC)) if (!ROOM_KEYS.includes(k)) S.settings[k] = v;
    S.settings.eq = [0, 0, 0, 0, 0]; S.settings.fx = fxClone(E.FX_DEFAULT); S.settings.verb = { ...E.VERB_DEFAULT };
    applySettings(); saveSettings(); openSettings(); renderListsSoon();
    toast('Sound settings set to the recommended values.');
  });

  /* ---------- skip silence at the start and end of a song ---------- */
  function silenceBounds(t) {
    if (!t.an || !t.an.peaks) return null;
    const pk = i8FromB64(t.an.peaks), nb = pk.length / 2, dur = t.duration || t.an.duration; if (!dur || !nb) return null;
    const per = dur / nb, loud = i => Math.max(Math.abs(pk[i * 2]), Math.abs(pk[i * 2 + 1])) >= 2; // about −39 dBFS
    let a = 0; while (a < nb && !loud(a)) a++;
    if (a >= nb) return null;
    let z = nb - 1; while (z > a && !loud(z)) z--;
    const start = Math.max(0, a * per - 0.1), end = Math.min(dur, (z + 1) * per + 0.4);
    return { start: start >= 0.4 ? Math.round(start * 10) / 10 : 0, end: dur - end >= 0.6 ? Math.round(end * 10) / 10 : 0 };
  }
  function trimSilence(t, quiet) {
    const b = silenceBounds(t);
    if (!b) { if (!quiet) toast(t.an ? 'This song seems to be silent all the way through.' : 'Still measuring this song. Try again in a moment.'); return false; }
    t.startAt = b.start; t.endAt = b.end;
    changed(); renderInspector(); renderListsSoon();
    if (!quiet) toast(b.start || b.end ? `Skipping silence: starts at ${fmt(b.start, true)}${b.end ? `, ends at ${fmt(b.end, true)}` : ''}.` : 'No silence to skip at either end.');
    else if (b.start || b.end) log('skipped silence', label(t), b);
    return true;
  }
  on('iTrimSil', 'click', () => { const t = sel(); if (t) trimSilence(t); });
  on('iTrimReset', 'click', () => { const t = sel(); if (!t) return; t.startAt = 0; t.endAt = 0; changed(); renderInspector(); renderListsSoon(); toast('Playing the whole file.'); });

  /* ---------- live streaming (Streaming by StreamingIdiot) ---------- */
  const streamer = { want: false, rec: null, canvas: null, g: null, drawTimer: 0, retryTimer: 0, retries: 0, gen: 0, state: {}, startedAt: 0, dry: false, qOverride: null, encOverride: null, slowSince: 0, openedAt: 0 };
  const Q_SIZE = { 1080: [1920, 1080], 720: [1280, 720], 480: [854, 480] };
  const streamQ = () => streamer.qOverride || (Q_SIZE[S.settings.stQ] ? S.settings.stQ : '720');
  const recommendQ = up => up >= 7 ? '1080' : up >= 4 ? '720' : up >= 2.1 ? '480' : null;
  // Which video encoder the stream uses: the graphics chip's own (checked with a test encode when the app starts),
  // unless it failed this session or Settings says processor only.
  const enc = { list: null, names: null, failed: new Set(), loading: null };
  function loadEncoders(force) {
    if (enc.list && !force) return Promise.resolve(enc);
    if (enc.loading && !force) return enc.loading;
    return (enc.loading = desk.streamEncoders(!!force).then(r => { enc.list = r.list; enc.names = r.names; return enc; }).catch(err => { log('encoder check failed', String(err)); enc.list = [{ id: 'libx264', name: 'Processor (x264)' }]; return enc; }).finally(() => { enc.loading = null; renderEncoders(); }));
  }
  // Direct: the page records H.264 itself (Chromium uses the graphics chip where it can) and ffmpeg only passes it
  // on, instead of recording VP8 that ffmpeg decodes and compresses a second time. Used when this computer's
  // recorder can make H.264; if it fails at the start, the stream falls back to the two-step way below.
  const directOk = () => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/webm;codecs=h264');
  function chosenEncoder() {
    if (S.settings.stEnc === 'cpu') return 'libx264';
    if (streamer.encOverride) return streamer.encOverride;
    if (!enc.failed.has('direct') && directOk()) return 'direct';
    const ok = (enc.list || []).map(e => e.id).filter(id => !enc.failed.has(id));
    return ok[0] || 'libx264';
  }
  function renderEncoders() {
    const el = $('sStEncMsg'); if (!el) return;
    if (!enc.list) { el.textContent = 'Checking which video encoders this computer has…'; return; }
    const hw = enc.list.filter(e => e.id !== 'libx264' && !enc.failed.has(e.id));
    const direct = S.settings.stEnc !== 'cpu' && !enc.failed.has('direct') && directOk();
    el.textContent = direct ? `The stream picture is compressed once, as H.264, by the app's own recorder (on the graphics chip where it can), and sent on as it is.${hw.length ? ` If that ever fails it uses ${hw[0].name}.` : ''}`
      : hw.length ? `This computer can encode video on: ${hw.map(e => e.name).join(', ')}. ${S.settings.stEnc === 'cpu' ? 'Set to the processor only.' : `The stream uses ${hw[0].name}, which leaves the processor free for the show.`}`
      : 'No graphics-chip video encoder was found on this computer, so the processor does the work (at low priority).';
  }
  function streamHealthText() {
    const st = streamer.state || {}, hs = st.health;
    if (!streamer.want || !st.live || !hs || hs.speed == null) return '';
    const behind = streamer.slowSince && Date.now() - streamer.slowSince > 3000;
    const fps = hs.fps != null ? hs.fps : drawRate.fps;
    return `${behind ? 'Falling behind' : 'Keeping up'} ${hs.speed.toFixed(2)}× · ${Math.round(fps || 0)} fps · ${hs.kbps != null ? Math.round(hs.kbps).toLocaleString() + ' kb/s' : '–'} · ${hs.drop || 0} frames dropped · ${st.quality || streamQ()}p · ${st.encoderName || ''}`;
  }
  // The stream can't keep up: step down a quality level and carry on (the show itself is never touched).
  async function lowerQuality(why) {
    const q = streamQ(), next = { 1080: '720', 720: '480' }[q];
    if (!next || !streamer.want) return false;
    streamer.qOverride = next; streamer.slowSince = 0;
    log('stream quality lowered', q, '→', next, why);
    banner('streamq', `The stream couldn't keep up (${why}), so it switched from ${q}p to ${next}p. The show is not affected.`, 'info', [{ label: 'Streaming settings', fn: () => openSettings('stream') }]);
    streamTeardown(); await desk.streamStop(); await streamOpen();
    return true;
  }
  async function runSpeedTest() {
    const btn = $('sSpeedGo'), msg = $('sSpeedMsg'), use = $('sSpeedUse');
    btn.disabled = true; use.hidden = true; msg.textContent = 'Testing upload speed (about 8 seconds)…';
    try {
      const t = streamTarget();
      const r = await desk.speedTest(t.ready || t.url ? t.url : '');
      const parts = [];
      if (r.upMbps != null) parts.push(`Upload ${r.upMbps} Mbps`);
      if (r.reach) parts.push(r.reach.ok ? `reached ${t.name}'s server in ${r.reach.ms} ms` : r.reach.error);
      if (r.error) parts.push(r.error);
      const rec = r.upMbps != null ? recommendQ(r.upMbps) : null;
      if (r.upMbps != null) { S.settings.speed = { at: Date.now(), up: r.upMbps, reach: r.reach && r.reach.ok ? r.reach.ms : null }; saveSettings(); }
      msg.textContent = parts.join(' · ') + (r.upMbps == null ? '' : rec ? `. Recommended: ${rec}p.` : '. Too slow to stream reliably: use a wired connection or a different network.');
      if (rec && rec !== S.settings.stQ) { use.hidden = false; use.textContent = `Use ${rec}p`; use.onclick = safe(() => { S.settings.stQ = rec; $('sStQ').value = rec; saveSettings(); use.hidden = true; toast(`Stream quality set to ${rec}p.`); }); }
      return r;
    } finally { btn.disabled = false; }
  }
  on('sSpeedGo', 'click', runSpeedTest);
  // Back online: reconnect the stream now instead of waiting out the retry timer.
  window.addEventListener('online', safe(() => { if (streamer.want && streamer.retryTimer && !(streamer.state.live && streamer.state.gen === streamer.gen)) { clearTimeout(streamer.retryTimer); streamer.retryTimer = 0; log('internet back; reconnecting stream now'); desk.streamStop().then(streamOpen); } }));
  function openStreamSettings() {
    const showSvc = () => {
      const svc = S.settings.stService || 'streamingidiot';
      document.querySelectorAll('input[name=stsvc]').forEach(r => { r.checked = r.value === svc; });
      $('svcYoutube').hidden = svc !== 'youtube'; $('svcRtmp').hidden = svc === 'youtube';
      $('svcRtmpHelp').hidden = svc !== 'streamingidiot';
    };
    document.querySelectorAll('input[name=stsvc]').forEach(r => { r.onchange = safe(() => { if (streamer.want) { toast('Stop streaming before changing where it goes.'); showSvc(); return; } S.settings.stService = r.value; saveSettings(); showSvc(); renderStream(); }); });
    showSvc();
    $('sStYtKey').value = S.settings.stYtKey; $('sStYtKey').onchange = safe(() => { S.settings.stYtKey = $('sStYtKey').value.trim(); saveSettings(); });
    $('sYtOpen').onclick = safe(() => desk.openExternal('https://studio.youtube.com/'));
    $('sStCredit').checked = S.settings.stCredit !== false; $('sStCredit').onchange = safe(() => { S.settings.stCredit = $('sStCredit').checked; saveSettings(); });
    $('sStUrl').value = S.settings.stUrl; $('sStKey').value = S.settings.stKey; $('sStQ').value = S.settings.stQ; $('sStTitle').value = S.settings.stTitle;
    $('sStUrl').onchange = safe(() => { S.settings.stUrl = $('sStUrl').value.trim(); saveSettings(); });
    $('sStKey').onchange = safe(() => { S.settings.stKey = $('sStKey').value.trim(); saveSettings(); });
    $('sStQ').onchange = safe(() => { S.settings.stQ = $('sStQ').value; saveSettings(); if (streamer.want) toast('The new quality is used the next time the stream starts.'); });
    $('sStEnc').value = S.settings.stEnc === 'cpu' ? 'cpu' : 'auto'; $('sStEnc').onchange = safe(() => { S.settings.stEnc = $('sStEnc').value; saveSettings(); renderEncoders(); if (streamer.want) toast('The new setting is used the next time the stream starts.'); });
    $('sStAuto').checked = S.settings.stAuto !== false; $('sStAuto').onchange = safe(() => { S.settings.stAuto = $('sStAuto').checked; saveSettings(); });
    const sr = S.settings.speed; if (sr && sr.up) $('sSpeedMsg').textContent = `Last test: upload ${sr.up} Mbps (${new Date(sr.at).toLocaleString()}). Recommended: ${recommendQ(sr.up) ? recommendQ(sr.up) + 'p' : 'too slow to stream'}.`;
    loadEncoders(); renderEncoders();
    $('sStTitle').oninput = safe(() => { S.settings.stTitle = $('sStTitle').value; saveSettings(); });
    $('sStAccent').value = S.settings.stAccent; $('sStAccent').onchange = safe(() => { S.settings.stAccent = $('sStAccent').value; saveSettings(); updateOutTimes(); });
    $('sStProgress').checked = S.settings.stProgress !== false; $('sStProgress').onchange = safe(() => { S.settings.stProgress = $('sStProgress').checked; saveSettings(); });
    $('sStCam').checked = S.settings.stCam !== false; $('sStCam').onchange = safe(() => { S.settings.stCam = $('sStCam').checked; saveSettings(); });
    $('sStCamOvl').value = S.settings.stCamOvl || 'same'; $('sStCamOvl').onchange = safe(() => { S.settings.stCamOvl = $('sStCamOvl').value; saveSettings(); });
    $('sLogoName').textContent = S.settings.stLogo ? S.settings.stLogo.split(/[\\/]/).pop() : 'No logo';
    renderStream();
  }
  // Where the stream goes. YouTube only needs the stream key: its address is built in.
  const YOUTUBE_RTMP = 'rtmp://a.rtmp.youtube.com/live2';
  function streamTarget() {
    const svc = S.settings.stService || 'streamingidiot';
    if (svc === 'youtube') return { svc, name: 'YouTube', url: YOUTUBE_RTMP, key: S.settings.stYtKey, ready: !!S.settings.stYtKey, missing: 'Paste your YouTube stream key first (Settings → Streaming → YouTube).' };
    return { svc, name: svc === 'streamingidiot' ? 'StreamingIdiot' : 'your stream service', url: S.settings.stUrl, key: S.settings.stKey, ready: !!S.settings.stUrl,
      missing: svc === 'streamingidiot' ? 'Paste the stream address from your StreamingIdiot account first (Settings → Streaming).' : 'Paste the stream address first (Settings → Streaming).' };
  }
  async function streamStart(opts = {}) {
    if (streamer.want) return;
    const dry = !!(opts && opts.dry);
    const target = streamTarget();
    if (!dry && !target.ready) { toast(target.missing, 5000); openSettings('stream'); return; }
    const chk = await desk.streamCheck();
    if (!chk.ok) { $('sStMsg').textContent = chk.error; toast(chk.error); return; }
    await loadEncoders();
    streamer.want = true; streamer.dry = dry; streamer.retries = 0; streamer.startedAt = Date.now(); streamer.slowSince = 0;
    log(dry ? 'practice stream on' : 'streaming on');
    await streamOpen();
  }
  async function streamOpen() {
    if (!streamer.want) return;
    const qName = streamQ(), q = Q_SIZE[qName];
    const target = streamTarget();
    const encName = chosenEncoder();
    const r = await desk.streamStart({ url: target.url, key: target.key, quality: qName, encoder: encName, dry: streamer.dry, audioRate: E.ctx.sampleRate });
    streamer.openedAt = Date.now(); streamer.slowSince = 0;
    if (!r.ok) { streamer.want = false; $('sStMsg').textContent = r.error; toast(`Couldn't start the stream: ${r.error}`, 6000); renderStream(); return; }
    streamer.gen = r.gen;
    if (!streamer.canvas || streamer.canvas.width !== q[0]) {
      const old = streamer.canvas; if (old) { const gs = gfx.streams.get(old); if (gs) { gs.getTracks().forEach(t => t.stop()); gfx.streams.delete(old); } }
      streamer.canvas = document.createElement('canvas'); streamer.canvas.width = q[0]; streamer.canvas.height = q[1]; streamer.g = streamer.canvas.getContext('2d');
      if (old && gfx.source === old) showVideo(); // the video output was showing the old picture
    }
    clearInterval(streamer.drawTimer);
    streamer.drawTimer = setInterval(drawStreamFrame, 33);
    drawStreamFrame();
    // Picture only here; the sound goes separately as exact samples (E.pcmTapStart below).
    const direct = encName === 'direct';
    const mime = direct ? 'video/webm;codecs=h264' : ['video/webm;codecs=vp8', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m));
    const capStream = streamer.canvas.captureStream(30);
    streamer.cap = capStream; // stopped in streamTeardown, so reconnecting many times doesn't leave captures running
    // Direct: the bitrate viewers get, and a whole picture every 2 seconds (what YouTube and others ask for).
    // Otherwise a generous bitrate, since ffmpeg compresses it again.
    const recOpts = direct ? { mimeType: mime, videoBitsPerSecond: { 1080: 4500000, 720: 2500000, 480: 1200000 }[qName] || 2500000, videoKeyFrameIntervalDuration: 2000 }
      : { mimeType: mime, videoBitsPerSecond: q[0] > 1500 ? 9000000 : q[0] > 1000 ? 6000000 : 3000000 };
    const rec = new MediaRecorder(new MediaStream(capStream.getVideoTracks()), recOpts);
    rec.ondataavailable = e => { if (e.data && e.data.size && streamer.rec === rec) e.data.arrayBuffer().then(b => { if (streamer.rec === rec) desk.streamData(b); }).catch(() => {}); };
    rec.onerror = e => { log('stream recorder error', String(e.error || e)); streamReconnect('The recording stopped.'); };
    streamer.rec = rec;
    showVideo();
    await E.pcmTapStart(buf => { if (streamer.rec === rec) desk.streamPcm(buf); });
    rec.start(250);
    renderStream();
  }
  function streamTeardown() {
    const rec = streamer.rec; streamer.rec = null;
    E.pcmTapStop();
    try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (_) {}
    const cap = streamer.cap; streamer.cap = null;
    if (cap) setTimeout(() => cap.getTracks().forEach(t => { try { t.stop(); } catch (_) {} }), 300); // after the recorder's last piece
    clearInterval(streamer.drawTimer); streamer.drawTimer = 0;
  }
  // The connection dropped (or ffmpeg stopped): start again with a growing wait, for as long as streaming is wanted.
  function streamReconnect(why) {
    if (!streamer.want) return;
    streamTeardown();
    clearTimeout(streamer.retryTimer);
    const wait = Math.min(30, 2 * 2 ** Math.min(4, streamer.retries++));
    banner('stream', `The live stream dropped (${why || 'connection lost'}). Reconnecting in ${wait} s…`, 'warn', [{ label: 'Stop streaming', fn: streamStop }]);
    log('stream reconnect', why, wait);
    streamer.retryTimer = setTimeout(safe(async () => { await desk.streamStop(); await streamOpen(); }), wait * 1000);
    renderStream();
  }
  async function streamStop() {
    streamer.want = false; streamer.dry = false; streamer.qOverride = null; streamer.slowSince = 0; clearTimeout(streamer.retryTimer); unbanner('streamq');
    streamTeardown();
    await desk.streamStop();
    unbanner('stream'); log('streaming off');
    showVideo();
    renderStream();
  }
  desk.onStreamState(safe(st => {
    streamer.state = st;
    // A graphics-chip encoder that fails at the start: switch to the next one (in the end, the processor) at once.
    if (st.ended && st.gen === streamer.gen && streamer.want && st.encoderFailed) {
      enc.failed.add(st.encoderFailed); streamer.encOverride = null;
      log('stream encoder failed; trying the next', st.encoderFailed, '→', chosenEncoder());
      toast(`${(enc.names || {})[st.encoderFailed] || st.encoderFailed} couldn't encode the stream, so it uses ${(enc.names || {})[chosenEncoder()] || chosenEncoder()} instead.`, 6000);
      streamTeardown(); desk.streamStop().then(streamOpen); renderEncoders(); return;
    }
    // The connection couldn't carry this quality: step down rather than keep failing.
    if (st.ended && st.gen === streamer.gen && streamer.want && /too slow/.test(st.error || '') && S.settings.stAuto !== false && streamQ() !== '480') { lowerQuality('the connection was too slow'); return; }
    // Keeping up? ffmpeg's speed should stay at 1.00×. Ignore the first seconds while it settles.
    const hs = st.health;
    if (st.live && st.gen === streamer.gen && hs && hs.speed != null && Date.now() - streamer.openedAt > 10000) {
      if (hs.speed < 0.95) { if (!streamer.slowSince) { streamer.slowSince = Date.now(); log('stream falling behind', hs.speed); } }
      else streamer.slowSince = 0;
      if (streamer.slowSince && Date.now() - streamer.slowSince > 20000 && S.settings.stAuto !== false && streamQ() !== '480') { lowerQuality(`it was running at ${hs.speed.toFixed(2)}× speed`); return; }
    }
    if (st.ended && st.gen === streamer.gen && streamer.want) streamReconnect(st.error || 'the stream service closed the connection');
    else if (st.live && streamer.retries && st.bytes > 200000) { streamer.retries = 0; unbanner('stream'); }
    renderStream();
  }));
  function renderStream() {
    const st = streamer.state || {}, dot = $('stDot'), txt = $('stText');
    const live = streamer.want && st.live && st.gen === streamer.gen;
    if (!streamer.want) { dot.className = 'dot'; txt.textContent = 'Stream'; }
    else if (streamer.dry) { dot.className = 'dot warn'; txt.textContent = 'Stream test'; }
    else if (live) { dot.className = 'dot live'; txt.textContent = `LIVE ${fmt((Date.now() - streamer.startedAt) / 1000)}`; }
    else { dot.className = 'dot warn'; txt.textContent = 'Stream: reconnecting'; }
    $('bStream').title = live ? `Live on ${streamTarget().name} · ${st.stats || ''}` : `Live stream to ${streamTarget().name}`;
    if ($('sStGo')) {
      $('sStGo').textContent = streamer.want ? 'Stop streaming' : 'Start streaming';
      $('sStGo').classList.toggle('danger', streamer.want);
      const ht = streamHealthText(), he = $('sStHealth');
      he.hidden = !ht; he.textContent = ht; he.className = 'st-health ' + (streamer.slowSince ? 'warn' : 'ok');
      $('sStMsg').textContent = streamer.dry ? 'A practice stream for the dress rehearsal test is running (not online).' : live ? `Live on ${streamTarget().name} for ${fmt((Date.now() - streamer.startedAt) / 1000)} · ${st.stats || 'starting…'}` : streamer.want ? `Connecting to ${streamTarget().name}…` : (st.error || '');
    }
  }
  setInterval(safe(renderStream), 1000);
  on('sStGo', 'click', async () => { if (reh.running) { toast('The dress rehearsal test is using the stream. Stop the test first.'); return; } if (!streamer.want) return streamStart(); if (await ask('Stop the live stream?', 'Stop streaming', 'Keep streaming')) await streamStop(); });
  on('bStream', 'click', () => openSettings('stream'));
  // The picture: the video when a number has one (with the dance name over the start), otherwise the title card.
  const drawRate = { n: 0, at: 0, fps: null }; // frames the stream picture actually sends, per second
  function drawStreamFrame() {
    try {
      drawRate.n++; const nowMs = performance.now(); if (nowMs - drawRate.at >= 1000) { if (drawRate.at) drawRate.fps = Math.round(drawRate.n * 1000 / (nowMs - drawRate.at)); drawRate.n = 0; drawRate.at = nowMs; }
      const c = streamer.canvas, g = streamer.g; if (!c) return;
      const W = c.width, H = c.height, L = S.live;
      const t = active && active.track && (L.state === 'playing' || L.state === 'paused') ? active.track : null;
      if (t && t.type === 'video' && active.el.readyState >= 2 && active.el.videoWidth) {
        g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
        const vw = active.el.videoWidth, vh = active.el.videoHeight, sc = Math.min(W / vw, H / vh);
        g.drawImage(active.el, (W - vw * sc) / 2, (H - vh * sc) / 2, vw * sc, vh * sc);
        const into = active.time - effStart(t);
        if (into < 9) drawLowerThird(g, W, H, 'NOW PERFORMING', label(t), Math.min(1, into / 0.6, (9 - into) / 0.8));
        streamer.picture = 'video'; return;
      }
      if (camStreamWanted() && drawCamFrame(g, W, H)) { streamer.picture = 'camera'; return; }
      drawCard(g, W, H); streamer.picture = 'card';
    } catch (err) { if (!drawStreamFrame.logged) { drawStreamFrame.logged = true; log('stream picture error', String(err)); } }
  }
  const ACCENTS = { gold: '#F2C200', pink: '#E8508A', teal: '#19A7BC', purple: '#9A6BF7', white: '#FFFFFF' };
  const accent = () => ACCENTS[S.settings.stAccent] || ACCENTS.gold;
  const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
  const logo = { path: '', img: null, ok: false };
  function logoImage() {
    const p = S.settings.stLogo; if (!p) return null;
    if (logo.path !== p) {
      logo.path = p; logo.ok = false;
      const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => { if (logo.img === im) logo.ok = true; };
      im.onerror = () => log('studio logo could not be loaded', p);
      im.src = mediaUrl(p); logo.img = im;
    }
    return logo.ok ? logo.img : null;
  }
  const sparks = Array.from({ length: 50 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 2.2, v: 0.006 + Math.random() * 0.018, a: 0.12 + Math.random() * 0.4, ph: Math.random() * 6.3 }));
  const cardFade = { key: '', at: 0 };
  // What the card says right now.
  function cardInfo() {
    const L = S.live, t = active && active.track && (L.state === 'playing' || L.state === 'paused') ? active.track : null;
    const sb = byId(L.standbyId) || (L.state === 'idle' ? firstTrack() : null);
    const sub = x => x ? [x.dance ? x.title : '', x.cls].filter(Boolean).join('  ·  ') : '';
    if (t) { const nx = nextAfter(t.id); return { kicker: 'NOW PERFORMING', big: label(t), sub: sub(t), next: nx ? label(nx) : '', right: fmt(effEnd(t) - active.time), progress: (active.time - effStart(t)) / Math.max(1, effLen(t)) }; }
    if (S.phones.intermissionEnds > Date.now()) return { kicker: 'INTERMISSION', big: `Back in ${fmt((S.phones.intermissionEnds - Date.now()) / 1000)}`, fadeKey: 'intermission', sub: 'Thank you for your patience', next: sb ? label(sb) : '' };
    if (L.state === 'ended') return { kicker: 'THANK YOU', big: 'Thank you for watching', sub: '', next: '' };
    if (L.state === 'idle') return { kicker: 'WELCOME', big: 'The show begins shortly', sub: '', next: sb ? label(sb) : '' };
    if (sb) { const nx = nextAfter(sb.id); return { kicker: 'UP NEXT', big: label(sb), sub: sub(sb), next: nx ? label(nx) : '', nextLabel: 'THEN' }; }
    return { kicker: 'WELCOME', big: S.settings.stTitle || S.show.name, sub: '', next: '' };
  }
  const fitCache = new Map();
  function fitFont(g, text, max, min, width, weight = 850) {
    const key = `${weight}|${max}|${min}|${Math.round(width)}|${text}`;
    let size = fitCache.get(key);
    if (size == null) {
      for (size = max; size > min; size -= 2) { g.font = `${weight} ${size}px Archivo, Arial, sans-serif`; if (g.measureText(text).width <= width) break; }
      if (fitCache.size > 300) fitCache.clear();
      fitCache.set(key, size);
    }
    g.font = `${weight} ${size}px Archivo, Arial, sans-serif`;
    return size;
  }
  // The big headline with its soft glow (a 40 px blur is slow to draw), drawn once into its own canvas per text.
  const glowCache = { key: '', c: null, y0: 0 };
  function glowText(g, text, size, acc, W, k, y) {
    const key = `${text}|${size}|${acc}|${W}|${g.textAlign}|${g.textBaseline}`;
    if (glowCache.key !== key) {
      const pad = Math.ceil(60 * k), c = glowCache.c || document.createElement('canvas');
      c.width = W; c.height = Math.ceil(size * 1.6 + pad * 2);
      const o = c.getContext('2d');
      o.textAlign = g.textAlign; o.textBaseline = g.textBaseline;
      o.shadowColor = hexA(acc, 0.45); o.shadowBlur = 40 * k; o.fillStyle = '#FFFFFF';
      o.font = `850 ${size}px Archivo, Arial, sans-serif`;
      const y0 = pad + size; o.fillText(text, W / 2, y0);
      Object.assign(glowCache, { key, c, y0 });
    }
    g.drawImage(glowCache.c, 0, y - glowCache.y0);
  }
  function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function drawCard(g, W, H, opts) {
    const liveBadge = !(opts && opts.live === false);
    const k = W / 1280, now = performance.now() / 1000, acc = accent(), info = cardInfo();
    g.save();
    // background: deep stage blue, sweeping light beams, drifting sparkles, vignette
    const bg = g.createRadialGradient(W / 2, -H * 0.2, 0, W / 2, H * 0.3, W * 0.9);
    bg.addColorStop(0, '#222A50'); bg.addColorStop(0.55, '#0C0F1E'); bg.addColorStop(1, '#040509');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'lighter';
    [0.18, 0.5, 0.82].forEach((x0, i) => {
      const sway = Math.sin(now * 0.22 + i * 2.1) * 0.16, spread = 0.2;
      g.save(); g.translate(W * x0, -20 * k); g.rotate(sway);
      const beam = g.createLinearGradient(0, 0, 0, H * 1.1);
      beam.addColorStop(0, hexA(i === 1 ? acc : '#9FB4FF', 0.2)); beam.addColorStop(1, hexA(i === 1 ? acc : '#9FB4FF', 0));
      g.fillStyle = beam; g.beginPath(); g.moveTo(-10 * k, 0); g.lineTo(10 * k, 0); g.lineTo(H * 1.1 * spread, H * 1.1); g.lineTo(-H * 1.1 * spread, H * 1.1); g.closePath(); g.fill();
      g.restore();
    });
    for (const p of sparks) {
      const y = ((p.y - now * p.v) % 1 + 1) % 1, a = p.a * (0.55 + 0.45 * Math.sin(now * 1.7 + p.ph));
      g.fillStyle = hexA(acc, a * 0.7); g.beginPath(); g.arc((p.x + Math.sin(now * 0.3 + p.ph) * 0.01) * W, y * H, p.r * k, 0, 6.3); g.fill();
    }
    const floor = g.createRadialGradient(W / 2, H * 1.02, 0, W / 2, H * 1.02, W * 0.5);
    floor.addColorStop(0, hexA(acc, 0.16)); floor.addColorStop(1, hexA(acc, 0)); g.fillStyle = floor; g.fillRect(0, H * 0.55, W, H * 0.45);
    g.globalCompositeOperation = 'source-over';
    const vig = g.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, W * 0.75);
    vig.addColorStop(0, 'rgba(0,0,0,0)'); vig.addColorStop(1, 'rgba(0,0,0,0.6)'); g.fillStyle = vig; g.fillRect(0, 0, W, H);
    // top-left: studio logo (or the tape mark); top-right: LIVE and the time
    const img = logoImage();
    if (img && img.naturalWidth) {
      const bw = 230 * k, bh = 110 * k, sc = Math.min(bw / img.naturalWidth, bh / img.naturalHeight);
      g.drawImage(img, 56 * k, 40 * k, img.naturalWidth * sc, img.naturalHeight * sc);
    } else {
      ['#F2C200', '#E8508A', '#19A7BC'].forEach((col, i) => { g.save(); g.translate(60 * k + i * 7 * k, 52 * k + i * 17 * k); g.rotate(-0.1); g.fillStyle = col; g.fillRect(0, 0, 72 * k, 12 * k); g.restore(); });
    }
    g.textBaseline = 'middle';
    if (liveBadge) {
    roundRect(g, W - 190 * k, 44 * k, 134 * k, 38 * k, 19 * k); g.fillStyle = 'rgba(0,0,0,0.45)'; g.fill();
    g.fillStyle = '#E5484D'; g.beginPath(); g.arc(W - 166 * k, 63 * k, (6 + Math.sin(now * 4) * 1.2) * k, 0, 6.3); g.fill();
    g.fillStyle = '#FFF'; g.font = `800 ${Math.round(17 * k)}px Archivo, Arial, sans-serif`; g.textAlign = 'left'; g.fillText('LIVE', W - 150 * k, 64 * k);
    g.fillStyle = '#AEB6CC'; g.font = `600 ${Math.round(15 * k)}px Inter, Arial, sans-serif`; g.fillText(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), W - 102 * k, 64 * k);
    }
    // show title, letter-spaced, with an accent rule under it
    g.textAlign = 'center';
    g.letterSpacing = `${Math.round(6 * k)}px`;
    g.fillStyle = '#C9D0E6'; fitFont(g, (S.settings.stTitle || S.show.name || '').toUpperCase(), Math.round(26 * k), Math.round(14 * k), W * 0.6, 700);
    g.fillText((S.settings.stTitle || S.show.name || '').toUpperCase(), W / 2, 150 * k);
    g.letterSpacing = '0px';
    g.fillStyle = acc; g.fillRect(W / 2 - 50 * k, 178 * k, 100 * k, 3 * k);
    // the main message fades and lifts in when it changes
    const key = info.kicker + '|' + (info.fadeKey || info.big); // a ticking countdown isn't a new message
    if (cardFade.key !== key) { cardFade.key = key; cardFade.at = now; }
    const f = Math.min(1, (now - cardFade.at) / 0.7), ease = 1 - Math.pow(1 - f, 3);
    g.globalAlpha = ease; const lift = (1 - ease) * 18 * k;
    g.letterSpacing = `${Math.round(4 * k)}px`; g.font = `800 ${Math.round(18 * k)}px Archivo, Arial, sans-serif`;
    const kw = g.measureText(info.kicker).width + 40 * k;
    roundRect(g, W / 2 - kw / 2, 262 * k + lift, kw, 40 * k, 20 * k); g.strokeStyle = hexA(acc, 0.85); g.lineWidth = 2 * k; g.stroke();
    g.fillStyle = acc; g.fillText(info.kicker, W / 2 + 2 * k, 283 * k + lift);
    g.letterSpacing = '0px';
    const bigSize = fitFont(g, info.big, Math.round(108 * k), Math.round(44 * k), W * 0.86);
    glowText(g, info.big, bigSize, acc, W, k, 380 * k + lift);
    if (info.sub) { g.fillStyle = '#C9CEDD'; fitFont(g, info.sub, Math.round(32 * k), Math.round(18 * k), W * 0.8, 500); g.fillText(info.sub, W / 2, 462 * k + lift); }
    g.globalAlpha = 1;
    if (S.phones.message) { g.fillStyle = acc; fitFont(g, S.phones.message, Math.round(26 * k), Math.round(16 * k), W * 0.8, 650); g.fillText(S.phones.message, W / 2, 530 * k); }
    // lower third: up next, and time left in the song
    if (info.next || info.right) {
      const x = 80 * k, y = 588 * k, w = W - 160 * k, h = 64 * k;
      roundRect(g, x, y, w, h, 14 * k); g.fillStyle = 'rgba(255,255,255,0.07)'; g.fill();
      g.fillStyle = acc; g.fillRect(x, y + 12 * k, 5 * k, h - 24 * k);
      g.textAlign = 'left';
      if (info.next) {
        g.letterSpacing = `${Math.round(3 * k)}px`; g.fillStyle = acc; g.font = `800 ${Math.round(15 * k)}px Archivo, Arial, sans-serif`;
        const lab = info.nextLabel || 'UP NEXT'; g.fillText(lab, x + 26 * k, y + h / 2); const lw = g.measureText(lab).width;
        g.letterSpacing = '0px'; g.fillStyle = '#FFF'; fitFont(g, info.next, Math.round(26 * k), Math.round(15 * k), w * 0.62, 750); g.fillText(info.next, x + 46 * k + lw, y + h / 2);
      }
      if (info.right) { g.textAlign = 'right'; g.fillStyle = '#AEB6CC'; g.font = `600 ${Math.round(22 * k)}px "JetBrains Mono", monospace`; g.fillText(info.right, x + w - 26 * k, y + h / 2); }
    }
    if (info.progress != null && S.settings.stProgress !== false) {
      g.fillStyle = 'rgba(255,255,255,0.1)'; g.fillRect(0, H - 6 * k, W, 6 * k);
      g.fillStyle = acc; g.fillRect(0, H - 6 * k, W * clamp(info.progress, 0, 1), 6 * k);
    }
    g.textAlign = 'center'; g.fillStyle = '#56607A'; g.font = `600 ${Math.round(14 * k)}px Inter, Arial, sans-serif`; g.letterSpacing = `${Math.round(1 * k)}px`;
    if (S.settings.stCredit !== false && liveBadge) g.fillText('Streaming by StreamingIdiot', W / 2, H - 28 * k);
    g.restore();
  }
  // "Now performing" over the start of a video number.
  function drawLowerThird(g, W, H, kicker, name, alpha) {
    const k = W / 1280, acc = accent();
    g.save(); g.globalAlpha = Math.max(0, alpha); g.textBaseline = 'middle'; g.textAlign = 'left';
    const x = 60 * k, y = H - 150 * k, w = Math.min(W * 0.7, 760 * k), h = 86 * k;
    const grd = g.createLinearGradient(x, 0, x + w, 0); grd.addColorStop(0, 'rgba(6,8,16,0.85)'); grd.addColorStop(1, 'rgba(6,8,16,0)');
    g.fillStyle = grd; g.fillRect(x, y, w, h); g.fillStyle = acc; g.fillRect(x, y, 6 * k, h);
    g.letterSpacing = `${Math.round(3 * k)}px`; g.fillStyle = acc; g.font = `800 ${Math.round(15 * k)}px Archivo, Arial, sans-serif`; g.fillText(kicker, x + 26 * k, y + 26 * k);
    g.letterSpacing = '0px'; g.fillStyle = '#FFF'; fitFont(g, name, Math.round(36 * k), Math.round(18 * k), w - 50 * k); g.fillText(name, x + 26 * k, y + 58 * k);
    g.restore();
  }
  // Live preview in Settings → Streaming.
  setInterval(safe(() => {
    if (!$('dlgSettings').open || setPane !== 'stream') { if (cam.el && cam.el.srcObject && performance.now() - (cam.usedAt || 0) > 2000) camForStream(false); return; } // let the camera picture go once nothing uses it
    const c = $('sStPreview'), g = c.getContext('2d');
    if (!(camStreamWanted() && drawCamFrame(g, c.width, c.height))) drawCard(g, c.width, c.height);
  }), 100);

  /* ---------- the camera on the stream ----------
     With the camera on (Video output → Camera) and "stream the camera" ticked, viewers see the camera with the
     overlay drawn over it, instead of the show card. A number with its own video still streams that video, and
     the intermission countdown still shows its card. The overlay is drawn here on the stream's canvas (the
     video output's overlay is HTML), with the same layout, items, size, see-through and colours. */
  const camStreamWanted = () => S.settings.camOn && S.settings.stCam !== false && camLiveNow() && !(S.phones.intermissionEnds > Date.now());
  // The camera picture for the stream comes from its own (unshown) video element, only while it's needed.
  function camForStream(on) {
    if (!on) { if (cam.el) { cam.el.pause(); cam.el.srcObject = null; } return null; }
    cam.usedAt = performance.now();
    if (!cam.el) { cam.el = document.createElement('video'); cam.el.muted = true; cam.el.playsInline = true; }
    if (cam.el.srcObject !== cam.stream) { cam.el.srcObject = cam.stream; cam.el.play().catch(() => {}); }
    return cam.el.readyState >= 2 && cam.el.videoWidth ? cam.el : null;
  }
  const ovlFrame = { at: 0, d: null };
  function drawCamFrame(g, W, H) {
    const v = camForStream(true); if (!v) return false;
    const mode = S.settings.stCamOvl || 'same';
    let o = ovl();
    if (mode === 'audience') o = { ...o, layout: o.layout === 'rail' ? 'corner' : o.layout === 'split' ? 'corner' : o.layout, pos: o.layout === 'bar' ? o.pos : 'bl', show: ['now', 'next'] };
    const railed = mode !== 'none' && o.layout === 'rail' && o.show.length;
    const PW = railed ? W * 0.78 : W;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const vw = v.videoWidth, vh = v.videoHeight, sc = Math.min(PW / vw, H / vh);
    g.drawImage(v, (PW - vw * sc) / 2, (H - vh * sc) / 2, vw * sc, vh * sc);
    if (mode === 'none') return true;
    if (performance.now() - ovlFrame.at > 250 || !ovlFrame.d) { ovlFrame.at = performance.now(); ovlFrame.d = overlayData(); } // the numbers change once a second
    drawOverlayCanvas(g, W, H, o, ovlFrame.d);
    return true;
  }
  // The overlay on a canvas. Sizes follow overlay.css: 1 u is 1% of the picture's width.
  function drawOverlayCanvas(g, W, H, o, d) {
    const s = new Set(o.show), sz = OVL_SIZE[o.size] || .72, u = W / 100, us = u * sz, op = (o.op || 90) / 100;
    const lc = !!S.settings.lcars, acc = accent();
    const C = { bg: lc ? '#000000' : 'rgba(9,13,28,.8)', line: lc ? '#CC99CC' : hexA(acc, .5), lbl: lc ? '#FF9966' : acc, sm: '#d7dcea', soon: '#ff5a5f' };
    const FONT = 'system-ui, -apple-system, "Segoe UI", Inter, sans-serif';
    const ST = { lbl: [700, .95, 1.15], mid: [700, 1.6, 1.15], big: [800, 2.6, 1.05], sm: [500, 1.15, 1.3], ready: [700, 1.05, 1] };
    const font = t => `${ST[t][0]} ${ST[t][1] * us}px ${FONT}`;
    const lineH = t => ST[t][1] * ST[t][2] * us;
    const clip = (text, w) => { text = String(text); if (g.measureText(text).width <= w) return text; let a = 0, b = text.length; while (a < b) { const m = (a + b + 1) >> 1; if (g.measureText(text.slice(0, m) + '…').width <= w) a = m; else b = m - 1; } return text.slice(0, a) + '…'; };
    const txt = (t, text, x, y, w, color, align = 'left') => {
      g.font = font(t); g.fillStyle = color; g.textAlign = align; g.textBaseline = 'top';
      if (t === 'lbl') { g.letterSpacing = `${(.11 * ST.lbl[1] * us).toFixed(1)}px`; text = String(text).toUpperCase(); } else g.letterSpacing = '0px';
      g.fillText(clip(text, w), align === 'right' ? x + w : x, y + (lineH(t) - ST[t][1] * us) / 2); g.letterSpacing = '0px';
    };
    // An item's height, and drawing it at (x, y) with width w.
    const H_ = it => it.t === 'bar' ? .5 * us : it.t === 'ready' ? lineH('ready') + .8 * us : it.t === 'row' ? Math.max(...it.parts.map(H_)) : lineH(it.t);
    const draw = (it, x, y, w) => {
      if (it.t === 'bar') { g.fillStyle = 'rgba(255,255,255,.15)'; roundRect(g, x, y, w, .5 * us, .25 * us); g.fill(); if (it.p > 0) { g.fillStyle = acc; roundRect(g, x, y, Math.max(.5 * us, w * it.p), .5 * us, .25 * us); g.fill(); } return; }
      if (it.t === 'ready') { g.font = font('ready'); const tw = Math.min(w, g.measureText(it.text).width + 1.2 * us); g.fillStyle = acc; roundRect(g, x, y, tw, H_(it), .4 * us); g.fill(); txt('ready', it.text, x + .6 * us, y + .4 * us, tw - 1.2 * us, '#111'); return; }
      if (it.t === 'row') { const [a, b] = it.parts, h = H_(it); draw(a, x, y + h - H_(a), w * .6); if (b) { g.font = font(b.t); draw({ ...b, align: 'right' }, x + w * .4, y + h - H_(b), w * .6); } return; }
      txt(it.t, it.text, x, y, w, it.color || (it.t === 'lbl' ? C.lbl : it.t === 'sm' ? C.sm : '#fff'), it.align);
    };
    const stackH = items => items.reduce((a, it) => a + H_(it), 0) + Math.max(0, items.length - 1) * .45 * us;
    const glass = (x, y, w, items) => {
      const padY = .9 * us, padX = 1.1 * us, h = stackH(items) + padY * 2;
      g.save(); g.globalAlpha = op; g.fillStyle = C.bg; roundRect(g, x, y, w, h, (lc ? 1.6 : .9) * us); g.fill();
      g.lineWidth = (lc ? .3 : .12) * us; g.strokeStyle = C.line; g.stroke();
      let cy = y + padY; for (const it of items) { draw(it, x + padX, cy, w - padX * 2); cy += H_(it) + .45 * us; }
      g.restore(); return h;
    };
    const place = (pos, w, items) => {
      const h = stackH(items) + 1.8 * us, m = 1.4 * u;
      glass(pos[1] === 'l' ? m : W - m - w, pos[0] === 't' ? m : H - m - h, w, items);
    };
    // the blocks, as in overlayHTML
    const L = (text, color) => ({ t: 'lbl', text, color }), M = text => ({ t: 'mid', text }), Sm = (text, color) => ({ t: 'sm', text, color });
    const bigLeft = { t: 'big', text: d.playing ? fmt(d.left) : '–', color: d.playing && d.left < 15 ? C.soon : '#fff' };
    const teach = [];
    if (s.has('now')) teach.push(L(d.cur ? `On stage · #${d.cur.n}` : d.state === 'paused' ? 'Paused' : 'Nothing on stage'), M(d.cur ? d.cur.name : '–'));
    if (s.has('next')) teach.push(L(d.next ? `${d.playing ? 'Next' : 'Standing by'} · #${d.next.n}${s.has('nextAt') && d.nextAt ? ' · ' + clockTxt(d.nextAt) : ''}` : 'Next'), M(d.next ? d.next.name : (d.playing ? 'Last number' : '–')));
    if (s.has('after') && d.after) teach.push(Sm(`Then #${d.after.n} ${d.after.name}`));
    if (s.has('wings') && d.next && d.wingsSoon) teach.push({ t: 'ready', text: `${d.next.name} to the wings now` });
    const crew = [];
    if (s.has('left')) crew.push({ t: 'row', parts: [L('Song left'), bigLeft] });
    if (s.has('bar')) crew.push({ t: 'bar', p: d.prog });
    const clockBits = [s.has('clock') ? d.clock : '', s.has('nextAt') && !s.has('next') && d.nextAt ? 'Next ' + clockTxt(d.nextAt) : ''].filter(Boolean);
    if (clockBits.length) crew.push({ t: 'row', parts: clockBits.slice(0, 2).map(x => Sm(x)) });
    if (s.has('ends') && d.rem) crew.push({ t: 'row', parts: [Sm(`Show ends ${clockTxt(d.endsAt)}`), Sm(fmt(d.rem))] });
    const cue = s.has('cue') && d.cue ? [L('Next cue'), Sm(`${d.cue.text}${d.cue.in != null ? ' · ' + fmt(Math.max(0, d.cue.in)) : ''}`, '#fff')] : [];
    g.save();
    if (o.layout === 'corner') {
      const items = [...teach, ...crew, ...cue];
      if (items.length) place(['tl', 'tr', 'bl', 'br'].includes(o.pos) ? o.pos : 'tr', (26 * sz + 4) * u, items);
    } else if (o.layout === 'split') {
      if (teach.length) place('tl', (26 * sz + 4) * u, teach);
      if (crew.length) place('tr', (20 * sz + 3) * u, crew);
      if (cue.length) { const w = 34 * sz * u; glass((W - w) / 2, H - 1.4 * u - (lineH('sm') + 1.8 * us), w, [{ t: 'row', parts: [L('Next cue'), Sm(`${d.cue.text}${d.cue.in != null ? ' · ' + fmt(Math.max(0, d.cue.in)) : ''}`, '#fff')] }]); }
    } else if (o.layout === 'bar') {
      const cells = [];
      if (s.has('now')) cells.push([L(d.cur ? `On stage · #${d.cur.n}` : 'Nothing on stage'), M(d.cur ? d.cur.name : '–'), ...(s.has('bar') ? [{ t: 'bar', p: d.prog }] : [])]);
      if (s.has('left')) cells.push([L('Song left'), bigLeft]);
      if (s.has('next')) cells.push([L(d.next ? `${d.playing ? 'Next' : 'Standing by'} · #${d.next.n}` : 'Next'), M(d.next ? d.next.name : '–'), ...(s.has('after') && d.after ? [Sm(`Then #${d.after.n} ${d.after.name}`)] : [])]);
      if (s.has('wings') && d.next && d.wingsSoon) cells.push([{ t: 'ready', text: `${d.next.name} to the wings now` }]);
      if (cue.length) cells.push([L(`Next cue${d.cue.in != null ? ' · ' + fmt(Math.max(0, d.cue.in)) : ''}`), Sm(d.cue.text)]);
      if (s.has('clock') || (s.has('ends') && d.rem)) cells.push([L(s.has('clock') ? d.clock : 'Show'), ...(s.has('ends') && d.rem ? [Sm(`ends ${clockTxt(d.endsAt)} (${fmt(d.rem)})`)] : [])]);
      if (cells.length) {
        const h = Math.max(...cells.map(stackH)) + 1.6 * us, y = H - h, cw = W / cells.length;
        g.globalAlpha = op;
        const grd = g.createLinearGradient(0, y, 0, H); grd.addColorStop(0, lc ? '#000' : 'rgba(34,42,80,.92)'); grd.addColorStop(1, lc ? '#000' : 'rgba(12,15,30,.95)');
        g.fillStyle = grd; g.fillRect(0, y, W, h); g.fillStyle = lc ? '#FF9966' : acc; g.fillRect(0, y, W, .25 * us);
        cells.forEach((items, i) => {
          if (i) { g.fillStyle = C.line; g.fillRect(i * cw, y, 1, h); }
          let cy = y + (h - stackH(items)) / 2; for (const it of items) { draw(it, i * cw + 1.2 * us, cy, cw - 2.4 * us); cy += H_(it) + .45 * us; }
        });
      }
    } else { // side list
      const x = W * 0.78, pad = 1.1 * us, w = W - x - pad * 2;
      const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, lc ? '#000' : '#1a2244'); grd.addColorStop(1, lc ? '#000' : '#0c0f1e');
      g.fillStyle = grd; g.fillRect(x, 0, W - x, H); g.fillStyle = lc ? '#FF9966' : acc; g.fillRect(x, 0, .25 * us, H);
      let cy = pad;
      if (s.has('left')) { draw(L('Song left'), x + pad, cy, w); cy += lineH('lbl'); draw(bigLeft, x + pad, cy, w); cy += lineH('big') + .8 * us; }
      if (s.has('bar')) { draw({ t: 'bar', p: d.prog }, x + pad, cy, w); cy += 1.3 * us; }
      const rows = d.list.filter(r => s.has('list') || (s.has('now') && r.st === 'now') || (s.has('next') && d.next && r.n === d.next.n) || (s.has('after') && d.after && r.n === d.after.n));
      const rh = 1.1 * 1.25 * us + .35 * us;
      for (const r of rows) {
        if (r.st === 'now') { g.fillStyle = hexA(lc ? '#FF9966' : acc, .18); roundRect(g, x + pad - .3 * us, cy - .15 * us, w + .6 * us, rh, 5); g.fill(); }
        g.globalAlpha = r.st === 'done' ? .45 : 1;
        const col = r.st === 'now' ? '#fff' : '#c8cfe2', tm = r.st === 'now' ? 'now' : r.st === 'done' ? '✓' : (s.has('nextAt') || s.has('list')) && r.at ? clockTxt(r.at) : '';
        g.font = `${r.st === 'now' ? 700 : 500} ${1.1 * us}px ${FONT}`; g.textBaseline = 'top';
        g.fillStyle = r.st === 'now' ? (lc ? '#FF9966' : acc) : '#9aa5c2'; g.textAlign = 'left'; g.fillText(String(r.n), x + pad, cy);
        const tmW = tm ? g.measureText(tm).width + .5 * us : 0;
        g.fillStyle = col; g.fillText(clip(r.name, w - 2.5 * us - tmW), x + pad + 2.5 * us, cy);
        if (tm) { g.fillStyle = r.st === 'now' ? (lc ? '#FF9966' : acc) : '#9aa5c2'; g.textAlign = 'right'; g.fillText(tm, x + pad + w, cy); }
        g.globalAlpha = 1; cy += rh;
      }
      if (s.has('wings') && d.next && d.wingsSoon) { cy += .5 * us; draw({ t: 'ready', text: `${d.next.name} to the wings now` }, x + pad, cy, w); cy += lineH('ready') + 1.3 * us; }
      if (cue.length) { draw(cue[0], x + pad, cy, w); cy += lineH('lbl'); draw(cue[1], x + pad, cy, w); }
      const foot = [s.has('clock') ? d.clock : '', s.has('ends') && d.rem ? `Ends ${clockTxt(d.endsAt)} · ${fmt(d.rem)}` : ''].filter(Boolean);
      let fy = H - pad - foot.length * lineH('sm');
      if (foot.length) { g.fillStyle = 'rgba(255,255,255,.13)'; g.fillRect(x + pad, fy - .6 * us, w, 1); foot.forEach(f => { draw(Sm(f), x + pad, fy, w); fy += lineH('sm'); }); }
    }
    g.restore();
  }
  on('sLogoPick', 'click', async () => { const p = await desk.chooseImage(); if (!p) return; S.settings.stLogo = p; saveSettings(); $('sLogoName').textContent = p.split(/[\\/]/).pop(); });
  on('sLogoClear', 'click', () => { S.settings.stLogo = ''; saveSettings(); $('sLogoName').textContent = 'No logo'; });

  /* ---------- reliability ---------- */
  async function openReliabilitySettings() {
    const prefs = await desk.startupPrefs().catch(() => ({}));
    $('sSoftDraw').checked = !!prefs.softwareDrawing;
    $('sSoftDraw').onchange = safe(async () => { await desk.setStartupPrefs({ softwareDrawing: $('sSoftDraw').checked }); toast('Saved. It takes effect the next time Recital Show Player starts.', 5000); });
  }
  // Copy every file into a folder next to the show file, so nothing depends on a USB stick or network drive.
  async function collectFiles() {
    if (S.live.state === 'playing' || S.live.state === 'paused') { toast('Stop the music first, then copy the files.'); return; }
    if (!S.filePath) { toast('Save the show first, so the app knows where to put the files.'); if (!(await save())) return; }
    const items = [...S.show.tracks, ...S.show.filler, ...S.show.hotCues.filter(Boolean)].filter(t => t.path);
    $('sCollectMsg').textContent = 'Copying…'; toast('Copying files into the show folder…');
    const r = await desk.collectMedia(S.filePath, items.map(t => t.path));
    let moved = 0;
    for (const t of items) { const np = r.map[t.path]; if (np && np !== t.path) { t.path = np; t.name = np.split(/[\\/]/).pop(); t.missing = false; moved++; } }
    changed(); renderLists(); renderInspector();
    await save();
    $('sCollectMsg').textContent = `Done: ${r.copied} copied, ${r.skipped} already there, into “${r.dir}”.`;
    toast(`All files are now in the show folder (${r.copied} copied).`, 5000);
  }
  desk.onCollectProgress(safe(pr => { $('sCollectMsg').textContent = `Copying… ${pr.done} of ${pr.total}`; }));
  on('sCollect', 'click', collectFiles);
  // Keys only work while this window is the active one: say so when it isn't (e.g. after clicking the video window).
  let blurTimer = 0;
  window.addEventListener('blur', () => { clearTimeout(blurTimer); blurTimer = setTimeout(() => { if (!document.hasFocus()) $('focusWarn').hidden = false; }, 600); });
  window.addEventListener('focus', () => { clearTimeout(blurTimer); $('focusWarn').hidden = true; });
  on('focusWarn', 'click', () => { $('focusWarn').hidden = true; window.focus(); });
  // Sound card watchdog: the audio clock must keep moving. If it stops, try to wake it, then offer a restart.
  const audioDog = { last: -1, stuck: 0, tried: false };
  setInterval(safe(async () => {
    const now = E.ctx.currentTime;
    if (E.ctx.state === 'running' && now === audioDog.last) audioDog.stuck++; else { if (audioDog.stuck >= 3) { unbanner('audio'); log('sound card running again'); } audioDog.stuck = 0; audioDog.tried = false; }
    audioDog.last = now;
    if (audioDog.stuck === 3) {
      log('sound card stopped responding');
      banner('audio', 'The sound card stopped responding. Trying to wake it…', 'warn', [{ label: 'Restart the app', fn: () => { snapshot(); desk.relaunch(); } }]);
      if (!audioDog.tried) { audioDog.tried = true; try { await E.setOutput(S.settings.outputId || ''); await E.ctx.resume(); } catch (err) { log('wake sound card failed', String(err)); } }
    }
    if (audioDog.stuck === 6 && S.settings.outputId && S.settings.outputId !== 'default' && !checkOutput.lost) { switchToBackup('stopped responding'); }
    if (audioDog.stuck === 8) banner('audio', "The sound card still isn't responding. Check the cable or USB audio box, or restart the app (it picks up the show where it was).", 'warn', [{ label: 'Restart the app', fn: () => { snapshot(); desk.relaunch(); } }]);
  }), 1000);
  let gpuCrashes = 0;
  desk.onGpuGone(safe(() => { gpuCrashes++; outFeed.counting = null; setTimeout(safe(() => showVideo(true)), 1000); log('graphics process restarted', gpuCrashes); if (gpuCrashes >= 2) banner('gpu', 'The graphics driver has restarted more than once. If the screen flickers or freezes, turn on Software drawing in Settings → Reliability.', 'info', [{ label: 'Open Settings', fn: () => openSettings('reliability') }]); }));

  /* ---------- start up ---------- */
  async function boot() {
    bootStep('settings');
    try { const s = await desk.readSettings(); if (s) S.settings = { ...DEFAULTS, ...s, eq: (s.eq || DEFAULTS.eq).slice(0, 5), geq: Array.isArray(s.geq) && s.geq.length === 32 ? s.geq.map(v => clamp(+v || 0, -12, 12)) : Array(32).fill(0), fx: fxMigrate(s), verb: { ...E.VERB_DEFAULT, ...(s.verb && typeof s.verb === 'object' ? s.verb : {}) } }; } catch (_) {}
    bootStep('output', S.settings.outputId && S.settings.outputId !== 'default' ? '' : 'system default');
    if (S.settings.outputId) { try { await E.setOutput(S.settings.outputId); } catch (err) { log('output not available at start', err.message); banner('output', "The sound output chosen last time isn't connected. Using the system default."); checkOutput.lost = true; } }
    bootStep('show');
    let opened = false;
    try { const a = await desk.readAutosave(); if (a && a.show) { loadShow(a.show, a.filePath, a.dirty); opened = true; } } catch (err) { log('autosave unreadable', String(err)); }
    if (!opened) loadShow(newShow(), null, false);
    const pending = await desk.pendingShow(); if (pending) { bootStep('show', pending.split(/[\\/]/).pop()); await openShow(pending); }
    bootStep('show', `${S.show.name || 'Untitled show'}, ${S.show.tracks.length} song${S.show.tracks.length === 1 ? '' : 's'}`);
    bootStep('controllers');
    if (window.SIMotion && SIMotion.stepBar) { // studio step bar: where the show sits in Music, Dance, Practise, Show
      const slot = $('stepSlot');
      if (slot) slot.append(SIMotion.stepBar('show', {
        music: { text: 'The music is made and cut in SI Music Editor. Its Save tab sends a .dance to the Choreography Workbook.' },
        dance: { text: 'The dance is made in the Choreography Workbook. Use Share there, choose "The show", then add that .dance here. A newer copy updates the number and keeps your cues.', label: 'Add a .dance…', run: () => addDance() },
        practise: { text: 'Dancers practise with the SI Class Player on a phone, from a practice copy the teacher sends from the Workbook.' },
        show: { text: "You're here: step 4 of 4. Add each number's .dance, set the order, then Show mode for the night." }
      }));
    }
    if (window.SIMotion) { SIMotion.faders(); SIMotion.watchPages('.set-pane, .tabpanel'); SIMotion.watchValues('.mono[id$="Txt"], #ovlOpTxt'); } // shared studio motion
    applySettings(); configureWp(); applyTheme(); applyFolds(); applyModes(); renderLp(); sdBoot(); if (S.settings.lpOn !== false) lp.start().then(renderLp).catch(() => {}); $('sUpdOn').checked = S.settings.updOn !== false;
    if (S.settings.sbRole === 'main') sbApply(true); else { if (S.settings.sbRole === 'backup' && S.settings.sbHost) sbApply(true); renderSb(); }
    desk.systemInfo().then(i => { appVersion = i.versionText || i.version || ''; $('syVer').textContent = appVersion ? `· version ${appVersion}` : ''; }).catch(() => {}); renderGfxButton(); renderSpecToggle(); renderScope(); $('intScreen').checked = S.settings.intScreen !== false;
    desk.blockSleep(true).catch(() => {});
    bootStep('recover');
    await recover();
    renderTransport();
    startLoops();
    setTimeout(safe(() => testVideoCaps(false)), 1500); // which kinds of video can this computer show?
    setTimeout(safe(() => loadEncoders()), 6000);
    if (S.settings.camOn) setTimeout(safe(() => camStart()), 1200); // the backstage camera, if it was on // which video encoders can the stream use? (a few short test encodes, at low priority)
    log('ready', S.show.name, S.show.tracks.length + ' songs');
    try { desk.bootDone(); } catch (_) {}
  }
  window.addEventListener('beforeunload', () => { snapshot(); autosave(); });

  // for automated tests
  window.SP = { S, E, soundFor, get soundTrack() { return soundTrack; }, lp, helpTopic, openHelp, checkEffects, updateEffects, fxModRender, sdS, sdu, songEd, sdSnapshot, sdAction, fx, verbRender, rq, rqs, rqRefit, rqRender, rqMeasure, rqClear, rqCall, rqFlip, rqPolarity, RQ_TARGETS, RQ_PRESETS, FX_PRESETS, roomSave, roomLoad, renderRooms, fxMigrate, fxRender, fxClone, parseMicCal, micProfileFor, micCorrAt, renderMicProfiles, applyModes, setShowMode, renderInspector, renderLists, sbS, sbApply, sbTakeOver, sbLoadShow, checkUpdates, upd, runSheetHTML, foldToggle, drawCamFrame, camStreamWanted, updateOutTimes, startBreak, endBreak, addBreak, removeBreak, breakAfter, cam, camStart, camStop, camLiveNow, ovl, overlayData, updateOverlay, OVL_PRESETS, spec, scope, renderScope, ctx, ctxClose, trackMenu, vu, playNow, moveTrack, removeTrack, geqMarkText, renderGeqSettings, reh, rehearse, glitch, glitchStep, glitchQuiet, enc, loadEncoders, chosenEncoder, streamer, lowerQuality, runSpeedTest, recommendQ, checkOutput, switchToBackup, decks, videoCaps, testVideoCaps, cantShow, findCodec, gfx, chat, etaTimes, health, sys, runHealth, sysLag: () => sys.lag, applyTheme, streamTarget, openSettings, drawCard, videoOut: () => outWin, outFeed, streamStart, streamStop, streamer, trimSilence, collectFiles, syncMaster, updateText, closeCuePop, restart, resetShow, applySettings, openVideoDialog, get active() { return active; }, go, fadeToNext, fadeOut, stopNow, pause, cueNext, fireHot, addFiles, runPreflight, save, openShow, loadShow,
    fillerPlay, fillerFadeOut, fillerState, buildStatus, buildProgram, showRemaining, gainFor, nextAfter, setHotFile, hotBuffers, E, queue: () => queue.length + (analysing ? 1 : 0),
    web, webRows, webSnap, webOurs, webCheck, webCueChanges, openWeb, sm, smS, smStart, smStop, smRender, smOnMsg, smApplyTouch, smBaseline };

  // The clock (cues, transitions, stalls), the screen text and the drawing loop. Started once only: a second copy
  // of the clock would run every transition check twice.
  let loopsStarted = false;
  function startLoops() { if (loopsStarted) return; loopsStarted = true; requestAnimationFrame(frame); setInterval(safe(updateText), 100); setInterval(safe(tick), 25); }
  boot().catch(err => { oops(err); startLoops(); try { desk.bootDone(); } catch (_) {} });
})();
