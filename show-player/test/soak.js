// Long-run test: the real app plays the show on a loop for a long time with everything on at once (video output
// with the camera and overlay, practice stream, graphics, phones, an intermission, hot sounds, dialogs opened and
// closed), sampling memory, processor and processes every 30 s. It fails if memory keeps growing, ffmpeg
// processes pile up, songs stop playing, or the page reports an error.
// Usage: node test/soak.js [minutes]   (SOAK_OUT=<folder> keeps the CSV and summary there)
const { _electron: electron } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
const FFMPEG = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch (_) { /* not installed */ }
  return require('ffmpeg-static');
})();
const APP = path.join(__dirname, '..');
const MIN = +process.argv[2] || 60;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OUT = process.env.SOAK_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'soak-out-'));
fs.mkdirSync(OUT, { recursive: true });
const CSV = path.join(OUT, 'soak.csv');

function ffmpegCount() {
  try {
    if (process.platform === 'win32') return (execFileSync('tasklist', ['/FI', 'IMAGENAME eq ffmpeg.exe', '/NH'], { encoding: 'utf8' }).match(/ffmpeg\.exe/gi) || []).length;
    return +execFileSync('sh', ['-c', 'pgrep -c ffmpeg || true'], { encoding: 'utf8' }).trim() || 0;
  } catch (_) { return -1; }
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'soak-'));
  const mk = (n, args) => { const p = path.join(tmp, n); execFileSync(FFMPEG, ['-v', 'error', '-y', ...args, p]); return p; };
  const tone = (n, f, d) => mk(n + '.wav', ['-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}`, '-af', 'volume=10dB,aformat=channel_layouts=stereo']);
  const files = [tone('Opening', 440, 30), tone('Tap Trio', 550, 25), tone('Jazz', 660, 35),
    mk('Video Number.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=30', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=30', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']),
    tone('Lyrical', 330, 30), tone('Finale', 392, 40)];
  const filler = [tone('Walk-in', 300, 60)];
  const sfx = tone('Applause', 1200, 2);
  let statuses = 0;
  const wp = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { if (/status$/.test(req.url)) statuses++; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, server_now: Date.now() })); }); }).listen(0);
  const wpCode = Buffer.from(JSON.stringify({ url: `http://127.0.0.1:${wp.address().port}`, show: 'soak', key: 'k'.repeat(32) })).toString('base64');

  const app = await electron.launch({ executablePath: require('electron'),
    args: [APP, '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--js-flags=--expose-gc'],
    env: { ...process.env, SHOW_PLAYER_DATA: path.join(tmp, 'data'), SHOW_PLAYER_MAXIMIZE: '1' } });
  const win = await (async a => { for (let i = 0; i < 300; i++) { const w = a.windows().find(p => /index\.html/.test(p.url())); if (w) return w; await new Promise(r => setTimeout(r, 100)); } return a.firstWindow(); })(app); const errs = []; win.on('pageerror', e => errs.push(e.message));
  await win.waitForFunction(() => window.SP, null, { timeout: 30000 });
  await win.evaluate(() => { window.confirm = () => true; });
  await win.evaluate(async ([f, fl]) => { SP.addFiles(await window.desk.statMedia(f), 'show'); SP.addFiles(await window.desk.statMedia(fl), 'filler'); }, [files, filler]);
  await win.waitForFunction(() => SP.S.show.tracks.length === 6 && SP.S.show.tracks.every(t => t.an) && SP.queue() === 0, null, { timeout: 120000 });
  await win.evaluate(async ([s, code]) => {
    const T = SP.S.show.tracks;
    T[0].transition = 'straight'; T[1].transition = 'crossfade'; T[1].xfade = 3; T[2].transition = 'stop'; T[3].transition = 'stop'; T[4].transition = 'crossfade'; T[5].transition = 'stop';
    T.forEach((t, i) => { t.dance = ['Tiny Tots', 'Tap Trio', 'Junior Jazz', 'Video Number', 'Lyrical', 'Finale'][i]; t.cues = [{ id: 'c' + i, t: 6, type: 'light', text: 'LX ' + i }, { id: 'd' + i, t: 14, type: 'sound', text: 'Sound ' + i }]; t.props = [{ id: 'p' + i, text: 'Chair' }]; });
    SP.addBreak(T[2], 1);
    await SP.setHotFile(0, (await window.desk.statMedia([s]))[0]);
    Object.assign(SP.S.settings, { wpCode: code, wpOn: true, camOn: true, outGraphics: true, stQ: '480' });
    SP.applySettings();
    await window.desk.wpConfigure(JSON.parse(atob(code)));
  }, [sfx, wpCode]).catch(e => console.log('setup note:', e.message));
  await win.click('#bVideo'); await win.waitForSelector('#dlgVideo[open] .screen'); await win.click('#vOpen'); await sleep(1500);
  if (!(await win.evaluate(() => SP.camLiveNow()))) await win.evaluate(() => { const c = document.getElementById('camOn'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await win.click('#ovlBox [data-preset="all"]');
  await win.click('#dlgVideo button[value=close]');
  await win.evaluate(() => SP.streamStart({ dry: true }));
  await sleep(3000);

  const t0 = Date.now(), rows = [];
  fs.writeFileSync(CSV, 'min,heapMB,domMain,domOut,mainMB,rendererMB,gpuMB,utilMB,totalMB,ffmpeg,cpu,appCpu,lagMax,songsPlayed,streamLive,camLive,statuses\n');
  let played = 0, lastCur = null, lastSample = 0, lastChurn = Date.now(), lagMax = 0;
  console.log(`soak: ${MIN} min on ${process.platform}, writing ${CSV}`);
  while (Date.now() - t0 < MIN * 60000) {
    const st = await win.evaluate(() => ({ state: SP.S.live.state, cur: SP.S.live.currentId, lag: SP.sysLag ? Math.max(0, ...SP.sysLag().slice(-3)) : 0 })).catch(() => null);
    if (st) {
      lagMax = Math.max(lagMax, st.lag || 0);
      if (st.cur && st.cur !== lastCur) { played++; lastCur = st.cur; }
      if (st.state === 'standby' || st.state === 'idle') await win.evaluate(() => SP.go()).catch(() => {});
      else if (st.state === 'ended') await win.evaluate(async () => { await SP.resetShow(); SP.go(); }).catch(() => {});
    }
    if (Date.now() - lastChurn > 120000) {
      lastChurn = Date.now();
      await win.evaluate(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        SP.openSettings('tone'); await wait(400); document.getElementById('dlgSettings').close();
        if (SP.openVideoDialog) { await SP.openVideoDialog(); await wait(600); document.getElementById('dlgVideo').close(); }
        document.getElementById('sysBox').click(); await wait(400); document.getElementById('dlgSys').close();
        SP.trackMenu(SP.S.show.tracks[1], 200, 200); await wait(200); SP.ctxClose();
        SP.fireHot(0);
        SP.runPreflight().then(() => document.getElementById('dlgPreflight').open && document.getElementById('dlgPreflight').close()).catch(() => {});
      }).catch(e => console.log('churn note:', e.message));
    }
    if (Date.now() - lastSample > 30000) {
      lastSample = Date.now();
      const r = await win.evaluate(() => { if (window.gc) window.gc(); const o = SP.videoOut(); return { heap: performance.memory.usedJSHeapSize / 1048576, dom: document.getElementsByTagName('*').length, domOut: o && !o.closed ? o.document.getElementsByTagName('*').length : -1, cpu: SP.sys.last ? SP.sys.last.cpu : 0, appCpu: SP.sys.last ? SP.sys.last.appCpu : 0, stream: !!(SP.streamer.state && SP.streamer.state.live), cam: SP.camLiveNow() }; }).catch(() => null);
      const m = await app.evaluate(({ app }) => { const o = {}; for (const x of app.getAppMetrics()) { o[x.type] = (o[x.type] || 0) + (x.memory ? x.memory.workingSetSize / 1024 : 0); } return o; }).catch(() => ({}));
      const tot = Object.values(m).reduce((a, b) => a + b, 0);
      const row = { min: (Date.now() - t0) / 60000, heap: r ? r.heap : null, dom: r ? r.dom : null, domOut: r ? r.domOut : null, main: m.Browser || 0, rend: m.Tab || 0, gpu: m.GPU || 0, util: m.Utility || 0, tot, ff: ffmpegCount(), cpu: r ? r.cpu : null, appCpu: r ? r.appCpu : null, lag: Math.round(lagMax), played, stream: r && r.stream, cam: r && r.cam, statuses };
      rows.push(row);
      const line = [row.min.toFixed(1), row.heap && row.heap.toFixed(1), row.dom, row.domOut, row.main.toFixed(0), row.rend.toFixed(0), row.gpu.toFixed(0), row.util.toFixed(0), row.tot.toFixed(0), row.ff, row.cpu != null ? row.cpu.toFixed(0) : '', row.appCpu != null ? row.appCpu.toFixed(0) : '', row.lag, row.played, row.stream, row.cam, row.statuses].join(',');
      fs.appendFileSync(CSV, line + '\n'); console.log(line);
      lagMax = 0;
    }
    await sleep(1000);
  }

  // Verdict: compare the first and last quarter of the run (after a 5-minute warm-up).
  const warm = rows.filter(r => r.min >= 5), q = Math.max(1, Math.floor(warm.length / 4));
  const avg = (a, k) => a.reduce((s, r) => s + (r[k] || 0), 0) / Math.max(1, a.length);
  const early = warm.slice(0, q), late = warm.slice(-q);
  const grow = k => avg(early, k) ? (avg(late, k) - avg(early, k)) / avg(early, k) : 0;
  const logDir = path.join(tmp, 'data', 'logs'); let log = [];
  try { log = fs.readFileSync(path.join(logDir, fs.readdirSync(logDir)[0]), 'utf8').split('\n'); } catch (_) {}
  const pageErrs = log.filter(l => /page error|rejection|uncaught/.test(l));
  const checks = [
    [warm.length >= 4, `enough samples (${warm.length})`],
    [grow('tot') < 0.25, `total memory stayed level: ${avg(early, 'tot').toFixed(0)} MB → ${avg(late, 'tot').toFixed(0)} MB (${(grow('tot') * 100).toFixed(0)}%)`],
    [grow('heap') < 0.5 || avg(late, 'heap') < 30, `page memory stayed level: ${avg(early, 'heap').toFixed(1)} MB → ${avg(late, 'heap').toFixed(1)} MB`],
    [grow('dom') < 0.2, `screen elements stayed level: ${avg(early, 'dom').toFixed(0)} → ${avg(late, 'dom').toFixed(0)}`],
    [Math.max(...rows.map(r => r.ff)) <= 2, `ffmpeg processes never piled up (at most ${Math.max(...rows.map(r => r.ff))})`],
    [played >= MIN * 1.2, `the show kept playing: ${played} songs in ${MIN} min`],
    [errs.length === 0 && pageErrs.length === 0, `no page errors${errs.length || pageErrs.length ? ': ' + [...errs, ...pageErrs].slice(0, 3).join(' | ') : ''}`],
  ];
  const summary = [`Long-run test: ${MIN} min on ${process.platform} (${os.cpus().length} cores, ${(os.totalmem() / 2 ** 30).toFixed(0)} GB)`,
    ...checks.map(([pass, text]) => `${pass ? 'PASS' : 'FAIL'} ${text}`),
    `log: stream reconnects ${log.filter(l => /stream reconnect/.test(l)).length}, event-loop lag warnings ${log.filter(l => /event loop lag/.test(l)).length}, phone updates ${statuses}`].join('\n');
  console.log('\n' + summary);
  fs.writeFileSync(path.join(OUT, 'summary.txt'), summary + '\n');
  await app.evaluate(({ app }) => { app.forceQuit = true; }).catch(() => {});
  await Promise.race([app.close().catch(() => {}), sleep(15000)]);
  wp.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  process.exit(checks.every(c => c[0]) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
