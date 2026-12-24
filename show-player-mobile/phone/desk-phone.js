// Recital Show Player on a phone: the stand-in for the desktop app's bridge (preload.js).
// The show page calls window.desk.* for everything that needs the computer (files, settings, the sound card, keeping
// awake). On a phone there is no Electron main process, so this file answers those calls with what a phone has:
// music and shows are kept in the app's own storage (IndexedDB), files come from the phone's file picker, and
// things a phone can't do (a projector window, live streaming, Stream Deck, a backup laptop) answer "not here".
// Loaded before js/app.js. Plain script, no bundler, like the rest of the app.
'use strict';
(() => {
  const VERSION = '__PHONE_VERSION__'; // filled in by tools/build-www.js
  const BUILD = '__PHONE_BUILD__';
  // Native plugins, by name, only inside the Android/iPhone app (phone/capacitor.js gives registerPlugin).
  const Cap = window.Capacitor;
  const native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  const plugins = {};
  const plugin = name => { if (!native) return null; try { return plugins[name] || (plugins[name] = Cap.registerPlugin ? Cap.registerPlugin(name) : Cap.Plugins[name] || null); } catch (_) { return null; } };
  const platform = Cap && Cap.getPlatform ? Cap.getPlatform() : 'web';

  /* ---------- storage: one IndexedDB with the music files and small key/value records ---------- */
  const DB_NAME = 'recital-show-player-phone';
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' }); if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (store, mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(store, mode), s = t.objectStore(store); const out = fn(s); t.oncomplete = () => res(out && 'result' in out ? out.result : out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('storage aborted')); }); };
  const kvGet = key => tx('kv', 'readonly', s => s.get(key));
  const kvSet = (key, v) => tx('kv', 'readwrite', s => s.put(v, key));
  const kvDel = key => tx('kv', 'readwrite', s => s.delete(key));
  const fileGet = id => tx('files', 'readonly', s => s.get(id));
  const filesAll = () => tx('files', 'readonly', s => s.getAll());
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (_) {} // ask the phone not to clear it when space is low

  // A file kept on the phone has the path "phone:/<id>/<name>". The page plays it from a blob: address made here.
  const PFX = 'phone:/';
  const isOurs = p => typeof p === 'string' && p.startsWith(PFX);
  const idOf = p => isOurs(p) ? p.slice(PFX.length).split('/')[0] : '';
  const baseName = p => String(p || '').split(/[\\/]/).pop();
  const urls = new Map(); // id -> blob URL
  const meta = new Map(); // id -> { id, name, size, mtime, type }
  const ready = (async () => {
    try { for (const f of await filesAll()) { meta.set(f.id, { id: f.id, name: f.name, size: f.size, mtime: f.mtime, type: f.type }); urls.set(f.id, URL.createObjectURL(f.blob)); } }
    catch (err) { console.error('phone storage', err); }
  })();
  const pathOf = m => PFX + m.id + '/' + m.name;
  const newId = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

  async function keep(blob, name, mtime) {
    await ready;
    name = String(name || 'file').replace(/[\\/]+/g, ' ').slice(0, 160);
    const size = blob.size; mtime = Math.round(mtime || Date.now());
    for (const m of meta.values()) if (m.name === name && m.size === size) return pathOf(m); // the same file again
    const id = newId(), rec = { id, name, size, mtime, type: blob.type || '', blob };
    await tx('files', 'readwrite', s => s.put(rec));
    // Read it back, so the blob: address points at the copy in storage, not at the picker's temporary file.
    const back = await fileGet(id);
    meta.set(id, { id, name, size, mtime, type: rec.type }); urls.set(id, URL.createObjectURL(back ? back.blob : blob));
    return pathOf({ id, name });
  }
  const MEDIA = /\.(mp3|wav|wave|aif|aiff|flac|ogg|opus|m4a|aac|mp4|m4v|mov|webm|mkv)$/i;

  async function processedOf(id, name) {
    if (!/\.(mp3|wav|wave)$/i.test(name) || !window.SIProcessed) return null;
    try { const f = await fileGet(id); if (!f) return null; return SIProcessed.fromBytes(new Uint8Array(await f.blob.slice(0, SIProcessed.HEAD).arrayBuffer())); } catch (_) { return null; }
  }
  async function info(p) {
    await ready;
    const m = meta.get(idOf(p));
    if (!m) return { path: p, name: baseName(p), exists: false };
    return { path: p, name: m.name, exists: true, size: m.size, mtime: m.mtime, processed: await processedOf(m.id, m.name) };
  }

  /* ---------- the phone's file picker ---------- */
  // A file picker only opens straight after a tap. If this request came later (after a question or a check), a
  // sheet with a button asks for the tap first (phone-ui.js).
  function pick(opts = {}) {
    const ua = navigator.userActivation;
    if (ua && !ua.isActive && window.PhoneUI) return PhoneUI.tapToPick(opts.title || 'Choose files', () => pickNow(opts));
    return pickNow(opts);
  }
  function pickNow({ accept = '', multiple = false } = {}) {
    return new Promise(resolve => {
      const inp = document.createElement('input');
      inp.type = 'file'; if (accept) inp.accept = accept; inp.multiple = multiple;
      inp.style.cssText = 'position:fixed;left:-9999px;opacity:0';
      let done = false;
      const finish = files => { if (done) return; done = true; inp.remove(); resolve(files); };
      inp.addEventListener('change', () => finish([...(inp.files || [])]));
      inp.addEventListener('cancel', () => finish([]));
      document.body.append(inp);
      inp.click();
    });
  }
  const MEDIA_ACCEPT = 'audio/*,video/*,.dance,.mp3,.wav,.aif,.aiff,.flac,.ogg,.opus,.m4a,.aac,.mp4,.m4v,.mov,.webm';
  async function keepPicked(files, test = f => MEDIA.test(f.name) || /\.dance$/i.test(f.name)) {
    const out = [];
    for (const f of files) if (test(f)) out.push(await info(await keep(f, f.name, f.lastModified)));
    return out;
  }

  /* ---------- .dance files (zip) ---------- */
  async function unzip(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer()), dv = new DataView(buf.buffer);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip');
    const count = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const entries = new Map(), dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
      entries.set(name, { method, csize, off });
      p += 46 + nlen + xlen + clen;
    }
    const read = async name => {
      const e = entries.get(name); if (!e) return null;
      const lh = e.off, start = lh + 30 + dv.getUint16(lh + 26, true) + dv.getUint16(lh + 28, true);
      const raw = buf.subarray(start, start + e.csize);
      if (e.method === 0) return raw.slice();
      if (e.method !== 8) throw new Error('unsupported zip method');
      const ds = new DecompressionStream('deflate-raw');
      return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(ds)).arrayBuffer());
    };
    return { names: [...entries.keys()], read };
  }
  const audioType = ext => ({ mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' }[ext] || '');
  // The same as the desktop app's dance:import (main.js), with the song kept in the phone's storage.
  async function importDance(filePath, withCues) {
    try {
      const f = await fileGet(idOf(filePath)); if (!f) return { error: "The file couldn't be found." };
      const zip = await unzip(f.blob);
      const pj = await zip.read('project.json');
      if (!pj) return { error: "This isn't a Choreography Workbook file." };
      const data = JSON.parse(new TextDecoder().decode(pj));
      const p = data && data.project;
      if (!p || data.app !== 'choreo-workbook') return { error: "This isn't a Choreography Workbook file." };
      const title = String(p.title || f.name.replace(/\.[^.]+$/, '')).slice(0, 120);
      const audioName = zip.names.find(n => /^media\/audio\.[a-z0-9]+$/i.test(n));
      if (!audioName) return { error: 'no-music', title };
      const ext = audioName.split('.').pop().toLowerCase();
      if (!MEDIA.test('x.' + ext)) return { error: `The music inside is a .${ext} file, which this app can't play.`, title };
      const bytes = await zip.read(audioName);
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))].slice(0, 4).map(b => b.toString(16).padStart(2, '0')).join('');
      const safeName = title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Dance';
      const dest = await keep(new Blob([bytes], { type: audioType(ext) }), `${safeName} ${hash}.${ext}`, Date.now());
      const offset = Number(p.offset) || 0, phrase = Number(p.phrase) || 8, bpm = Number(p.bpm) || 120;
      let beats = Array.isArray(p.beats) ? p.beats.map(Number) : data.si && Array.isArray(data.si.beats) ? data.si.beats.map(Number).filter(x => isFinite(x) && x >= offset - 0.002) : null;
      if (beats && (beats.length < 8 || beats.some((x, i) => !isFinite(x) || (i && !(x > beats[i - 1]))))) beats = null;
      const timeOfBeat = b => {
        if (!beats) return offset + b * 60 / bpm;
        const n = beats.length; if (b <= 0) return beats[0] + b * (beats[1] - beats[0]); if (b >= n - 1) return beats[n - 1] + (b - n + 1) * (beats[n - 1] - beats[n - 2]);
        const i = Math.floor(b); return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
      };
      const sections = (Array.isArray(p.sections) ? p.sections : []).filter(x => x && x.name).map(x => ({ name: String(x.name).slice(0, 80), start: Math.max(1, Math.round(Number(x.start) || 1)) }));
      const counts = { uid: String(p.uid || ''), updated: Number(p.updated) || 0, bpm, offset, phrase, beats: beats ? beats.map(x => Math.round(x * 10000) / 10000) : null, sections };
      const cues = [];
      if (withCues) {
        for (const s of Array.isArray(p.sections) ? p.sections : []) {
          const t = timeOfBeat((Math.max(1, Number(s.start) || 1) - 1) * phrase);
          if (s && s.name && isFinite(t)) cues.push({ t: Math.round(Math.max(0, t) * 10) / 10, type: 'note', text: String(s.name).slice(0, 80), fromDance: true });
        }
        for (const fm of Array.isArray(p.formations) ? p.formations : []) {
          const t = timeOfBeat(Number(fm.at) || 0);
          if (fm && fm.name && isFinite(t)) cues.push({ t: Math.round(Math.max(0, t) * 10) / 10, type: 'stage', text: ('Formation: ' + String(fm.name)).slice(0, 80), fromDance: true });
        }
        cues.sort((a, b) => a.t - b.t);
      }
      const props = (Array.isArray(p.props) ? p.props : []).map(x => x && x.name ? String(x.name).slice(0, 60) : '').filter(Boolean);
      const inf = await info(dest);
      const processed = (window.SIProcessed && SIProcessed.normalize(p.audio && p.audio.processed)) || inf.processed || null;
      return { info: inf, meta: { processed, dance: title, cls: String(p.style || '').slice(0, 60), cues, props, counts, title: p.audio && p.audio.name ? String(p.audio.name).replace(/\.[^.]+$/, '').slice(0, 120) : title } };
    } catch (err) { console.error('.dance import', err); return { error: "The file couldn't be read. It may be damaged." }; }
  }

  /* ---------- SI Dance Files: the one folder every studio app saves .dance files to and looks in first ----------
   * (DANCE-FORMAT.md, "Where .dance files live"). Android: Documents/SI Dance Files, shared by all the SI apps,
   * through the SIDanceFolder plugin (asks once to allow the folder; si-files.js wraps it). iPhone: apps can't
   * share a folder, so it's this app's own Documents/SI Dance Files (seen in the Files app under "Show Player").
   * In a browser (tests) it's the .dance files kept in the app's storage. A .dance added from somewhere else gets a
   * copy in the folder, so it's there next time. */
  const DANCE_DIR = 'SI Dance Files';
  const danceSeen = new Map(); // path from the list -> the file's entry
  const androidFolder = () => (window.SIFiles && SIFiles.android && SIFiles.android()) || null;
  const iosFs = () => (platform === 'ios' && plugin('Filesystem')) || null;
  async function listDance() {
    danceSeen.clear();
    const and = androidFolder();
    if (and) {
      const r = await and.list();
      if (r.allow) return r;
      for (const f of r.files) { f.path = f.uri; danceSeen.set(f.uri, f); }
      return r;
    }
    const fsp = iosFs();
    if (fsp) {
      await fsp.mkdir({ path: DANCE_DIR, directory: 'DOCUMENTS', recursive: true }).catch(() => {});
      const files = [];
      const scan = async (dir, sub) => {
        let ents = [];
        try { ents = (await fsp.readdir({ path: dir, directory: 'DOCUMENTS' })).files || []; } catch (_) { return; }
        for (const e of ents) {
          const name = typeof e === 'string' ? e : e.name;
          if (!name || name.startsWith('.')) continue;
          if (e.type === 'directory') { if (!sub) await scan(dir + '/' + name, name); continue; }
          if (!/\.dance$/i.test(name)) continue;
          const f = { name: name.replace(/\.dance$/i, ''), path: 'iosdance:/' + dir + '/' + name, folder: sub || '', size: e.size || 0, mtime: e.mtime || 0, file: dir + '/' + name };
          files.push(f); danceSeen.set(f.path, f);
        }
      };
      await scan(DANCE_DIR, '');
      files.sort((a, b) => b.mtime - a.mtime);
      return { dir: 'On this iPhone › Show Player › ' + DANCE_DIR, files };
    }
    await ready;
    const files = [...meta.values()].filter(m => /\.dance$/i.test(m.name)).map(m => ({ name: m.name.replace(/\.dance$/i, ''), path: pathOf(m), folder: '', size: m.size, mtime: m.mtime }));
    files.sort((a, b) => b.mtime - a.mtime);
    return { dir: 'This app › ' + DANCE_DIR, files };
  }
  // A file chosen in the list, brought into the app's storage like any picked file.
  async function danceInfo(p) {
    const f = danceSeen.get(p);
    if (isOurs(p)) return info(p);
    if (!f) return null;
    let blob;
    const and = androidFolder();
    if (and && f.uri) blob = await and.file(f);
    else if (iosFs() && f.file) {
      const { uri } = await iosFs().getUri({ path: f.file, directory: 'DOCUMENTS' });
      try { blob = await (await fetch(Cap.convertFileSrc(uri))).blob(); }
      catch (_) { const r = await iosFs().readFile({ path: f.file, directory: 'DOCUMENTS' }); blob = new Blob([Uint8Array.from(atob(r.data), c => c.charCodeAt(0))]); }
    }
    if (!blob) return null;
    return info(await keep(blob, f.name + '.dance', f.mtime || Date.now()));
  }
  // A .dance from somewhere else: keep a copy in the folder (Android only once the folder is allowed, so this never
  // pops up the phone's folder picker by itself).
  async function copyToDanceFolder(file) {
    try {
      const and = androidFolder();
      if (and) { const st = await and.status(); if (st && st.allowed) await and.save(file.name, file); return; }
      const fsp = iosFs();
      if (fsp) {
        const u8 = new Uint8Array(await file.arrayBuffer()); let b = '';
        for (let i = 0; i < u8.length; i += 0x8000) b += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        await fsp.writeFile({ path: DANCE_DIR + '/' + file.name.replace(/[\\/:*?"<>|]+/g, ' '), data: btoa(b), directory: 'DOCUMENTS', recursive: true });
      }
    } catch (err) { log('copy to SI Dance Files failed', String(err && err.message || err)); }
  }
  async function chooseDance() {
    const files = await pick({ accept: '.dance,application/zip,application/octet-stream', multiple: true, title: 'Add a .dance file' });
    const out = await keepPicked(files, f => /\.dance$/i.test(f.name));
    for (const f of files) if (/\.dance$/i.test(f.name)) copyToDanceFolder(f);
    return out;
  }

  /* ---------- shows ---------- */
  // A show is kept on the phone under its name ("phoneshow:/Spring Recital"). A .recital file from the desktop app
  // can be opened too: its songs are matched by file name with the music already on the phone.
  const SHOW_PFX = 'phoneshow:/';
  const FORMAT = 1;
  const byName = async () => { await ready; const m = new Map(); for (const x of meta.values()) m.set(x.name.toLowerCase(), pathOf(x)); return m; };
  async function relink(show) {
    const names = await byName();
    const fix = t => { if (t && t.path && !meta.has(idOf(t.path))) { const p = names.get(String(t.name || baseName(t.path)).toLowerCase()) || names.get(baseName(t.path).toLowerCase()); if (p) t.path = p; } };
    (show.tracks || []).forEach(fix); (show.filler || []).forEach(fix); (show.hotCues || []).forEach(fix);
    return show;
  }
  async function openShow(filePath) {
    let data;
    if (filePath && filePath.startsWith(SHOW_PFX)) data = await kvGet('show:' + filePath.slice(SHOW_PFX.length));
    else {
      if (window.PhoneUI) { // the shows kept on this phone, or a file
        const choice = await PhoneUI.chooseShow(await desk._phone.savedShows());
        if (!choice) return null;
        if (choice.path) return openShow(choice.path);
      }
      const [file] = await pick({ title: 'Open a show file' });
      if (!file) return null;
      try { data = JSON.parse(await file.text()); } catch (_) { throw new Error("This file wasn't made by Recital Show Player."); }
      filePath = null;
    }
    if (!data || data.app !== 'recital-show-player' || !data.show) throw new Error("This file wasn't made by Recital Show Player.");
    if ((data.format || 1) > FORMAT) throw new Error('This show was saved by a newer version of Recital Show Player. Update the app to open it.');
    const show = await relink(data.show);
    const name = String(show.name || 'Recital').replace(/[\\/]+/g, ' ').trim() || 'Recital';
    if (!filePath) { filePath = SHOW_PFX + name; await kvSet('show:' + name, { app: 'recital-show-player', format: FORMAT, saved: new Date().toISOString(), show }); await addShowName(name); }
    return { path: filePath, show };
  }
  async function addShowName(name) { const list = new Set((await kvGet('shows')) || []); list.add(name); await kvSet('shows', [...list]); }
  async function saveShow(filePath, show, saveAs) {
    let name = String(show.name || 'Recital').replace(/[\\/]+/g, ' ').trim() || 'Recital';
    if (filePath && filePath.startsWith(SHOW_PFX) && !saveAs) name = filePath.slice(SHOW_PFX.length);
    const doc = { app: 'recital-show-player', format: FORMAT, saved: new Date().toISOString(), show };
    const prev = await kvGet('show:' + name); if (prev) await kvSet('show-bak:' + name, prev);
    await kvSet('show:' + name, doc);
    await addShowName(name);
    if (saveAs) exportShow(name, doc).catch(() => {});
    return { path: SHOW_PFX + name };
  }
  // "Save as" also hands a copy of the .recital file to the phone (Files / Downloads / share sheet), to move to a laptop.
  async function exportShow(name, doc) {
    const text = JSON.stringify(doc, null, 1), file = name.replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.recital';
    const fs = plugin('Filesystem');
    if (fs) { await fs.writeFile({ path: 'Recital Show Player/' + file, data: text, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true }); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = file; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  /* ---------- logs (kept in memory and storage, newest 400 lines) ---------- */
  const logLines = [];
  let logSave = 0;
  function log(...parts) {
    const line = new Date().toISOString() + ' ' + parts.map(x => typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch (_) { return String(x); } })()).join(' ');
    logLines.push(line); if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
    clearTimeout(logSave); logSave = setTimeout(() => kvSet('log', logLines.slice()).catch(() => {}), 2000);
    if (/error|failed|rejection/i.test(String(parts[0]))) console.warn('[show]', line); else console.log('[show]', line);
  }

  /* ---------- keeping the screen on during the show ---------- */
  let wake = null;
  async function blockSleep(on) {
    const ka = plugin('KeepAwake');
    try { if (ka) { await (on ? ka.keepAwake() : ka.allowSleep()); return true; } } catch (_) {}
    try {
      if (on && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
      if (!on && wake) { await wake.release(); wake = null; }
    } catch (_) {}
    return !!wake;
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wantAwake) blockSleep(true); });
  let wantAwake = false;

  // iPhone: play through the ring/silent switch, like a music app.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (_) {}

  /* ---------- the bridge ---------- */
  const no = () => {};
  const none = async () => null;
  const notHere = async () => ({ ok: false, error: "This isn't available in the phone version." });
  const listeners = {};
  const onFn = name => fn => { (listeners[name] = listeners[name] || []).push(fn); };
  const desk = {
    phone: true,
    platform,
    // Android: about 170 ms of sound buffered (Chrome's largest), so a busy moment on the phone doesn't skip.
    latencyHint: platform === 'android' || (!native && /Android/i.test(navigator.userAgent)) ? 0.17 : 'playback',
    mediaUrl: p => { const u = urls.get(idOf(p)); return u || 'about:blank#missing'; },
    bootStep: no,
    bootDone: () => {
      document.documentElement.classList.add('booted');
      const have = ['App', 'KeepAwake', 'Filesystem', 'Browser', 'SIDanceFolder'].map(n => n + '=' + !!(native && Cap.isPluginAvailable && Cap.isPluginAvailable(n)));
      console.log(`[phone] ready ${platform} ${VERSION} native=${native} ${have.join(' ')}`); // the Android smoke test looks for this
    },
    openHelp: section => { if (window.PhoneUI) PhoneUI.help(section); },
    sdEnable: no, sdState: no, sdInstall: notHere, onSdStatus: no, onSdAction: no,
    chooseMedia: async title => { const files = await pick({ accept: MEDIA_ACCEPT, multiple: true, title: title || 'Add music or video' }); for (const f of files) if (/\.dance$/i.test(f.name)) copyToDanceFolder(f); return keepPicked(files); },
    chooseDance, listDance, danceInfo, revealDance: null,
    statMedia: async paths => Promise.all((paths || []).map(info)),
    chooseImage: async () => { const [f] = await pick({ accept: 'image/*' }); return f ? keep(f, f.name, f.lastModified) : null; },
    videoCodec: async files => { const o = {}; for (const f of files || []) o[f] = null; return o; },
    convertVideo: notHere, onConvertProgress: no,
    importDance,
    // The desktop asks for a folder to search for missing songs; a phone picks the songs themselves.
    findMedia: async () => { const files = await pick({ accept: MEDIA_ACCEPT, multiple: true, title: 'Choose the missing songs' }); if (!files.length) return null; const out = {}; for (const f of files) if (MEDIA.test(f.name)) out[f.name.toLowerCase()] = await keep(f, f.name, f.lastModified); return out; },
    pathForFile: () => '',
    openShow, saveShow,
    pendingShow: async () => null,
    writeAutosave: async d => { await kvSet('autosave', d); return true; },
    readAutosave: async () => { await ready; const a = await kvGet('autosave'); if (a && a.show) await relink(a.show); return a || null; },
    readSettings: async () => { await ready; return (await kvGet('settings')) || null; },
    writeSettings: async s => { await kvSet('settings', s); return true; },
    snapshot: snap => { lastSnap = snap; const now = Date.now(); if (!snapAt || now - snapAt > 1000 || !snap || snap.state !== 'playing') { snapAt = now; kvSet('live', snap ? { ...snap, savedAt: now } : null).catch(() => {}); } },
    recovery: async () => {
      const s = await startSnap; startSnap = Promise.resolve(null); if (!s) return null;
      // The phone may close the app in the background. If that happened less than a minute ago in the middle of a
      // song, carry on like the desktop app does after a crash (when "carry on after a restart" is on).
      const crashed = (s.state === 'playing' || s.state === 'paused') && Date.now() - (s.savedAt || 0) < 60000;
      return { ...s, crashed, crashLoop: false, now: Date.now() };
    },
    log, openLogFolder: async () => { if (window.PhoneUI) PhoneUI.showLog(logLines.slice()); },
    revealMedia: none,
    runSheetPdf: async html => { if (window.PhoneUI) PhoneUI.print(html); return { ok: true }; },
    updateCheck: async () => ({ ok: true, none: true, phone: true }),
    standbyConfig: async () => ({ ok: false }), findMediaIn: async () => ({}), chooseFolder: none,
    standbySend: no, standbyTellMain: no, onStandbyStatus: no, onStandbyMsg: no,
    updateDownload: notHere, updateInstall: notHere, updatePage: none, onUpdateProgress: no,
    fxModules: async () => [], fxFolder: none, fxCheck: async () => ({ ok: true, none: true }), fxDownload: notHere, fxPage: none,
    blockSleep: async on => { wantAwake = !!on; return blockSleep(!!on); },
    displays: async () => [], chooseDisplay: none, identifyDisplays: none, moveVideo: none, videoScreen: none, onDisplaysChanged: no,
    systemInfo: async () => {
      let disk = null; try { const e = await navigator.storage.estimate(); disk = e.quota - e.usage; } catch (_) {}
      return { platform, phone: true, version: VERSION, versionText: VERSION + (BUILD && BUILD !== '0' ? ` (build ${BUILD})` : ''), build: +BUILD || 0, cpus: navigator.hardwareConcurrency || 4, totalMem: (navigator.deviceMemory || 4) * 1073741824, freeMem: null, disk, userDir: '', powerBlocked: wantAwake, onBattery: null };
    },
    startupPrefs: async () => ({}), setStartupPrefs: async () => true,
    relaunch: async () => { location.reload(); },
    openExternal: async url => { if (/^https?:/i.test(url)) { const b = plugin('Browser'); if (b) b.open({ url }); else window.open(url, '_blank', 'noopener'); } },
    collectMedia: async (_showPath, paths) => ({ map: Object.fromEntries((paths || []).map(p => [p, p])), copied: 0, skipped: (paths || []).length, dir: 'this phone' }),
    onCollectProgress: no, onGpuGone: no,
    streamCheck: async () => ({ ok: false, error: "Live streaming isn't available in the phone version." }), streamEncoders: async () => [], speedTest: notHere,
    showCheck: async () => ({ phone: true }), driveSpeed: async () => [], openSettingsPage: none,
    streamStart: notHere, streamData: no, streamPcm: no, streamStop: async () => true, onStreamState: no,
    wpConfigure: async () => true, wpTest: notHere, wpProgram: no, wpStatus: no, onWpState: no, onWpChat: no, wpChatSend: notHere,
    plGet: notHere, plCues: notHere, plFolder: async () => ({ folder: '' }), plDownload: async () => ({ files: {}, errors: [], error: "This isn't available in the phone version." }), plCancel: none, onPlProgress: no, onPlRev: no,
    showBackup: async () => ({ ok: true }),
    onStats: no, onPower: no,
    selftestGpu: async () => ({ ok: true }),
    onMenu: onFn('menu'), onIncomingShow: onFn('incoming'),
    // for the phone screens (phone-ui.js)
    _phone: { plugin, native, ready, kvGet, kvSet, kvDel, filesAll, meta, urls, keep, listeners, logLines, PFX, SHOW_PFX, relink, exportShow,
      async savedShows() { return ((await kvGet('shows')) || []).slice().sort(); },
      async removeFile(id) { await tx('files', 'readwrite', s => s.delete(id)); const u = urls.get(id); if (u) URL.revokeObjectURL(u); urls.delete(id); meta.delete(id); } }
  };
  let lastSnap = null, snapAt = 0;
  let startSnap = kvGet('live').then(s => s || null, () => null); // read before this run writes its own
  // A page that never answers is worse than "not available": anything not listed answers null.
  window.desk = new Proxy(desk, { get: (o, k) => (k in o ? o[k] : (typeof k === 'string' && k.startsWith('on') ? no : none)) });

})();
