// Stress test: pushes the real app as hard as a show could (and harder), and measures how it copes.
//   big      a 250-song show: adding and measuring them, drawing the list, saving and opening, moving songs about
//   bad      broken and odd files: empty, random bytes, cut short, text called .mp3, emoji and very long names
//   mash     3000 random show controls fired as fast as possible (GO, fades, stop, pause, cue, hot sounds, volume)
//   keys     2000 random key presses on the main window, dialogs and all
//   all      everything at once for STRESS_MIN minutes: show with crossfades, video output with camera and
//            overlay, practice stream, four Stream Decks, hot sounds every 1.5 s, lobby music in an intermission,
//            the frequency display and the 32-band EQ; samples sound dropouts, lag, memory and the stream's speed
// Usage: node test/stress-test.js            STRESS_PHASES=big,all   STRESS_MIN=5   STRESS_SONGS=250
//        STRESS_OUT=<folder> keeps summary.txt and samples.csv there.
'use strict';
const { _electron: electron } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path'), fs = require('fs'), os = require('os');
const FFMPEG = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch (_) { /* not installed */ }
  return require('ffmpeg-static');
})();
const APP = path.join(__dirname, '..');
const PHASES = (process.env.STRESS_PHASES || 'big,bad,mash,keys,all').split(',');
const NO = (process.env.STRESS_NO || '').split(',').filter(Boolean); // parts of 'all' to leave off: video, cam, stream, decks, hots, eq
const SHOWMIC = process.env.STRESS_SHOWMIC === '1'; // the show mic listening too (with the pretend room as its mic)
const MIN = +process.env.STRESS_MIN || 5, SONGS = +process.env.STRESS_SONGS || 250;
const VIDEO = process.env.STRESS_VIDEO || '1280x720', STQ = process.env.STRESS_STQ || '720'; // the video number's size, and the stream quality
const OUT = process.env.STRESS_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'stress-out-'));
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], notes = [];
const ok = (cond, msg) => { results.push([!!cond, msg]); console.log((cond ? 'PASS ' : 'FAIL ') + msg); };
const note = msg => { notes.push(msg); console.log('INFO ' + msg); };
const rnd = n => Math.floor(Math.random() * n);

(async () => {
  const T0 = Date.now(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stress-')), media = path.join(tmp, 'media');
  fs.mkdirSync(media);
  const mk = (n, args) => { const p = path.join(media, n); execFileSync(FFMPEG, ['-v', 'error', '-y', ...args, p]); return p; };
  const tone = (n, f, d, db = 10) => mk(n, ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}:sample_rate=48000`, '-af', `volume=${db}dB,aformat=channel_layouts=stereo`]);
  const music = (n, d) => mk(n, ['-f', 'lavfi', '-i', `anoisesrc=color=pink:duration=${d}:sample_rate=44100:amplitude=0.25`, '-f', 'lavfi', '-i', `sine=frequency=110:duration=${d}:sample_rate=44100`,
    '-filter_complex', '[1]volume=4[b];[0][b]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo', '-b:a', '192k']);
  console.log(`stress test on ${process.platform}: ${os.cpus().length} cores (${os.cpus()[0].model}), ${(os.totalmem() / 2 ** 30).toFixed(1)} GB; phases ${PHASES.join(', ')}`);

  const songs = [music('Opening.mp3', 40), tone('Tap Trio.wav', 550, 30), music('Jazz.mp3', 35),
    mk('Video Number.mp4', ['-f', 'lavfi', '-i', `testsrc=size=${VIDEO}:rate=30:duration=30`, '-f', 'lavfi', '-i', 'sine=frequency=880:duration=30', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']),
    tone('Lyrical.wav', 330, 30), music('Finale.mp3', 45)];
  const hots = Array.from({ length: 8 }, (_, i) => tone(`Hot ${i + 1}.wav`, 600 + i * 90, 1.5 + (i % 3)));
  const lobby = [music('Walk-in 1.mp3', 60), music('Walk-in 2.mp3', 60)];

  const app = await electron.launch({ executablePath: require('electron'),
    args: [APP, '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--js-flags=--expose-gc', `--user-data-dir=${path.join(tmp, 'profile')}`],
    env: { ...process.env, SHOW_PLAYER_DATA: path.join(tmp, 'data'), SHOW_PLAYER_MAXIMIZE: '1', SHOW_PLAYER_NO_OPEN: '1', SHOW_PLAYER_SD_PORT: String(42000 + rnd(9000)), SHOW_PLAYER_STREAM_OUT: path.join(tmp, 'stream.flv') } });
  const win = await (async a => { for (let i = 0; i < 300; i++) { const w = a.windows().find(p => /index\.html/.test(p.url())); if (w) return w; await new Promise(r => setTimeout(r, 100)); } return a.firstWindow(); })(app); const errs = []; win.on('pageerror', e => errs.push(e.message));
  await win.waitForFunction(() => window.SP && document.getElementById('showName').value !== '', null, { timeout: 60000 });
  const sp = (fn, arg) => win.evaluate(fn, arg);
  const stub = () => sp(() => { window.confirm = () => true; window.alert = () => {}; window.prompt = () => null; });
  await stub();
  const addMedia = (files, where = 'show') => sp(async ([f, w]) => SP.addFiles(await window.desk.statMedia(f), w), [files, where]);
  const waitFor = (fn, arg, timeout) => win.waitForFunction(fn, arg, { timeout, polling: 200 });
  const procMem = () => app.evaluate(({ app }) => app.getAppMetrics().reduce((s, x) => s + (x.memory ? x.memory.workingSetSize / 1024 : 0), 0)).catch(() => 0);
  const vitals = () => sp(() => { if (window.gc) window.gc(); return { heap: performance.memory.usedJSHeapSize / 1048576, dom: document.getElementsByTagName('*').length, glitches: SP.glitch.count, glitchMs: SP.glitch.ms }; });
  const responsive = async () => { const t = Date.now(); await Promise.race([sp(() => 1), sleep(5000)]); return Date.now() - t; };
  const timeIt = async (fn) => { const t = performance.now(); await fn(); return performance.now() - t; };
  const errCount = () => errs.length;

  // The everyday show (the other phases build on it)
  await addMedia(songs); await addMedia(lobby, 'filler');
  await waitFor(() => SP.S.show.tracks.length === 6 && SP.queue() === 0 && SP.S.show.tracks.every(t => t.an || t.anError), null, 180000);
  await sp(async (h) => { const info = await window.desk.statMedia(h); for (let i = 0; i < 8; i++) await SP.setHotFile(i, info[i]); }, hots);
  const base = await vitals(); note(`app started: page memory ${base.heap.toFixed(1)} MB, ${base.dom} screen elements, ${(await procMem()).toFixed(0)} MB in all`);

  // ---------------------------------------------------------------- big show
  if (PHASES.includes('big')) {
    console.log(`\n== ${SONGS}-song show ==`);
    const big = path.join(tmp, 'big'); fs.mkdirSync(big);
    const src = [songs[0], songs[1], songs[2], songs[4], songs[5]];
    const bigFiles = Array.from({ length: SONGS }, (_, i) => { const s = src[i % src.length], p = path.join(big, `${String(i + 1).padStart(3, '0')} Dance number ${i + 1}${path.extname(s)}`); fs.copyFileSync(s, p); return p; });
    const e0 = errCount();
    const tAdd = Date.now();
    await addMedia(bigFiles);
    let measured = true;
    await waitFor(n => SP.S.show.tracks.length >= n + 6 && SP.queue() === 0 && SP.S.show.tracks.every(t => t.an || t.anError), SONGS, 30 * 60000).catch(() => { measured = false; });
    const addSec = (Date.now() - tAdd) / 1000;
    const st = await sp(() => ({ n: SP.S.show.tracks.length, bad: SP.S.show.tracks.filter(t => t.anError).length, rows: document.querySelectorAll('#plist .row').length }));
    ok(measured && st.n === SONGS + 6 && st.bad === 0, `${SONGS} songs added and measured for loudness in ${addSec.toFixed(0)} s (${(addSec / SONGS * 1000).toFixed(0)} ms a song; ${st.bad} failed)`);
    ok(st.rows === st.n, `the running order shows all ${st.n} songs (${st.rows} rows)`);
    const render = await sp(() => { const t = []; for (let i = 0; i < 10; i++) { const a = performance.now(); SP.renderLists(); t.push(performance.now() - a); } t.sort((a, b) => a - b); return t[5]; });
    ok(render < 250, `drawing the ${st.n}-song list takes ${render.toFixed(0)} ms (under 250 ms)`);
    const moves = await sp(() => { const a = performance.now(); for (let i = 0; i < 200; i++) { const T = SP.S.show.tracks; SP.moveTrack(T[Math.floor(Math.random() * T.length)], Math.random() < 0.5 ? 'top' : 'end'); } return (performance.now() - a) / 200; });
    ok(moves < 100, `moving a song in the big show takes ${moves.toFixed(1)} ms on average (200 moves)`);
    const showFile = path.join(tmp, 'Big Show.recital');
    await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, showFile);
    const tSave = await timeIt(() => sp(() => SP.save(true)));
    const size = fs.existsSync(showFile) ? fs.statSync(showFile).size : 0;
    ok(size > 0 && tSave < 3000, `saving it takes ${tSave.toFixed(0)} ms (${(size / 1024).toFixed(0)} KB)`);
    const tOpen = await timeIt(async () => { await sp(f => SP.openShow(f), showFile); await waitFor(n => SP.S.show.tracks.length === n, st.n, 60000); });
    ok(tOpen < 8000, `opening it again takes ${tOpen.toFixed(0)} ms`);
    const tPre = await timeIt(() => sp(() => SP.runPreflight().then(() => { const d = document.getElementById('dlgPreflight'); if (d && d.open) d.close(); })));
    ok(tPre < 30000, `the pre-show check of ${st.n} songs takes ${(tPre / 1000).toFixed(1)} s`);
    const rs = await timeIt(() => sp(() => SP.runSheetHTML ? SP.runSheetHTML() : ''));
    note(`run sheet for ${st.n} songs builds in ${rs.toFixed(0)} ms`);
    await sp(() => { SP.go(); }); await sleep(1500);
    const playing = await sp(() => SP.S.live.state === 'playing' && SP.active.time > 0.3);
    const v = await vitals(), lag = await responsive();
    ok(playing && lag < 500, `with ${st.n} songs loaded it still plays, and answers in ${lag} ms; page memory ${v.heap.toFixed(1)} MB, ${v.dom} screen elements, ${(await procMem()).toFixed(0)} MB in all`);
    ok(errCount() === e0, `no page errors with the big show${errCount() > e0 ? ': ' + errs.slice(e0, e0 + 3).join(' | ') : ''}`);
    // back to the everyday show
    await sp(async () => { SP.stopNow(false); const keep = SP.S.show.tracks.slice(0, 6); SP.S.show.tracks = keep; SP.renderLists(); });
    const l2 = await sp(() => SP.S.show.tracks.map(t => t.title).join(','));
    note('back to the 6-song show: ' + l2);
  }

  // ---------------------------------------------------------------- bad files
  if (PHASES.includes('bad')) {
    console.log('\n== broken and odd files ==');
    const e0 = errCount(), n0 = await sp(() => SP.S.show.tracks.length);
    const bad = path.join(tmp, 'bad'); fs.mkdirSync(bad);
    const w = (n, data) => { const p = path.join(bad, n); fs.writeFileSync(p, data); return p; };
    const real = fs.readFileSync(songs[0]);
    const files = [w('Empty.mp3', ''), w('Random bytes.wav', require('crypto').randomBytes(200000)), w('Cut short.mp3', real.subarray(0, Math.floor(real.length / 3))),
      w('Actually text.mp3', 'this is not music\n'.repeat(500)), w('Wrong extension.mp4', real), w('Ünïcødé 💃 Dança — “Quote”.mp3', real),
      w('A'.repeat(180) + '.mp3', real), w('Fake video.mov', require('crypto').randomBytes(50000))];
    await addMedia(files);
    let settled = true;
    await waitFor(n => SP.queue() === 0 && SP.S.show.tracks.length >= n && SP.S.show.tracks.every(t => t.an || t.anError || t.missing), n0, 120000).catch(() => { settled = false; });
    const res = await sp(n => SP.S.show.tracks.slice(n).map(t => ({ title: t.title.slice(0, 40), an: !!t.an, err: t.anError || '', dur: t.duration })), n0);
    note('what happened to each: ' + res.map(r => `${r.title}: ${r.an ? 'ok ' + Math.round(r.dur) + ' s' : 'refused (' + String(r.err).slice(0, 60) + ')'}`).join(' | '));
    ok(settled, `the app finishes with every broken file (added ${res.length} of ${files.length}) without getting stuck`);
    const good = res.filter(r => r.an).map(r => r.title);
    ok(good.some(t => t.startsWith('Ünïcødé')) && good.some(t => t.startsWith('AAAA')), 'the emoji name and the 180-letter name work like any other song');
    const pre = await sp(() => SP.runPreflight().then(() => { const d = document.getElementById('dlgPreflight'); const txt = d ? d.textContent : ''; if (d && d.open) d.close(); return txt; }));
    note('pre-show check on them: ' + (pre.match(/Cut short|Random bytes|Empty|Actually text|Fake video/g) || []).length + ' mentions of the broken files');
    // play the broken ones: the show must carry on
    await sp(n => { SP.stopNow(false); SP.S.live.state = 'standby'; const t = SP.S.show.tracks[n]; if (t) SP.cueNext(t.id); }, n0);
    await sp(() => SP.go()); await sleep(3000);
    const after = await sp(() => ({ state: SP.S.live.state, failed: SP.S.live.failed ? 1 : 0 }));
    note(`GO on the empty file: state ${after.state}`);
    await sp(n => { SP.stopNow(false); SP.S.show.tracks = SP.S.show.tracks.slice(0, n); SP.renderLists(); SP.S.live.state = 'standby'; SP.cueNext(SP.S.show.tracks[0].id); }, n0);
    await sp(() => SP.go()); await sleep(1500);
    ok(await sp(() => SP.S.live.state === 'playing' && SP.active.time > 0.3), 'after the broken files a good song still plays');
    ok(errCount() === e0, `no page errors from broken files${errCount() > e0 ? ': ' + errs.slice(e0, e0 + 3).join(' | ') : ''}`);
    await sp(() => SP.stopNow(false));
  }

  // ---------------------------------------------------------------- button mashing
  if (PHASES.includes('mash')) {
    console.log('\n== 3000 random show controls ==');
    const e0 = errCount(), g0 = (await vitals()).glitches;
    await sp(() => { const T = SP.S.show.tracks; T.forEach((t, i) => { t.transition = ['straight', 'crossfade', 'stop'][i % 3]; t.xfade = 2; }); });
    const r = await sp(async () => {
      const wait = ms => new Promise(res => setTimeout(res, ms));
      const acts = ['go', 'go', 'go', 'fadeToNext', 'fadeOut', 'pause', 'stopNow', 'cue', 'restart', 'hot', 'hot', 'hot', 'vol', 'lobby', 'break'];
      let maxDecks = 0, maxHot = 0, threw = 0; const names = {}, why = [];
      const t0 = performance.now();
      for (let i = 0; i < 3000; i++) {
        const a = acts[Math.floor(Math.random() * acts.length)]; names[a] = (names[a] || 0) + 1;
        try {
          if (a === 'go') SP.go(); else if (a === 'fadeToNext') SP.fadeToNext(); else if (a === 'fadeOut') SP.fadeOut(); else if (a === 'pause') SP.pause();
          else if (a === 'stopNow') SP.stopNow(Math.random() < 0.5); else if (a === 'restart') SP.restart();
          else if (a === 'cue') { const T = SP.S.show.tracks; SP.cueNext(T[Math.floor(Math.random() * T.length)].id); }
          else if (a === 'hot') SP.fireHot(Math.floor(Math.random() * 8));
          else if (a === 'vol') { SP.S.settings.masterDb = Math.round((Math.random() * 18 - 12) * 2) / 2; SP.syncMaster(); }
          else if (a === 'lobby') document.getElementById(Math.random() < 0.5 ? 'fPlay' : 'fNext').click();
          else if (a === 'break') { if (SP.S.live.inBreak) SP.endBreak(); else if (Math.random() < 0.3) SP.startBreak({ id: 'stress', minutes: 1 }); }
        } catch (e) { threw++; if (why.length < 5) why.push(`${a}: ${e && e.message} @ ${String(e && e.stack || '').split('\n')[1] || ''}`.trim()); }
        maxDecks = Math.max(maxDecks, SP.decks.filter(d => !d.el.paused).length);
        const hp = SP.S.show.hotCues.filter(h => h && SP.E.hotPlaying(h.id)).length; maxHot = Math.max(maxHot, hp);
        if (i % 7 === 0) await wait(Math.random() * 25);
      }
      return { ms: performance.now() - t0, maxDecks, maxHot, threw, names, why };
    });
    await sleep(1500);
    note(`3000 controls in ${(r.ms / 1000).toFixed(1)} s: ${Object.entries(r.names).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    ok(r.threw === 0, `no control threw an error (${r.threw}${r.why.length ? ': ' + r.why.join(' | ') : ''})`);
    ok(r.maxDecks <= 2, `never more than two songs playing at once (most seen: ${r.maxDecks})`);
    ok(r.maxHot <= 8, `hot sounds never stacked up (most at once: ${r.maxHot})`);
    await sp(async () => { SP.stopNow(false); if (SP.S.live.inBreak) SP.endBreak(); await SP.resetShow(); });
    await sleep(500);
    await sp(() => SP.go()); await sleep(1500);
    const st = await sp(() => ({ state: SP.S.live.state, t: SP.active && SP.active.time, playing: SP.decks.filter(d => !d.el.paused).length }));
    ok(st.state === 'playing' && st.t > 0.3 && st.playing === 1, `after the mashing, Reset and GO play the show normally (${JSON.stringify(st)})`);
    ok(errCount() === e0, `no page errors from mashing${errCount() > e0 ? ': ' + errs.slice(e0, e0 + 3).join(' | ') : ''}`);
    note(`sound dropouts counted during mashing: ${(await vitals()).glitches - g0}`);
    await sp(() => SP.stopNow(false));
  }

  // ---------------------------------------------------------------- keyboard monkey
  if (PHASES.includes('keys')) {
    console.log('\n== 2000 random key presses ==');
    const e0 = errCount();
    const keys = ['Space', 'Space', 'Escape', 'Escape', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
      ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''), 'F1', 'F5', 'F11', 'Shift+Tab', 'Control+z', 'Control+y', 'Control+f', 'Shift+ArrowUp', 'Alt+ArrowDown'];
    // (not Ctrl+N or Ctrl+O: with every question answered Yes they'd swap the show for another, which tests nothing)
    const keepShow = await sp(() => JSON.stringify(SP.S.show));
    const tK = Date.now(); let stuck = 0;
    for (let i = 0; i < 2000; i++) {
      const k = keys[rnd(keys.length)];
      await win.keyboard.press(k, { delay: 0 }).catch(() => { stuck++; });
      if (i % 200 === 199) { await stub(); const ms = await responsive(); if (ms > 2000) stuck++; }
    }
    const kSec = (Date.now() - tK) / 1000;
    for (let i = 0; i < 5; i++) await win.keyboard.press('Escape');
    const left = await sp(() => { const open = [...document.querySelectorAll('dialog[open]')].map(d => d.id); document.querySelectorAll('dialog[open]').forEach(d => d.close()); return open; });
    note(`2000 keys in ${kSec.toFixed(0)} s; dialogs left open: ${left.join(', ') || 'none'}`);
    ok(stuck === 0, `the window kept answering throughout (${stuck} slow moments)`);
    await sp(async () => { SP.stopNow(false); if (SP.S.live.inBreak) SP.endBreak(); await SP.resetShow(); });
    await sp(() => SP.go()); await sleep(1500);
    const kChanged = await sp(k => JSON.stringify(SP.S.show.tracks.map(t => t.id)) !== JSON.stringify(JSON.parse(k).tracks.map(t => t.id)), keepShow);
    note(`the key presses ${kChanged ? 'changed' : 'did not change'} the running order`);
    await sp(k => { SP.stopNow(false); SP.loadShow(JSON.parse(k), null, true); }, keepShow); await sleep(800);
    const kst = await sp(() => ({ state: SP.S.live.state, t: SP.active && SP.active.time, songs: SP.S.show.tracks.length, enabled: SP.S.show.tracks.filter(t => t.enabled).length, mode: document.documentElement.dataset.mode || '', standby: SP.S.live.standbyId }));
    if (kst.enabled === 0 || kst.state !== 'playing') {
      // The monkey answers Yes to every question, so Delete or New Show can empty the show. Put the songs back and try again.
      note(`after the keys: ${JSON.stringify(kst)}`);
      await sp(() => { if (!SP.S.show.tracks.length) return; SP.S.show.tracks.forEach(t => { t.enabled = true; }); SP.renderLists(); });
      await sp(async () => { SP.stopNow(false); await SP.resetShow(); SP.go(); }); await sleep(1500);
    }
    ok(await sp(() => SP.S.live.state === 'playing' && SP.active.time > 0.3), `after the key presses the show still plays (${JSON.stringify(await sp(() => ({ state: SP.S.live.state, songs: SP.S.show.tracks.length })))})`);
    ok(errCount() === e0, `no page errors from the key presses${errCount() > e0 ? ': ' + errs.slice(e0, e0 + 3).join(' | ') : ''}`);
    await sp(() => SP.stopNow(false));
  }

  // ---------------------------------------------------------------- everything at once
  if (PHASES.includes('all')) {
    console.log(`\n== everything at once for ${MIN} min${NO.length ? ' (without ' + NO.join(', ') + ')' : ''} ==`);
    const e0 = errCount();
    await sp(async ([no, STQ_]) => {
      SP.S.show.tracks = SP.S.show.tracks.slice(0, 6);
      const T = SP.S.show.tracks;
      T.forEach((t, i) => { t.transition = ['straight', 'crossfade', 'crossfade', 'stop', 'crossfade', 'straight'][i]; t.xfade = 3; t.enabled = true; t.cues = [{ id: 'c' + i, t: 5, type: 'light', text: 'LX ' + i }, { id: 'd' + i, t: 12, type: 'sound', text: 'Snd ' + i }]; });
      Object.assign(SP.S.settings, { camOn: !no.includes('cam') && !no.includes('video'), outGraphics: !no.includes('video'), stQ: STQ_, specOn: true, geqOn: !no.includes('eq') });
      if (Array.isArray(SP.S.settings.geq)) SP.S.settings.geq = SP.S.settings.geq.map((_, i) => Math.round(Math.sin(i / 3) * 6));
      SP.applySettings(); SP.renderLists();
      await SP.resetShow();
    }, [NO, STQ]);
    if (!NO.includes('video')) {
    await win.click('#bVideo'); await win.waitForSelector('#dlgVideo[open] .screen'); await win.click('#vOpen'); await sleep(1500);
    if (!NO.includes('cam') && !(await sp(() => SP.camLiveNow()))) await sp(() => { const c = document.getElementById('camOn'); c.checked = true; c.dispatchEvent(new Event('change')); });
    await win.click('#ovlBox [data-preset="all"]').catch(() => {});
    await win.click('#dlgVideo button[value=close]').catch(() => {});
    }
    if (!NO.includes('stream')) await sp(() => SP.streamStart({ dry: true }));
    if (!NO.includes('decks')) await sp(() => {
      window.__decks = [0x0080, 0x006c, 0x0084, 0x009a].map(id => SP.sdu.attachTest(id));
      // the pretend decks record every picture they're sent (a real deck keeps nothing): empty that record so it
      // doesn't count as the app's memory
      window.__decksClear = setInterval(() => window.__decks.forEach(d => { d.sent.length = 0; d.feats.length = 0; }), 3000);
    });
    if (SHOWMIC) await sp(async () => {
      SP.E.simulateRoom([{ f: 200, gain: 3, q: 1.5 }, { type: 'highshelf', f: 6000, gain: -2 }], { delayMs: 15, gainDb: -12, noiseDb: -55, right: { bands: [{ f: 150, gain: 2, q: 2 }], delayMs: 2 } });
      Object.assign(SP.smS(), { on: true, touch: 'auto', ride: true, watch: true, ring: true, spk: true });
      await SP.smStart();
      window.__smCost = []; window.__smEvery = 1;
      window.__smIv = setInterval(() => { if (SP.sm.rep) { window.__smCost.push(SP.sm.rep.costMsPerSec); window.__smEvery = Math.max(window.__smEvery, SP.sm.every); } if (SP.sm.rep && SP.sm.rep.music && !SP.rq().live && !SP.sm.rep.learning) SP.E.showMicCmd({ op: 'learn', sec: 20 }); }, 1000);
    });
    await sleep(3000);
    const g0 = (await vitals()).glitches, t0 = Date.now(), rows = [];
    fs.writeFileSync(path.join(OUT, 'samples.csv'), 'sec,state,song,glitches,lagMax,heapMB,totalMB,streamLive,streamSpeed,cpu\n');
    let lastHot = 0, lastSample = 0, played = 0, lastCur = null, broke = false;
    while (Date.now() - t0 < MIN * 60000) {
      const st = await sp(() => ({ state: SP.S.live.state, cur: SP.S.live.currentId, inBreak: !!SP.S.live.inBreak })).catch(() => null);
      if (st) {
        if (st.cur && st.cur !== lastCur) { played++; lastCur = st.cur; }
        if (st.state === 'standby' || st.state === 'idle') {
          if (played % 4 === 3 && !st.inBreak) { await sp(() => { SP.startBreak({ id: 'stress', minutes: 1 }); document.getElementById('fPlay').click(); }).catch(() => {}); await sleep(8000); await sp(() => SP.endBreak()).catch(() => {}); }
          await sp(() => { SP.go(); }).catch(() => {});
        } else if (st.state === 'ended') await sp(() => { SP.resetShow().then(() => SP.go()); }).catch(() => {});
      }
      if (!NO.includes('hots') && Date.now() - lastHot > 1500) { lastHot = Date.now(); await sp(() => { const i = Math.floor(Math.random() * 8); if (SP.S.show.hotCues[i]) SP.fireHot(i); }).catch(() => {}); } // an empty key would open the file chooser
      if (Date.now() - lastSample > 10000) {
        lastSample = Date.now();
        const r = await sp(() => ({ g: SP.glitch.count, lag: SP.sys.maxLag || 0, heap: performance.memory.usedJSHeapSize / 1048576, live: !!(SP.streamer.state && SP.streamer.state.live), speed: SP.streamer.state && SP.streamer.state.stats || '', cpu: SP.sys.last ? Math.round(SP.sys.last.cpu) : -1, state: SP.S.live.state, song: SP.active && SP.active.track ? SP.active.track.title : '' }) ).catch(() => null);
        if (!r) { broke = true; break; }
        await sp(() => { SP.sys.maxLag = 0; }).catch(() => {});
        const tot = await procMem(), sec = Math.round((Date.now() - t0) / 1000);
        rows.push({ sec, ...r, tot });
        const line = [sec, r.state, JSON.stringify(r.song), r.g - g0, Math.round(r.lag), r.heap.toFixed(1), tot.toFixed(0), r.live, JSON.stringify(r.speed), r.cpu].join(',');
        fs.appendFileSync(path.join(OUT, 'samples.csv'), line + '\n'); console.log('  ' + line);
      }
      await sleep(400);
    }
    const last = rows[rows.length - 1] || {}, warm = rows.filter(r => r.sec >= 30);
    const lagMax = Math.max(0, ...warm.map(r => r.lag)), lagBad = warm.filter(r => r.lag > 200).length;
    const avg = (a, k) => a.reduce((s, r) => s + r[k], 0) / Math.max(1, a.length), q = Math.max(1, Math.floor(warm.length / 4));
    const memGrow = warm.length > 4 ? (avg(warm.slice(-q), 'tot') - avg(warm.slice(0, q), 'tot')) / avg(warm.slice(0, q), 'tot') : 0;
    const drops = (last.g || g0) - g0;
    const speeds = warm.map(r => parseFloat(String(r.speed).split('·')[1] || '0')).filter(x => x > 0);
    ok(!broke, 'the app answered every sample');
    ok(drops === 0, `no sound dropouts with everything on (${drops} counted)`);
    ok(lagMax < 250, `the screen never froze for more than a quarter second (worst ${lagMax} ms; ${lagBad} samples over 200 ms)`);
    if (!NO.includes('stream')) ok(warm.every(r => r.live), `the practice stream stayed live the whole time${speeds.length ? ` (encoder speed ${Math.min(...speeds).toFixed(2)}x to ${Math.max(...speeds).toFixed(2)}x)` : ''}`);
    if (!NO.includes('stream')) ok(speeds.length === 0 || Math.min(...speeds) >= 0.97, `the stream encoder kept up with real time (slowest ${speeds.length ? Math.min(...speeds).toFixed(2) : '?'}x)`);
    ok(memGrow < 0.25, `memory stayed level (${(memGrow * 100).toFixed(0)}% change, ${last.tot ? last.tot.toFixed(0) : '?'} MB at the end)`);
    ok(played >= MIN, `the show kept moving: ${played} songs started in ${MIN} min`);
    if (SHOWMIC) {
      const m = await sp(() => { clearInterval(window.__smIv); const c = window.__smCost.slice(20).sort((a, b) => a - b); return { avg: c.reduce((a, b) => a + b, 0) / Math.max(1, c.length), p95: c[Math.floor(c.length * 0.95)] || 0, every: window.__smEvery, learned: !!SP.rq().live, listening: SP.E.showMicInfo().on }; });
      note(`show mic: analysis ${m.avg.toFixed(1)} ms per second on average (95% under ${m.p95.toFixed(1)}), thinned to every ${m.every} frame${m.every > 1 ? 's' : ''} at most; learned the room: ${m.learned}`);
      ok(m.listening, 'the show mic kept listening');
    }
    ok(errCount() === e0, `no page errors with everything on${errCount() > e0 ? ': ' + errs.slice(e0, e0 + 3).join(' | ') : ''}`);
    await sp(() => { clearInterval(window.__decksClear); (window.__decks || []).forEach(d => d.detach()); return SP.streamStop(); }).catch(() => {});
  }

  // ---------------------------------------------------------------- the app's own log
  const logDir = path.join(tmp, 'data', 'logs'); let log = [];
  try { for (const f of fs.readdirSync(logDir)) log.push(...fs.readFileSync(path.join(logDir, f), 'utf8').split('\n')); } catch (_) { /* no log */ }
  try { fs.writeFileSync(path.join(OUT, 'app.log'), log.join('\n')); } catch (_) { /* keep going */ }
  const count = re => log.filter(l => re.test(l)).length;
  if (SHOWMIC) note(`show mic in the log: lighter ${count(/show mic lighter/)}, paused ${count(/show mic paused/)}, back up ${count(/show mic back up/)}, touch-ups ${count(/show mic touch-up/)}`);
  note(`app log: ${log.length} lines; audio dropouts ${count(/audio dropout/)}, event loop lag warnings ${count(/event loop lag/)}, errors ${count(/error/i)}, stream reconnects ${count(/stream reconnect/)}`);
  const errLines = log.filter(l => /page error|rejection|uncaught/i.test(l));
  const prog = log.filter(l => / stream (frame|size)=|stream .*speed=\s*[\d.]+x/.test(l));
  ok(prog.length === 0, `stream progress lines stay out of the log (${prog.length})`);
  ok(errLines.length === 0, `the app's log has no page errors or unhandled rejections${errLines.length ? ': ' + errLines.slice(0, 3).join(' | ') : ''}`);

  const pass = results.filter(r => r[0]).length;
  const summary = [`Stress test: ${process.platform}, ${os.cpus().length} cores, ${(os.totalmem() / 2 ** 30).toFixed(1)} GB, ${((Date.now() - T0) / 60000).toFixed(1)} min`,
    ...results.map(([p, m]) => `${p ? 'PASS' : 'FAIL'} ${m}`), ...notes.map(n => `INFO ${n}`), `${pass} passed, ${results.length - pass} failed`].join('\n');
  fs.writeFileSync(path.join(OUT, 'summary.txt'), summary + '\n');
  console.log(`\n${pass} passed, ${results.length - pass} failed. Summary: ${path.join(OUT, 'summary.txt')}`);
  await app.evaluate(({ app }) => { app.forceQuit = true; app.exit(0); }).catch(() => {});
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* in use */ }
  process.exit(results.every(r => r[0]) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
