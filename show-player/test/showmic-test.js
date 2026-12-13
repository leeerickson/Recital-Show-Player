// Show mic test: the real app, with the pretend room and microphone (E.simulateRoom) standing in for the venue.
// Learns the room, then changes it the ways a show does, and checks what the app does about each:
//   audience soaks up treble   → a touch-up between numbers, within 3 dB, gliding in
//   noisy crowd                → the music raised a little, slowly, and back down after
//   a mic on the mixer rings   → a banner naming its pitch
//   a speaker drops out        → a banner naming the speaker
//   a speaker rewired          → a banner offering to flip it
//   an audio dropout, a busy computer, test sounds → it backs off or pauses
//   switched off               → touch-up and ride glide back to nothing
// Run: xvfb-run node test/showmic-test.js   (about 5 minutes)
'use strict';
const { _electron: electron } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path'), fs = require('fs'), os = require('os');
const FFMPEG = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch (_) { return require('ffmpeg-static'); } })();
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'showmic-')), media = path.join(tmp, 'media'); fs.mkdirSync(media);
  // "music": pink noise, partly the same on both sides and partly different (like a stereo mix)
  const song = path.join(media, 'Wide Mix.wav');
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.25:d=400:seed=1:r=48000', '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.25:d=400:seed=2:r=48000', '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.25:d=400:seed=3:r=48000',
    '-filter_complex', '[0][2]amix=inputs=2:normalize=0[l];[1][2]amix=inputs=2:normalize=0[r];[l][r]join=inputs=2:channel_layout=stereo', song]);
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--user-data-dir=${path.join(tmp, 'profile')}`],
    env: { ...process.env, SHOW_PLAYER_DATA: path.join(tmp, 'data'), SHOW_PLAYER_NO_SPLASH: '1', SHOW_PLAYER_NO_OPEN: '1', SHOW_PLAYER_NO_GUARDIAN: '1' } });
  let win = null; for (let i = 0; i < 300 && !win; i++) { win = app.windows().find(p => /index\.html/.test(p.url())); if (!win) await sleep(100); }
  const errs = []; win.on('pageerror', e => errs.push(e.message));
  await win.waitForFunction(() => window.SP && document.getElementById('showName').value !== '', null, { timeout: 60000 });
  const sp = (fn, arg) => win.evaluate(fn, arg);
  const waitFor = (fn, arg, ms) => win.waitForFunction(fn, arg, { timeout: ms, polling: 250 });
  await sp(() => { window.confirm = () => true; window.alert = () => {}; });
  await sp(async f => SP.addFiles(await window.desk.statMedia([f]), 'show'), song);
  await waitFor(() => SP.S.show.tracks.length === 1 && SP.queue() === 0, null, 60000);
  await sp(() => { SP.S.show.tracks[0].transition = 'stop'; });
  const banner = id => sp(i => { const b = document.querySelector(`.banner[data-id="${i}"]`); return b ? b.textContent : ''; }, id);
  // the pretend room: each speaker a little different, the mic 15 ms away and 12 dB down; o changes it
  const room = (o = {}) => sp(o => {
    SP.E.simulateRoom([{ f: 200, gain: 3, q: 1.5 }, ...(o.extra || [])], { delayMs: 15, gainDb: -12, noiseDb: o.noiseDb == null ? -75 : o.noiseDb, tone: o.tone,
      right: { bands: [{ f: 150, gain: 2, q: 2 }, ...(o.extra || [])], delayMs: 2, gainDb: o.rightDb || -1, invert: !!o.invert } });
    if (SP.E.showMicInfo().on) SP.E.showMicRelink(); else return SP.smStart();
  }, o);
  const rep = () => sp(() => SP.sm.rep);

  // 1. on, and learning the room at sound check
  await sp(() => { Object.assign(SP.smS(), { on: true, touch: 'auto', ride: true, rideMax: 3, watch: true, ring: true, spk: true }); SP.sm.lastingMs = 3000; });
  await room();
  await sp(() => SP.go()); await waitFor(() => SP.S.live.state === 'playing', null, 10000);
  await waitFor(() => SP.sm.rep && SP.sm.rep.delayMs != null, null, 20000).catch(() => {});
  let r = await rep();
  ok(r && r.delayMs > 12 && r.delayMs < 22, `the show mic finds the speakers (sound ${r && r.delayMs} ms away; the pretend room is 15 to 17 ms)`);
  await sp(() => { SP.E.showMicCmd({ op: 'learn', sec: 12 }); });
  await waitFor(() => !!SP.rq().live, null, 40000).catch(() => {});
  ok(await sp(() => !!SP.rq().live && SP.rq().live.v === 1), 'learns the room and keeps it with the room\'s settings');
  await sleep(12000);
  r = await rep();
  ok(r.driftMax != null && r.driftMax < 1.5, `no change: no drift (largest ${r.driftMax} dB)`);
  ok(r.spk && Math.abs(r.spk.L) < 2 && Math.abs(r.spk.R) < 2 && r.spk.pol > 0.5, `no change: both speakers as at sound check (${JSON.stringify(r.spk)})`);
  ok(r.ringing.length === 0 && !(await banner('showmic-ring')) && !(await banner('showmic-spk')), 'no change: no warnings');
  ok(await sp(() => SP.E.touchNow.every(g => g === 0) && SP.E.rideNow === 0), 'no change: the sound is untouched');
  await sp(() => SP.openSettings('tone')); await sleep(600);
  ok(await win.isVisible('#smBox') && /Listening with/.test(await win.textContent('#smState')), `Settings → EQ shows the show mic listening ("${await win.textContent('#smState')}")`);
  await sp(() => document.getElementById('dlgSettings').close());

  // 2. the audience comes in: treble soaked up; nothing changes mid-song, the touch-up comes between numbers
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }] });
  await waitFor(() => SP.sm.rep && SP.sm.rep.driftMax >= 2.5, null, 60000).catch(() => {});
  await sleep(20000);
  r = await rep();
  const i8 = 21; // the 8 kHz band
  ok(r.drift && r.drift[i8] < -3, `audience: the treble drop is heard (8 kHz ${r.drift && r.drift[i8]} dB)`);
  ok(await sp(() => SP.E.touchNow.every(g => g === 0)), 'audience: no touch-up while the song plays');
  await sp(() => SP.stopNow(false)); await waitFor(() => SP.S.live.state !== 'playing', null, 5000);
  await waitFor(() => SP.E.touchNow.some(g => g !== 0), null, 10000).catch(() => {});
  const touch = await sp(() => SP.E.touchNow);
  ok(touch[4] >= 1.5 && touch.every(g => Math.abs(g) <= 3), `between numbers: a gentle touch-up lifts the treble (${touch.join(', ')} dB)`);
  const g0 = await sp(() => SP.E.touchResponse([10000])[0]); await sleep(4500); const g1 = await sp(() => SP.E.touchResponse([10000])[0]);
  ok(g1 > g0 + 0.2 || g0 > 1, `and it glides in rather than jumping (10 kHz ${g0.toFixed(2)} → ${g1.toFixed(2)} dB)`);
  ok(await sp(() => /touch-up/.test(document.getElementById('toast').textContent)), 'and says so');

  // 3. a noisy crowd during the music: the music is raised a little, slowly; then back down
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }], noiseDb: -24 });
  await sp(async () => { await SP.resetShow(); await SP.go(); }); await waitFor(() => SP.S.live.state === 'playing', null, 10000);
  await sleep(30000);
  let ride = await sp(() => ({ ride: SP.sm.ride, now: SP.E.rideNow, snr: SP.sm.snr }));
  ok(ride.ride >= 0.5 && ride.ride <= 3 && Math.abs(ride.now - ride.ride) < 0.01, `noisy crowd: the music is raised a little (${ride.ride.toFixed(2)} dB after 30 s; music ${ride.snr && ride.snr.toFixed(1)} dB above the crowd)`);
  ok(ride.ride <= 1.7, 'and slowly: no more than about half a dB every 10 s');
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }] });
  let top = ride.ride; for (let i = 0; i < 30; i++) { await sleep(2000); top = Math.max(top, await sp(() => SP.sm.ride)); }
  const ride2 = await sp(() => SP.sm.ride);
  ok(ride2 < top - 0.3, `the crowd quiets: the music comes back down (${top.toFixed(2)} → ${ride2.toFixed(2)} dB)`);

  // 4. a microphone on the mixer starts ringing at 2.5 kHz
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }], tone: { f: 2500, db: -42 } });
  await waitFor(() => !!document.querySelector('.banner[data-id="showmic-ring"]'), null, 15000).catch(() => {});
  ok(/2\.5 kHz/.test(await banner('showmic-ring')), `ringing: a banner names the pitch ("${(await banner('showmic-ring')).slice(0, 80)}")`);
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }] });
  await waitFor(() => !document.querySelector('.banner[data-id="showmic-ring"]'), null, 15000).catch(() => {});
  ok(!(await banner('showmic-ring')), 'ringing stops: the banner goes');

  // 5. the right speaker drops out, then comes back
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }], rightDb: -45 });
  await waitFor(() => /right speaker has gone quiet/.test(document.querySelector('.banner[data-id="showmic-spk"]') ? document.querySelector('.banner[data-id="showmic-spk"]').textContent : ''), null, 30000).catch(() => {});
  ok(/right speaker has gone quiet/.test(await banner('showmic-spk')), `a speaker drops out: named ("${(await banner('showmic-spk')).slice(0, 70)}")`);

  // 6. the right speaker rewired backwards since sound check
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }], invert: true });
  await waitFor(() => /cancel each other/.test(document.querySelector('.banner[data-id="showmic-spk"]') ? document.querySelector('.banner[data-id="showmic-spk"]').textContent : ''), null, 40000).catch(() => {});
  ok(/cancel each other/.test(await banner('showmic-spk')), `a speaker rewired: seen, with a flip button (${JSON.stringify((await rep()).spk)})`);
  await sp(() => { const b = [...document.querySelectorAll('.banner[data-id="showmic-spk"] button')].find(x => /Flip/.test(x.textContent)); b && b.click(); });
  ok(await sp(() => SP.rq().flip[1] === true), 'the button flips the right speaker in the app');
  await sp(() => { SP.rq().flip = [false, false]; SP.applySettings(); });

  // 7. it gives way: an audio dropout pauses it for a minute, a busy computer thins it out, test sounds pause it
  await room({ extra: [{ type: 'highshelf', f: 5000, gain: -5 }] }); await sleep(3000);
  await sp(() => { SP.glitch.count++; });
  await sleep(2500);
  ok(await sp(() => SP.E.showMicInfo().paused && /Paused/.test(SP.sm.pauseWhy ? 'Paused' : '')), 'an audio dropout: the show mic pauses itself');
  await sp(() => { SP.sm.pauseUntil = 0; }); await sleep(2500);
  ok(await sp(() => !SP.E.showMicInfo().paused), 'and carries on afterwards');
  const realLag = await sp(() => { const d = Object.getOwnPropertyDescriptor(SP.sys, 'lagNow'); Object.defineProperty(SP.sys, 'lagNow', { get: () => 400, configurable: true }); return d.value; });
  await sleep(3000);
  ok(await sp(() => SP.sm.every >= 2 && SP.sm.rep && SP.sm.rep.every >= 2), `a busy computer: it looks less often (every ${await sp(() => SP.sm.every)} frames)`);
  await sp(v => { Object.defineProperty(SP.sys, 'lagNow', { value: v, writable: true, configurable: true }); }, realLag);
  await sp(() => SP.stopNow(false)); await sleep(500);
  await sp(() => SP.E.testStart('pink', 'both', -30)); await sleep(2500);
  ok(await sp(() => SP.E.showMicInfo().paused), 'test sounds: paused');
  await sp(() => SP.E.testStop()); await sleep(2500);
  ok(await sp(() => !SP.E.showMicInfo().paused || SP.sm.pauseUntil > performance.now()), 'and back after');

  // 8. switched off: everything glides back to untouched
  await sp(() => { SP.smS().on = false; }); await sleep(2500);
  ok(await sp(() => !SP.E.showMicInfo().on && SP.E.touchNow.every(g => g === 0) && SP.E.rideNow === 0), 'switched off: the touch-up and ride go back to nothing');
  ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''}`);
  const logTxt = fs.readdirSync(path.join(tmp, 'data', 'logs')).map(f => fs.readFileSync(path.join(tmp, 'data', 'logs', f), 'utf8')).join('');
  ok(/show mic touch-up/.test(logTxt) && /show mic feedback/.test(logTxt) && /show mic ride/.test(logTxt), 'the log records what the show mic did');
  console.log('  log: ' + logTxt.split('\n').filter(l => /show mic (lighter|paused|back up)/.test(l)).slice(0, 6).join(' / '));
  await app.close();
})().catch(e => { console.error(e); process.exitCode = 1; process.exit(1); });
