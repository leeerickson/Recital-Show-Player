// Resilience test: breaks the running app in the ways a show can be broken, and checks the music carries on.
//   1. the page's process is killed mid-song while the video screen is open: the page comes back, carries on
//      the song from where it would have been, and opens the video screen again
//   2. the page freezes for 6 s: the song keeps its place, and the show answers again afterwards
//   3. the graphics process is killed: the music never stops
//   4. an effect module that puts out invalid audio: the sound goes straight through instead of going silent
//   5. the whole app is killed (the main process, as Task Manager's End task or a hard crash would): the
//      guardian starts it again and it carries on the song
//   6. Quit during the show: the app is NOT started again
//   7. the whole app is killed three times in a few minutes: it comes back standing by instead of playing
// Needs ffmpeg and Linux (it finds and kills the app's processes by their command lines). Run: xvfb-run node test/resilience-test.js
'use strict';
const { _electron: electron } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path'), fs = require('fs'), os = require('os');
const FFMPEG = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch (_) { /* not installed */ }
  return require('ffmpeg-static');
})();
const APP = path.join(__dirname, '..');
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resilience-'));
const DATA = path.join(tmp, 'data'), PROFILE = path.join(tmp, 'profile');
const media = path.join(tmp, 'media'); fs.mkdirSync(media);
const mk = (n, args) => { const p = path.join(media, n); execFileSync(FFMPEG, ['-v', 'error', '-y', ...args, p]); return p; };
const tone = (n, f, d) => mk(n, ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}:sample_rate=48000`, '-af', 'volume=8dB,aformat=channel_layouts=stereo']);

const readLive = () => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'live.json'), 'utf8')); } catch (_) { return null; } };
const readLog = () => { try { const d = path.join(DATA, 'logs'); return fs.readdirSync(d).map(f => fs.readFileSync(path.join(d, f), 'utf8')).join(''); } catch (_) { return ''; } };
// the app's processes that use this test's profile folder (the main one is the one without --type=), and the
// guardian helpers that belong to this test (found by the folder in their environment)
function psList() { return execFileSync('sh', ['-c', 'ps -eo pid=,args= || true'], { encoding: 'utf8' }).split('\n').map(l => l.trim()).filter(Boolean); }
function appPids(mainOnly) { return psList().filter(l => l.includes(PROFILE) && !/SP_GUARD/.test(l)).filter(l => !mainOnly || !/--type=/.test(l)).map(l => +l.split(/\s+/)[0]); }
function guardianPids() { return psList().filter(l => /SP_GUARD/.test(l)).map(l => +l.split(/\s+/)[0]).filter(pid => { try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(DATA); } catch (_) { return false; } }); }
const kill = pids => pids.forEach(pid => { try { process.kill(pid, 'SIGKILL'); } catch (_) { /* gone */ } });
const killMain = () => { const p = appPids(true); kill(p); return p; };
const killAll = () => { kill(guardianPids()); kill(appPids(false)); };
async function waitLive(pred, ms) { for (const until = Date.now() + ms; Date.now() < until; await sleep(300)) { const l = readLive(); if (l && pred(l)) return l; } return readLive(); }

(async () => {
  const songs = [tone('Opening.wav', 440, 90), tone('Tap Trio.wav', 550, 90), tone('Finale.wav', 660, 90)];
  const launch = () => electron.launch({ executablePath: require('electron'), args: [APP, '--no-sandbox', '--use-fake-ui-for-media-stream', `--user-data-dir=${PROFILE}`],
    env: { ...process.env, SHOW_PLAYER_DATA: DATA, SHOW_PLAYER_NO_SPLASH: '1', SHOW_PLAYER_NO_OPEN: '1', SHOW_PLAYER_NO_GUARDIAN: '' } });
  const mainWin = async a => { for (let i = 0; i < 300; i++) { const w = a.windows().find(p => /index\.html/.test(p.url())); if (w) return w; await sleep(100); } return a.firstWindow(); };
  let app = await launch(), win = await mainWin(app);
  const errs = []; win.on('pageerror', e => errs.push(e.message));
  await win.waitForFunction(() => window.SP && document.getElementById('showName').value !== '', null, { timeout: 60000 });
  const sp = (fn, arg) => win.evaluate(fn, arg);
  await sp(() => { window.confirm = () => true; window.alert = () => {}; });
  await sp(async f => SP.addFiles(await window.desk.statMedia(f), 'show'), songs);
  await win.waitForFunction(() => SP.S.show.tracks.length === 3 && SP.queue() === 0 && SP.S.show.tracks.every(t => t.an || t.anError), null, { timeout: 120000 });
  await sp(() => { SP.S.settings.autoResume = true; SP.S.show.tracks.forEach(t => { t.transition = 'stop'; }); });
  await sleep(1500); // autosave

  // Playwright can't follow a page through a crash, so ask the window from the main process.
  const inPage = js => Promise.race([app.evaluate(({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find(w => /\/index\.html/.test(w.webContents.getURL())) || BrowserWindow.getAllWindows()[0]).webContents.executeJavaScript(code), js).catch(() => null), sleep(5000).then(() => null)]);
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.webContents.getURL())).catch(() => []);

  // ---------------------------------------------------------------- 1. page crash with the video screen open
  await sp(() => SP.go());
  await win.waitForFunction(() => SP.S.live.state === 'playing' && SP.active && SP.active.time > 1, null, { timeout: 15000 });
  await sp(async () => { const ds = await window.desk.displays(); document.getElementById('bVideo').click(); await new Promise(r => setTimeout(r, 500)); document.getElementById('vOpen').click(); return ds.length; });
  await sleep(2000);
  ok((await windows()).some(u => /output\.html/.test(u)), 'the video screen is open');
  const b1 = await sp(() => ({ id: SP.S.live.currentId, t: SP.active.time }));
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(x => /\/index\.html/.test(x.webContents.getURL())); process.kill(w.webContents.getOSProcessId(), 'SIGKILL'); });
  const t1 = Date.now();
  let a1 = null;
  for (const until = Date.now() + 60000; Date.now() < until && !a1;) { await sleep(250); a1 = await inPage('window.SP && SP.S.live.state === "playing" && SP.active ? { id: SP.S.live.currentId, t: SP.active.time } : null'); }
  const gap1 = (Date.now() - t1) / 1000;
  ok(a1 && a1.id === b1.id && a1.t > b1.t + gap1 - 3, `page crash: the same song carries on from where it would have been (${b1.t.toFixed(1)} s → ${a1 ? a1.t.toFixed(1) : '?'} s, ${gap1.toFixed(1)} s later)`);
  let vid = false; for (let i = 0; i < 20 && !vid; i++) { await sleep(500); vid = (await windows()).some(u => /output\.html/.test(u)) && !!(await inPage('!!(SP.videoOut() && !SP.videoOut().closed)')); }
  ok(vid, 'page crash: the video screen opens again by itself');
  win = await mainWin(app); win.on('pageerror', e => errs.push(e.message));

  // ---------------------------------------------------------------- 2. page freeze
  const b2 = await inPage('SP.active.time');
  await inPage('setTimeout(() => { const e = performance.now() + 6000; while (performance.now() < e) {} }, 10); 1');
  await sleep(7500);
  const a2 = await inPage('({ state: SP.S.live.state, t: SP.active.time })');
  ok(a2 && a2.state === 'playing' && a2.t > b2 + 6, `a 6 s freeze of the page: the song kept playing underneath (${b2 && b2.toFixed(1)} s → ${a2 ? a2.t.toFixed(1) : '?'} s)`);

  // ---------------------------------------------------------------- 3. graphics process killed
  const gpuPid = await app.evaluate(({ app }) => (app.getAppMetrics().find(m => m.type === 'GPU') || {}).pid);
  if (gpuPid) {
    const b3 = await inPage('SP.active.time');
    try { process.kill(gpuPid, 'SIGKILL'); } catch (_) { /* gone */ }
    await sleep(4000);
    const a3 = await inPage('({ state: SP.S.live.state, t: SP.active.time })');
    ok(a3 && a3.state === 'playing' && a3.t > b3 + 3, `graphics process killed: the music carried on (${b3.toFixed(1)} s → ${a3 ? a3.t.toFixed(1) : '?'} s)`);
  } else console.log('INFO no separate graphics process on this computer');

  // ---------------------------------------------------------------- 4. an effect that goes bad
  const fx = await inPage(`(async () => {
    const ctx = new OfflineAudioContext(2, 48000, 48000);
    await ctx.audioWorklet.addModule('js/si-module-worklet.js');
    // the smallest module that keeps the C ABI and puts out NaN: built here as WebAssembly text by hand would need a compiler, so
    // take the real Audio Fixer and poison its output buffer after each block instead
    const mod = await WebAssembly.compile(await (await fetch('modules/si-audio-fixer.wasm')).arrayBuffer());
    const osc = new OscillatorNode(ctx, { frequency: 440 });
    const node = new AudioWorkletNode(ctx, 'si-module', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { module: mod, params: [], bypass: false } });
    let error = '';
    node.port.onmessage = e => { if (e.data && e.data.error) error = e.data.error; };
    node.port.postMessage({ poison: true });
    osc.connect(node); node.connect(ctx.destination); osc.start();
    const buf = await ctx.startRendering(), d = buf.getChannelData(0);
    let bad = 0, peak = 0; for (const v of d) { if (!isFinite(v)) bad++; else peak = Math.max(peak, Math.abs(v)); }
    return { bad, peak, error };
  })()`);
  ok(fx && fx.bad === 0 && fx.peak > 0.1, `an effect that puts out invalid audio: no invalid samples reach the speakers, the sound goes straight through (${JSON.stringify(fx)})`);

  // ---------------------------------------------------------------- 5. the whole app is killed mid-song
  await inPage('SP.cueNext(SP.S.show.tracks[1].id), SP.stopNow(false), SP.S.live.state = "standby", SP.cueNext(SP.S.show.tracks[1].id), SP.go(), 1');
  await sleep(3000);
  const b5 = readLive();
  ok(b5 && b5.state === 'playing', `the show is playing before the app is killed (${b5 && b5.state})`);
  const killed = killMain(); const t5 = Date.now();
  await Promise.race([app.close().catch(() => {}), sleep(3000)]);
  ok(killed.length === 1, `killed the app's main process (${killed.join(', ')})`);
  const a5 = await waitLive(l => l.t > t5 && l.state === 'playing', 60000);
  const gap5 = (Date.now() - t5) / 1000;
  ok(a5 && a5.t > t5 && a5.state === 'playing' && a5.currentId === b5.currentId, `the guardian started the app again and it carries on the same song (${a5 ? a5.state : 'nothing'} after ${gap5.toFixed(1)} s)`);
  const expect = b5.pos + (a5.t - b5.t) / 1000;
  ok(a5 && Math.abs(a5.pos - expect) < 4, `it carried on from where the song would have been (at ${a5 ? a5.pos.toFixed(1) : '?'} s, expected about ${expect.toFixed(1)} s)`);
  ok(/restarted after the app closed during the show/.test(readLog()), 'the log says why it restarted');

  // the restarted copy isn't attached to the test: stop it (its guardian first, so it isn't started again)
  killAll(); await sleep(1500);

  // ---------------------------------------------------------------- 6. a clean quit is not restarted
  const playFirst = async () => {
    app = await launch(); win = await mainWin(app); win.on('pageerror', e => errs.push(e.message));
    await win.waitForFunction(() => window.SP && SP.S.show.tracks.length === 3, null, { timeout: 60000 });
    await win.evaluate(() => { SP.stopNow(false); SP.S.live.state = 'standby'; SP.cueNext(SP.S.show.tracks[0].id); SP.go(); });
    await sleep(3000);
  };
  await playFirst();
  ok(/guardian armed/.test(readLog()), 'the guardian is armed while the show plays');
  await app.evaluate(({ app }) => { app.forceQuit = true; app.quit(); }).catch(() => {});
  await sleep(7000);
  ok(appPids(true).length === 0, `quitting during the show: the app stays closed (${appPids(true).length} running)`);
  killAll();

  // ---------------------------------------------------------------- 7. crash loop
  await playFirst();
  killMain(); await Promise.race([app.close().catch(() => {}), sleep(3000)]);
  for (let k = 0; k < 2; k++) {
    const t = Date.now();
    await waitLive(l => l.t > t && l.state === 'playing', 60000);
    await sleep(2500);
    killMain();
  }
  const t7 = Date.now();
  await waitLive(l => l.t > t7 && (l.state === 'standby' || l.state === 'playing'), 60000);
  await sleep(2000);
  const a7 = readLive();
  ok(a7 && a7.state === 'standby', `after three restarts in a few minutes it stands by instead of playing (${a7 && a7.state})`);
  ok(/crash loop: standing by/.test(readLog()), 'the log says it is standing by because of repeated restarts');
  killAll();

  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  killAll(); await sleep(1500);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* in use */ }
  process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); killAll(); process.exit(1); });
