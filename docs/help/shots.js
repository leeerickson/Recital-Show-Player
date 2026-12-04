// Takes the screenshots for the help guide (docs/help/img) from the real app, with a made-up demo show.
// Run from the repository root with show-player's dependencies installed:
//   xvfb-run -a -s "-screen 0 1920x1200x24" node docs/help/shots.js
// Needs ffmpeg (to make the demo songs).
const path = require('path'), fs = require('fs'), os = require('os'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..', '..'), sp = path.join(root, 'show-player');
const req = m => require(require.resolve(m, { paths: [sp, process.cwd()] }));
const { _electron: electron } = req('playwright');
const OUT = path.join(__dirname, 'img');
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'help-'));
  const mk = (name, f, sec) => { const p = path.join(tmp, name + '.mp3'); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${sec}`, '-f', 'lavfi', '-i', `anoisesrc=d=${sec}:c=pink:a=0.08`, '-filter_complex', '[0][1]amix=inputs=2,volume=10dB,apulsator=hz=0.4', p]); return p; };
  const songs = [
    ['Sunshine Parade', 330, 70], ['City Lights', 392, 80], ['Paper Moon', 262, 75], ['Thunder Road Tap', 440, 65], ['Moonlight Waltz', 294, 90], ['Grand Finale', 523, 60]
  ].map(([n, f, s]) => mk(n, f, s));
  const filler = [mk('Lobby Music 1', 220, 40), mk('Lobby Music 2', 247, 40)];
  const hots = [mk('Applause', 800, 4), mk('Welcome announcement', 600, 6), mk('Drum roll', 120, 3)];

  const app = await electron.launch({ executablePath: req('electron'), args: [sp, '--no-sandbox', '--force-device-scale-factor=2', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'], env: { ...process.env, SHOW_PLAYER_DATA: tmp, SHOW_PLAYER_MAXIMIZE: '0' } });
  const win = await app.firstWindow();
  await win.waitForFunction(() => window.SP, null, { timeout: 30000 });
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: 0, y: 0, width: 1440, height: 900 }); });
  await sleep(800);
  const errs = []; win.on('pageerror', e => errs.push(e.message));
  const shot = async (name, sel) => { const file = path.join(OUT, name + '.png'); if (sel) await (await win.$(sel)).screenshot({ path: file }); else await win.screenshot({ path: file }); console.log('saved', name); };
  const ev = (fn, a) => win.evaluate(fn, a);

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
    SP.addBreak(T[2], 15);
    SP.S.show.name = 'Spring Recital 2027'; document.getElementById('showName').value = 'Spring Recital 2027';
    SP.S.show.breaks[0].message = 'Intermission: 15 minutes. Snacks in the lobby!';
    SP.renderLists(); SP.renderInspector();
  });
  await app.evaluate(({ dialog }, l) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [l.shift()] }); global.__hl = l; }, hots.slice());
  for (let i = 0; i < 3; i++) {
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, hots[i]);
    await win.click(`#hots .hot >> nth=${i}`); await sleep(500);
  }
  await ev(() => { const H = SP.S.show.hotCues; H[1].label = 'Welcome'; H[2].label = 'Drum roll'; SP.renderLists(); });
  await sleep(1500);

  // main screen, standing by
  await ev(() => { SP.S.selectedId = SP.S.show.tracks[0].id; SP.renderLists(); SP.renderInspector(); });
  await sleep(800);
  await shot('main-standby');
  // the right-click menu
  const row = await win.$('#plist li >> nth=1'); const rb = await row.boundingBox();
  await win.mouse.click(rb.x + 120, rb.y + rb.height / 2, { button: 'right' }); await sleep(400);
  const mb = await (await win.$('.ctx')).boundingBox();
  await win.screenshot({ path: path.join(OUT, 'context-menu.png'), clip: { x: Math.max(0, rb.x), y: Math.max(0, mb.y - 10), width: Math.min(1440, mb.x + mb.width + 10) - Math.max(0, rb.x), height: mb.height + 20 } }); console.log('saved context-menu');
  await win.keyboard.press('Escape'); await sleep(200);
  // playing, with cues
  await ev(() => SP.go()); await sleep(13500);
  await ev(() => { SP.S.selectedId = SP.S.show.tracks[1].id; SP.renderLists(); SP.renderInspector(); });
  await sleep(600);
  await shot('main-playing');
  await shot('song-details', '#insp');
  await shot('transport', '.transport');
  // show mode
  await ev(() => SP.setShowMode(true)); await sleep(800);
  await shot('show-mode');
  await ev(() => SP.setShowMode(false)); await sleep(400);
  await ev(() => SP.stopNow(false)); await sleep(800);

  // settings, every section
  const panes = [['output', 'settings-output'], ['volume', 'settings-volume'], ['tone', 'settings-eq'], ['fixer', 'settings-fixer'], ['playback', 'settings-playback'], ['phones', 'settings-phones'], ['stream', 'settings-streaming'], ['reliability', 'settings-reliability']];
  for (const [p, name] of panes) {
    await ev(pp => SP.openSettings(pp), p); await sleep(900);
    if (p === 'tone') await ev(() => document.getElementById('rqSet').scrollIntoView());
    if (p === 'stream') await win.click('label.svc-card:has(input[value=youtube])');
    await sleep(500);
    await shot(name, '#dlgSettings .dlg-in');
    if (p === 'fixer') { await win.click('.afx-seg button[data-view=detailed]'); await sleep(700); await shot('settings-fixer-detailed', '#dlgSettings .dlg-in'); await win.click('.afx-seg button[data-view=simple]'); await ev(() => document.getElementById('averb').scrollIntoView()); await sleep(500); await shot('settings-midverb', '#dlgSettings .dlg-in'); }
    if (p === 'stream') { await ev(() => document.getElementById('streamPicBox').scrollIntoView()); await sleep(700); await shot('settings-stream-picture', '#dlgSettings .dlg-in'); }
    if (p === 'reliability') {
      await win.click('#sbRole button[data-v=main]'); await sleep(1500); await shot('backup-main', '#dlgSettings .dlg-in');
      await win.click('#sbRole button[data-v=backup]'); await sleep(800); await ev(() => document.getElementById('sbBox').scrollIntoView()); await sleep(300); await shot('backup-backup', '#dlgSettings .dlg-in');
      await win.click('#sbRole button[data-v=off]'); await sleep(500);
    }
    await win.keyboard.press('Escape'); await sleep(300);
  }

  // test & calibrate, with a measured pretend room (three spots and a check)
  await win.click('#bTest'); await win.waitForSelector('#dlgTest[open]'); await sleep(600);
  await shot('test-calibrate', '#dlgTest .dlg-grid > fieldset >> nth=0');
  const RL = [{ f: 70, gain: 8, q: 2 }, { f: 180, gain: -9, q: 3 }, { f: 2500, gain: -5, q: 1.4 }, { f: 9000, gain: -3, q: 1 }];
  const RR = [{ f: 85, gain: 6, q: 2 }, { f: 400, gain: 4, q: 2 }, { f: 3000, gain: -4, q: 1.4 }, { f: 10000, gain: -4, q: 1 }];
  const run = async (id, shift) => {
    await ev(([L, R, id, k]) => { SP.S.settings.micProfile = 'none'; SP.E.simulateRoom(L.map(b => ({ ...b, f: b.f * k })), { delayMs: 20, gainDb: -20, noiseDb: -70, right: { bands: R.map(b => ({ ...b, f: b.f * k })), delayMs: 1.5 } }); document.getElementById(id).click(); }, [RL, RR, id, shift]);
    await win.waitForFunction(() => SP.rqs.running, null, { timeout: 5000 }).catch(() => {});
    await win.waitForFunction(() => !SP.rqs.running, null, { timeout: 90000 });
  };
  await run('rcGo', 1); await run('rcGo', 1.08); await run('rcGo', 0.93); await run('rcCheck', 1.03);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1440, height: 1200 })); await sleep(600);
  await ev(() => document.getElementById('rcBox').scrollIntoView()); await sleep(800);
  await shot('room-calibration-done', '#rcBox');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1440, height: 900 })); await sleep(600);
  await ev(() => SP.E.simulateRoom(null));
  await win.keyboard.press('Escape'); await sleep(300);
  await ev(() => SP.openSettings('tone')); await sleep(800); await ev(() => document.getElementById('rqSet').scrollIntoView()); await sleep(400);
  await shot('settings-eq-calibrated', '#dlgSettings .dlg-in');
  await win.keyboard.press('Escape'); await sleep(300);

  // video output and preflight
  await win.click('#bVideo'); await sleep(1500);
  await shot('video-output', '#dlgVideo .dlg-in');
  await win.keyboard.press('Escape'); await sleep(300);
  await win.click('#bPreflight'); await sleep(6000);
  await shot('preflight', '#dlgPreflight .dlg-in');
  await win.keyboard.press('Escape'); await sleep(300);

  console.log('page errors:', errs.slice(0, 5));
  await app.evaluate(({ app }) => { app.forceQuit = true; }); await app.close();
})().catch(e => { console.error(e); process.exit(1); });
