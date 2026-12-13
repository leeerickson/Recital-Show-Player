// Takes the pictures for the in-app help guide (app/help/img/*.jpg) from the real app, with a made-up demo show.
// Run from show-player/ with its dependencies installed (needs ffmpeg for the demo songs):
//   xvfb-run -a -s "-screen 0 1920x1200x24" node tools/help-shots.js
// Pictures are JPEGs at 1.5x, small enough to ship inside the app.
const path = require('path'), fs = require('fs'), os = require('os'), { execFileSync } = require('child_process');
const sp = path.join(__dirname, '..');
const { _electron: electron } = require('playwright');
const OUT = path.join(sp, 'app', 'help', 'img');
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const W = 1440, H = 900;

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'help-'));
  const mk = (name, f, sec) => { const p = path.join(tmp, name + '.mp3'); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${sec}`, '-f', 'lavfi', '-i', `anoisesrc=d=${sec}:c=pink:a=0.08`, '-filter_complex', '[0][1]amix=inputs=2,volume=10dB,apulsator=hz=0.4', p]); return p; };
  const songs = [['Sunshine Parade', 330, 70], ['City Lights', 392, 80], ['Paper Moon', 262, 75], ['Thunder Road Tap', 440, 65], ['Moonlight Waltz', 294, 90], ['Grand Finale', 523, 60]].map(([n, f, s]) => mk(n, f, s));
  const filler = [mk('Lobby Music 1', 220, 40), mk('Lobby Music 2', 247, 40)];
  const hots = [mk('Applause', 800, 4), mk('Welcome announcement', 600, 6), mk('Drum roll', 120, 3)];

  const app = await electron.launch({ executablePath: require('electron'), args: [sp, '--no-sandbox', '--force-device-scale-factor=1.5', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    env: { ...process.env, SHOW_PLAYER_DATA: tmp, SHOW_PLAYER_MAXIMIZE: '0', SHOW_PLAYER_NO_SPLASH: '1' } });
  const win = await app.firstWindow();
  await win.waitForFunction(() => window.SP, null, { timeout: 30000 });
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => { const x = BrowserWindow.getAllWindows().find(b => b.webContents.getURL().endsWith('index.html')); x.setBounds({ x: 0, y: 0, width: w, height: h }); }, [w, h]);
  await size(W, H); await sleep(800);
  const errs = []; win.on('pageerror', e => errs.push(e.message));
  const jpg = name => ({ path: path.join(OUT, name + '.jpg'), type: 'jpeg', quality: 80 });
  const shot = async (name, sel) => { if (sel) await (await win.$(sel)).screenshot(jpg(name)); else await win.screenshot(jpg(name)); console.log('saved', name); };
  const ev = (fn, a) => win.evaluate(fn, a);
  const esc = async () => { await win.keyboard.press('Escape'); await sleep(300); };

  // the demo show
  await ev(async ([s, f]) => { SP.addFiles(await window.desk.statMedia(s), 'show'); SP.addFiles(await window.desk.statMedia(f), 'filler'); }, [songs, filler]);
  await win.waitForFunction(() => SP.S.show.tracks.length === 6 && SP.S.show.tracks.every(t => t.an || t.anError) && SP.S.show.filler.length === 2, null, { timeout: 120000 });
  await ev(() => {
    const T = SP.S.show.tracks, info = [
      ['Tiny Tots Tap', 'Tap 1 · Miss Jenna', 'Start in blackout. Wait for the kids to reach their spots.', 'stop', ['Small top hats', 'Tap mat downstage'], [[4, 'light', 'LX 5 go'], [12, 'spot', 'Spot 1 pick up Ava'], [40, 'light', 'LX 6 slow fade']]],
      ['Junior Jazz', 'Jazz 2 · Mr Carlos', '', 'straight', ['2 chairs stage left'], [[3, 'light', 'LX 10 go'], [18, 'prop', 'Chairs off SL'], [33, 'spot', 'Spots out'], [60, 'stage', 'Haze on']]],
      ['Lyrical Duet', 'Lyrical · Miss Priya', 'Soft start: fade the house lights first.', 'crossfade', [], [[2, 'light', 'LX 14 blue wash'], [50, 'note', 'Dancers kneel']]],
      ['Senior Tap Line', 'Tap 4 · Miss Jenna', '', 'stop', ['Cane x12'], [[5, 'light', 'LX 20 go'], [30, 'sound', 'Applause sting']]],
      ['Ballet Variations', 'Ballet 3 · Madame Rose', 'Pointe shoes check in the wings.', 'stop', ['Garland'], [[6, 'light', 'LX 25 warm'], [70, 'light', 'LX 26 cool']]],
      ['Finale – Whole Company', 'All classes', 'Bows after this. Hold the curtain for the director.', 'stop', ['Confetti cannons x2'], [[4, 'light', 'LX 40 full stage'], [45, 'stage', 'Confetti!']]]
    ];
    T.forEach((t, i) => { const [d, c, n, tr, props, cues] = info[i]; Object.assign(t, { dance: d, cls: c, notes: n, transition: tr, props: props.map((x, k) => ({ id: 'p' + i + k, text: x })), showProps: true }); t.cues = cues.map(([tm, type, text], k) => ({ id: 'c' + i + k, t: tm, type, text })); if (tr === 'crossfade') t.xfade = 5; });
    T[3].fadeOut = 3;
    SP.addBreak(T[2], 15);
    SP.S.show.name = 'Spring Recital 2027'; document.getElementById('showName').value = 'Spring Recital 2027';
    SP.S.show.breaks[0].message = 'Intermission: 15 minutes. Snacks in the lobby!';
    SP.renderLists(); SP.renderInspector();
  });
  for (let i = 0; i < 3; i++) {
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, hots[i]);
    await win.click(`#hots .hot >> nth=${i}`); await sleep(500);
  }
  await ev(() => { const H = SP.S.show.hotCues; H[0].label = 'Applause'; H[1].label = 'Welcome'; H[2].label = 'Drum roll'; SP.renderLists(); });
  await sleep(1500);

  // main screen, standing by
  await ev(() => { SP.S.selectedId = SP.S.show.tracks[0].id; SP.renderLists(); SP.renderInspector(); });
  await sleep(800);
  await shot('main-standby');
  await shot('topbar', 'header.top');
  // the right-click menu
  const row = await win.$('#plist li.row >> nth=1'); const rb = await row.boundingBox();
  await win.mouse.click(rb.x + 120, rb.y + rb.height / 2, { button: 'right' }); await sleep(400);
  const mb = await (await win.$('.ctx')).boundingBox();
  await win.screenshot({ ...jpg('context-menu'), clip: { x: Math.max(0, rb.x), y: Math.max(0, mb.y - 10), width: Math.min(W, mb.x + mb.width + 10) - Math.max(0, rb.x), height: mb.height + 20 } }); console.log('saved context-menu');
  await esc();

  // playing, with cues
  await ev(() => SP.go()); await sleep(13500);
  await ev(() => { SP.S.selectedId = SP.S.show.tracks[1].id; SP.renderLists(); SP.renderInspector(); });
  await sleep(600);
  await shot('main-playing');
  await shot('playlist', '.col.left');
  await shot('song-details', '#inspBody');
  await shot('transport', '.transport');
  await shot('upnext', '.nextrow');
  await shot('desk', '#desk');
  // the New cue box (C)
  await win.click('#nowPanel'); await win.keyboard.press('c'); await sleep(400);
  await win.keyboard.type('LX 7 go'); await sleep(300);
  { const b = await (await win.$('#dlgCue')).boundingBox(); await win.screenshot({ ...jpg('cuepop'), clip: { x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 } }); console.log('saved cuepop'); }
  await esc();
  // show mode
  await ev(() => SP.setShowMode(true)); await sleep(800);
  await shot('show-mode');
  await ev(() => SP.setShowMode(false)); await sleep(400);
  await ev(() => SP.stopNow(false)); await sleep(800);

  // song editor and hot sound editor
  await ev(() => { SP.S.selectedId = SP.S.show.tracks[3].id; SP.renderLists(); SP.renderInspector(); }); await sleep(300);
  await win.click('#iEditWave'); await win.waitForSelector('#dlgWave[open]'); await sleep(2500);
  await shot('song-editor', '#dlgWave .dlg-in');
  await esc();
  await win.click('#hots .hot >> nth=1', { button: 'right' }); await win.waitForSelector('#dlgHot[open]'); await sleep(400);
  await shot('hot-editor', '#dlgHot .dlg-in');
  await esc();

  // settings, every section
  const panes = [['output', 'settings-output'], ['volume', 'settings-volume'], ['fixer', 'settings-fixer'], ['playback', 'settings-playback'], ['phones', 'settings-phones'], ['stream', 'settings-streaming'], ['reliability', 'settings-reliability']];
  for (const [p, name] of panes) {
    await ev(pp => SP.openSettings(pp), p); await sleep(900);
    if (p === 'stream') await win.click('label.svc-card:has(input[value=youtube])');
    await sleep(500);
    await shot(name, '#dlgSettings .dlg-in');
    if (p === 'fixer') {
      await win.click('.afx-seg button[data-view=detailed]'); await sleep(700); await shot('settings-fixer-detailed', '#dlgSettings .dlg-in'); await win.click('.afx-seg button[data-view=simple]');
      await ev(() => document.getElementById('averb').scrollIntoView()); await sleep(500); await shot('settings-midverb', '#averb');
      await ev(() => document.getElementById('afxMods').scrollIntoView()); await sleep(300); await shot('effect-versions', '#afxMods');
    }
    if (p === 'playback') { await ev(() => document.getElementById('sdBox').scrollIntoView()); await sleep(400); await shot('settings-streamdeck', '#sdBox'); }
    if (p === 'stream') { await ev(() => document.getElementById('streamPicBox').scrollIntoView()); await sleep(700); await shot('settings-stream-picture', '#streamPicBox'); }
    if (p === 'reliability') {
      await win.click('#sbRole button[data-v=main]'); await sleep(1500); await shot('backup-main', '#sbBox');
      await win.click('#sbRole button[data-v=backup]'); await sleep(800); await shot('backup-backup', '#sbBox');
      await win.click('#sbRole button[data-v=off]'); await sleep(500);
    }
    await esc();
  }

  // test & calibrate, with a measured pretend room (a booming bass note, four spots and a check), Surround Wrap on
  await win.click('#bTest'); await win.waitForSelector('#dlgTest[open]'); await sleep(600);
  await shot('test-calibrate', '#dlgTest .dlg-grid > fieldset >> nth=0');
  const RL = [{ f: 56, gain: 9, q: 10 }, { f: 70, gain: 6, q: 2 }, { f: 180, gain: -9, q: 3 }, { f: 2500, gain: -5, q: 1.4 }, { f: 9000, gain: -3, q: 1 }];
  const RR = [{ f: 56, gain: 9, q: 10 }, { f: 85, gain: 5, q: 2 }, { f: 400, gain: 4, q: 2 }, { f: 3000, gain: -4, q: 1.4 }, { f: 10000, gain: -4, q: 1 }];
  const run = async (id, shift) => {
    await ev(([L, R, id, k]) => { SP.S.settings.micProfile = 'none'; SP.E.simulateRoom(L.map(b => ({ ...b, f: b.q > 5 ? b.f : b.f * k })), { delayMs: 20, gainDb: -20, noiseDb: -70, right: { bands: R.map(b => ({ ...b, f: b.q > 5 ? b.f : b.f * k })), delayMs: 1.5 } }); document.getElementById(id).click(); }, [RL, RR, id, shift]);
    await win.waitForFunction(() => SP.rqs.running, null, { timeout: 5000 }).catch(() => {});
    await win.waitForFunction(() => !SP.rqs.running, null, { timeout: 90000 });
  };
  await run('rcGo', 1); await run('rcGo', 1.08); await run('rcGo', 0.93); await run('rcGo', 1.04); await run('rcCheck', 1.03);
  await size(W, 1200); await sleep(600);
  await ev(() => document.getElementById('rcBox').scrollIntoView()); await sleep(800);
  await shot('room-eq', '#rcBox');
  await size(W, H); await sleep(600);
  await ev(() => SP.E.simulateRoom(null));
  await esc();
  await ev(() => SP.openSettings('tone')); await sleep(800);
  await ev(() => { const r = document.querySelector('#rqSet [data-rq=wrapAmount]'); if (r) { r.value = '40'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); } });
  await sleep(500);
  await size(W, 1200); await sleep(600);
  await ev(() => document.getElementById('rqSet').scrollIntoView()); await sleep(500);
  await shot('settings-eq', '#rqSet');
  await size(W, H); await sleep(500);
  await esc();

  // video output, preflight, dress rehearsal test, system monitor, website
  await win.click('#bVideo'); await sleep(1500);
  await shot('video-output', '#dlgVideo .dlg-in');
  await esc();
  await win.click('#bPreflight'); await sleep(6000);
  await shot('preflight', '#dlgPreflight .dlg-in');
  await win.click('#pfReh'); await win.waitForSelector('#dlgReh[open]'); await sleep(500);
  await shot('rehearsal', '#dlgReh .dlg-in');
  await esc(); await esc();
  await win.click('#sysBox'); await win.waitForSelector('#dlgSys[open]'); await sleep(5000);
  await shot('system', '#dlgSys .dlg-in');
  await esc();
  await win.click('#bWeb'); await win.waitForSelector('#dlgWeb[open]'); await sleep(500);
  await shot('website', '#dlgWeb .dlg-in');
  await esc();

  console.log('page errors:', errs.slice(0, 5));
  await app.evaluate(({ app }) => { app.forceQuit = true; }); await app.close();
})().catch(e => { console.error(e); process.exit(1); });
