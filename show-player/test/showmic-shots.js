// Screenshots of the show mic for the notes (not part of the test suite): the Settings panel after the
// pretend audience came in, and the feedback banner. Run: xvfb-run node test/showmic-shots.js <folder>
'use strict';
const { _electron: electron } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path'), fs = require('fs'), os = require('os');
const OUT = process.argv[2] || os.tmpdir();
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smshots-')), song = path.join(tmp, 'Wide Mix.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.25:d=300:seed=1:r=48000', '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.25:d=300:seed=2:r=48000', '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.25:d=300:seed=3:r=48000',
    '-filter_complex', '[0][2]amix=inputs=2:normalize=0[l];[1][2]amix=inputs=2:normalize=0[r];[l][r]join=inputs=2:channel_layout=stereo', song]);
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--user-data-dir=${path.join(tmp, 'profile')}`],
    env: { ...process.env, SHOW_PLAYER_DATA: path.join(tmp, 'data'), SHOW_PLAYER_NO_SPLASH: '1', SHOW_PLAYER_NO_OPEN: '1', SHOW_PLAYER_NO_GUARDIAN: '1', SHOW_PLAYER_MAXIMIZE: '1' } });
  let win = null; for (let i = 0; i < 300 && !win; i++) { win = app.windows().find(p => /index\.html/.test(p.url())); if (!win) await sleep(100); }
  await win.setViewportSize({ width: 1440, height: 900 });
  await win.waitForFunction(() => window.SP && document.getElementById('showName').value !== '', null, { timeout: 60000 });
  const sp = (fn, arg) => win.evaluate(fn, arg);
  await sp(() => { window.confirm = () => true; });
  await sp(async f => SP.addFiles(await window.desk.statMedia([f]), 'show'), song);
  await win.waitForFunction(() => SP.S.show.tracks.length === 1 && SP.queue() === 0, null, { timeout: 60000 });
  const room = o => sp(o => { SP.E.simulateRoom([{ f: 200, gain: 3, q: 1.5 }, ...(o.extra || [])], { delayMs: 15, gainDb: -12, noiseDb: -60, tone: o.tone, right: { bands: [{ f: 150, gain: 2, q: 2 }, ...(o.extra || [])], delayMs: 2 } }); if (SP.E.showMicInfo().on) SP.E.showMicRelink(); else return SP.smStart(); }, o);
  await sp(() => { Object.assign(SP.smS(), { on: true, touch: 'ask' }); SP.sm.lastingMs = 3000; });
  await room({});
  await sp(() => SP.go()); await sleep(6000);
  await sp(() => SP.E.showMicCmd({ op: 'learn', sec: 12 }));
  await win.waitForFunction(() => !!SP.rq().live, null, { timeout: 40000, polling: 500 });
  await room({ extra: [{ type: 'highshelf', f: 4500, gain: -5 }, { f: 400, gain: 2, q: 1 }] });
  await sleep(40000);
  await sp(() => SP.stopNow(false)); await sleep(3000);
  await win.screenshot({ path: path.join(OUT, 'show-mic-touch-up-banner.png'), clip: { x: 0, y: 0, width: 1440, height: 260 } });
  await sp(() => { const b = [...document.querySelectorAll('.banner[data-id="showmic-room"] button')].find(x => /Touch up/.test(x.textContent)); if (b) b.click(); });
  await sleep(5000);
  await sp(() => SP.openSettings('tone')); await sleep(800);
  await sp(() => document.getElementById('smBox').scrollIntoView({ block: 'start' })); await sleep(800);
  await (await win.$('#smBox')).screenshot({ path: path.join(OUT, 'show-mic-settings.png') });
  await sp(() => document.getElementById('dlgSettings').close());
  await room({ extra: [{ type: 'highshelf', f: 4500, gain: -5 }, { f: 400, gain: 2, q: 1 }], tone: { f: 2500, db: -40 } });
  await sp(() => SP.go()); await sleep(6000);
  await win.screenshot({ path: path.join(OUT, 'show-mic-feedback-banner.png'), clip: { x: 0, y: 0, width: 1440, height: 260 } });
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
