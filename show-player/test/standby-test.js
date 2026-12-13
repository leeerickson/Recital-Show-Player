// Backup laptop test: two copies of the app on this computer, a main and a backup, talking over the network.
const { _electron: electron } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path'), fs = require('fs'), os = require('os');
const FFMPEG = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch (_) { /* not installed */ }
  return require('ffmpeg-static');
})();
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const APP = path.join(__dirname, '..');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'standby-'));
  const media = path.join(tmp, 'media'); fs.mkdirSync(media);
  const tone = (n, f) => { const p = path.join(media, n + '.wav'); execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${f}:duration=40`, '-af', 'volume=6dB,aformat=channel_layouts=stereo', p]); return p; };
  const files = [tone('Opening Number', 440), tone('Tap Trio', 550), tone('Finale', 660)];
  // the backup laptop's own copies, somewhere else
  const backupMusic = path.join(tmp, 'backup-music', 'Recital'); fs.mkdirSync(backupMusic, { recursive: true });
  for (const f of files) fs.copyFileSync(f, path.join(backupMusic, path.basename(f)));

  const launch = name => electron.launch({ executablePath: require('electron'), args: [APP, '--no-sandbox', `--user-data-dir=${path.join(tmp, name + '-profile')}`],
    env: { ...process.env, SHOW_PLAYER_DATA: path.join(tmp, name + '-data'), SHOW_PLAYER_NO_GUARDIAN: '1' } }); // (the test kills the main laptop's app and expects it to stay dead)
  const mainApp = await launch('main'), backupApp = await launch('backup');
  const mainWin = async a => { for (let i = 0; i < 300; i++) { const w = a.windows().find(p => /index\.html/.test(p.url())); if (w) return w; await new Promise(r => setTimeout(r, 100)); } return a.firstWindow(); };
  const main = await mainWin(mainApp), backup = await mainWin(backupApp);
  const errs = []; main.on('pageerror', e => errs.push('main: ' + e.message)); backup.on('pageerror', e => errs.push('backup: ' + e.message));
  await main.waitForFunction(() => window.SP, null, { timeout: 30000 }); await backup.waitForFunction(() => window.SP, null, { timeout: 30000 });
  const M = (fn, arg) => main.evaluate(fn, arg), B = (fn, arg) => backup.evaluate(fn, arg);

  // main: the show, and "this is the main laptop"
  await M(async f => { SP.addFiles(await window.desk.statMedia(f), 'show'); }, files);
  await main.waitForFunction(() => SP.S.show.tracks.length === 3 && SP.S.show.tracks.every(t => t.an), null, { timeout: 60000 });
  await M(async () => { SP.S.show.name = 'Standby Test'; SP.S.show.tracks.forEach(t => { t.transition = 'stop'; }); SP.S.settings.sbRole = 'main'; await SP.sbApply(true); });
  const code = await M(() => SP.S.settings.sbCode);
  ok(/^\d{6}$/.test(code), `the main laptop shows a 6-digit code (${code})`);

  // backup: follows with the address and code
  await B(async c => { Object.assign(SP.S.settings, { sbRole: 'backup', sbHost: '127.0.0.1', sbCode: c }); await SP.sbApply(true); }, code);
  ok(await backup.waitForFunction(() => SP.sbS.status.connected && SP.S.show.tracks.length === 3 && SP.S.show.name === 'Standby Test', null, { timeout: 15000 }).then(() => true, () => false), 'the backup connects and loads the main laptop\'s show');
  ok(await main.waitForFunction(() => /1 backup laptop is following/.test(document.getElementById('sbMainMsg').textContent) || SP.sbS.status.peers === 1, null, { timeout: 5000 }).then(() => true, () => false), 'the main laptop sees the backup following it');

  // main plays; the backup follows and shows it, without playing
  await M(() => SP.go());
  await main.waitForFunction(() => SP.S.live.state === 'playing', null, { timeout: 8000 });
  await sleep(3500);
  const follow = await B(() => ({ m: SP.sbS.m && SP.sbS.m.state, banner: (document.querySelector('.banner[data-id="standby"]') || {}).textContent || '', state: SP.S.live.state, active: !!SP.active }));
  ok(follow.m === 'playing' && /BACKUP · following .*Playing #1 Opening Number/.test(follow.banner) && follow.state !== 'playing' && !follow.active, `the backup follows the song without playing it (${follow.banner.slice(0, 80)})`);
  await B(() => SP.go()); await sleep(400);
  ok(await B(() => SP.S.live.state !== 'playing' && !SP.active), 'GO is locked on the backup while it follows');

  // take over by hand: the same song, from the same moment
  const [mainPos] = await Promise.all([M(() => SP.active.time), B(() => SP.sbTakeOver('test'))]);
  await backup.waitForFunction(() => SP.S.live.state === 'playing' && SP.active, null, { timeout: 8000 }).catch(() => {});
  const took = await B(() => ({ state: SP.S.live.state, track: SP.active && SP.active.track.title, pos: SP.active ? SP.active.time : 0, role: SP.S.settings.sbRole }));
  const mainNow = await M(() => SP.active.time);
  ok(took.state === 'playing' && took.track === 'Opening Number' && took.role === 'off', `Take over plays the same song on the backup (${took.track}, ${took.state})`);
  ok(Math.abs(took.pos - mainNow) < 0.8, `... from the same moment (backup ${took.pos.toFixed(2)} s, main ${mainNow.toFixed(2)} s; asked at ${mainPos.toFixed(2)} s)`);
  ok(await main.waitForFunction(() => /BACKUP laptop has taken over/.test((document.querySelector('.banner[data-id="standby"]') || {}).textContent || ''), null, { timeout: 5000 }).then(() => true, () => false), 'the main laptop is told, with a button to stop its sound');

  // files that aren't in the same place: found in the backup's music folder by name
  await B(async d => { SP.stopNow(false); SP.S.settings.sbDir = d; }, path.dirname(backupMusic));
  const remap = await B(async () => {
    const show = JSON.parse(JSON.stringify(SP.S.show)); show.id = 'elsewhere';
    show.tracks.forEach(t => { t.path = 'X:\\\\Show laptop\\\\Music\\\\' + t.name; });
    SP.S.settings.sbRole = 'backup'; SP.sbS.showKey = '';
    await SP.sbLoadShow(show);
    SP.S.settings.sbRole = 'off';
    return { paths: SP.S.show.tracks.map(t => t.path), missing: SP.sbS.missing };
  });
  ok(remap.missing === 0 && remap.paths.every(p => p.includes('backup-music')), `files not at the main laptop's paths are found in the backup's music folder (${remap.paths.map(p => path.basename(p)).join(', ')})`);

  // the main laptop dies mid-song: the backup takes over by itself (when asked to)
  await B(async c => { SP.stopNow(false); Object.assign(SP.S.settings, { sbRole: 'backup', sbHost: '127.0.0.1', sbCode: c, sbAuto: true }); SP.sbS.took = false; await SP.sbApply(true); }, code);
  await backup.waitForFunction(() => SP.sbS.status.connected && SP.sbS.m && SP.sbS.m.state === 'playing', null, { timeout: 15000 }).catch(() => {});
  const beforeKill = await M(() => ({ t: SP.active.track.title, pos: SP.active.time }));
  const killedAt = Date.now();
  // the whole app at once, as when a laptop dies (on Windows, kill the process tree so nothing is left talking)
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(mainApp.process().pid)], { stdio: 'ignore' }); } catch (_) { mainApp.process().kill('SIGKILL'); } }
  else mainApp.process().kill('SIGKILL');
  const auto = await backup.waitForFunction(() => SP.S.live.state === 'playing' && SP.active, null, { timeout: 15000 }).then(() => true, () => false);
  const after = await B(() => ({ t: SP.active && SP.active.track.title, pos: SP.active ? SP.active.time : 0, banner: (document.querySelector('.banner[data-id="standby"]') || {}).textContent || '' }));
  if (!auto) {
    const d = await B(() => ({ now: Date.now(), recvAt: SP.sbS.recvAt, m: SP.sbS.m && SP.sbS.m.state, took: SP.sbS.took, role: SP.S.settings.sbRole, auto: SP.S.settings.sbAuto, status: SP.sbS.status, live: SP.S.live.state, banner: (document.querySelector('.banner[data-id="standby"]') || {}).textContent || '' })).catch(e => e.message);
    console.log('backup state after the main laptop died:', JSON.stringify(d));
    try { const ld = path.join(tmp, 'backup-data', 'logs'); for (const f of fs.readdirSync(ld)) console.log(fs.readFileSync(path.join(ld, f), 'utf8').split('\n').filter(l => /backup|main laptop|takeover|taking over|error|fail/i.test(l)).slice(-25).join('\n')); } catch (e) { console.log('no backup log', e.message); }
    console.log('main process still running after kill:', mainApp.process().exitCode, mainApp.process().signalCode);
  }
  const expected = beforeKill.pos + (Date.now() - killedAt) / 1000;
  ok(auto && after.t === beforeKill.t && /taken over/.test(after.banner), `when the main laptop dies mid-song, the backup takes over by itself (${after.t}, ${((Date.now() - killedAt) / 1000).toFixed(1)} s after)`);
  ok(Math.abs(after.pos - expected) < 1.5, `... carrying on from where the song had got to (backup ${after.pos.toFixed(1)} s, expected about ${expected.toFixed(1)} s)`);

  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  await backupApp.evaluate(({ app }) => { app.forceQuit = true; }).catch(() => {});
  await Promise.race([backupApp.close().catch(() => {}), sleep(10000)]);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  process.exit(process.exitCode || 0);
})().catch(err => { console.error(err); process.exit(1); });
