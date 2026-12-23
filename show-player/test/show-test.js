// End-to-end test: launches the real Recital Show Player, adds generated songs and a video,
// and checks loudness evening-out, GO / wait, straight on, crossfade, fade to next, cues,
// hot sounds with ducking, pre-show music, drag to reorder, preflight, saving and opening,
// sending status to a stand-in WordPress site, and carrying on after the page crashes.
// Needs ffmpeg. Run: npm test   (on Linux: xvfb-run npm test)
const { _electron: electron } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');
const os = require('os');
const http = require('http');

// ffmpeg makes the test's songs. Use the one on this computer if there is one, otherwise the one bundled with the app.
const FFMPEG = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return 'ffmpeg'; } catch (_) { /* not installed */ }
  try { const p = require('ffmpeg-static'); if (p && fs.existsSync(p)) return p; } catch (_) { /* not installed either */ }
  throw new Error('ffmpeg is needed to run this test: install it, or run npm install in show-player.');
})();
// On GitHub Actions a failure is also written as an annotation, which can be read without the log.
const note = msg => { if (process.env.GITHUB_ACTIONS) console.log(`::error title=show-test (${process.platform})::${String(msg).replace(/\r?\n/g, ' ').slice(0, 900)}`); };
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) { process.exitCode = 1; note('FAIL ' + msg); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'showplayer-'));
  const danceDir = path.join(tmp, 'SI Dance Files');   // stands in for Documents/SI Dance Files, the folder every studio app shares
  const media = path.join(tmp, 'media'); fs.mkdirSync(media);
  const ff = (name, args) => { const out = path.join(media, name); execFileSync(FFMPEG, ['-v', 'error', '-y', ...args, out]); return out; };
  const tone = (name, freq, db, sec) => ff(name, ['-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${sec}:sample_rate=48000`, '-af', `volume=${db}dB,aformat=channel_layouts=stereo`]);
  const files = [
    tone('01 Quiet Song.wav', 440, -4, 8),    // ffmpeg's sine is -18 dBFS, so this is about -26 LUFS
    tone('02 Loud Song.wav', 660, 16, 8),
    tone('03 Middle Song.wav', 550, 6, 8),
    ff('04 Video Number.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=8', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']),
    tone('05 Finale.wav', 330, 10, 8)
  ];
  const sfx = tone('Applause.wav', 1200, -6, 2);
  const filler = [tone('Walk-in 1.wav', 300, -12, 30), tone('Walk-in 2.wav', 350, -12, 30)];
  const quietEnds = ff('Quiet Ends.wav', ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=2', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=4:sample_rate=48000', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=2',
    '-filter_complex', '[1]volume=10dB,aformat=channel_layouts=stereo[t];[0][t][2]concat=n=3:v=0:a=1']);
  const streamOut = path.join(tmp, 'stream-test.flv');
  const logoPng = path.join(media, 'Studio Logo.png'); execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=#E8508A:s=400x160:d=1', '-frames:v', '1', logoPng]);
  const longVideo = ff('Long Video.mp4', ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=700:duration=20', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);

  // Effects as a newer release would have them: the built-in modules with every digit of their version made a 9
  const fxNew = {};
  for (const n of ['si-audio-fixer.wasm', 'si-mid-verb.wasm', 'si-room-eq.wasm']) {
    const b = Buffer.from(fs.readFileSync(path.join(__dirname, '..', 'app', 'modules', n)));
    const inst = new WebAssembly.Instance(new WebAssembly.Module(b), { wasi_snapshot_preview1: { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0 } }), e = inst.exports; e._initialize();
    const mem = new Uint8Array(e.memory.buffer); let ver = ''; for (let p = e.si_version(); mem[p]; p++) ver += String.fromCharCode(mem[p]);
    const i = b.indexOf(Buffer.from('\0' + ver + '\0', 'latin1'));
    if (i < 0) throw new Error(`can't find the version of ${n}`);
    for (let k = 1; k <= ver.length; k++) if (b[i + k] !== 46) b[i + k] = 57;
    fxNew[n] = b;
  }

  // Stand-in WordPress site: records what the desk sends.
  const got = { program: [], status: [], badKey: 0 };
  const wp = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/speedtest') { got.speed = (got.speed || 0) + body.length; return send(200, { ok: true }); }
      // stand-in GitHub releases for the update check: an older build, a newer one, and the plugin's own release
      if (req.url === '/releases') { const a = n => ({ name: n, size: 4096, browser_download_url: `${wpUrl}/dl/${n}` }); return send(200, [
        { tag_name: 'recital-live-v9.9.9-build1', html_url: `${wpUrl}/r/plugin`, assets: [] },
        { tag_name: 'show-v99.0.0-build7', html_url: `${wpUrl}/r/7`, assets: [a('Recital-Show-Player-Setup-99.0.0.exe'), a('Recital-Show-Player-99.0.0-mac.dmg'), a('Recital-Show-Player-99.0.0.AppImage')] },
        { tag_name: 'show-v0.17.1-build30', html_url: `${wpUrl}/r/old`, assets: [] }]); }
      if (req.url === '/fxrelease') { const a = n => ({ name: n, size: fxNew[n].length, browser_download_url: `${wpUrl}/fx/${n}` }); return send(200,
        { tag_name: 'v9.99.9', html_url: `${wpUrl}/r/fx`, draft: false, prerelease: false, assets: [a('si-audio-fixer.wasm'), a('si-mid-verb.wasm'), a('si-room-eq.wasm'), { name: 'StreamingIdiot-Plugins-Setup.exe', browser_download_url: `${wpUrl}/dl/x` }] }); }
      if (req.url.startsWith('/fx/')) { const b = fxNew[req.url.slice(4)]; got.fxdl = (got.fxdl || 0) + 1; if (!b) return send(404, {}); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': b.length }); return res.end(b); }
      if (req.url.startsWith('/dl/')) { got.dl = (got.dl || 0) + 1; res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 4096 }); return res.end(Buffer.alloc(4096, 7)); }
      if (req.url.endsWith('/ping')) return send(200, { ok: true, plugin: 'recital-live', version: '0.1.0', server_now: Date.now() });
      const m = /\/shows\/([^/]+)\/(program|status)$/.exec(req.url);
      if (m && req.method === 'POST') {
        if (req.headers['x-recital-key'] !== 'k'.repeat(32)) { got.badKey++; return send(403, { code: 'recital_bad_key' }); }
        got[m[2]].push(JSON.parse(body)); return send(200, { ok: true, server_now: Date.now() });
      }
      send(404, {});
    });
  }).listen(0);
  const wpUrl = `http://127.0.0.1:${wp.address().port}`;
  const wpCode = Buffer.from(JSON.stringify({ url: wpUrl, show: 'spring-2027', key: 'k'.repeat(32) })).toString('base64');

  const sdPort = 40000 + Math.floor(Math.random() * 20000); // the Stream Deck control server (a random port, so two test runs can't clash)
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--user-data-dir=${path.join(tmp, 'profile')}`],
    env: { ...process.env, SHOW_PLAYER_DATA: path.join(tmp, 'data'), SHOW_PLAYER_MAXIMIZE: '1', SHOW_PLAYER_SD_PORT: String(sdPort), SHOW_PLAYER_NO_OPEN: '1', SHOW_PLAYER_STREAM_OUT: streamOut, SHOW_PLAYER_SELFTEST_GPU: '1', SHOW_PLAYER_SPEEDTEST_URL: `${wpUrl}/speedtest`, SHOW_PLAYER_UPDATE_URL: `${wpUrl}/releases`, SHOW_PLAYER_EFFECTS_URL: `${wpUrl}/fxrelease`, SI_DANCE_DIR: danceDir }
  });
  let win = await (async a => { for (let i = 0; i < 300; i++) { const w = a.windows().find(p => /index\.html/.test(p.url())); if (w) return w; await new Promise(r => setTimeout(r, 100)); } return a.firstWindow(); })(app); // the main window, not the startup splash
  const errors = []; const watch = w => w.on('pageerror', e => errors.push(e.message));
  watch(win);
  await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await win.waitForFunction(() => window.SP && document.getElementById('showName').value !== '', null, { timeout: 20000 });
  ok(true, 'app opens');
  { // the startup splash: it showed each step in order, then closed once the main window was up
    const logDir = path.join(tmp, 'data', 'logs'); let line = '';
    for (let i = 0; i < 50 && !line; i++) { line = fs.readdirSync(logDir).map(f => fs.readFileSync(path.join(logDir, f), 'utf8')).join('').split('\n').find(l => /start: window shown/.test(l)) || ''; if (!line) await sleep(100); }
    await sleep(800);
    const wins = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({ url: w.webContents.getURL(), vis: w.isVisible() })));
    ok(/splash: ui > engine > settings > output > show > controllers > recover > ready/.test(line), `the startup splash shows each step as the app opens (${line.replace(/^\S+ /, '')})`);
    ok(wins.length === 1 && /index\.html/.test(wins[0].url) && wins[0].vis, `the splash closes and the main window shows once the app is ready (${JSON.stringify(wins)})`);
  }

  const chooseFiles = list => app.evaluate(({ dialog }, l) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: l }); }, list);
  const sp = (fn, arg) => win.evaluate(fn, arg);
  const waitFor = (fn, arg, timeout = 15000) => win.waitForFunction(fn, arg, { timeout, polling: 50 });
  // Waits up to 2 s for an element's text (the screen refreshes text in its frame loop, so it can lag a few ms).
  const shows = (sel, text, exact = false) => win.waitForFunction(([s, t, e]) => { const v = document.querySelector(s).textContent; return e ? v === t : v.includes(t); }, [sel, text, exact], { timeout: 2000 }).then(() => true, () => false);

  // Add the songs and wait for loudness measuring
  await chooseFiles(files);
  await win.click('#bAdd');
  await waitFor(() => SP.S.show.tracks.length === 5 && SP.queue() === 0 && SP.S.show.tracks.every(t => t.an || t.anError), null, 60000);
  ok((await win.$$('#plist .row')).length === 5, 'five songs are in the playlist');
  const an = await sp(() => SP.S.show.tracks.map(t => ({ title: t.title, lufs: t.an && t.an.lufs, gain: SP.gainFor(t), type: t.type, dur: t.duration })));
  console.log('INFO ' + an.map(a => `${a.title}: ${a.lufs} LUFS → ${a.gain.toFixed(1)} dB`).join(' | '));
  ok(an[0].title === 'Quiet Song' && an[3].type === 'video', 'titles come from file names and the mp4 is marked as video');
  ok(Math.abs(an[0].lufs - an[1].lufs - (-20)) < 1.5, `loudness is measured (quiet ${an[0].lufs}, loud ${an[1].lufs} LUFS: 20 dB apart)`);
  const after = an.map(a => a.lufs + a.gain);
  ok(Math.abs(after[0] - (-16)) < 0.6 && Math.abs(after[1] - (-16)) < 0.6 && Math.abs(after[2] - (-16)) < 0.6, 'normalising brings every song to -16 LUFS');

  // Set up the running order: names, transitions, short end points to keep the test quick
  await sp(() => {
    const [a, b, c, d, e] = SP.S.show.tracks;
    Object.assign(a, { dance: 'Tiny Tots Tap', transition: 'stop', endAt: 2.5 });
    Object.assign(b, { dance: 'Junior Jazz', transition: 'straight', endAt: 2.5, cues: [{ id: 'c1', t: 1.0, type: 'light', text: 'LX 5 go' }, { id: 'c2', t: 2.0, type: 'spot', text: 'Spot 1 pick up Ava' }], props: [{ id: 'p1', text: '2 chairs SL' }] });
    Object.assign(c, { dance: 'Senior Lyrical', transition: 'crossfade', xfade: 1.5, endAt: 4 });
    Object.assign(d, { dance: 'Hip Hop Crew', transition: 'stop' });
    Object.assign(e, { dance: 'Finale', transition: 'stop' });
  });
  await win.click('#plist .row >> nth=1'); await sleep(200);
  ok((await win.inputValue('#iDance')) === 'Junior Jazz', 'clicking a song shows its details');
  ok((await win.$$('#iCues .cue')).length === 2, 'its cues are listed');

  // GO plays song 1, which waits for GO at the end
  await win.keyboard.press('Space');
  await waitFor(() => SP.S.live.state === 'playing');
  const s1 = await sp(() => ({ id: SP.S.live.currentId, t: SP.active.time, paused: SP.active.el.paused }));
  ok(!s1.paused, 'Space (GO) starts the first song');
  await sleep(600);
  ok(await sp(() => SP.active.time) > s1.t + 0.3, 'the song is playing (the clock moves)');
  await win.keyboard.press('Space'); await sleep(100);
  ok(await sp(() => SP.S.live.currentId) === s1.id, 'GO while playing does not skip the song');
  await waitFor(() => SP.S.live.state === 'standby', null, 6000);
  ok(await sp(() => SP.S.live.standbyId === SP.S.show.tracks[1].id), '"Wait for GO": song 1 ends and song 2 stands by');
  ok(await shows('#nowDance', 'Junior Jazz', true), 'standing by shows the next dance');
  ok(await shows('#cueNext', 'LX 5 go'), 'the next cue shows before GO');

  // Song 2 plays straight on into song 3; its cues fire on time
  await win.keyboard.press('Space');
  await waitFor(() => SP.S.live.lastCue && SP.S.live.lastCue.cue.text === 'LX 5 go', null, 4000);
  ok(true, 'cue “LX 5 go” fires at 1.0 s');
  ok(await win.waitForFunction(() => document.getElementById('cueNow').textContent.includes('LX 5 go'), null, { timeout: 2000 }).then(() => true, () => false), 'Cue now shows it');
  ok(await win.waitForFunction(() => document.getElementById('cueNext').textContent.includes('Spot 1 pick up Ava'), null, { timeout: 2000 }).then(() => true, () => false), 'Next cue shows the following cue');
  ok(await shows('#propsNow', '2 chairs SL'), 'props for this number show');
  await waitFor(() => SP.S.live.currentId === SP.S.show.tracks[2].id, null, 5000);
  ok(await sp(() => SP.S.live.state === 'playing'), '"Straight on": song 3 starts by itself');

  // Song 3 crossfades into the video
  await waitFor(() => SP.S.live.xfade, null, 6000);
  const both = await sp(() => SP.decks.filter(d => !d.el.paused).length);
  ok(both === 2, 'crossfade: both songs play at once');
  await waitFor(() => SP.S.live.currentId === SP.S.show.tracks[3].id && !SP.S.live.xfade, null, 5000);
  await sleep(300);
  ok(await sp(() => SP.decks.filter(d => !d.el.paused).length === 1), 'crossfade: the old song stops when the fade ends');
  ok(await sp(() => SP.active.el.videoWidth === 320), 'the video plays');

  // Fade to next (F)
  await win.keyboard.press('f');
  await waitFor(() => SP.S.live.currentId === SP.S.show.tracks[4].id, null, 5000);
  ok(true, 'F crossfades into the next song');
  await sleep(3300);
  ok(await sp(() => SP.decks.filter(d => !d.el.paused).length === 1), 'fade to next finishes');

  // Hot sound with ducking
  await chooseFiles([sfx]);
  await win.click('#hots .hot >> nth=0');
  await waitFor(() => SP.S.show.hotCues[0] && SP.hotBuffers.has(SP.S.show.hotCues[0].id), null, 10000);
  await win.keyboard.press('1');
  await sleep(400);
  const duck = await sp(() => SP.E.duckGain.gain.value);
  ok(duck < 0.4, `hot sound 1 plays and the music ducks (${(20 * Math.log10(duck)).toFixed(1)} dB)`);
  await sleep(1500);
  ok(await waitFor(() => SP.E.duckGain.gain.value > 0.9, null, 6000).then(() => true, () => false), 'the music comes back up when the hot sound ends');

  // Fade out (Esc): the last song fades and the show is over
  await win.keyboard.press('Escape');
  await waitFor(() => SP.S.live.state === 'ended', null, 6000);
  ok(true, 'Esc fades out; after the last song the show is over');

  // Pre-show music; GO fades it out
  await chooseFiles(filler);
  await win.click('#tabFiller'); await win.click('#bAddFill');
  await waitFor(() => SP.S.show.filler.length === 2);
  await win.keyboard.press('b');
  await waitFor(() => SP.fillerState.playing);
  ok(await win.waitForFunction(() => document.getElementById('fillNow').textContent.includes('Walk-in 1'), null, { timeout: 2000 }).then(() => true, () => false), 'B starts pre-show music');
  await sp(() => { SP.S.show.tracks[0].endAt = 0; SP.cueNext(SP.S.show.tracks[0].id); });
  await win.keyboard.press('Space');
  await waitFor(() => !SP.fillerState.playing, null, 6000).catch(() => {});
  console.log('INFO after GO with pre-show music:', JSON.stringify(await sp(() => ({ state: SP.S.live.state, cur: SP.S.live.currentId, sb: SP.S.live.standbyId, filler: SP.fillerState }))));
  ok(await sp(() => SP.S.live.state === 'playing'), 'GO starts the show and fades out the pre-show music');
  await win.keyboard.press('Shift+Escape');
  await waitFor(() => SP.S.live.state === 'standby');
  ok(await sp(() => SP.S.live.standbyId === SP.S.show.tracks[0].id), 'Shift+Esc stops and stands by on the same song');

  // Restart and play again
  await win.click('#tabShow');
  await sp(() => { SP.S.show.tracks[0].endAt = 3; });
  await win.keyboard.press('Space');
  await waitFor(() => SP.S.live.state === 'playing');
  await sleep(1500);
  await win.keyboard.press('r');
  await sleep(300);
  const rs = await sp(() => ({ id: SP.S.live.currentId, t: SP.active.time, st: SP.S.live.state }));
  ok(rs.st === 'playing' && rs.t < 0.8, `R restarts the playing song from the top (now at ${rs.t.toFixed(2)} s)`);
  await waitFor(() => SP.S.live.state === 'standby', null, 6000);
  ok(await sp(id => SP.S.live.standbyId !== id && SP.S.live.played.has(id), rs.id), 'when it ends, the next song stands by and this one is marked played');
  await win.keyboard.press('r');
  await sleep(200);
  ok(await sp(id => SP.S.live.standbyId === id && !SP.S.live.played.has(id), rs.id), 'R after it ends stands it by again, no longer marked played');
  ok(await win.isVisible('#plist .row.standby') && (await win.textContent('#plist .row.standby .t1')).includes('Tiny Tots Tap'), 'the playlist shows it standing by');
  await sp(() => { SP.S.live.played.add(SP.S.show.tracks[2].id); SP.S.live.standbyId = SP.S.show.tracks[3].id; });
  await win.click('#plist .row >> nth=2'); await sleep(150);
  ok((await win.textContent('#iCueNext')) === 'Play this again', 'a played song offers "Play this again"');
  await win.click('#iCueNext'); await sleep(150);
  ok(await sp(() => SP.S.live.standbyId === SP.S.show.tracks[2].id && !SP.S.live.played.has(SP.S.show.tracks[2].id)), '"Play this again" stands it by and un-dims it');
  await win.evaluate(() => { window.confirm = () => true; });
  await win.click('#bResetShow'); await sleep(150);
  ok(await sp(() => SP.S.live.played.size === 0 && SP.S.live.standbyId === SP.S.show.tracks[0].id), 'Reset show clears every played mark and stands by on the first song');
  await sp(() => { SP.S.show.tracks[0].endAt = 0; });

  // Estimated start times in the playlist
  const eta = await sp(() => { const tr = SP.S.show.tracks, m = SP.etaTimes(), sb = SP.S.live.standbyId, i = tr.findIndex(t => t.id === sb), a = tr[i], b = tr[i + 1];
    const len = t => ((t.endAt > 0 && t.endAt < t.duration ? t.endAt : t.duration) - (t.startAt || 0));
    return { first: Math.abs(m.get(a.id) - Date.now()) < 1500, gap: (m.get(b.id) - m.get(a.id)) / 1000, len: len(a) - (a.transition === 'crossfade' ? Math.min(a.xfade, len(b) / 2) : 0),
      shown: [...document.querySelectorAll('#plist .row')].map(r => r.querySelector('.eta').textContent) }; });
  ok(eta.first && Math.abs(eta.gap - eta.len) < 1, `the playlist works out when each song will start (next one ${eta.gap.toFixed(1)} s after this one, which is ${eta.len.toFixed(1)} s long)`);
  ok(eta.shown.filter(v => /\d{1,2}:\d{2}/.test(v)).length >= 2, `clock times show by the songs still to come (${eta.shown.filter(Boolean).slice(0, 3).join(', ')})`);

  // The waveform is drawn big enough to see, and comes back by itself if the canvas is wiped (a graphics reset)
  const waveLit = () => win.evaluate(() => { const w = document.getElementById('wave'), d = w.getContext('2d').getImageData(0, 0, w.width, w.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n / (w.width * w.height); });
  const lit0 = await waveLit();
  ok(lit0 > 0.25, `the waveform fills its box (${Math.round(lit0 * 100)}% drawn)`);
  await win.evaluate(() => { const w = document.getElementById('wave'); w.getContext('2d').clearRect(0, 0, w.width, w.height); });
  await sleep(5600);
  const lit1 = await waveLit();
  ok(lit1 > 0.25, `a wiped waveform redraws itself within a few seconds (${Math.round(lit1 * 100)}% drawn again)`);
  // Drag the waveform while stopped to choose where GO starts; the master slider doesn't swallow Space
  const box = await win.$eval('#wave', el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await win.mouse.move(box.x + box.w * 0.2, box.y + box.h / 2); await win.mouse.down();
  await win.mouse.move(box.x + box.w * 0.5, box.y + box.h / 2, { steps: 5 }); await win.mouse.up();
  await sleep(150);
  const from = await sp(() => SP.S.live.cueFrom && { id: SP.S.live.cueFrom.id, at: SP.S.live.cueFrom.at, sb: SP.S.live.standbyId });
  ok(from && from.id === from.sb && Math.abs(from.at - 4) < 0.4, `dragging the waveform while stopped sets where GO starts (${from && from.at.toFixed(1)} s of 8)`);
  ok((await win.textContent('#goSub')).startsWith('From 0:0'), 'the GO button shows the start point');
  await win.keyboard.press('r'); await sleep(100);
  ok(await sp(() => SP.S.live.cueFrom === null), 'R puts the start point back to the top');
  await win.mouse.click(box.x + box.w * 0.5, box.y + box.h / 2); await sleep(150);
  await win.evaluate(() => { const el = document.getElementById('mMaster'); el.value = -3; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); });
  ok(await sp(() => SP.S.settings.masterDb === -3 && document.getElementById('mMasterTxt').textContent === '-3 dB'), 'the master slider on the main page sets the master level');
  await win.keyboard.press('Space');
  await waitFor(() => SP.S.live.state === 'playing');
  const startedAt = await sp(() => SP.active.time);
  ok(Math.abs(startedAt - 4) < 0.6, `Space works with the slider focused, and GO plays from the chosen point (${startedAt.toFixed(1)} s)`);
  await win.evaluate(() => { const el = document.getElementById('mMaster'); el.value = 0; el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); });
  await win.keyboard.press('Shift+Escape');
  await waitFor(() => SP.S.live.state === 'standby');
  ok(await sp(() => SP.S.live.cueFrom === null), 'after playing, the start point is cleared');

  // Settings: recommended marks and "Use recommended"
  await win.click('#bSettings');
  const marks = await win.$$eval('#dlgSettings .recmark', els => els.length);
  ok(marks >= 7, `sound sliders have recommended marks (${marks})`);
  ok((await win.textContent('#dlgSettings')).includes('✓ recommended'), 'settings at the recommended value say so');
  await win.evaluate(() => { const el = document.getElementById('sTarget'); el.value = -12; el.dispatchEvent(new Event('input', { bubbles: true })); window.confirm = () => true; });
  ok((await win.textContent('#sTarget >> xpath=ancestor::label')).includes('recommended -16 LUFS'), 'a changed setting shows the recommended value');
  await win.click('#sRec'); await sleep(200);
  ok(await sp(() => SP.S.settings.targetLufs === -16 && SP.S.settings.masterDb === 0 && SP.S.settings.fx.on === false && SP.S.settings.fx.glue === 0.5), '"Use recommended sound" puts it back');
  ok((await win.textContent('#streamBox legend')).includes('by StreamingIdiot'), 'Settings has Streaming by StreamingIdiot');
  // YouTube: only the stream key is needed
  await win.click('.set-tab[data-pane=stream]');
  await win.click('.svc-card:has(input[value=youtube])');
  ok(await win.isVisible('#sStYtKey') && !(await win.isVisible('#sStUrl')), 'choosing YouTube asks only for the stream key, with steps');
  await win.fill('#sStYtKey', 'abcd-efgh-ijkl-mnop'); await win.dispatchEvent('#sStYtKey', 'change');
  const yt = await sp(() => SP.streamTarget());
  ok(yt.url === 'rtmp://a.rtmp.youtube.com/live2' && yt.key === 'abcd-efgh-ijkl-mnop' && yt.name === 'YouTube', 'YouTube streams go to YouTube\'s address with your key');
  await win.click('.svc-card:has(input[value=streamingidiot])');
  ok(await win.isVisible('#sStUrl') && await sp(() => SP.streamTarget().name === 'StreamingIdiot'), 'switching back to StreamingIdiot shows its address and key');
  // Easter egg: LCARS mode
  await win.click('#sLcars');
  ok(await win.evaluate(() => document.documentElement.dataset.theme === 'lcars' && getComputedStyle(document.querySelector('#bGo b'), '::after').content.includes('ENGAGE')) && await sp(() => SP.S.settings.lcars === true), 'the LCARS mode button turns on the starship look (GO says ENGAGE) and remembers it');
  await win.click('#sLcars');
  ok(await win.evaluate(() => !document.documentElement.dataset.theme), 'pressing it again goes back to the standard look');
  await win.click('#dlgSettings button[value=close]');
  // Updates: a newer build is offered (only when no show is running) and downloads
  const dlDir = path.join(tmp, 'downloads'); fs.mkdirSync(dlDir, { recursive: true });
  await app.evaluate(({ app }, p) => app.setPath('downloads', p), dlDir);
  await sp(() => SP.checkUpdates(true));
  const up = await sp(() => ({ r: SP.upd.last, msg: document.getElementById('sUpdMsg').textContent, banner: (document.querySelector('.banner[data-id="update"]') || {}).textContent || '' }));
  ok(up.r && up.r.ok && up.r.available && up.r.version === '99.0.0' && up.r.build === 7 && /99\.0\.0 \(build 7\)/.test(up.banner) && /Download/.test(up.banner), `a newer version is offered in a banner (${up.banner.slice(0, 80)})`);
  await win.click('.banner[data-id="update"] button:has-text("Download")');
  for (let i = 0; i < 40 && !fs.existsSync(path.join(dlDir, 'Recital-Show-Player-99.0.0.AppImage')) && !fs.readdirSync(dlDir).some(f => /99\.0\.0/.test(f) && !/\.part$/.test(f)); i++) await sleep(200);
  const dlFile = fs.readdirSync(dlDir).find(f => /99\.0\.0/.test(f) && !/\.part$/.test(f));
  ok(dlFile && fs.statSync(path.join(dlDir, dlFile)).size === 4096 && /Install/.test(await win.textContent('.banner[data-id="update"]')), `Download fetches the installer for this computer and offers Install (${dlFile || 'nothing'})`);
  await sp(() => document.querySelector('.banner[data-id="update"]') && document.querySelector('.banner[data-id="update"]').remove());
  // Effects: the Audio Fixer, Mid Verb and Room EQ are the plugins' modules, built in, and update on their own
  await waitFor(() => SP.E.fixerReady && SP.E.verbReady && SP.E.roomEqReady);
  const fx0 = await sp(() => SP.E.effects());
  ok(fx0.length === 3 && fx0.every(e => e.source === 'built-in' && /^\d+\.\d+\.\d+$/.test(e.version) && !e.error), `the Audio Fixer, Mid Verb and Room EQ run the plugins' own modules (${fx0.map(e => `${e.name} ${e.version}`).join(', ')})`);
  fs.mkdirSync(path.join(tmp, 'data', 'Effects'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'data', 'Effects', 'broken.wasm'), 'not a module');
  const fxc = await sp(() => SP.checkEffects(true));
  const fxBanner = await sp(() => (document.querySelector('.banner[data-id="effects"]') || {}).textContent || '');
  ok(fxc.ok && fxc.available && fxc.version === '9.99.9' && /Audio Fixer, Mid Verb and Room EQ 9\.99\.9/.test(fxBanner) && /Update effects/.test(fxBanner), `newer effects are offered in their own banner (${fxBanner.slice(0, 90)})`);
  // never during a show; otherwise they download and swap in (the show's state is set just for the moment of the check)
  const fxRefused = await sp(async () => { const st = SP.S.live.state; SP.S.live.state = 'playing'; const p = SP.updateEffects(); SP.S.live.state = st; return { r: await p, v: SP.E.effects().map(e => e.version) }; });
  ok(fxRefused.r === false && !fxRefused.v.includes('9.99.9'), 'effects are not swapped while the show is running');
  await sp(() => { const L = SP.S.live, st = L.state, pl = L.played; L.state = 'idle'; L.played = new Set(); const p = SP.updateEffects(); L.state = st; L.played = pl; return p; });
  await waitFor(() => SP.E.effects().every(e => e.version === '9.99.9'), null, 20000).catch(() => {});
  const fx1 = await sp(() => ({ e: SP.E.effects(), ready: SP.E.fixerReady && SP.E.verbReady && SP.E.roomEqReady, banner: !!document.querySelector('.banner[data-id="effects"]') }));
  const fxFiles = fs.readdirSync(path.join(tmp, 'data', 'Effects')).sort();
  ok(fx1.ready && fx1.e.every(e => e.version === '9.99.9' && e.source === 'added') && !fx1.banner, `Update effects downloads them and swaps them in without restarting (${fx1.e.map(e => `${e.name} ${e.version}`).join(', ')})`);
  ok(fxFiles.includes('si-audio-fixer-9.99.9.wasm') && fxFiles.includes('si-mid-verb-9.99.9.wasm') && fxFiles.includes('si-room-eq-9.99.9.wasm') && fxFiles.includes('broken.wasm'), `they're kept in the Effects folder, and a file there that isn't an effect is skipped (${fxFiles.join(', ')})`);
  const fxc2 = await sp(() => SP.checkEffects(false));
  ok(fxc2.ok && !fxc2.available, 'after updating, the same release isn\'t offered again');
  const rqNew = await sp(async () => { const g = await SP.rqCall('grid'); return { n: g.length, v: SP.E.roomEqModule().version }; });
  ok(rqNew.n === 240 && rqNew.v === '9.99.9', `Room EQ's measurement runs the updated module (${rqNew.v}, ${rqNew.n}-point grid)`);

  // Run sheet: a PDF of the running order with times, cues, props and intermissions
  const rsPath = path.join(tmp, 'Run sheet.pdf');
  await app.evaluate(({ dialog, shell }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); shell.openPath = async () => ''; }, rsPath);
  const rsHtml = await sp(() => { const t = SP.S.show.tracks.filter(t => t.enabled)[0]; t._keepCues = t.cues; t.cues = [{ id: 'rs1', t: (t.startAt || 0) + 12, type: 'light', text: 'LX 40 sunrise' }]; t._keepProps = t.props; t.props = [{ id: 'rp', text: 'Two chairs DSL' }]; SP.addBreak(t, 15); return SP.runSheetHTML(); });
  await win.click('#bRunSheet');
  for (let i = 0; i < 75 && !(fs.existsSync(rsPath) && fs.statSync(rsPath).size > 0); i++) await sleep(200);
  const rsHead = fs.existsSync(rsPath) ? fs.readFileSync(rsPath).slice(0, 5).toString() : '';
  ok(rsHead === '%PDF-' && fs.statSync(rsPath).size > 5000 && /LX 40 sunrise/.test(rsHtml) && /Two chairs DSL/.test(rsHtml) && /Intermission<\/b> · 15 min/.test(rsHtml) && /running time \d+:\d\d/.test(rsHtml), `the Run sheet button saves a PDF of the running order with cues, props and the intermission (${fs.existsSync(rsPath) ? Math.round(fs.statSync(rsPath).size / 1024) + ' KB' : 'no file'})`);
  await sp(() => { const t = SP.S.show.tracks.filter(t => t.enabled)[0]; t.cues = t._keepCues; t.props = t._keepProps; delete t._keepCues; delete t._keepProps; SP.removeBreak(SP.S.show.breaks[0]); });
  // The boxes in the right-hand column fold down to their heading, and remember it
  const foldState = () => win.evaluate(() => ({ meter: document.getElementById('meterCv').offsetParent !== null, chatHead: document.querySelector('#chatBox .chat-head').offsetParent !== null, chatList: document.getElementById('chatList').offsetParent !== null, details: document.getElementById('inspBody').offsetParent !== null || document.getElementById('inspEmpty').offsetParent !== null }));
  await win.click('.fold[data-fold="meters"]');
  await win.click('#chatBox .chat-head .label');
  await win.click('.fold[data-fold="details"]');
  let fst = await foldState();
  ok(!fst.meter && fst.chatHead && !fst.chatList && !fst.details && await sp(() => SP.S.settings.folds.meters && SP.S.settings.folds.chat && SP.S.settings.folds.details), 'the right-hand boxes fold down to their heading (by the arrow or the heading) and it is remembered');
  await win.keyboard.press('Escape'); // no dialog: a key after clicking a fold arrow still reaches the show
  await win.click('.fold[data-fold="meters"]'); await win.click('.fold[data-fold="chat"]'); await win.click('.fold[data-fold="details"]');
  fst = await foldState();
  ok(fst.meter && fst.chatList && fst.details && await sp(() => !SP.S.settings.folds.meters && !SP.S.settings.folds.chat), 'clicking again opens them');
  await win.click('#bSettings'); await win.waitForSelector('#dlgSettings[open]');
  // Themes (adapted from StreamScope)
  const themeIs = () => win.evaluate(() => ({ ui: document.documentElement.dataset.uiTheme || '', lc: document.documentElement.dataset.theme || '', bg: getComputedStyle(document.body).backgroundColor, seg: (() => { const b = document.querySelector('.seg button'); b.setAttribute('aria-checked', 'true'); const c = getComputedStyle(b); const r = [c.color, c.backgroundColor]; b.removeAttribute('aria-checked'); return r; })() }));
  const nThemes = await win.evaluate(() => document.querySelectorAll('#sTheme option').length);
  await win.selectOption('#sTheme', 'glass');
  let th = await themeIs();
  ok(nThemes === 21 && th.ui === 'glass' && await sp(() => SP.S.settings.uiTheme === 'glass'), `the Theme list has ${nThemes} looks, and choosing Glass applies it and remembers it`);
  const bad = await win.evaluate(() => [...document.querySelectorAll('#sTheme option')].map(o => o.value).filter(v => !['standard', 'lcars'].includes(v)).filter(v => { document.documentElement.dataset.uiTheme = v; const b = document.querySelector('.seg button'); b.setAttribute('aria-checked', 'true'); const c = getComputedStyle(b); const same = c.color === c.backgroundColor; b.removeAttribute('aria-checked'); return same || !getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); }));
  await win.evaluate(() => { document.documentElement.dataset.uiTheme = 'glass'; });
  ok(bad.length === 0, 'every theme keeps its colours valid: selected buttons readable, a background colour set' + (bad.length ? ': ' + bad.join(', ') : ''));
  await win.selectOption('#sTheme', 'streamingidiot'); await sleep(200);
  ok(await win.evaluate(() => document.documentElement.dataset.uiTheme === 'streamingidiot' && getComputedStyle(document.body).fontFamily.includes('Bai Jamjuree') && /linear-gradient/.test(getComputedStyle(document.body).backgroundImage)), 'the StreamingIdiot theme gives the plugins\' look (their font and indigo wash)');
  await win.selectOption('#sTheme', 'lcars');
  th = await themeIs();
  ok(th.lc === 'lcars' && !th.ui && await sp(() => SP.S.settings.lcars === true), 'choosing Starship console in the list turns on the LCARS look');
  await win.selectOption('#sTheme', 'standard');
  th = await themeIs();
  ok(!th.lc && !th.ui && await sp(() => !SP.S.settings.lcars && SP.S.settings.uiTheme === 'standard'), 'Standard goes back to the normal look');
  await win.click('#dlgSettings button[value=close]');

  // On a 1366×768 laptop screen, everything that matters fits without scrolling
  await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().find(w => /\/index\.html/.test(w.webContents.getURL())) || BrowserWindow.getAllWindows()[0]).setContentSize(1366, 768)); await sleep(700);
  const fit = await win.evaluate(() => { const c = document.querySelector('.col.center'), b = c.getBoundingClientRect(); const ids = ['tLeft', ...(document.getElementById('cueBar').hidden ? [] : ['cueNextBox']), 'bGo', 'hots', 'nextDance', 'mMaster', 'fPlay', 'phoneMsg']; return { scrolls: c.scrollHeight > c.clientHeight + 2, offscreen: ids.filter(id => { const r = document.getElementById(id).getBoundingClientRect(); return r.bottom > window.innerHeight + 1 || r.height === 0; }) }; });
  ok(!fit.scrolls && fit.offscreen.length === 0, `at 1366×768 the timers, cues, GO, hot sounds, master, pre-show and phone message are all on screen (${JSON.stringify(fit)})`);
  await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().find(w => /\/index\.html/.test(w.webContents.getURL())) || BrowserWindow.getAllWindows()[0]).setContentSize(1440, 900)); await sleep(500);

  // The look: icons, GO says what it will do, progress on the playing row, cue boxes step aside, show mode, touch
  {
    const was = await sp(() => ({ state: SP.S.live.state, sb: SP.S.live.standbyId, sel: SP.S.selectedId, cues: SP.S.show.tracks.map(t => t.cues) }));
    const icons = await sp(() => { const uses = [...document.querySelectorAll('svg.ic use')]; return { n: uses.length, broken: uses.filter(u => !document.getElementById((u.getAttribute('href') || '').slice(1))).map(u => u.getAttribute('href')), top: ['bNew', 'bOpen', 'bSave', 'bPreflight', 'bTest', 'bVideo', 'bSettings', 'bShowMode', 'bStream', 'bPhones'].filter(id => !document.querySelector(`#${id} svg.ic`)), drawn: (() => { const r = document.querySelector('#bSettings svg.ic').getBoundingClientRect(); return r.width > 10 && r.height > 10; })() }; });
    ok(icons.n >= 20 && !icons.broken.length && !icons.top.length && icons.drawn, `buttons have icons, all from the built-in set (${icons.n} icons${icons.broken.length ? ', broken: ' + icons.broken.join(' ') : ''}${icons.top.length ? ', missing on: ' + icons.top.join(' ') : ''})`);
    const lbl = await sp(() => ({ hidden: getComputedStyle(document.querySelector('#bTest .lbl')).display === 'none', aria: document.getElementById('bTest').getAttribute('aria-label') }));
    ok(lbl.hidden && lbl.aria === 'Test and calibrate', 'the tool buttons are icons with a name on hover (labels show on wide screens)');
    await sp(() => { SP.stopNow(false); SP.S.live.played = new Set(); SP.cueNext(SP.S.show.tracks.find(t => t.enabled).id); }); await sleep(300);
    const goSb = await sp(() => ({ sub: document.getElementById('goSub').textContent, ready: document.getElementById('bGo').classList.contains('ready'), bg: getComputedStyle(document.getElementById('bGo')).backgroundColor, mark: !!document.querySelector('#plist .row.standby .mark') }));
    ok(goSb.ready && /^#1 /.test(goSb.sub) && goSb.mark, `standing by, GO is green and names the song it starts (${goSb.sub})`);
    await sp(() => SP.go()); await win.waitForFunction(() => SP.S.live.state === 'playing', null, { timeout: 8000 }).catch(() => {});
    await sleep(1500); const p1 = await sp(() => parseFloat(document.getElementById('rowProg').style.width)); await sleep(1500); const p2 = await sp(() => parseFloat(document.getElementById('rowProg').style.width));
    const goPl = await sp(() => ({ sub: document.getElementById('goSub').textContent, busy: document.getElementById('bGo').classList.contains('busy'), mark: !!document.querySelector('#plist .row.playing .mark') }));
    ok(goPl.busy && /^Playing · next: /.test(goPl.sub) && goPl.mark, `playing, GO is dimmed and says what's next (${goPl.sub})`);
    ok(p2 > p1 && p1 > 0, `the playing row has a progress bar that moves (${p1}% → ${p2}%)`);
    await sp(() => { SP.S.show.tracks.forEach(t => { t.cues = []; }); SP.S.live.lastCue = null; SP.updateText(); });
    const hid = await sp(() => document.getElementById('cueBar').hidden);
    await sp(c => { SP.S.show.tracks.forEach((t, i) => { t.cues = c[i]; }); SP.S.show.tracks.find(t => t.enabled).cues.push({ id: 'uiq', t: 9999, type: 'note', text: 'late' }); SP.updateText(); }, was.cues);
    const shown = await sp(() => !document.getElementById('cueBar').hidden);
    await sp(() => { const t = SP.S.show.tracks.find(t => t.enabled); t.cues = t.cues.filter(c => c.id !== 'uiq'); });
    ok(hid && shown, 'with no cues in this song or the next, the cue boxes step aside (and come back when there are cues)');
    const cl = await sp(() => { const t = SP.active.track, p = SP.active.time; const keep = t.cues; t.cues = [{ id: 'k1', t: Math.max(0, p - 1), type: 'light', text: 'Passed one' }, { id: 'k2', t: p + 30, type: 'spot', text: 'Coming one' }, { id: 'k3', t: p + 40, type: 'stage', text: 'Later one' }]; SP.renderLists(); SP.updateText();
      const lis = [...document.querySelectorAll('#nowCues li')], row = document.querySelector('#plist .row.playing .badge.cq');
      const r = { n: lis.length, cls: lis.map(l => l.className.split(' ')[0]), when: lis.map(l => l.querySelector('.cl-when').textContent), badge: row ? row.textContent : '', hidden: document.getElementById('nowCues').hidden };
      t.cues = keep; SP.renderLists(); SP.updateText(); return r; });
    ok(!cl.hidden && cl.n === 3 && cl.cls[0] === 'past' && cl.cls[1] === 'next' && cl.cls[2] === 'later' && /^in 0:(29|3\d)/.test(cl.when[1]), `This number lists the song's cues: passed ticked, next counting down (${cl.cls.join(', ')}; ${cl.when[1]})`);
    ok(cl.badge === '3', `the playlist row shows how many cues the song has (${cl.badge})`);
    const card = await sp(() => ({ next: document.getElementById('nextDance').textContent, how: document.getElementById('nextHow').textContent, meta: document.getElementById('nextMeta').textContent, now: document.getElementById('nowCls').textContent }));
    ok(card.next && card.next !== '–' && card.how && /#\d+ · \d+:\d\d/.test(card.meta) && /^#1 /.test(card.now), `Up next shows the dance, how it starts and its length; This number shows what's playing (${card.next}: ${card.how}, ${card.meta})`);
    await sp(() => { SP.S.selectedId = SP.S.show.tracks[0].id; SP.renderInspector(); });
    const file = await sp(() => ({ name: document.getElementById('iFileName').textContent, title: document.getElementById('iFile').title, path: SP.S.show.tracks[0].path }));
    ok(!/[\\/]/.test(file.name) && file.path.endsWith(file.name.replace('  (missing)', '')) && file.title.startsWith(file.path), `song details show the file name, with the full path on hover (${file.name})`);
    // show mode
    await sp(() => SP.setShowMode(true)); await sleep(200);
    const sm = await sp(() => { const vis = id => { const e = document.getElementById(id); return !!e && e.getClientRects().length > 0; }; return { add: vis('bAdd'), insp: vis('inspBody') || vis('inspEmpty'), save: vis('bSave'), trans: !!document.querySelector('.transmode').getClientRects().length, go: vis('bGo'), hots: vis('hots'), meters: vis('mMaster'), drag: [...document.querySelectorAll('#plist .row')].some(r => r.draggable), clock: parseFloat(getComputedStyle(document.getElementById('clock')).fontSize), pressed: document.getElementById('bShowMode').getAttribute('aria-pressed') }; });
    ok(!sm.add && !sm.insp && !sm.save && !sm.trans && !sm.drag && sm.pressed === 'true', `show mode hides editing: Add, Save, song details, After this song, and rows can't be dragged (${JSON.stringify(sm)})`);
    ok(sm.go && sm.hots && sm.meters && sm.clock >= 28, 'show mode keeps GO, hot sounds and the meters, with a big clock');
    await sp(() => { const r = document.querySelector('#plist .row'); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 200 })); });
    ok(await sp(() => !document.querySelector('.ctxmenu:not([hidden]), #ctx:not([hidden])') || !SP.ctx.open), 'show mode: right-click does not open the edit menu');
    ok(await sp(() => SP.S.settings.showMode === true), 'show mode is remembered');
    await sp(() => SP.setShowMode(false)); await sleep(200);
    ok(await sp(() => document.getElementById('bAdd').getClientRects().length > 0 && [...document.querySelectorAll('#plist .row')].every(r => r.draggable)), 'turning show mode off brings editing back');
    // touch
    const h0 = await sp(() => document.querySelector('#plist .row').getBoundingClientRect().height);
    await sp(() => { SP.S.settings.touch = true; SP.applyModes(); }); await sleep(150);
    const h1 = await sp(() => ({ row: document.querySelector('#plist .row').getBoundingClientRect().height, tb: document.getElementById('bPause').getBoundingClientRect().height, box: document.getElementById('sTouch').checked }));
    await sp(() => { SP.S.settings.touch = false; SP.applyModes(); });
    ok(h1.row > h0 + 8 && h1.tb >= 50 && h1.box, `touch mode makes rows and buttons bigger (row ${h0.toFixed(0)} → ${h1.row.toFixed(0)} px, buttons ${h1.tb.toFixed(0)} px)`);
    await sp(w => { SP.stopNow(false); SP.S.live.played = new Set(); if (w.sb) SP.cueNext(w.sb); SP.S.selectedId = w.sel; SP.renderInspector(); }, was); await sleep(300);
  }

  // Pressing C opens the New cue box with the cursor in it (and the next-cue countdown counts down)
  await sp(() => { SP.S.show.tracks[0].cues.push({ id: 'cd1', t: 7.5, type: 'stage', text: 'Curtain' }); });
  await sleep(350);
  await win.keyboard.press('Space');
  await waitFor(() => SP.S.live.state === 'playing');
  await sleep(300);
  const secs = txt => { const m = /in (\d+):(\d+(?:\.\d)?)/.exec(txt); return m ? +m[1] * 60 + +m[2] : NaN; };
  const cd1 = secs(await win.textContent('#cueNextIn')); await sleep(1000); const cd2 = secs(await win.textContent('#cueNextIn'));
  ok(cd2 < cd1 - 0.6 && cd2 > cd1 - 1.5, `the next-cue countdown counts down (${cd1} → ${cd2} s)`);
  await sleep(100);
  await win.keyboard.press('c');
  await sleep(150);
  ok(await win.evaluate(() => document.getElementById('dlgCue').open && document.activeElement === document.getElementById('cpText')), 'C opens the New cue box with the cursor in the text box');
  await win.keyboard.press('Tab');
  await win.keyboard.type('Spot 2 fade', { delay: 30 });
  await win.keyboard.press('Enter');
  await sleep(150);
  const pc = await sp(() => { const c = SP.active.track.cues.find(c => c.text === 'Spot 2 fade'); return c ? { t: c.t, type: c.type, open: document.getElementById('dlgCue').open } : null; });
  ok(pc && !pc.open && pc.t >= 1 && pc.t <= 1.6, `typing and Enter saves the cue at the time C was pressed (${pc && pc.t} s)`);
  ok(pc && pc.type !== 'light', `Tab changes the cue type (now ${pc && pc.type})`);
  ok(await sp(() => SP.S.live.state === 'playing'), 'letters typed in the box (f, p, s…) don\'t trigger shortcuts');
  const nCues = await sp(() => SP.active.track.cues.length);
  await win.keyboard.press('c'); await sleep(150);
  await win.keyboard.type('oops');
  await win.keyboard.press('Escape'); await sleep(200);
  ok(await sp(n => SP.active.track.cues.length === n && !document.getElementById('dlgCue').open, nCues), 'Esc cancels the new cue');
  ok(await sp(() => SP.S.live.state === 'playing' && !SP.S.live.fadingOut), 'Esc in the cue box does not fade out the music');
  await win.keyboard.press('Shift+Escape');
  await waitFor(() => SP.S.live.state === 'standby');

  // Drag to reorder: move the Finale to the top
  await win.click('#tabShow');
  await win.dragAndDrop('#plist .row >> nth=4', '#plist .row >> nth=0', { targetPosition: { x: 40, y: 3 } });
  await sleep(200);
  ok(await sp(() => SP.S.show.tracks[0].dance === 'Finale'), 'dragging a row changes the order');
  await win.keyboard.press('Alt+ArrowDown').catch(() => {});

  // Preflight: all files found; then one goes missing
  let pf = await sp(() => SP.runPreflight());
  ok(pf.bad === 0, `preflight passes with no problems (${pf.warn} warnings)`);
  await win.keyboard.press('Escape');
  fs.renameSync(files[2], files[2] + '.moved');
  pf = await sp(() => SP.runPreflight());
  ok(pf.bad > 0 && pf.items.some(i => i.title && i.title.includes('file is missing')), 'preflight finds the missing file');
  fs.renameSync(files[2] + '.moved', files[2]);
  await win.keyboard.press('Escape');

  // Audio Fixer: width (a left-only 1 kHz tone at the output meters), Weight, Air, Glue, Tone, and the panel
  ok(await sp(() => SP.E.fixerReady), 'the Audio Fixer module is running');
  const levels = await sp(async () => {
    const E = SP.E, ctx = E.ctx, n = ctx.sampleRate * 2;
    const make = (chans, hz = 1000, amp = 0.2) => { const b = ctx.createBuffer(chans, n, ctx.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = amp * Math.sin(2 * Math.PI * hz * i / ctx.sampleRate); return b; };
    const stereoLeft = make(2), mono = make(1);
    const base = SP.fxClone(E.FX_DEFAULT); base.bands.forEach(b => { b.width = 1; });
    const fxs = o => ({ fx: { ...base, on: true, glue: 0, ...o } });
    const measure = async (buf, settings, freqs) => {
      Object.assign(SP.S.settings, settings); SP.applySettings();
      await new Promise(r => setTimeout(r, 300));
      E.playHot('probe', buf, -6, null, false);
      await new Promise(r => setTimeout(r, 600));
      const m = E.meters(), spec = freqs ? E.spectrum(freqs) : null, bands = E.fxBands(); E.stopHot('probe', 0.01);
      await new Promise(r => setTimeout(r, 150));
      return { L: m.rmsL, R: m.rmsR, sp: spec, gr: Math.min(...bands.map(b => b.gr)) };
    };
    const out = {
      off: await measure(stereoLeft, { fx: { ...base, on: false } }),
      w100: await measure(stereoLeft, fxs({ width: 1 })),
      w200: await measure(stereoLeft, fxs({ width: 2 })),
      w0: await measure(stereoLeft, fxs({ width: 0 })),
      mono: await measure(mono, { fx: { ...base, on: false } }),
      monoWide: await measure(mono, fxs({ width: 2 })),
      sub0: await measure(make(1, 80), fxs({ weight: 0 }), [40, 80]),
      sub1: await measure(make(1, 80), fxs({ weight: 1 }), [40, 80]),
      sub3: await measure(make(1, 80), fxs({ weight: 0.3 }), [40, 80]),
      dep0: await measure(make(1, 60), fxs({ depth: 0 }), [60, 120, 180, 240, 500]),
      dep3: await measure(make(1, 60), fxs({ depth: 0.3 }), [60, 120, 180, 240, 500]),
      dep1: await measure(make(1, 60), fxs({ depth: 1 }), [60, 120, 180, 240, 500]),
      depQ: await measure(make(1, 60, 0.02), fxs({ depth: 1 }), [60, 120, 180, 240, 500]),
      air3: await measure(make(1, 6000), fxs({ air: 0.3 }), [6000, 12000]),
      ex0: await measure(make(1, 3500, 0.3), fxs({ air: 0 }), [3500, 7000, 10500]),
      ex1: await measure(make(1, 3500, 0.3), fxs({ air: 1 }), [3500, 7000, 10500]),
      lift0: await measure(make(1, 12000), fxs({ air: 0 }), [12000]), lift1: await measure(make(1, 12000), fxs({ air: 1 }), [12000]),
      mid0: await measure(make(1, 1000), fxs({ air: 0 })), mid1: await measure(make(1, 1000), fxs({ air: 1 })),
      air0: await measure(make(1, 6000), fxs({ air: 0 }), [6000, 12000]),
      air1: await measure(make(1, 6000), fxs({ air: 1 }), [6000, 12000]),
      t0: await measure(make(1, 10000), fxs({ tone: 0 })),
      t1: await measure(make(1, 10000), fxs({ tone: 1 })),
      glue0: await measure(make(1, 300, 0.9), fxs({ glue: 0 })),
      glue1: await measure(make(1, 300, 0.9), fxs({ glue: 1 }))
    };
    SP.S.settings.fx = SP.fxClone(E.FX_DEFAULT); SP.applySettings();
    return out;
  });
  const db = v => v.toFixed(1);
  console.log('INFO fixer (L/R dBFS): ' + Object.entries(levels).map(([k, v]) => `${k} ${db(v.L)}/${db(v.R)}`).join(' | '));
  console.log(`INFO fixer: 40 Hz ${db(levels.sub0.sp[0])} -> ${db(levels.sub1.sp[0])}, 12 kHz ${db(levels.air0.sp[1])} -> ${db(levels.air1.sp[1])}, glue GR ${db(levels.glue0.gr)} -> ${db(levels.glue1.gr)}`);
  ok(levels.off.R < levels.off.L - 40 && levels.w100.R < levels.w100.L - 40, 'Audio Fixer off, or Width 100%, leaves a left-only sound on the left');
  ok(Math.abs(levels.w100.L - levels.off.L) < 0.5, `with Glue at 0 the Fixer's bands add back up flat (${db(levels.w100.L - levels.off.L)} dB)`);
  ok(Math.abs((levels.w200.L - levels.w200.R) - 9.54) < 1, `Width 200% spreads it: right is ${db(levels.w200.L - levels.w200.R)} dB below left (9.5 expected)`);
  ok(Math.abs(levels.w0.L - levels.w0.R) < 0.5, 'Width 0% makes it mono');
  ok(Math.abs(levels.mono.L - levels.mono.R) < 0.5, 'a mono file plays on both speakers');
  ok(Math.abs(levels.monoWide.L - levels.monoWide.R) < 0.5, 'widening leaves a mono file centred');
  ok(levels.sub1.sp[0] - levels.sub0.sp[0] > 12, `Weight adds an octave below: 40 Hz rises ${db(levels.sub1.sp[0] - levels.sub0.sp[0])} dB for an 80 Hz note`);
  ok(levels.sub3.sp[0] > levels.sub3.sp[1] - 8 && levels.sub1.sp[0] > levels.sub1.sp[1] - 2, `Weight is clearly there: the sub note is ${db(levels.sub3.sp[0] - levels.sub3.sp[1])} dB against the bass at 30%, ${db(levels.sub1.sp[0] - levels.sub1.sp[1])} dB at 100%`);
  ok(levels.air3.sp[1] > levels.air3.sp[0] - 14 && levels.air1.sp[1] > levels.air1.sp[0] - 8, `Air is clearly there: the octave up is ${db(levels.air3.sp[1] - levels.air3.sp[0])} dB against the highs at 30%, ${db(levels.air1.sp[1] - levels.air1.sp[0])} dB at 100%`);
  const hm = v => Math.max(v.sp[1], v.sp[2], v.sp[3]);
  console.log(`INFO depth (60 Hz note): ${['dep0', 'dep3', 'dep1', 'depQ'].map(k => `${k} ${levels[k].sp.map(db).join('/')}`).join(' | ')}`);
  ok(hm(levels.dep1) - hm(levels.dep0) > 20 && hm(levels.dep1) > levels.dep1.sp[0] - 6, `Depth adds the bass's harmonics: for a 60 Hz note, 120-240 Hz rises ${db(hm(levels.dep1) - hm(levels.dep0))} dB, to ${db(hm(levels.dep1) - levels.dep1.sp[0])} dB against the note`);
  ok(hm(levels.dep3) > levels.dep3.sp[0] - 12, `at 30% the harmonics are clearly there (${db(hm(levels.dep3) - levels.dep3.sp[0])} dB against the note)`);
  ok(levels.dep1.sp[4] < hm(levels.dep1) - 15, `Depth stays in the 90-320 Hz range (500 Hz is ${db(hm(levels.dep1) - levels.dep1.sp[4])} dB under the harmonics)`);
  ok(Math.abs((hm(levels.depQ) - levels.depQ.sp[0]) - (hm(levels.dep1) - levels.dep1.sp[0])) < 3, `a quiet bass gets the same mix of harmonics as a loud one (${db(hm(levels.depQ) - levels.depQ.sp[0])} vs ${db(hm(levels.dep1) - levels.dep1.sp[0])} dB)`);
  console.log(`INFO air exciter (3.5 kHz note): ${['ex0', 'ex1'].map(k => `${k} ${levels[k].sp.map(db).join('/')}`).join(' | ')}; 12 kHz ${db(levels.lift0.sp[0])} -> ${db(levels.lift1.sp[0])}`);
  ok(Math.max(levels.ex1.sp[1], levels.ex1.sp[2]) - Math.max(levels.ex0.sp[1], levels.ex0.sp[2]) > 15, `Air's exciter adds harmonics in the high end: for a 3.5 kHz note, 7-10.5 kHz rises ${db(Math.max(levels.ex1.sp[1], levels.ex1.sp[2]) - Math.max(levels.ex0.sp[1], levels.ex0.sp[2]))} dB`);
  ok(levels.lift1.sp[0] - levels.lift0.sp[0] > 2.5 && levels.lift1.sp[0] - levels.lift0.sp[0] < 6.5, `Air's gentle lift raises 12 kHz by ${db(levels.lift1.sp[0] - levels.lift0.sp[0])} dB`);
  ok(Math.abs(levels.mid1.L - levels.mid0.L) < 0.5, `Air leaves the middle alone (1 kHz ${db(levels.mid1.L - levels.mid0.L)} dB)`);
  // Suggested presets
  {
    const r = await sp(() => {
      const sel = document.getElementById('fxPreset'), opts = [...sel.options].map(o => o.textContent);
      const was = JSON.parse(JSON.stringify(SP.S.settings.fx)), on0 = was.on;
      SP.S.settings.fx.on = false; sel.value = 'small'; sel.dispatchEvent(new Event('change'));
      const f = SP.S.settings.fx, small = { on: f.on, depth: f.depth, weight: f.weight, sel: document.getElementById('fxPreset').value, bands: JSON.stringify(f.bands) === JSON.stringify(was.bands) };
      const knob = document.querySelector('#afxRow [data-k=glue] input'); knob.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      const after = document.getElementById('fxPreset').value;
      SP.S.settings.fx = was; SP.S.settings.fx.on = on0; SP.applySettings(); SP.fxRender && SP.fxRender();
      return { opts, small, after };
    });
    ok(r.opts.length >= 12 && r.opts.includes('Small speakers / portable PA') && r.opts.includes('Dance recital (all-round)'), `the Audio Fixer has a pulldown of suggested presets (${r.opts.length - 1})`);
    ok(r.small.on && r.small.depth === 0.6 && r.small.weight === 0 && r.small.sel === 'small' && r.small.bands, 'choosing a preset sets the knobs, turns the Fixer on and leaves the detailed band settings alone');
    ok(r.after === '', 'turning a knob afterwards shows Custom');
  }
  ok(levels.air1.sp[1] - levels.air0.sp[1] > 12, `Air adds an octave above: 12 kHz rises ${db(levels.air1.sp[1] - levels.air0.sp[1])} dB for a 6 kHz note`);
  ok(Math.abs((levels.t1.L - levels.t0.L) - 4) < 1, `Tone brighter lifts the highs (${db(levels.t1.L - levels.t0.L)} dB at 10 kHz)`);
  ok(levels.glue0.gr > -0.5 && levels.glue1.gr < -2, `Glue compresses (gain reduction ${db(levels.glue1.gr)} dB at full, ${db(levels.glue0.gr)} at 0)`);
  const mig = await sp(() => [SP.fxMigrate({ mbOn: true, mbAmount: 1, spatialOn: true, width: 1.5, bassCentre: false }), SP.fxMigrate({ mbOn: false, spatialOn: false }), SP.fxMigrate({ fx: { on: true, air: 0.4, bands: [{ thr: -30 }] } })]);
  ok(mig[0].on && mig[0].glue === 0.5 && mig[0].width === 1.5 && mig[0].bassCentre === false && !mig[1].on && mig[1].width === 1, 'old multiband and spatial settings carry over to the Audio Fixer');
  ok(mig[2].clean === 0 && mig[2].hum === 60 && mig[2].lufs === -16, 'Fixer settings saved by the last version get the new live tools, off');
  ok(mig[2].air === 0.4 && mig[2].bands[0].thr === -30 && mig[2].bands[0].ratio === 2.5 && mig[2].bands.length === 4 && mig[2].xover.length === 3, 'saved Fixer settings fill in anything missing');

  ok(await sp(() => SP.E.fixerReady), 'the live tools (gate, de-esser, level rider) are in the Audio Fixer module');
  const live = await sp(async () => {
    const E = SP.E, ctx = E.ctx, n = ctx.sampleRate * 8;
    const make = (hz, amp) => { const b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = amp * Math.sin(2 * Math.PI * hz * i / ctx.sampleRate); return b; };
    const base = SP.fxClone(E.FX_DEFAULT); base.bands.forEach(b => { b.width = 1; });
    const fxs = o => ({ fx: { ...base, on: true, glue: 0, ...o } });
    const measure = async (buf, settings, ms = 700) => {
      Object.assign(SP.S.settings, settings); SP.applySettings();
      await new Promise(r => setTimeout(r, 300));
      E.playHot('probe', buf, -6, null, false);
      await new Promise(r => setTimeout(r, ms));
      const m = E.meters(), res = { L: m.rmsL, lufs: E.liveStats.lufs, verb: E.verbLevel() }; E.stopHot('probe', 0.01);
      await new Promise(r => setTimeout(r, 200));
      return res;
    };
    const vb = o => ({ fx: { ...base, on: false }, verb: { ...E.VERB_DEFAULT, on: true, mix: 0.5, ...o } });
    const out = {
      hum0: await measure(make(120, 0.2), fxs({ clean: 0 })), hum1: await measure(make(120, 0.2), fxs({ clean: 1, hum: 60 })),
      humOff: await measure(make(120, 0.2), fxs({ clean: 1, hum: 0 })),
      q0: await measure(make(1000, 0.002), fxs({ clean: 0 }), 900), q1: await measure(make(1000, 0.002), fxs({ clean: 1 }), 900),
      s0: await measure(make(7000, 0.3), fxs({ smooth: 0 })), s1: await measure(make(7000, 0.3), fxs({ smooth: 1 })),
      k0: await measure(make(1000, 0.3), fxs({ smooth: 0 })), k1: await measure(make(1000, 0.3), fxs({ smooth: 1 })),
      lv0: await measure(make(1000, 0.1), fxs({ level: 0 }), 8000), lv1: await measure(make(1000, 0.1), fxs({ level: 1, lufs: -16, levelSpeed: 0.5 }), 6000),
      vOff: await measure(make(1000, 0.2), { fx: { ...base, on: false }, verb: { ...E.VERB_DEFAULT, on: false } }),
      vOn: await measure(make(1000, 0.2), vb({}), 1200), vLow: await measure(make(80, 0.2), vb({}), 1200)
    };
    out.verbReady = E.verbReady;
    SP.S.settings.fx = SP.fxClone(E.FX_DEFAULT); SP.S.settings.verb = { ...E.VERB_DEFAULT }; SP.applySettings();
    return out;
  });
  console.log('INFO live tools: ' + Object.entries(live).map(([k, v]) => typeof v === 'object' ? `${k} ${db(v.L)} (${db(v.lufs)} LUFS, verb ${db(v.verb)})` : `${k} ${v}`).join(' | '));
  ok(live.hum0.L - live.hum1.L > 12 && Math.abs(live.hum0.L - live.humOff.L) < 3, `Clean takes out mains hum: 120 Hz down ${db(live.hum0.L - live.hum1.L)} dB with Hum at 60 Hz`);
  ok(live.q0.L - live.q1.L > 10, `Clean's gate lowers quiet room noise (${db(live.q0.L - live.q1.L)} dB)`);
  ok(live.s0.L - live.s1.L > 4 && Math.abs(live.k0.L - live.k1.L) < 0.5, `Smooth softens S sounds (7 kHz down ${db(live.s0.L - live.s1.L)} dB) and leaves the rest alone (1 kHz ${db(live.k1.L - live.k0.L)} dB)`);
  ok(Math.abs(live.lv1.lufs + 16) < 1.5 && live.lv1.L - live.lv0.L > 3, `Level rides the volume to the target (${db(live.lv1.lufs)} LUFS for a -16 target, from ${db(live.lv0.lufs)})`);
  ok(live.verbReady && live.vOn.verb > -50 && live.vOff.verb < -100, `Mid Verb adds reverb when on (${db(live.vOn.verb)} dB) and none when off`);
  ok(live.vOn.verb - live.vLow.verb > 15, `Mid Verb stays out of the lows (80 Hz reverb ${db(live.vOn.verb - live.vLow.verb)} dB under 1 kHz)`);

  await win.click('#bSettings');
  await win.click('.set-tab[data-pane=fixer]');
  ok(await win.isVisible('#afx') && (await win.textContent('.afx-title')).includes('StreamingIdiot'), 'Settings has the Audio Fixer panel');
  const kn = await win.$$eval('#afxSimple .fx-sl', els => els.map(e => e.dataset.k));
  ok(kn.join() === 'weight,air,glue,tone,width,depth,volume,clean,smooth,level,lufs', `the simple view has Weight, Air, Glue, Tone, Width, Depth, Volume and the live tools Clean, Smooth, Level and its target (${kn})`);
  ok(await win.evaluate(() => document.querySelectorAll('#afxSimple .fx-sl.tile canvas.fx-art').length === 11 && getComputedStyle(document.getElementById('afx')).getPropertyValue('--mod').trim() !== ''), 'each control is a Music Editor tile with its own moving picture, in the Fixer\'s colour');
  ok(!(await win.$('#sSpatial')) && !(await win.$('#sMb')), 'the old spatial enhancer and multiband compressor are gone');
  await win.focus('#afx .fx-sl[data-k=weight] input'); await win.keyboard.press('ArrowUp'); await win.keyboard.press('ArrowUp');
  ok(await sp(() => Math.abs(SP.S.settings.fx.weight - 0.02) < 1e-6), 'arrow keys move a fader');
  ok(await sp(() => SP.S.settings.fx.on === true && document.getElementById('fxOn').checked), 'turning a knob while the Fixer is off switches it on (so you can hear it)');
  await win.click('#fxOn');
  ok(await sp(() => SP.S.settings.fx.on === false), 'the On switch turns it off again');
  ok((await win.getAttribute('#afx .fx-sl[data-k=weight] input', 'aria-valuetext')) === '2%', 'the knob says its value');
  await win.dblclick('#afx .fx-sl[data-k=weight] input');
  ok(await sp(() => SP.S.settings.fx.weight === 0), 'double-click puts a fader back to its default');
  const kb = await win.$eval('#afx .fx-sl[data-k=glue] input', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; });
  await win.mouse.move(kb.x, kb.y); await win.mouse.down(); await win.mouse.move(kb.x + kb.w, kb.y, { steps: 6 }); await win.mouse.up();
  ok(await sp(() => SP.S.settings.fx.glue === 1), 'dragging a fader to the right turns it up');
  await win.focus('#afx .fx-sl[data-k=volume] input'); await win.keyboard.press('PageDown');
  ok(await sp(() => Math.abs(SP.S.settings.masterDb + 4) < 0.01 && Math.abs(+document.getElementById('mMaster').value + 4) < 0.01), 'Volume is the master level (the main slider follows)');
  await sp(() => { SP.S.settings.masterDb = 0; SP.applySettings(); });
  ok((await win.getAttribute('#afx .fx-sl[data-k=volume] input', 'aria-valuenow')) === '0', 'the Volume knob follows the master slider');
  await sp(() => { SP.S.settings.fx.on = false; document.getElementById('fxOn').checked = false; SP.applySettings(); });
  await win.click('#fxOn');
  ok(await sp(() => SP.S.settings.fx.on === true), 'the On switch turns the Fixer on');
  await sleep(400);
  ok(await sp(() => document.getElementById('fxVis').width > 0 && /Output silent|^$/.test(document.getElementById('fxSilent').textContent)), 'the band picture draws (and says when nothing is playing)');
  await win.selectOption('#fxLufs', '-23');
  ok(await sp(() => SP.S.settings.fx.lufs === -23), 'the Level target can be set (-14, -16, -18 or -23 LUFS)');
  ok(/LUFS|silent/.test(await win.textContent('#fxLufsNow')), 'Level shows the loudness right now');
  ok((await win.$$eval('#averbKnobs .fx-sl.tile', e => e.map(x => x.dataset.k))).join() === 'mix,length,predelay,width,lo,hi', 'Mid Verb is on the page with Mix, Length, Pre-delay, Width, Low cut and High cut tiles, as in the Music Editor');
  await win.click('#vbOn');
  ok(await sp(() => SP.S.settings.verb.on === true), 'Mid Verb has its own On switch');
  await win.focus('#averb .fx-sl[data-k=lo] input'); await win.keyboard.press('ArrowRight');
  ok(await sp(() => SP.S.settings.verb.lo === 301), 'the arrow keys move Low cut (300 to 301 Hz)');
  await win.focus('#averb .fx-sl[data-k=hi] input'); await win.keyboard.press('Home');
  ok(await sp(() => SP.S.settings.verb.hi === 2000), 'Home takes High cut to its lowest (2 kHz)');
  await win.dblclick('#averb .fx-sl[data-k=hi] span');
  ok(await sp(() => SP.S.settings.verb.hi === 5000), 'double-click puts it back (5 kHz)');
  ok(await win.evaluate(() => { const c = document.querySelector('#averb .fx-sl[data-k=mix] canvas'); return c.width > 0 && [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data].some((v, i) => i % 4 === 3 && v > 0); }), 'the tiles\' pictures draw');
  ok(await win.isVisible('#afxRoomCal'), 'a Room EQ card points to the built-in Room EQ');
  await sp(() => { SP.S.settings.verb = { ...SP.E.VERB_DEFAULT }; SP.applySettings(); SP.verbRender(); });
  await win.click('.afx-seg button[data-view=detailed]');
  ok(await win.isVisible('#afxDetail') && !(await win.isVisible('#afxSimple')), 'Detailed shows every band');
  ok((await win.$$('#afxBands .afx-knob')).length === 24 && (await win.$$('#afxMore .afx-knob')).length === 6, 'each band has threshold, ratio, attack, release, gain and width, plus crossovers, sources (Weight, Air) and ceiling');
  ok((await win.textContent('#afxBands')).includes('120 to 1.0k Hz'), 'each band shows its range');
  ok((await win.$$('#afxLiveMore .afx-knob')).length === 5 && await win.isVisible('#fxHum'), 'Detailed has the live tools: low cut, hum, gate opens and closes, S sounds and level speed');
  await win.selectOption('#fxHum', '50');
  ok(await sp(() => SP.S.settings.fx.hum === 50), 'Hum can be set to 50 Hz (or 60, or off)');
  await sleep(300);
  ok(await sp(() => /dB/.test(document.querySelector('#afx .afx-gr span').textContent)), 'the band meters keep updating in the Detailed view');
  await sp(() => { window._fxc = window.confirm; window.confirm = () => true; });
  await win.click('#fxReset');
  await waitFor(() => SP.S.settings.fx.glue === 0.5, null, 3000);
  ok(await sp(() => SP.S.settings.fx.glue === 0.5 && SP.S.settings.fx.on === true), 'Reset puts the Fixer back to its defaults (staying on)');
  await sp(() => { window.confirm = window._fxc; });
  await win.click('.afx-seg button[data-view=simple]');
  await sp(() => { SP.S.settings.fx = SP.fxClone(SP.E.FX_DEFAULT); SP.applySettings(); });
  await win.click('#dlgSettings button[value=close]');

  // Video output screen chooser
  await win.click('#bVideo');
  await win.waitForSelector('#dlgVideo[open] .screen');
  ok((await win.$$('#vScreens .screen')).length >= 1, 'Video output lists the screens, numbered');
  const nWin = app.windows().length;
  await win.click('#vOpen');
  await waitFor(() => SP.S.settings.videoDisplay && document.getElementById('vOpen').disabled, null, 5000);
  for (let i = 0; i < 50 && app.windows().length < nWin + 1; i++) await sleep(100); // Playwright registers a new window a moment after it opens
  ok(app.windows().length === nWin + 1, 'Open on this screen opens the video window');
  ok((await win.textContent('#vScreens')).includes('Video is here'), 'the chooser shows which screen the video is on');
  ok((await win.textContent('#bVideo')).startsWith('Video: screen'), 'the top bar says which screen has the video');
  await win.click('#vClose'); await sleep(1200);
  ok(app.windows().length === nWin, 'Close video output closes it');
  await win.click('#dlgVideo button[value=close]');

  // Save and open
  const showFile = path.join(tmp, 'Spring Recital.recital');
  await sp(() => { SP.S.show.name = 'Spring Recital'; });
  await app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, showFile);
  await win.keyboard.press('Control+s'); await sleep(200);
  await sp(() => SP.save(true));
  const saved = JSON.parse(fs.readFileSync(showFile, 'utf8'));
  ok(saved.app === 'recital-show-player' && saved.show.tracks.length === 5 && saved.show.tracks.some(t => t.cues.length === 2), 'the show saves with songs and cues');
  ok(saved.show.tracks[0].rel === 'media/05 Finale.wav', 'file paths are also saved relative to the show file');
  await sp(() => SP.loadShow({ name: 'Empty' }, null, false));
  await sp(p => SP.openShow(p), showFile);
  await waitFor(() => SP.S.show.name === 'Spring Recital' && SP.S.show.tracks.length === 5);
  ok(true, 'the show opens again');

  // Phones: connect to the stand-in WordPress site
  await win.click('#bSettings');
  await win.click('.set-tab[data-pane=phones]');
  ok(await win.isVisible('#sWpCode') && !(await win.isVisible('#afx')), 'Settings is split into sections (Phones shows only the phone settings)');
  await win.fill('#sWpCode', wpCode); await win.dispatchEvent('#sWpCode', 'change');
  await win.check('#sWpOn');
  await win.click('#sWpTest');
  await win.waitForFunction(() => /Connected/.test(document.getElementById('sWpMsg').textContent), null, { timeout: 8000 });
  ok(true, 'Test connection reaches the site');
  await win.click('#dlgSettings button[value=close]');
  await sp(() => SP.cueNext(SP.S.show.tracks[2].id));
  await win.keyboard.press('Space');
  await sleep(3000);
  const prog = got.program[got.program.length - 1], st = got.status[got.status.length - 1];
  ok(prog && prog.tracks.length === 5 && prog.show === 'Spring Recital', 'the program is sent to the site');
  ok(prog && prog.tracks.find(t => t.dance === 'Junior Jazz').cues.length === 2 && prog.tracks.find(t => t.dance === 'Junior Jazz').props[0] === '2 chairs SL', 'cues and props are in the program');
  ok(st && st.state === 'playing' && typeof st.position === 'number' && st.track_id, `status is sent while playing (${got.status.length} so far)`);
  ok(got.badKey === 0, 'the desktop key is accepted');
  ok(await shows('#wpText', 'Phones live', true), 'the top bar says Phones live');

  // Video output keeps its picture, and reconnects if the picture feed dies
  await sp(async p => SP.addFiles(await window.desk.statMedia([p]), 'show'), longVideo);
  await waitFor(() => SP.queue() === 0 && SP.S.show.tracks.some(t => t.title === 'Long Video' && t.an), null, 20000);
  await sp(() => { const t = SP.S.show.tracks.find(t => t.title === 'Long Video'); t.startAt = 0; t.endAt = 0; SP.stopNow(false); SP.cueNext(t.id); });
  await win.click('#bVideo'); await win.waitForSelector('#dlgVideo[open] .screen'); await win.click('#vOpen');
  await waitFor(() => document.getElementById('vOpen').disabled, null, 5000);
  await win.click('#dlgVideo button[value=close]');
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing' && SP.active.track.title === 'Long Video');
  await sleep(1500);
  const f1 = await sp(() => SP.outFeed.frames); await sleep(1500); const f2 = await sp(() => SP.outFeed.frames);
  ok(f2 > f1 + 10, `the video window shows the picture (${f2 - f1} frames in 1.5 s)`);
  ok(await sp(() => { try { const c = document.createElement('canvas'); c.width = 64; c.height = 36; const g = c.getContext('2d'); g.drawImage(SP.active.el, 0, 0, 64, 36); c.toDataURL(); return true; } catch (err) { return false; } }), 'video frames can be used in the stream picture');
  await sp(() => SP.videoOut().document.getElementById('v').srcObject.getVideoTracks().forEach(t => t.stop()));
  await sleep(4500);
  const f3 = await sp(() => SP.outFeed.frames); await sleep(1500); const f4 = await sp(() => SP.outFeed.frames);
  ok(f4 > f3 + 10 && f4 - f3 < (f2 - f1) * 1.5, `when the picture feed dies, the watchdog reconnects it (${f4 - f3} frames in 1.5 s after)`);
  await sp(() => { SP.stopNow(false); });
  // Take graphics live: with no video playing, the video window shows the title graphics instead of black
  const outV = () => sp(() => { const v = SP.videoOut().document.getElementById('v'); return { has: !!v.srcObject, w: v.videoWidth, paused: v.paused, t: v.currentTime }; });
  await sleep(400);
  ok(!(await outV()).has, 'with graphics off, the video window is black when no video is playing');
  await win.click('#bGfx');
  await waitFor(() => SP.videoOut().document.getElementById('v').videoWidth === 1280, null, 6000).catch(() => {});
  const g1 = await outV(); await sleep(1000); const g2 = await outV();
  ok(g1.w === 1280 && g2.t > g1.t && (await win.textContent('#bGfx')) === 'Graphics are live', `"Take graphics live" puts the title graphics on the video window (${g1.w} px wide, moving)`);
  ok(await win.isVisible('#gfxPrev'), 'the preview box shows the graphics that are going out');
  await sp(() => { const t = SP.S.show.tracks.find(t => t.title === 'Long Video'); SP.cueNext(t.id); });
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing' && SP.videoOut().document.getElementById('v').videoWidth === 320, null, 8000).catch(() => {});
  ok((await outV()).w === 320, 'when a video number starts, the video window switches to the video');
  await sp(() => SP.stopNow(false));
  await waitFor(() => SP.videoOut().document.getElementById('v').videoWidth === 1280, null, 6000).catch(() => {});
  ok((await outV()).w === 1280, 'when it stops, the graphics come back');
  await win.click('#bGfx'); await sleep(400);
  ok(!(await outV()).has && await sp(() => !SP.gfx.timer), 'turning graphics off goes back to black and stops drawing them');
  // Times on the video screen: the clock, the next number's expected time and how long until the show ends
  const outT = () => sp(() => { const d = SP.videoOut().document; SP.updateOutTimes(); return { hidden: d.getElementById('times').hidden, now: d.getElementById('tNow').textContent, next: d.getElementById('tNext').textContent, name: d.getElementById('tNextName').textContent, lbl: d.getElementById('tNextLbl').textContent, left: d.getElementById('tLeft').textContent, ends: d.getElementById('tEnds').textContent }; });
  await sp(() => { const first = SP.S.show.tracks.find(t => t.enabled); SP.cueNext(first.id); });
  let ot = await outT();
  ok(!ot.hidden && /^\d{1,2}:\d\d/.test(ot.now) && ot.lbl === 'Standing by' && ot.next === 'On GO' && ot.name && /^\d+:\d\d/.test(ot.left) && /^about \d{1,2}:\d\d/.test(ot.ends), `the video screen shows the time, what's standing by and when the show ends (${ot.now} · ${ot.lbl}: ${ot.name} · ends in ${ot.left}, ${ot.ends})`);
  await sp(() => { SP.go(); });
  await waitFor(() => SP.S.live.state === 'playing', null, 8000);
  ot = await outT();
  ok(!ot.hidden && /^\d{1,2}:\d\d/.test(ot.next) && ot.name && /^\d+:\d\d/.test(ot.left), `while a song plays, it shows when the next number is expected (${ot.lbl}: ${ot.name} at ${ot.next}, show ends in ${ot.left})`);
  const lay = await sp(() => { const d = SP.videoOut().document, v = d.getElementById('v').getBoundingClientRect(), tb = d.getElementById('times').getBoundingClientRect();
    return { vBottom: Math.round(v.bottom), tTop: Math.round(tb.top), acc: d.documentElement.style.getPropertyValue('--acc'), lbl: getComputedStyle(d.getElementById('tNextLbl')).color }; });
  ok(lay.vBottom <= lay.tTop + 1, `the times have their own band: the picture ends above it instead of being covered (picture bottom ${lay.vBottom}, strip top ${lay.tTop})`);
  await sp(() => { SP.S.settings.stAccent = 'pink'; SP.updateOutTimes(); });
  const lay2 = await sp(() => { const d = SP.videoOut().document; return { acc: d.documentElement.style.getPropertyValue('--acc'), lbl: getComputedStyle(d.getElementById('tNextLbl')).color }; });
  ok(lay.acc === '#F2C200' && lay2.acc === '#E8508A' && lay2.lbl === 'rgb(232, 80, 138)', `the strip uses the stream picture's colour (gold ${lay.acc} → pink ${lay2.acc}, labels ${lay2.lbl})`);
  await sp(() => { SP.S.settings.stAccent = 'gold'; SP.updateOutTimes(); });
  await sp(() => SP.stopNow(false));
  await sp(() => { const t = SP.S.show.tracks.find(t => t.title === 'Long Video'); SP.cueNext(t.id); });
  await sleep(300); await sp(() => { SP.S.settings.outTimes = 'between'; SP.go(); });
  await waitFor(() => SP.S.live.state === 'playing' && SP.active.track.title === 'Long Video', null, 8000);
  ok((await outT()).hidden, '"Only between numbers" hides the times while a video plays');
  await sp(() => SP.stopNow(false)); await sleep(300);
  ok(!(await outT()).hidden, 'and shows them again between numbers');
  await sp(() => { SP.S.settings.outTimes = 'off'; });
  ok((await outT()).hidden, '"Off" hides them');
  await sp(() => { SP.S.settings.outTimes = 'always'; });
  // Camera input on the video output, with the overlay chosen in the Video output window
  await win.click('#bVideo'); await win.waitForSelector('#dlgVideo[open] .screen');
  await win.click('#camOn');
  await waitFor(() => SP.camLiveNow(), null, 10000).catch(() => {});
  const camOut = () => sp(() => { const d = SP.videoOut().document, v = d.getElementById('v'), o = d.getElementById('ovl'); return { cam: !!SP.cam.stream && v.srcObject === SP.cam.stream, ovl: !o.hidden, text: o.textContent, times: !d.getElementById('times').hidden, railed: d.body.classList.contains('ovx-railed'), vw: Math.round(v.getBoundingClientRect().width), bw: Math.round(d.body.getBoundingClientRect().width), slate: d.getElementById('slate').hidden ? '' : d.getElementById('slate').textContent }; });
  let co = await camOut();
  ok(co.cam && co.ovl && !co.times && await sp(() => /^Live: /.test(document.getElementById('camMsg').textContent)), `turning the camera on shows it on the video output with the overlay (instead of the times strip): ${await win.textContent('#camMsg')}`);
  ok(await sp(() => !!document.getElementById('camPrev').srcObject && document.querySelectorAll('#ovlPrev .ox').length > 0), 'the Video output window previews the camera with the overlay');
  await win.click('#dlgVideo button[value=close]');
  await sp(() => { const t = SP.S.show.tracks.find(t => t.enabled && t.title !== 'Long Video'); t.cues = [{ id: 'cq', t: 5, type: 'light', text: 'LX 30 blackout' }]; SP.stopNow(false); SP.cueNext(t.id); });
  await sleep(300); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing', null, 8000);
  await sp(() => SP.updateOverlay(true));
  co = await camOut();
  const curName = await sp(() => SP.active.track.dance || SP.active.track.title);
  ok(co.text.includes('On stage') && co.text.includes(curName) && /Song left\d+:\d\d/.test(co.text) && co.text.includes('LX 30 blackout'), `the overlay shows who's on, the song countdown and the next cue (${co.text.replace(/\s+/g, ' ').slice(0, 110)}…)`);
  await win.click('#bVideo'); await win.waitForSelector('#dlgVideo[open] .screen');
  await win.click('#ovl-cue'); await win.click('#ovl-clock');
  co = await camOut();
  ok(!co.text.includes('Next cue') && !/\d{1,2}:\d\d [AP]M\b/.test(co.text.replace(/Show ends \d{1,2}:\d\d [AP]M/, '')), 'unticking items takes them off the overlay (next cue, clock)');
  await win.click('#ovlBox [data-preset="minimal"]');
  co = await camOut();
  ok(await sp(() => SP.ovl().size === 'xs' && SP.ovl().layout === 'corner') && await sp(() => !!SP.videoOut().document.querySelector('#ovl .ox-br')), 'the Minimal preset puts a small box in the bottom right corner');
  await win.click('#ovlBox [data-v="rail"]');
  co = await camOut();
  ok(co.railed && co.vw < co.bw * 0.82 && await sp(() => SP.ovl().show.includes('list')) && await sp(() => SP.videoOut().document.querySelectorAll('#ovl .ox-rail li').length >= 2), `"Side list" makes the camera picture smaller and lists the running order beside it (picture ${co.vw} of ${co.bw} px)`);
  await win.click('#ovlBox [data-preset="all"]');
  await win.click('#dlgVideo button[value=close]');
  await sp(() => SP.stopNow(false));
  // a number with its own video: shows the video, or keeps the camera, as chosen
  await sp(() => { const t = SP.S.show.tracks.find(t => t.title === 'Long Video'); SP.cueNext(t.id); });
  await sleep(300); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing' && SP.active.track.title === 'Long Video', null, 8000);
  await sleep(500);
  ok(!(await camOut()).cam, 'a number with its own video shows its video (the default)');
  await sp(() => { SP.S.settings.camVid = 'camera'; SP.showVideoNow && SP.showVideoNow(); });
  await sp(() => { document.getElementById('camVid').value = 'camera'; document.getElementById('camVid').dispatchEvent(new Event('change')); });
  await sleep(300);
  ok((await camOut()).cam, '"Keep showing the camera" keeps the camera during video numbers');
  await sp(() => { document.getElementById('camVid').value = 'number'; document.getElementById('camVid').dispatchEvent(new Event('change')); SP.stopNow(false); });
  // the camera is unplugged, then comes back
  await sp(() => { const tr = SP.cam.stream.getVideoTracks()[0]; tr.stop(); tr.dispatchEvent(new Event('ended')); });
  await sleep(300);
  co = await camOut();
  ok(!co.cam && /Camera: disconnected/.test(co.slate) && await sp(() => !!document.querySelector('.banner[data-id=camera]')), `when the camera is unplugged, the output and a banner say so (${co.slate})`);
  await sp(() => SP.runHealth());
  ok(await sp(() => SP.health.items.some(i => i.id === 'camera')), 'the health checks flag the camera');
  await sp(() => SP.camStart());
  await waitFor(() => SP.camLiveNow(), null, 8000).catch(() => {});
  ok((await camOut()).cam && await sp(() => !document.querySelector('.banner[data-id=camera]')), 'when it comes back, the picture returns and the warning clears');
  pf = await sp(() => SP.runPreflight());
  ok(pf.items.some(i => /^Camera live: /.test(i.title || '')), 'preflight checks the camera');
  await win.keyboard.press('Escape');
  // the camera on the stream, with the overlay drawn over it
  const camPic = await sp(async () => {
    const mk = () => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; return c.getContext('2d'); };
    for (let i = 0; i < 80 && !SP.drawCamFrame(mk(), 1280, 720); i++) await new Promise(r => setTimeout(r, 100)); // the camera's picture element starts
    const a = mk(), b = mk();
    SP.S.settings.stCamOvl = 'none'; const drawn = SP.drawCamFrame(a, 1280, 720);
    // b gets the same camera frame as a (the live camera moves between the two draws, more so on a slow machine)
    const draw = b.drawImage.bind(b); b.drawImage = (src, ...rest) => src instanceof HTMLVideoElement ? draw(a.canvas, 0, 0) : draw(src, ...rest);
    SP.S.settings.stCamOvl = 'same'; SP.drawCamFrame(b, 1280, 720);
    const diff = (x, y, w, h) => { const p = a.getImageData(x, y, w, h).data, q = b.getImageData(x, y, w, h).data; let n = 0; for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 30) n++; return n / (w * h); };
    const lit = (() => { const p = a.getImageData(320, 180, 640, 360).data; let n = 0; for (let i = 0; i < p.length; i += 4) if (p[i] + p[i + 1] + p[i + 2] > 60) n++; return n / (p.length / 4); })();
    return { drawn, wanted: SP.camStreamWanted(), lit, box: diff(24, 24, 260, 80), clear: diff(420, 300, 440, 160) };
  });
  ok(camPic.drawn && camPic.wanted && camPic.lit > 0.3, `with the camera on, the stream picture is the camera (drawn ${camPic.drawn}, wanted ${camPic.wanted}, ${Math.round(camPic.lit * 100)}% of the middle lit)`);
  ok(camPic.box > 0.3 && camPic.clear < 0.1, `the overlay is drawn over the camera on the stream (${Math.round(camPic.box * 100)}% of the top-left box changed, ${Math.round(camPic.clear * 100)}% of the clear middle)`);
  await sp(() => SP.streamStart({ dry: true }));
  await waitFor(() => SP.streamer.picture === 'camera', null, 8000).catch(() => {});
  ok(await sp(() => SP.streamer.picture) === 'camera', 'the practice stream sends the camera picture');
  await sp(() => { SP.S.settings.stCam = false; });
  await waitFor(() => SP.streamer.picture === 'card', null, 3000).catch(() => {});
  ok(await sp(() => SP.streamer.picture) === 'card', 'unticking "stream the camera" goes back to the show card');
  await sp(() => { SP.S.settings.stCam = true; SP.streamStop(); });
  await sleep(500);
  await win.click('#bVideo'); await win.waitForSelector('#dlgVideo[open] .screen'); await win.click('#camOn'); await sleep(400);
  co = await camOut();
  ok(!co.cam && !co.ovl && co.times && await sp(() => !SP.cam.stream), 'turning the camera off stops it and brings the times strip back');
  await win.click('#dlgVideo button[value=close]');
  // Intermission marker: right-click → after this song, pre-show music plays, the timer starts, GO carries on
  const br = await sp(() => { SP.stopNow(false); const en = SP.S.show.tracks.filter(t => t.enabled && t.title !== 'Long Video'); const a = en[0], b = en[1]; const keep = { endAt: a.endAt, startAt: a.startAt, tr: a.transition }; a.startAt = 0; a.endAt = 1.5; a.transition = 'straight'; return { a: a.id, b: b.id, aName: a.dance || a.title, bName: b.dance || b.title, keep, ai: SP.S.show.tracks.indexOf(a) }; });
  await win.click(`#plist .row >> nth=${br.ai}`, { button: 'right' }); await win.waitForSelector('.ctx:not([hidden])'); await win.click('.ctx button[data-act="break"]');
  ok(await sp(id => SP.S.show.breaks.length === 1 && SP.S.show.breaks[0].afterId === id && !!document.querySelector('#plist .brk'), br.a) && JSON.stringify(await sp(() => SP.S.show)).includes('"breaks":[{'), 'right-click → "Add intermission after this song" puts an Intermission marker under it (saved with the show)');
  await sp(id => { SP.S.live.played = new Set(); SP.cueNext(id); }, br.a);
  const etaB = await sp(id => (SP.etaTimes().get(id) - Date.now()) / 60000, br.b);
  ok(etaB > 14.9 && etaB < 16, `clock times allow for the intermission (the next number is expected in ${etaB.toFixed(1)} min)`);
  await sleep(300); await sp(() => SP.go());
  await waitFor(() => !!SP.S.live.inBreak, null, 12000).catch(() => {});
  await waitFor(() => SP.fillerState.playing && /♪/.test(document.getElementById('fillNow').textContent), null, 6000).catch(() => {});
  const ib = await sp(() => ({ inBreak: !!SP.S.live.inBreak, state: SP.S.live.state, sb: SP.S.live.standbyId, filler: SP.S.show.filler.length ? document.getElementById('fillNow').textContent : '', left: (SP.S.phones.intermissionEnds - Date.now()) / 60000, msg: SP.S.phones.message }));
  ok(ib.inBreak && ib.state === 'standby' && ib.sb === br.b && /♪/.test(ib.filler) && ib.left > 14.5 && /Intermission/.test(ib.msg), `when the song before it ends (even set to straight on), pre-show music plays, the 15-minute timer starts and the next number stands by (${ib.filler.slice(0, 40)}; message "${ib.msg}")`);
  await sp(() => SP.updateOutTimes());
  const ic = await sp(() => { const d = SP.videoOut().document; return { shown: !d.getElementById('inter').hidden, left: d.getElementById('iLeft').textContent, next: d.getElementById('iNext').textContent }; });
  ok(ic.shown && /^1[45]:\d\d$/.test(ic.left) && ic.next.includes(br.bName), `the video screen shows the intermission countdown (${ic.left}, ${ic.next})`);
  await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing', null, 8000).catch(() => {});
  await sp(() => SP.updateOutTimes());
  const ab = await sp(id => ({ cur: SP.S.live.currentId === id, inBreak: SP.S.live.inBreak, ends: SP.S.phones.intermissionEnds, msg: SP.S.phones.message, inter: !SP.videoOut().document.getElementById('inter').hidden, fill: SP.fillerState.fading ? 'fading' : SP.fillerState.playing ? 'playing' : 'stopped' }), br.b);
  ok(ab.cur && !ab.inBreak && !ab.ends && !ab.msg && !ab.inter && ab.fill !== 'playing', `GO fades the pre-show music, ends the intermission and goes straight back to the show (pre-show music ${ab.fill})`);
  await sp(() => { SP.stopNow(false); });
  // the same song set to Wait for GO: it stops and waits, GO starts the intermission, GO again carries on
  await waitFor(() => !SP.fillerState.playing || SP.fillerState.fading, null, 5000).catch(() => {}); await sleep(3000);
  await sp(id => { const a = SP.S.show.tracks.find(t => t.id === id); a.transition = 'stop'; SP.S.live.played = new Set(); SP.cueNext(id); }, br.a);
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => !!SP.S.live.breakPending, null, 12000).catch(() => {});
  const wg = await sp(id => ({ pending: !!SP.S.live.breakPending, inBreak: !!SP.S.live.inBreak, state: SP.S.live.state, sb: SP.S.live.standbyId === id, filler: SP.fillerState.playing && !SP.fillerState.fading, ends: SP.S.phones.intermissionEnds, go: document.getElementById('goSub').textContent }), br.b);
  ok(wg.pending && !wg.inBreak && wg.state === 'standby' && !wg.filler && !wg.ends && /intermission/i.test(wg.go), `a song set to Wait for GO stops before the intermission: no pre-show music, no timer, GO says "${wg.go}"`);
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => !!SP.S.live.inBreak && SP.fillerState.playing, null, 6000).catch(() => {});
  const wg2 = await sp(id => ({ inBreak: !!SP.S.live.inBreak, pending: !!SP.S.live.breakPending, filler: SP.fillerState.playing, left: (SP.S.phones.intermissionEnds - Date.now()) / 60000, sb: SP.S.live.standbyId === id, state: SP.S.live.state }), br.b);
  ok(wg2.inBreak && !wg2.pending && wg2.filler && wg2.left > 14.5 && wg2.sb && wg2.state === 'standby', 'then GO starts the intermission: pre-show music plays, the timer starts, the next number stands by');
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing', null, 8000).catch(() => {});
  ok(await sp(id => SP.S.live.currentId === id && !SP.S.live.inBreak, br.b), 'and GO again ends the intermission and plays the next number');
  await sp(() => { SP.stopNow(false); });
  // the intermission timer button also puts the countdown on the video screen (and it can be turned off)
  await win.click('#intGo'); await sleep(200); await sp(() => SP.updateOutTimes());
  ok(await sp(() => !SP.videoOut().document.getElementById('inter').hidden), 'starting the intermission timer by hand shows the countdown on the video screen too');
  await win.click('#intScreen'); await sp(() => SP.updateOutTimes());
  ok(await sp(() => SP.videoOut().document.getElementById('inter').hidden && !SP.S.settings.intScreen), '"Show the countdown on the video screen" can be turned off');
  await win.click('#intScreen'); await win.click('#intGo');
  await win.click('#plist .brk', { button: 'right' }); await win.waitForSelector('.ctx:not([hidden])');
  const bmenu = await sp(() => [...document.querySelectorAll('.ctx button')].map(b => b.dataset.act));
  await win.click('.ctx button[data-act="len-20"]');
  ok(bmenu.includes('len-20') && bmenu.includes('delete') && await sp(() => SP.S.show.breaks[0].minutes === 20 && /20 min/.test(document.querySelector('#plist .brk').textContent)), 'right-clicking the marker changes its length (now 20 minutes)');
  await win.click('#plist .brk', { button: 'right' }); await win.waitForSelector('.ctx:not([hidden])'); await win.click('.ctx button[data-act="delete"]');
  ok(await sp(() => !SP.S.show.breaks.length && !document.querySelector('#plist .brk')), 'and removes it');
  await sp(k => { const a = SP.S.show.tracks.find(t => t.id === k.a); a.endAt = k.keep.endAt; a.startAt = k.keep.startAt; a.transition = k.keep.tr; document.querySelectorAll('.banner').forEach(b => b.remove()); }, br);
  await win.click('#fStop').catch(() => {}); await sleep(300);
  await win.click('#bVideo'); await win.waitForSelector('#dlgVideo[open] .screen'); await win.click('#vClose'); await sleep(800); await win.click('#dlgVideo button[value=close]');
  await sp(() => { SP.S.show.tracks = SP.S.show.tracks.filter(t => t.title !== 'Long Video'); });

  // A .dance file from the Choreography Workbook: the song comes out, with the dance name, props and cues
  const danceSong = tone('dance-audio.wav', 520, 8, 12);
  const mkDance = (name, withAudio, more = {}, top = {}) => { const z = new AdmZip(); z.addFile('project.json', Buffer.from(JSON.stringify({ app: 'choreo-workbook', format: 1, ...top, project: { uid: 'spotlight-1', updated: 1, title: 'Spotlight', style: 'Jazz', bpm: 120, offset: 1, phrase: 8,
    sections: [{ name: 'Intro', start: 1 }, { name: 'Verse', start: 2 }], notes: { 1: 'Hold opening pose' }, formations: [{ id: 'f1', name: 'Opening clump', at: 0 }, { id: 'f2', name: 'Walk into V', at: 16 }],
    props: [{ id: 'pa', name: 'Chair A', kind: 'chair' }], audio: { name: 'Spotlight Mix.wav', duration: 12 }, video: null, ...more } })));
    if (withAudio) z.addFile('media/audio.wav', fs.readFileSync(danceSong)); const f = path.join(media, name); z.writeZip(f); return f; };
  const danceFile = mkDance('Spotlight.dance', true), danceNoMusic = mkDance('No Music.dance', false);
  await sp(async p => SP.addFiles(await window.desk.statMedia(p), 'show'), [danceFile, danceNoMusic]);
  await waitFor(() => SP.queue() === 0 && SP.S.show.tracks.some(t => t.dance === 'Spotlight' && t.an), null, 20000);
  const dn = await sp(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Spotlight'); return { title: t.title, cls: t.cls, props: t.props.map(p => p.text), cues: t.cues.map(c => `${c.t} ${c.type} ${c.text}`), dur: Math.round(t.duration), lufs: t.an.lufs, path: t.path }; });
  ok(dn.title === 'Spotlight Mix' && dn.cls === 'Jazz' && dn.dur === 12 && fs.existsSync(dn.path), `a .dance file adds its song with the dance name and style (${dn.title}, ${dn.cls}, ${dn.dur} s)`);
  ok(dn.cues.includes('1 note Intro') && dn.cues.includes('5 note Verse') && dn.cues.includes('9 stage Formation: Walk into V') && dn.props[0] === 'Chair A', `sections and formations come in as cues at the right times, and props too (${dn.cues.join(' | ')})`);
  ok((await win.textContent('.banner[data-id=dance-import]')).includes('has no music inside'), 'a .dance file saved without music says how to fix it');
  // studio step bar: Show is the step we're on; Dance explains where .dance files come from
  const bar = await win.evaluate(() => { const n = document.querySelector('#stepSlot .si-steps'); return n && { steps: [...n.querySelectorAll('button')].map(b => b.textContent), here: n.querySelector('.here') && n.querySelector('.here').textContent, shown: n.offsetParent !== null }; });
  ok(bar && bar.steps.join() === 'Music,Dance,Practise,Show' && bar.here === 'Show' && bar.shown, `the studio step bar shows Music, Dance, Practise, Show with Show lit (${bar && bar.steps.join()})`);
  await win.click('#stepSlot [data-step=dance]'); await sleep(150);
  const card = await win.evaluate(() => { const c = document.querySelector('.si-step-card'); return c && { text: c.textContent, go: c.querySelector('.si-step-go') && c.querySelector('.si-step-go').textContent }; });
  ok(card && card.text.includes('Choreography Workbook') && card.go === 'Add a .dance…', `a click on Dance says where the .dance comes from, with an add button (${card && card.go})`);
  await win.keyboard.press('Escape'); await sleep(100);
  ok(await win.evaluate(() => !document.querySelector('.si-step-card')), 'Escape closes the step card');
  { // Add a .dance: the shared SI Dance Files folder is listed first, with "Look elsewhere…" for the usual picker
    fs.mkdirSync(path.join(danceDir, 'Saturday class'), { recursive: true });
    fs.copyFileSync(mkDance('Folder Dance.dance', true, { uid: 'folder-1', title: 'Folder Dance' }), path.join(danceDir, 'Saturday class', 'Folder Dance.dance'));
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async (_w, o) => { global.lastOpenAt = o.defaultPath; return { canceled: true, filePaths: [] }; }; });
    await win.click('#bAddDance'); await win.waitForSelector('dialog.si-files .si-files-row', { timeout: 10000 });
    const rows = await win.$$eval('dialog.si-files .si-files-name', r => r.map(x => x.textContent));
    ok(rows.length === 1 && rows[0] === 'Folder DanceSaturday class', `Add a .dance lists the SI Dance Files folder first, with its class folders (${rows.join(', ')})`);
    await win.click('dialog.si-files [data-a="browse"]'); await sleep(300);
    ok(await app.evaluate(() => global.lastOpenAt) === danceDir, '"Look elsewhere…" opens the usual picker, starting in SI Dance Files');
    await sp(() => { window.__conf = window.confirm; window.confirm = () => false; });
    await win.click('#bAddDance'); await win.waitForSelector('dialog.si-files .si-files-row', { timeout: 10000 });
    await win.dblclick('dialog.si-files .si-files-row');
    await waitFor(() => SP.queue() === 0 && SP.S.show.tracks.some(t => t.dance === 'Folder Dance'), null, 20000);
    ok(true, 'a .dance chosen from the folder is added to the show');
    await sp(() => { window.confirm = window.__conf; SP.S.show.tracks = SP.S.show.tracks.filter(t => t.dance !== 'Folder Dance'); });
  }
  { // the Music Editor's magnifying glass: shows while the waveform is held, goes on release (held at the very start so nothing moves)
    const b = await win.locator('#wave').boundingBox();
    await win.mouse.move(b.x + 1, b.y + b.height / 2); await win.mouse.down(); await sleep(250);
    const shown = await win.evaluate(() => { const l = document.querySelector('.si-loupe'); return !!l && l.style.display === 'block'; });
    await win.mouse.up(); await sleep(250);
    const gone = await win.evaluate(() => document.querySelector('.si-loupe').style.display === 'none');
    ok(shown && gone, 'holding the waveform shows the magnifying glass, letting go hides it');
    // the time ruler along the bottom of the waveform, like the Music Editor's
    const ru = await win.evaluate(() => { const c = document.getElementById('wave'), g = c.getContext('2d'), d = devicePixelRatio || 1, h = Math.round(14 * d);
      const px = g.getImageData(0, c.height - h, c.width, h).data; let light = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > 140 && px[i + 1] > 140) light++; return light; });
    ok(ru > 30, `a time ruler runs along the bottom of the waveform (${ru} light pixels in its strip)`);
  }
  await sp(() => { document.querySelectorAll('.banner').forEach(b => b.remove()); const t = SP.S.show.tracks.find(t => t.dance === 'Spotlight'); SP.stopNow(false); SP.cueNext(t.id); });
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing' && SP.active.track.dance === 'Spotlight' && SP.active.time > 0.5, null, 8000);
  ok(true, 'the imported song plays');
  await waitFor(() => SP.active && SP.active.time > 1.7, null, 20000); await sleep(200);
  const cnt = await win.evaluate(() => { const e = document.getElementById('nowCount'); return { shown: !e.hidden, text: e.textContent }; });
  ok(cnt.shown && /^(Intro|Verse) · 8-count \d+ · [1-8]$/.test(cnt.text), `the dance's counts show while it plays (${cnt.text})`);
  // a newer copy of the same dance, with exact beats from the SI Music Editor (slower after 8 beats): updates it in place
  await sp(() => { SP.stopNow(false); const t = SP.S.show.tracks.find(t => t.dance === 'Spotlight'); t.cues.push({ id: 'mine', t: 3, type: 'light', text: 'LX 9' }); t.transition = 'crossfade'; });
  const B = []; for (let i = 0; i < 8; i++) B.push(1 + i * 0.5); for (let i = 0; i < 16; i++) B.push(5 + i * 0.75);
  const danceNew = mkDance('Spotlight v2.dance', true, { updated: 2, style: 'Jazz Funk' }, { si: { beats: [0.5, ...B] } });
  const nBefore = await sp(() => SP.S.show.tracks.length);
  await sp(async p => SP.addFiles(await window.desk.statMedia(p), 'show'), [danceNew]);
  await waitFor(() => SP.queue() === 0 && SP.S.show.tracks.some(t => t.counts && t.counts.beats && t.an), null, 40000);
  const dup = await sp(() => { const all = SP.S.show.tracks.filter(t => t.dance === 'Spotlight'), t = all[0]; return { n: SP.S.show.tracks.length, same: all.length, cls: t.cls, tr: t.transition, cues: t.cues.map(c => `${c.t} ${c.type} ${c.text}`), beats: t.counts && t.counts.beats && t.counts.beats.length }; });
  ok(dup.n === nBefore && dup.same === 1 && dup.cls === 'Jazz Funk' && dup.tr === 'crossfade', `a newer copy of a dance updates it in place, keeping its transition (${dup.same} copy, ${dup.cls})`);
  ok(dup.beats === 24 && dup.cues.includes('3 light LX 9') && dup.cues.includes('5 note Verse') && dup.cues.includes('11 stage Formation: Walk into V'), `exact beats move the cues to their counts; hand-made cues stay (${dup.cues.join(' | ')})`);
  await sp(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Spotlight'); SP.cueNext(t.id); });
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing' && SP.active.track.dance === 'Spotlight' && SP.active.time > 0.5, null, 20000);
  // the question box doesn't freeze the app
  await win.evaluate(() => { delete window.confirm; });
  const tq = await sp(() => SP.active.time);
  await win.click('#tabShow'); await win.click('#plist .row >> nth=0'); await win.click('#iRemove');
  await win.waitForSelector('#dlgAsk[open]'); await sleep(800);
  ok(await sp(t0 => SP.active.time > t0 + 0.5 && SP.S.live.state === 'playing', tq), 'while a question box is open, the song and timers keep running');
  await win.click('#askNo'); await sleep(150);
  ok(await sp(() => SP.S.show.tracks.length >= 6) && !(await win.isVisible('#dlgAsk')), 'Cancel leaves the playlist as it was');
  await win.evaluate(() => { window.confirm = () => true; });
  { // a song the SI Music Editor saved with its Fixer and Verb already in it: ours turn off for it, and back on after
    await sp(() => { SP.stopNow(false); SP.S.settings.fx = { ...(SP.S.settings.fx || {}), on: true }; SP.S.settings.verb = { ...(SP.S.settings.verb || {}), on: true }; });
    const danceFx = mkDance('Spotlight v3.dance', true, { updated: 3, audio: { name: 'Spotlight Mix.wav', duration: 12, processed: { fixer: 'Gentle Music Master', verb: 'Studio Booth', by: 'si-music-editor' } } });
    await sp(async p => SP.addFiles(await window.desk.statMedia(p), 'show'), [danceFx]);
    await waitFor(() => SP.queue() === 0 && SP.S.show.tracks.some(t => t.dance === 'Spotlight' && t.processed), null, 20000);
    const pr = await sp(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Spotlight'), s = SP.soundFor(t), o = SP.soundFor(SP.S.show.tracks.find(x => x !== t && !x.processed));
      return { p: t.processed, fx: s.fx.on, verb: s.verb.on, otherFx: o.fx.on, otherVerb: o.verb.on, badge: !!document.querySelector('#plist .badge.fxdone') }; });
    ok(pr.p && pr.p.fixer === 'Gentle Music Master' && pr.fx === false && pr.verb === false && pr.otherFx && pr.otherVerb && pr.badge,
      `a song with the Editor's Fixer and Verb already in it plays with ours off, other songs keep them on (${JSON.stringify(pr)})`);
    await sp(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Spotlight'); SP.cueNext(t.id); }); await sleep(300); await sp(() => SP.go());
    await waitFor(() => SP.S.live.state === 'playing' && SP.active.track.dance === 'Spotlight', null, 8000);
    const note = await sp(() => ({ st: SP.soundTrack && SP.soundTrack.dance, fx: !document.getElementById('fxSkip').hidden && document.getElementById('fxSkip').textContent, vb: !document.getElementById('vbSkip').hidden }));
    ok(note.st === 'Spotlight' && /already put the Audio Fixer/.test(note.fx) && note.vb, `the effects panel says why they are off for this song (${JSON.stringify(note)})`);
    await sp(() => { SP.stopNow(false); SP.applySettings(null); });
    ok(await sp(() => document.getElementById('fxSkip').hidden && document.getElementById('vbSkip').hidden), 'and the note goes with the song');
    // and from a plain MP3 with the Editor's ID3 note
    const id3 = (() => { const j = Buffer.from(JSON.stringify({ fixer: 'Gentle Music Master', by: 'si-music-editor' })), body = Buffer.concat([Buffer.from([3]), Buffer.from('SI_PROCESSED\0'), j]);
      const fr = Buffer.concat([Buffer.from('TXXX'), Buffer.from([0, 0, body.length >> 7, body.length & 127]), Buffer.from([0, 0]), body]); const n = fr.length;
      return Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, n >> 7, n & 127]), fr]); })();
    const SIP = require(path.join(__dirname, '..', 'app', 'js', 'si-processed.js'));
    const got = SIP.fromBytes(new Uint8Array(Buffer.concat([id3, Buffer.alloc(64)])));
    ok(got && got.fixer === 'Gentle Music Master' && !got.verb, `the note is read from an MP3's ID3 tag too (${JSON.stringify(got)})`);
  }
  await sp(() => { SP.stopNow(false); SP.S.show.tracks = SP.S.show.tracks.filter(t => t.dance !== 'Spotlight'); });

  // Drag a cue on the waveform while paused
  await sp(() => { const t = SP.S.show.tracks[0]; t.startAt = 0; t.endAt = 0; t.cues = [{ id: 'dq', t: 2, type: 'light', text: 'LX 9' }]; SP.S.live.played = new Set(); SP.cueNext(t.id); });
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing' && SP.active.time > 0.6);
  const wb = await win.$eval('#wave', el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const dur0 = await sp(() => SP.S.show.tracks[0].duration);
  const cueX = t => wb.x + t / dur0 * wb.w;
  await win.mouse.move(cueX(2), wb.y + wb.h * 0.7); await win.mouse.down(); await win.mouse.move(cueX(5), wb.y + wb.h * 0.7, { steps: 4 }); await win.mouse.up(); await sleep(150);
  ok(await sp(() => SP.S.show.tracks[0].cues[0].t === 2), 'while the song plays, a cue cannot be dragged');
  await sp(() => SP.pause());
  // On a busy machine the paused screen can take a moment to draw: wait for it before grabbing the cue.
  await waitFor(() => SP.S.live.state === 'paused', null, 5000).catch(() => {});
  await sp(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); await sleep(300);
  const posBefore = await sp(() => SP.active.time);
  await sp(() => { SP.S.dirty = false; });
  for (let attempt = 0; attempt < 2; attempt++) {
    const wb2 = await win.$eval('#wave', el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const cx = t => wb2.x + t / dur0 * wb2.w;
    await win.mouse.move(cx(2), wb2.y + wb2.h * 0.7); await sleep(80); await win.mouse.down(); await sleep(80);
    await win.mouse.move(cx(5), wb2.y + wb2.h * 0.7, { steps: 6 }); await win.mouse.up(); await sleep(250);
    if (await sp(() => SP.S.show.tracks[0].cues[0].t !== 2)) break;
  }
  const moved = await sp(() => ({ t: SP.S.show.tracks[0].cues[0].t, dirty: SP.S.dirty, pos: SP.active.time, row: (document.querySelector('#iCues .cue input') || {}).value }));
  ok(Math.abs(moved.t - 5) < 0.3 && moved.dirty, `paused: dragging a cue on the waveform moves it and saves it (2.0 s → ${moved.t} s)`);
  ok(Math.abs(moved.pos - posBefore) < 0.05, 'dragging a cue does not move the playhead');
  ok(/Cue “LX 9” moved/.test(await win.textContent('#toast')), 'a note says where the cue moved to');
  await sp(() => { SP.stopNow(false); SP.S.show.tracks[0].cues = SP.S.show.tracks[0].cues.filter(c => c.id !== 'dq'); });

  // Skip silence at both ends of a new song
  await sp(async p => SP.addFiles(await window.desk.statMedia([p]), 'show'), quietEnds);
  await waitFor(() => SP.queue() === 0 && SP.S.show.tracks.some(t => t.title === 'Quiet Ends' && t.an), null, 20000);
  const qe = await sp(() => { const t = SP.S.show.tracks.find(t => t.title === 'Quiet Ends'); return { s: t.startAt, e: t.endAt }; });
  ok(Math.abs(qe.s - 1.9) < 0.25 && Math.abs(qe.e - 6.4) < 0.3, `a new song skips its silent start and end (starts ${qe.s} s, ends ${qe.e} s; sound is 2–6 s)`);
  await sp(() => { SP.S.show.tracks = SP.S.show.tracks.filter(t => t.title !== 'Quiet Ends'); });

  // Live streaming (to a test file instead of a stream service)
  await sp(() => { SP.S.settings.stUrl = 'rtmp://example.invalid/live'; SP.S.settings.stKey = 'test'; SP.S.settings.stQ = '480'; });
  await sp(p => { SP.S.settings.stLogo = p; const t = SP.S.show.tracks.find(t => t.dance === 'Finale'); t.endAt = 0; t.startAt = 0; SP.stopNow(false); SP.cueNext(t.id); }, logoPng);
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing' && SP.active.track.dance === 'Finale');
  await sp(() => SP.streamStart());
  await sleep(6000);
  ok(await sp(() => { try { SP.streamer.canvas.toDataURL(); return true; } catch (err) { return false; } }), 'the stream picture with the studio logo can be sent (not blocked)');
  ok(await sp(() => { const im = new Image(); return new Promise(r => { im.onload = () => r(im.naturalWidth === 400); im.onerror = () => r(false); im.src = 'show://media/' + btoa(unescape(encodeURIComponent(SP.S.settings.stLogo))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }); }), 'the studio logo loads');
  ok((await win.textContent('#stText')).startsWith('LIVE'), `the top bar says LIVE while streaming (${await win.textContent('#stText')})`);
  const directEnc = await sp(() => SP.streamer.state.encoder);
  await sp(() => SP.streamStop());
  await sleep(4500);
  let probe = '';
  // ffmpeg prints what's in the file (to its error output, then stops because no output was asked for)
  { const r = require('child_process').spawnSync(FFMPEG, ['-hide_banner', '-i', streamOut]); probe = ((String(r.stderr).match(/Stream #.*/g) || []).join(' ').match(/h264|aac|\b854x480\b/g) || []).join(' ') || 'could not read the stream file'; }
  ok(/h264/.test(probe) && /aac/.test(probe) && /854x480/.test(probe), `the stream has H.264 video at 480p and AAC sound (${probe})`);
  // The picture is compressed once, in the app, and passed straight through, with a whole picture every 2 seconds
  { const r = require('child_process').spawnSync(FFMPEG, ['-hide_banner', '-skip_frame', 'nokey', '-i', streamOut, '-vf', 'showinfo', '-an', '-f', 'null', '-']);
    const kt = (String(r.stderr).match(/pts_time:([\d.]+)/g) || []).map(x => +x.split(':')[1]);
    const gaps = kt.slice(1).map((t, i) => t - kt[i]), worst = gaps.length ? Math.max(...gaps) : 99;
    ok(directEnc === 'direct' && kt.length >= 2 && worst < 2.6, `the stream picture is compressed once in the app and passed straight on (${directEnc}), with a keyframe every ${worst.toFixed(1)} s or less`); }
  // the tone in the stream must be smooth: a clean sine never jumps, so every jump is a click or a gap
  const clicks = (() => {
    try {
      const raw = execFileSync(FFMPEG, ['-v', 'error', '-ss', '1.5', '-t', '3', '-i', streamOut, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 26 });
      const x = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
      let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
      const d2 = []; for (let i = 1; i < x.length - 1; i++) d2.push(Math.abs(x[i + 1] - 2 * x[i] + x[i - 1]));
      const typical = d2.slice().sort((a, b) => a - b)[Math.floor(d2.length * 0.99)];
      let n = 0, last = -1000; for (let i = 0; i < d2.length; i++) if (d2[i] > Math.max(typical * 6, 0.01) && i - last > 48) { n++; last = i; }
      return { n, samples: x.length, peak };
    } catch (err) { return { n: -1, err: err.message.slice(0, 100) }; }
  })();
  ok(clicks.n === 0 && clicks.samples === 144000 && clicks.peak > 0.05, `the stream's sound has no clicks or gaps (${JSON.stringify(clicks)})`);
  ok((await win.textContent('#stText')) === 'Stream', 'stopping the stream turns the indicator off');

  // Live system checks
  await sp(() => { SP.stopNow(false); });
  await win.click('#sysBox'); await win.waitForSelector('#dlgSys[open]');
  await waitFor(() => /Computer \d+%/.test(document.getElementById('syCpuT').textContent) && document.querySelectorAll('#syProcs tr').length >= 3 && document.querySelectorAll('#syCores i').length >= 1, null, 5000);
  ok(/of .* GB in use/.test(await win.textContent('#syRamT')) && (await win.textContent('#syProcs')).includes('Graphics'), `the System window shows CPU per core, memory and the app's parts (${(await win.textContent('#syCpuT')).slice(0, 60)})`);
  ok((await win.textContent('#syFacts')).includes('Sound engine') && (await win.textContent('#syFacts')).includes('running'), 'it shows the sound engine, disk, power and running time');
  await win.click('#dlgSys button[value=close]');
  ok(Math.abs((await sp(() => window.desk.selftestGpu())) - 42.75) < 0.01, 'graphics-card load is worked out correctly from the Windows counters (sample data)');
  // a song whose file disappears: flagged within seconds, and a failed automatic move doesn't loop
  const tB = path.join(media, 'Ghost Song.wav'); fs.copyFileSync(files[0], tB);
  await sp(async p => SP.addFiles(await window.desk.statMedia([p]), 'show', 1), tB);
  await waitFor(() => SP.queue() === 0 && SP.S.show.tracks[1].title === 'Ghost Song' && SP.S.show.tracks[1].an, null, 20000);
  await sp(() => { const [a, b] = SP.S.show.tracks; a.startAt = 0; a.endAt = 3; a.transition = 'straight'; b.startAt = 0; b.endAt = 0; SP.S.live.played = new Set(); SP.cueNext(a.id); });
  fs.renameSync(tB, tB + '.gone');
  await sleep(400); await sp(() => SP.go());
  await waitFor(() => SP.health.items.some(i => i.id.startsWith('file-')), null, 9000).catch(() => {});
  ok(await sp(() => SP.health.items.some(i => i.id.startsWith('file-')) && document.getElementById('sysHealth').classList.contains('bad')), 'a missing file for the next song is flagged in the top bar while the current song plays');
  await waitFor(() => SP.S.live.state === 'standby', null, 9000).catch(() => {});
  await sleep(1500);
  const logFile = path.join(tmp, 'data', 'logs', fs.readdirSync(path.join(tmp, 'data', 'logs'))[0]);
  const fails = fs.readFileSync(logFile, 'utf8').split('\n').filter(l => l.includes('start failed')).length;
  if (process.env.DEBUG_AUDIT) console.log('DEBUG', JSON.stringify(await sp(() => ({ st: SP.S.live.state, sb: SP.S.live.standbyId, failed: SP.S.live.failed, banners: [...document.querySelectorAll('.banner')].map(b => b.textContent.slice(0, 80)) }))), fs.readFileSync(logFile, 'utf8').split('\n').slice(-12).join('\n'));
  const preFails = fs.readFileSync(logFile, 'utf8').split('\n').filter(l => l.includes('preload failed')).length;
  ok(await sp(() => SP.S.live.state === 'standby' && !!document.querySelector('.banner')) && fails <= 2 && preFails <= 3, `when the next song can't load, the current one finishes, it stands by and says so, without retrying over and over (${fails} start attempt, ${preFails} preload attempt${preFails === 1 ? '' : 's'})`);
  fs.renameSync(tB + '.gone', tB);
  await waitFor(() => !SP.health.items.some(i => i.id.startsWith('file-')), null, 9000).catch(() => {});
  ok(await sp(() => !SP.health.items.some(i => i.id.startsWith('file-'))), 'when the file comes back, the warning clears by itself');
  await sp(() => { document.querySelectorAll('.banner').forEach(b => b.remove()); SP.S.live.failed = null; SP.S.show.tracks[0].endAt = 0; SP.S.live.standbyId = null; SP.S.live.state = 'idle'; SP.S.show.tracks.splice(1, 1); });

  // Video display test: which kinds of video this computer plays, and what preflight does about HEVC
  await waitFor(() => SP.videoCaps.avc !== null, null, 45000).catch(() => {});
  const caps = await sp(() => ({ avc: SP.videoCaps.avc, hevc: SP.videoCaps.hevc }));
  ok(caps.avc === true && typeof caps.hevc === 'boolean', `the video display test runs at start-up (H.264 ${caps.avc ? 'plays' : 'does not play'}, HEVC ${caps.hevc ? 'plays' : 'does not play'} on this machine)`);
  await sp(() => document.getElementById('bTest').click());
  await sp(() => document.getElementById('vtRun').click());
  await waitFor(() => /plays|couldn't/.test(document.getElementById('vtMsg').textContent), null, 15000).catch(() => {});
  ok(await sp(() => /Plays on this computer/.test(document.getElementById('vtAvcMsg').textContent) && /Plays|Can't play/.test(document.getElementById('vtHevcMsg').textContent)), 'Test & calibrate shows the result for each kind of video');
  await win.keyboard.press('Escape');
  const hevcFile = path.join(tmp, 'Phone clip.mp4');
  fs.copyFileSync(path.join(__dirname, '..', 'app', 'test-media', 'hevc.mp4'), hevcFile);
  await sp(async p => SP.addFiles(await window.desk.statMedia([p]), 'show'), hevcFile);
  await waitFor(() => SP.S.show.tracks.some(t => t.vcodec === 'hevc'), null, 15000).catch(() => {});
  ok(await sp(() => SP.S.show.tracks.some(t => t.vcodec === 'hevc') && SP.S.show.tracks.filter(t => t.vcodec === 'h264').length > 0), 'each video file is checked for the kind of video inside (HEVC and H.264 told apart)');
  await sp(() => { SP.videoCaps.hevc = true; });
  pf = await sp(() => SP.runPreflight());
  ok(!pf.items.some(i => /can't play/.test(i.title || '')) && await sp(() => document.getElementById('pfConvert').hidden), 'when the computer plays HEVC, preflight allows every video');
  await sp(() => { SP.videoCaps.hevc = false; });
  pf = await sp(() => SP.runPreflight());
  ok(pf.bad > 0 && pf.items.some(i => /Phone clip.*HEVC.*can't play/.test(i.title || '')) && pf.items.filter(i => /can't play/.test(i.title || '')).length === 1, 'when it plays H.264 only, preflight marks the HEVC video as unplayable (and only that one)');
  await sleep(400);
  ok(await sp(() => [...document.querySelectorAll('.badge')].some(b => b.textContent === "CAN'T PLAY") && !document.getElementById('pfConvert').hidden), 'the playlist row is marked and preflight offers to convert it');
  await sp(() => document.getElementById('pfConvert').click());
  await waitFor(() => SP.S.show.tracks.some(t => / \(H\.264\)\.mp4$/.test(t.path) && t.vcodec === 'h264' && t.duration > 0), null, 40000).catch(() => {});
  const conv = await sp(() => { const t = SP.S.show.tracks.find(t => / \(H\.264\)\.mp4$/.test(t.path)); return t ? { path: t.path, d: t.duration, bad: SP.cantShow(t) } : null; });
  ok(conv && fs.existsSync(conv.path) && fs.existsSync(hevcFile) && !conv.bad && conv.d > 0.5, 'Convert makes an H.264 copy, keeps the original and points the song at the copy');
  await sleep(1500);
  pf = await sp(() => SP.runPreflight());
  ok(!pf.items.some(i => /can't play/.test(i.title || '')), 'after converting, preflight no longer complains');
  await win.keyboard.press('Escape');
  await sp(() => { const i = SP.S.show.tracks.findIndex(t => / \(H\.264\)\.mp4$/.test(t.path)); if (i >= 0) SP.S.show.tracks.splice(i, 1); document.querySelectorAll('.banner').forEach(b => b.remove()); });

  // ---------- performance and show-day checks ----------
  // Stream encoders: the graphics-chip encoders are tried; the processor (x264) is always there as the fallback
  const encs = await sp(async () => { await SP.loadEncoders(); return SP.enc.list.map(e => e.id); });
  ok(encs[encs.length - 1] === 'libx264', `the stream's video encoders are checked with a test encode (${encs.join(', ')})`);
  // A graphics-chip encoder that fails: the stream falls back to the processor by itself and keeps going
  await sp(() => { SP.enc.list = [{ id: 'h264_nvenc', name: 'NVIDIA graphics (NVENC)' }, { id: 'libx264', name: 'Processor (x264)' }]; SP.enc.failed.clear(); SP.enc.failed.add('direct'); SP.S.settings.stEnc = 'auto'; SP.S.settings.stQ = '720'; }); // (the direct path is tested above)
  await sp(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Finale'); SP.stopNow(false); SP.cueNext(t.id); });
  await sleep(400); await sp(() => SP.go());
  await sp(() => SP.streamStart());
  await waitFor(() => SP.streamer.state.live && SP.streamer.state.encoder === 'libx264' && SP.streamer.state.health && SP.streamer.state.health.fps > 0 && SP.streamer.state.health.speed > 0, null, 25000).catch(() => {});
  const fb = await sp(() => ({ failed: [...SP.enc.failed], enc: SP.streamer.state.encoder, live: SP.streamer.state.live, h: SP.streamer.state.health, q: SP.streamer.state.quality }));
  ok(fb.failed.includes('h264_nvenc') && fb.enc === 'libx264' && fb.live, `when the graphics-chip encoder fails, the stream switches to the processor and carries on (${JSON.stringify({ failed: fb.failed, enc: fb.enc })})`);
  ok(fb.h && fb.h.fps > 0 && fb.q === '720', `the stream reports whether it's keeping up (${fb.h ? `${fb.h.speed}× · ${fb.h.fps} fps · ${fb.h.kbps} kb/s` : 'nothing'})`);
  await sp(() => SP.openSettings('stream'));
  await waitFor(() => /Keeping up|Falling behind/.test(document.getElementById('sStHealth').textContent), null, 8000).catch(() => {}); // refreshes once a second; slow on a busy runner
  ok(/Keeping up|Falling behind/.test(await win.textContent('#sStHealth')) && /x264|Processor/.test(await win.textContent('#sStHealth')), `Settings → Streaming shows the stream's health (${(await win.textContent('#sStHealth')).slice(0, 90)})`);
  await win.keyboard.press('Escape');
  // Can't keep up: it steps down a quality level and carries on
  await sp(() => SP.lowerQuality('test'));
  await waitFor(() => SP.streamer.state.live && SP.streamer.state.quality === '480', null, 15000).catch(() => {});
  ok(await sp(() => SP.streamer.state.live && SP.streamer.state.quality === '480' && !!document.querySelector('.banner[data-id=streamq]')), 'if the stream falls behind, it switches down to 480p by itself and says so');
  await sp(() => SP.streamStop());
  ok(await sp(() => SP.streamer.qOverride === null && SP.S.settings.stQ === '720'), 'the lower quality only lasts until the stream is stopped');
  await sp(() => SP.stopNow(false));
  await sleep(1500);
  // Internet speed test
  const spd = await sp(() => SP.runSpeedTest());
  ok(spd.upMbps > 0 && (got.speed || 0) > 2e6 && /Upload [\d.]+ Mbps/.test(await win.textContent('#sSpeedMsg')), `the internet speed test measures upload speed (${spd.upMbps} Mbps to the test server; ${(await win.textContent('#sSpeedMsg')).slice(0, 80)})`);
  ok(await sp(() => SP.recommendQ(10) === '1080' && SP.recommendQ(5) === '720' && SP.recommendQ(2.5) === '480' && SP.recommendQ(1) === null), 'it recommends a quality the connection can carry');
  // Sound dropouts: measured from the sound clock against the computer clock
  const gl = await sp(() => {
    const save = { base: SP.glitch.base, q: SP.glitch.quietUntil }; SP.glitch.base = null; SP.glitch.quietUntil = 0;
    const r = [SP.glitchStep(10.000, 5000, 1e9), SP.glitchStep(10.250, 5250, 1e9), SP.glitchStep(10.5, 5500.4, 1e9), SP.glitchStep(10.71, 5750, 1e9), SP.glitchStep(10.96, 6000, 1e9)];
    SP.glitch.base = null; SP.glitch.quietUntil = save.q;
    return { r, src: SP.glitch.src, count: SP.glitch.count };
  });
  ok(gl.r[0] === 0 && gl.r[1] === 0 && gl.r[2] === 0 && Math.abs(gl.r[3] - 40) < 1 && gl.r[4] === 0, `a 40 ms sound dropout is detected, and normal clock jitter isn't (${gl.r.map(x => Math.round(x)).join(', ')})`);
  ok(!!gl.src, `sound dropouts are being counted (${gl.src}; ${gl.count} so far in this test run)`);
  // Backup sound output: main output disappears → backup at once; back → switches back between songs
  await sp(() => {
    window.__real = { outputs: SP.E.outputs, setOutput: SP.E.setOutput }; window.__sink = null; window.__devs = ['default', 'usb', 'hp'];
    const names = { default: 'Default', usb: 'USB audio box', hp: 'Headphones' };
    SP.E.outputs = async () => window.__devs.map(id => ({ id, label: names[id] }));
    SP.E.setOutput = async id => { window.__sink = id; return true; };
    SP.S.settings.outputId = 'usb'; SP.S.settings.outBackup = 'hp'; SP.checkOutput.lost = false;
  });
  await sp(() => { window.__devs = ['default', 'hp']; return SP.checkOutput(); });
  ok(await sp(() => window.__sink === 'hp' && SP.checkOutput.lost && /backup: Headphones/.test((document.querySelector('.banner[data-id=output]') || {}).textContent || '')), 'when the main sound output disconnects, sound switches to the chosen backup and says so');
  await sp(() => SP.runHealth());
  ok(await sp(() => SP.health.items.some(i => i.id === 'output' && /backup/.test(i.text))), 'the health checks show it is on the backup');
  await sp(() => { window.__devs = ['default', 'usb', 'hp']; return SP.checkOutput(); });
  ok(await sp(() => window.__sink === 'usb' && !SP.checkOutput.lost), 'when it comes back between songs, it switches back by itself');
  await sp(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Finale'); SP.stopNow(false); SP.cueNext(t.id); });
  await sleep(400); await sp(() => SP.go()); await waitFor(() => SP.S.live.state === 'playing');
  await sp(() => { window.__devs = ['default', 'hp']; return SP.checkOutput(); });
  await sp(() => { window.__devs = ['default', 'usb', 'hp']; return SP.checkOutput(); });
  ok(await sp(() => window.__sink === 'hp' && /Switch back now/.test((document.querySelector('.banner[data-id=output]') || {}).textContent || '')), 'mid-song it stays on the backup and offers to switch back');
  await sp(() => SP.stopNow(false));
  await waitFor(() => window.__sink === 'usb', null, 6000).catch(() => {});
  ok(await sp(() => window.__sink === 'usb' && !SP.checkOutput.lost), 'and switches back at the next pause between songs');
  // Preflight: backup, show-mode checks, drive speed, stream encoder and upload speed
  pf = await sp(() => SP.runPreflight());
  const pt = pf.items.map(i => i.title || '').join(' | ');
  ok(/Backup output: Headphones/.test(pt), 'preflight shows the backup output');
  ok(/Show files' drive: \d+ MB\/s|drive with the show files is slow/.test(pt), `preflight measures the speed of the drive with the show files (${(pt.match(/[^|]*drive[^|]*/) || [''])[0].trim()})`);
  ok(/Stream video encoding: /.test(pt) && /Upload speed [\d.]+ Mbps|needs about/.test(pt), 'preflight shows the stream encoder and the last upload speed test');
  ok(/dress rehearsal test hasn't been run/i.test(pt) && pf.items.some(i => i.action), 'preflight suggests the dress rehearsal test, with buttons to fix things');
  await win.keyboard.press('Escape');
  await sp(() => { SP.E.outputs = window.__real.outputs; SP.E.setOutput = window.__real.setOutput; SP.S.settings.outputId = ''; SP.S.settings.outBackup = 'default'; document.querySelectorAll('.banner').forEach(b => b.remove()); });
  // Dress rehearsal test: plays the start and end of every song with a practice stream, then reports
  await sp(() => { SP.S.show.tracks.forEach(t => { if (t.vcodec === 'hevc' || t.missing) t.enabled = false; }); SP.S.settings.stQ = '480'; SP.enc.failed.clear(); SP.enc.list = [{ id: 'libx264', name: 'Processor (x264)' }]; });
  const rBefore = await sp(() => ({ state: SP.S.live.state, standby: SP.S.live.standbyId, played: [...SP.S.live.played].sort().join(), n: SP.S.show.tracks.filter(t => t.enabled).length }));
  const statusBefore = got.status.length;
  await sp(() => { document.getElementById('pfReh').click(); });
  await sp(() => { document.getElementById('rhSeg').innerHTML += '<option value="2">2</option>'; document.getElementById('rhSeg').value = '2'; document.getElementById('rhVol').value = '-80'; document.getElementById('rhGo').click(); });
  await waitFor(() => SP.reh.running, null, 5000).catch(() => {});
  ok(await sp(() => SP.reh.running && SP.streamer.dry), 'the dress rehearsal test starts, with a practice stream that does not go online');
  await waitFor(() => !SP.reh.running, null, 240000).catch(() => {});
  const rh = await sp(() => ({ running: SP.reh.running, verdict: document.getElementById('rhVerdict').textContent, rows: [...document.querySelectorAll('#rhList li')].map(li => li.textContent), last: SP.S.settings.lastRehearsal, stream: SP.streamer.want }));
  console.log('INFO dress rehearsal:', rh.verdict, '\n  ' + rh.rows.join('\n  '));
  ok(!rh.running && /Ready|Not ready/.test(rh.verdict) && rh.last && rh.last.at > 0, `the test finishes with a verdict (${rh.verdict})`);
  ok(rh.rows.some(r => new RegExp(`All ${rBefore.n} songs started and finished`).test(r)), `every song in the show was started and finished (${(rh.rows[0] || '').slice(0, 90)})`);
  ok(rh.rows.some(r => /^.Processor: \d+%/.test(r)) && rh.rows.some(r => /Memory: at least/.test(r)) && rh.rows.some(r => /sound dropout|No sound dropouts/.test(r)) && rh.rows.some(r => /Screen pauses/.test(r)), 'the report covers processor, memory, screen pauses and sound dropouts');
  ok(rh.rows.some(r => /Video: \d+ of \d+ frames dropped/.test(r)) && rh.rows.some(r => /Stream \(480p, .+\): kept up at [\d.]+×/.test(r)), 'it measures dropped video frames and whether the stream kept up');
  const rAfter = await sp(() => ({ state: SP.S.live.state, standby: SP.S.live.standbyId, played: [...SP.S.live.played].sort().join(), banners: [...document.querySelectorAll('.banner')].map(b => b.dataset.id) }));
  ok(rAfter.state === rBefore.state && rAfter.standby === rBefore.standby && rAfter.played === rBefore.played && !rh.stream && !rAfter.banners.some(b => /^play-/.test(b)), `afterwards the show is back exactly where it was (${rAfter.state}, practice stream off)`);
  const during = got.status.slice(statusBefore);
  ok(!during.some(st => st.state === 'playing' || st.state === 'paused'), `phones were not told about the test songs (${during.length} status update${during.length === 1 ? '' : 's'}, all from the reset at the end: ${[...new Set(during.map(st => st.state))].join(', ') || 'none'})`);
  await win.keyboard.press('Escape');
  pf = await sp(() => SP.runPreflight());
  ok(pf.items.some(i => /^Dress rehearsal test: /.test(i.title || '')), 'preflight remembers the last dress rehearsal result');
  await win.keyboard.press('Escape');

  // Playlist right-click menu and the live frequency response
  const menuSong = path.join(media, 'Menu Test.wav'); execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=20:sample_rate=48000', '-af', 'volume=12dB', menuSong]);
  await sp(async p => { SP.stopNow(false); SP.addFiles(await window.desk.statMedia([p]), 'show'); }, menuSong);
  await waitFor(() => SP.S.show.tracks.some(t => t.title === 'Menu Test' && t.an), null, 20000);
  const rowOf = title => sp(t => SP.S.show.tracks.findIndex(x => x.title === t), title);
  const menu = async (title, act) => {
    const i = await rowOf(title);
    await win.click(`#plist .row >> nth=${i}`, { button: 'right' });
    await win.waitForSelector('.ctx:not([hidden])', { timeout: 3000 });
    await sleep(450); // past the moment where the list may scroll to the song
    if (act) await win.click(`.ctx button[data-act="${act}"]`);
  };
  await menu('Menu Test');
  const items = await sp(() => [...document.querySelectorAll('.ctx button')].map(b => b.dataset.act));
  ok(['now', 'next', 'tr-stop', 'tr-straight', 'tr-crossfade', 'top', 'bottom', 'skip', 'reveal', 'replace', 'delete'].every(a => items.includes(a)), `right-clicking a song opens a menu (${items.join(', ')})`);
  await win.keyboard.press('Escape');
  ok(await sp(() => !SP.ctx.open), 'Escape closes it');
  await menu('Menu Test', 'top');
  ok((await rowOf('Menu Test')) === 0, 'Send to top moves the song to the top');
  await menu('Menu Test', 'bottom');
  ok((await rowOf('Menu Test')) === await sp(() => SP.S.show.tracks.length - 1), 'Send to bottom moves it to the bottom');
  await menu('Menu Test', 'tr-crossfade');
  ok(await sp(() => SP.S.show.tracks.find(t => t.title === 'Menu Test').transition === 'crossfade'), 'the menu sets what happens after the song');
  await sp(() => { SP.S.show.tracks.find(t => t.title === 'Menu Test').transition = 'stop'; });
  await menu('Menu Test', 'next');
  ok(await sp(() => SP.S.live.standbyId === SP.S.show.tracks.find(t => t.title === 'Menu Test').id), 'Play next stands by on it');
  await menu('Menu Test', 'now');
  await waitFor(() => SP.S.live.state === 'playing' && SP.active && SP.active.track.title === 'Menu Test', null, 8000).catch(() => {});
  ok(await sp(() => SP.S.live.state === 'playing' && SP.active.track.title === 'Menu Test'), 'Play now starts it');
  await sleep(1500);
  const spc = await sp(() => { const b = SP.spec.last || [], F = SP.E.GEQ_FREQS; let m = 0; b.forEach((v, i) => { if (v > b[m]) m = i; }); return { hz: Math.round(F[m] || 0), db: Math.round(b[m] || -999), drawn: SP.spec.drawn }; });
  ok(spc.drawn > 10 && spc.hz > 800 && spc.hz < 1300, `the live frequency response shows the 1 kHz tone (loudest band ${spc.hz} Hz at ${spc.db} dB)`);
  await win.click('#specBox');
  ok(await sp(() => !SP.S.settings.specOn && document.getElementById('specBox').classList.contains('off')), 'clicking the frequency display hides it');
  await win.click('#specBox');
  ok(await sp(() => SP.S.settings.specOn), 'and clicking again shows it');
  await sp(() => { window.__confirm = window.confirm; window.confirm = () => true; });
  await menu('Finale', 'now');
  await waitFor(() => SP.active && SP.active.track.dance === 'Finale' && !SP.S.live.xfade, null, 12000).catch(() => {});
  ok(await sp(() => SP.S.live.state === 'playing' && SP.active.track.dance === 'Finale'), 'Play now during a song fades into the chosen one (after asking)');
  await sp(() => SP.stopNow(false));
  await menu('Menu Test', 'delete');
  await sleep(300);
  ok(await sp(() => !SP.S.show.tracks.some(t => t.title === 'Menu Test')), 'Delete removes it from the playlist (after asking)');
  await sp(() => { window.confirm = window.__confirm; document.querySelectorAll('.banner').forEach(b => b.remove()); });

  // Room EQ 2.0 (the Room EQ plugin's measurement and per-speaker correction), in a pretend room heard by a pretend
  // mono mic: each speaker has its own faults, the right one is 1.5 ms (51 cm) farther away, with background noise
  {
    const RL = [{ f: 90, gain: 8, q: 2 }, { f: 2500, gain: -5, q: 1.4 }, { f: 9000, gain: -3, q: 1 }];
    const RR = [{ f: 110, gain: 6, q: 2 }, { f: 400, gain: -4, q: 2 }, { f: 9000, gain: -3, q: 1 }];
    const room = (o = {}) => sp(([L, R, o]) => SP.E.simulateRoom(o.same ? L : L, { delayMs: 20, gainDb: -20, noiseDb: -70, ...o, right: { bands: R, delayMs: 1.5, ...(o.right || {}) } }), [RL, RR, o]);
    const measure = async (btn = 'rcGo') => {
      await sp(b => document.getElementById(b).click(), btn);
      await waitFor(() => SP.rqs.running, null, 5000).catch(() => {});
      await waitFor(() => !SP.rqs.running, null, 90000).catch(() => {});
      await waitFor(() => !SP.rqs.fitting, null, 20000).catch(() => {});
      return win.textContent('#rcMsg');
    };
    const refitDone = async () => { await sleep(250); await waitFor(() => !SP.rqs.fitting, null, 20000).catch(() => {}); await sleep(100); };
    await sp(() => { SP.stopNow(false); SP.S.settings.micProfile = 'none'; });
    await sp(() => SP.openSettings('tone')); await sleep(400);
    ok((await win.$$('#sGeq input[type=range]')).length === 32 && !(await win.isChecked('#sGeqOn')), 'Settings → EQ keeps the 32-band EQ for your own adjustments (off until used)');
    ok(await win.isVisible('#rqSet .afx-rq') && /Your room will show up here/.test(await win.textContent('#rqSet [data-rq=empty]')) && !(await win.isChecked('#rqSet [data-rq=on]')), 'and has the Room EQ panel, empty until the room is measured');
    const presets = await win.$$eval('#rqSet [data-rq=preset] option', os => os.map(o => o.textContent));
    const targets = await win.$$eval('#rqSet [data-rq=target] option', os => os.map(o => o.textContent));
    ok(['PA speakers', 'Small portable PA', 'Boomy hall or gym', 'Cuts only', 'Gentle touch'].every(p => presets.includes(p)) && ['Flat', 'Natural', 'Warm', 'Bright', 'Speech & vocals'].every(t => targets.includes(t)), `it has speaker presets (${presets.length - 1}) and targets (${targets.join(', ')})`);
    await win.keyboard.press('Escape');
    await win.click('#bTest'); await win.waitForSelector('#dlgTest[open]'); await sleep(200);
    await room();
    const t0 = Date.now();
    const m1 = await measure();
    ok(/^Done\. The correction is on/.test(m1) && await sp(() => SP.rq().spots.length === 1 && SP.rq().on && SP.E.roomInfo().on), `Measure my room sweeps each speaker, works out the correction and puts it on (${((Date.now() - t0) / 1000).toFixed(0)} s: ${m1.slice(0, 60)})`);
    const a1 = await sp(() => {
      const res = SP.rqs.res, g = SP.rqs.grid;
      const err = [0, 1].map(c => { const t = SP.E.simRoomResponse(g, c), d = res.room[c].map((v, i) => v - t[i]), mid = d.filter((_, i) => g[i] > 200 && g[i] < 4000).sort((a, b) => a - b), m = mid[mid.length >> 1]; return Math.max(...d.filter((_, i) => g[i] >= 40 && g[i] <= 16000).map(v => Math.abs(v - m))); });
      return { err, dev: res.dev, n: SP.rq().fit.pk.map(p => p.length), delay: SP.rq().fit.delayMs, eng: [SP.E.roomResponse([90], 0)[0], SP.E.roomResponse([110], 1)[0], SP.E.roomResponse([400], 1)[0]], info: SP.E.roomInfo(), notes: [...document.querySelectorAll('#rqTest [data-rq=notes] li')].map(l => l.textContent) };
    });
    ok(a1.err[0] < 1 && a1.err[1] < 1, `it measures each speaker within ${a1.err.map(v => v.toFixed(2)).join(' / ')} dB of the room's real response (40 Hz to 16 kHz, left / right)`);
    ok(a1.eng[0] < -5 && a1.eng[1] < -3.5 && a1.eng[2] > 1.5, `each speaker gets its own filters (${a1.n.join(' + ')}): ${a1.eng[0].toFixed(1)} dB at the left's 90 Hz boom, ${a1.eng[1].toFixed(1)} dB at the right's 110 Hz boom, ${a1.eng[2].toFixed(1)} dB filling the right's 400 Hz dip`);
    ok(a1.dev.before[0] > 5 && Math.max(...a1.dev.predicted) < 1.5, `the predicted result is within ±${Math.max(...a1.dev.predicted).toFixed(1)} dB of the target (±${Math.max(...a1.dev.before).toFixed(1)} dB before)`);
    ok(Math.abs(a1.delay[0] - 1.5) < 0.05 && a1.info.delays.length === 1 && Math.abs(a1.info.delays[0] - 1.5) < 0.05 && a1.notes.some(t => /right speaker is 51 cm farther away, so the left is delayed 1\.50 ms/.test(t)), `it finds the right speaker 51 cm farther away and delays the left to match (${a1.delay[0].toFixed(3)} ms)`);
    const m2 = await measure('rcCheck');
    const chk = await sp(() => SP.rqs.res.dev.check);
    ok(chk && Math.max(...chk) < 2 && /^Checked/.test(m2) && /Measured \(1 spot\) ±/.test(await win.textContent('#rqTest [data-rq=acc]')), `Check result measures through the correction: what the mic hears is within ±${chk && Math.max(...chk).toFixed(1)} dB`);
    // settings refit at once, with no new measurement
    const corr = () => sp(() => [SP.E.roomResponse([45, 90, 8000], 0), SP.rq().fit.pk[0].length]);
    const natural = await corr();
    await win.selectOption('#rqTest [data-rq=target]', 'warm'); await refitDone();
    const warm = await corr();
    ok(warm[0][0] - natural[0][0] > 1 && warm[0][2] - natural[0][2] < -0.3 && await sp(() => SP.rq().checks.length === 0), `choosing Warm refits from the measurement: ${(warm[0][0] - natural[0][0]).toFixed(1)} dB at 45 Hz, ${(warm[0][2] - natural[0][2]).toFixed(1)} dB at 8 kHz (the old check is dropped)`);
    await win.selectOption('#rqTest [data-rq=target]', 'natural'); await refitDone();
    await sp(() => { const r = document.querySelector('#rqTest [data-rq=amount]'); r.value = '50'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); }); await refitDone();
    const half = await corr();
    ok(Math.abs(half[0][1] - natural[0][1] / 2) < 0.6 && await sp(() => SP.rq().preset === 'custom'), `Strength 50% halves the correction (${half[0][1].toFixed(1)} dB at 90 Hz instead of ${natural[0][1].toFixed(1)})`);
    await win.selectOption('#rqTest [data-rq=preset]', 'cuts'); await refitDone();
    ok(await sp(() => SP.rq().amount === 100 && SP.rq().maxBoost === 0 && SP.rq().fit.pk.every(ch => ch.every(p => p.g <= 0.05))), 'the Cuts only preset never boosts');
    await win.selectOption('#rqTest [data-rq=preset]', 'pa'); await refitDone();
    await win.click('#rqTest [data-rq=align]'); await sleep(200);
    ok(await sp(() => SP.E.roomInfo().delays.length === 0 && SP.rq().align === false), 'unticking Align speakers takes the delay out');
    await win.click('#rqTest [data-rq=align]'); await sleep(200);
    await win.click('#rqTest [data-rq=on]'); await sleep(200);
    ok(await sp(() => !SP.E.roomInfo().on && !SP.rq().on), 'the On switch takes the correction out');
    await win.click('#rqTest [data-rq=on]'); await sleep(200);
    // more spots: averaged, the first counting double; one can be removed
    const m3 = await measure();
    ok(/^2 spots averaged/.test(m3) && /Average of 2 spots/.test(await win.textContent('#rcSpots')) && /Spot 1 ×2/.test(await win.textContent('#rcSpots')), `+ Add a spot averages another spot, the first counting double (${m3})`);
    await win.click('#rcSpots .rc-spot:nth-of-type(2) button'); await refitDone();
    ok(await sp(() => SP.rq().spots.length === 1), 'a spot can be removed');
    // a mono PA fed from the left only: the same correction goes on both sides
    await room({ right: { gainDb: -150 } });
    await win.click('#rcReset'); await sleep(200);
    const m4 = await measure();
    ok(/^Done/.test(m4) && /\(L only\)/.test(await win.textContent('#rcSpots')) && (await win.textContent('#rqTest [data-rq=notes]')).includes('Only the left speaker was heard'), `with only one speaker connected, it uses that speaker's correction on both sides (${m4.slice(0, 40)})`);
    // a speaker wired backwards, in a room that can't be rewired: the note says which, and one click flips it here
    await room({ right: { invert: true } }); await win.click('#rcReset'); await sleep(200);
    const m7 = await measure();
    const polNote = await win.textContent('#rqTest [data-rq=notes]');
    ok(/^Done/.test(m7) && /right speaker seems wired backwards/.test(polNote) && await win.isVisible('#rqTest .rq-fix'), 'a speaker wired backwards is found, named (right), with a button to flip it');
    await win.click('#rqTest .rq-fix'); await sleep(300);
    ok(await sp(() => SP.rq().flip[1] && !SP.rq().flip[0] && SP.E.flipInfo()[1] && !SP.E.flipInfo()[0] && !SP.rqPolarity(SP.rq()).mismatch) && await win.inputValue('#rqTest [data-rq=flip]') === 'R' && /right speaker is flipped here/.test(await win.textContent('#rqTest [data-rq=notes]')), 'Flip the right speaker flips its polarity in the app (Polarity: Flip right), and the warning goes');
    const m8 = await measure();
    ok(/spots averaged/.test(m8) && await sp(() => !SP.rqPolarity(SP.rq()).mismatch), 'measuring again with the flip on confirms both speakers now match');
    await win.selectOption('#rqTest [data-rq=flip]', 'none'); await sleep(200);
    ok(await sp(() => !SP.rq().flip[1] && !SP.E.flipInfo()[1] && SP.rqPolarity(SP.rq()).mismatch), 'Polarity back to Normal undoes it (and the warning is back)');
    // too loud at the mic
    await room({ gainDb: 30 }); await win.click('#rcReset'); await sleep(200);
    const m5 = await measure();
    ok(/^Too loud: the mic clipped/.test(m5) && await sp(() => SP.rq().spots.length === 0), 'a clipped mic is refused, with what to do');
    await room(); const m6 = await measure();
    ok(/^Done/.test(m6), 'measured again for the saved-room test');
    await win.keyboard.press('Escape');
    // saved rooms keep the correction
    await sp(() => SP.openSettings('tone')); await sleep(400);
    ok(await sp(() => document.querySelector('#rqSet [data-rq=empty]').hidden) && /Before ±.* Predicted ±/.test(await win.textContent('#rqSet [data-rq=acc]')), 'Settings → EQ shows the same Room EQ screen');
    await win.fill('#sRoomName', 'Test Hall'); await win.click('#sRoomSave'); await sleep(200);
    ok(await sp(() => SP.S.settings.geqRooms.length === 1 && !!SP.S.settings.geqRooms[0].s.room.fit) && (await win.$$eval('#sRoomSel option', os => os.map(o => o.textContent))).some(t => /^Test Hall · Room EQ Natural/.test(t)), 'Save room keeps the Room EQ correction and its measurement under a name');
    await sp(() => { window.__askYes = true; });
    await sp(() => SP.rqClear()); await sleep(200);
    ok(await sp(() => !SP.rq().fit && !SP.E.roomInfo().on), 'Clear correction takes it off');
    const roomId = await sp(() => SP.S.settings.geqRooms[0].id);
    await win.selectOption('#sRoomSel', roomId); await sleep(400);
    ok(await sp(() => !!SP.rq().fit && SP.E.roomInfo().on && SP.rq().spots.length === 1), 'choosing the saved room puts the correction back, with no new test');
    await sp(() => { window._rmc = window.confirm; window.confirm = () => true; });
    await win.click('#sRoomDel'); await sleep(200);
    await sp(() => { window.confirm = window._rmc; });
    ok(await sp(() => SP.S.settings.geqRooms.length === 0), 'a saved room can be deleted');
    // the 32-band EQ for your own adjustments
    await win.click('#geqMore > summary'); await sleep(200);
    ok(await win.isVisible('#sGeqZero'), 'the 32-band EQ is folded away under the Room EQ and opens with a click');
    await sp(() => { const r = document.querySelectorAll('#sGeq input[type=range]')[16]; r.value = '3'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); }); await sleep(600);
    ok(await sp(() => SP.S.settings.geqOn && SP.E.geqResponse([SP.E.GEQ_FREQS[16]])[0] > 2) && /Set by hand/.test(await win.textContent('#gqMark')), 'a 32-band EQ band can be set by hand, on top of the correction');
    await win.click('#sGeqZero');
    ok(await sp(() => SP.S.settings.geq.every(v => v === 0)), 'Reset puts every band back to 0 dB');
    await win.keyboard.press('Escape');
    // Bass decay (Room EQ module 1.12): a bass note that rings on (a sharp 52 Hz resonance in both speakers)
    await sp(() => { SP.rqClear(); SP.rqs.sec = 5; });
    await sp(([L]) => SP.E.simulateRoom([{ f: 52, gain: 10, q: 12 }, ...L], { delayMs: 20, gainDb: -20, noiseDb: -70, right: { bands: [{ f: 52, gain: 10, q: 12 }, { f: 110, gain: 6, q: 2 }], delayMs: 1.5 } }), [RL]);
    await win.click('#bTest'); await win.waitForSelector('#dlgTest[open]'); await sleep(200);
    await measure();
    const bd = await sp(() => ({ modes: SP.rq().spots[0].modes, res: { modeData: SP.rqs.res.modeData, decay: SP.rqs.res.decay }, pk: SP.rq().fit.pk[0].filter(p => p.f > 45 && p.f < 60), notes: document.querySelector('#rqTest [data-rq=notes]').textContent, markers: +document.querySelector('#rqTest .rq-canvas').dataset.decay }));
    const fix = bd.res.decay.find(d => Math.abs(d.f - 52) < 3);
    ok(bd.modes && bd.modes[0].some(m => Math.abs(m.f - 52) < 3 && m.t60 > 0.5) && bd.res.modeData, `the measurement finds the ringing 52 Hz note and keeps it with the spot (${bd.modes ? bd.modes[0].map(m => `${m.f} Hz ${m.t60} s`).join(', ') : 'no modes'})`);
    ok(fix && fix.after < fix.before * 0.7 && bd.pk.some(p => p.q > 5) && /Bass decay: the 52 Hz boom rang/.test(bd.notes) && bd.markers > 0, `Bass decay (70%) shortens it with its own filter, says so and marks it (${fix ? `${fix.before.toFixed(2)} s to ${fix.after.toFixed(2)} s` : 'none'})`);
    await sp(() => { const r = SP.rq(); r.decay = 0; }); await sp(() => SP.rqRefit()); await refitDone();
    const bd0 = await sp(() => ({ decay: SP.rqs.res.decay.length, pk: SP.rq().fit.pk[0].filter(p => p.f > 45 && p.f < 60 && p.q > 5).length }));
    ok(bd0.decay === 0, `at 0% it leaves the ringing alone (${bd0.decay} shortened)`);
    await sp(() => { SP.rq().decay = 70; });
    // Surround Wrap (the same module's live part): off by default, on with its setting, and kept out of test sounds
    const w0 = await sp(() => ({ ready: SP.E.wrapReady, info: SP.E.wrapInfo(), shown: !document.querySelector('#rqTest [data-rq=wrapBox]').hidden }));
    ok(w0.ready && w0.info.bypass && w0.info.version && w0.shown, `Surround Wrap runs from the Room EQ module, off by default (${w0.info.name} ${w0.info.version})`);
    await sp(() => { const el = document.querySelector('#rqTest [data-rq=wrapAmount]'); el.value = '60'; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); });
    await sp(() => { const el = document.querySelector('#rqTest [data-rq=wrapSeat]'); el.value = '2'; el.dispatchEvent(new Event('change')); });
    const w1 = await sp(() => ({ info: SP.E.wrapInfo(), saved: SP.S.settings.room.wrap }));
    ok(!w1.info.bypass && w1.info.vals.wrap === 60 && w1.info.vals.seat === 2 && w1.saved.amount === 60 && w1.saved.seat === 2, `turning it up switches it on with the plugin's settings, kept with the room (${JSON.stringify(w1.info.vals)})`);
    const w2 = await sp(() => { SP.E.testStart('pink', 'L'); const during = SP.E.wrapInfo().bypass; SP.E.testStop(); return { during, after: SP.E.wrapInfo().bypass }; });
    ok(w2.during && !w2.after, 'test sounds skip it (Left only stays on the left), then it comes back');
    await sp(() => { SP.rq().wrap = null; SP.applySettings(); });
    ok(await sp(() => SP.E.wrapInfo().bypass), 'at 0% it is off');
    await win.keyboard.press('Escape');
    await sp(() => { SP.rqClear(); SP.E.simulateRoom(null); SP.S.settings.geqOn = false; SP.S.settings.micProfile = 'auto'; SP.applySettings(); });
  }

  // Microphone calibration profiles: the UMM-6 built in, files loaded, and the mic's own error taken off the measurement
  {
    await win.click('#bTest'); await win.waitForSelector('#dlgTest[open]'); await sleep(300);
    const bi = await sp(() => ({ opts: [...document.querySelectorAll('#rcProf option')].map(o => o.textContent), auto: (SP.micProfileFor('Dayton Audio UMM-6 USB Measurement Mic') || {}).id, other: SP.micProfileFor('Laptop internal mic') }));
    ok(bi.opts.some(o => /Dayton Audio UMM-6 \(built in/.test(o)) && bi.auto === 'umm6' && bi.other === null, `the Dayton Audio UMM-6 profile is built in and chosen for a UMM-6 automatically (${bi.opts.length} choices)`);
    const bad = await sp(() => { try { SP.parseMicCal('hello\nthis is not a calibration file', 'notes.txt'); return 'accepted'; } catch (e) { return e.message; } });
    ok(/doesn't look like a microphone calibration file/.test(bad), 'a file that isn\'t a calibration file is refused, with a reason');
    // a Dayton-style file: flat to 2 kHz, then the mic reads 6 dB high
    const lines = ['"Sens Factor =-1.2dB, AGain=0dB, SERNO: 7001234"']; for (let f = 10; f <= 24000; f *= 1.12) lines.push(`${f.toFixed(3)}\t${f < 2000 ? '0.00' : '6.00'}\t0.0`);
    const calFile = path.join(tmp, '7001234_90deg.txt'); fs.writeFileSync(calFile, lines.join('\r\n'));
    await win.setInputFiles('#rcProfFile', calFile); await sleep(400);
    const ld = await sp(() => ({ profs: SP.S.settings.micProfiles.map(p => p.name), pick: SP.S.settings.micProfile, sel: document.getElementById('rcProf').selectedOptions[0].textContent, msg: document.getElementById('rcProfMsg').textContent, corr: SP.micCorrAt(SP.micProfileFor('x'), [500, 1000, 8000]) }));
    ok(ld.profs.length === 1 && ld.profs[0] === 'Dayton Audio UMM-6 · serial 7001234 · 90°' && ld.sel === ld.profs[0], `a UMM-6 calibration file loads and is chosen (${ld.profs[0]})`);
    ok(/sensitivity factor -1.2 dB/.test(ld.msg) && /90° file: point the mic straight up/.test(ld.msg), `it shows what the file says (${ld.msg.slice(0, 90)}…)`);
    ok(Math.abs(ld.corr[0]) < 0.2 && Math.abs(ld.corr[1]) < 0.3 && Math.abs(ld.corr[2] - 6) < 0.2, `the correction follows the file (${ld.corr.map(v => v.toFixed(1)).join(', ')} dB at 500 Hz, 1 kHz, 8 kHz)`);
    // measure the same pretend room with no correction and with the file: high bands come out 6 dB lower
    const measure = async pick => { await sp(p => { SP.S.settings.micProfile = p; SP.rq().spots = []; SP.rqs.sec = 3; SP.E.simulateRoom([{ f: 300, gain: 0.1, q: 1 }], { gainDb: -20 }); document.getElementById('rcGo').click(); }, pick);
      await waitFor(() => SP.rqs.running, null, 5000).catch(() => {}); await waitFor(() => !SP.rqs.running, null, 60000).catch(() => {});
      return sp(() => { const g = SP.rqs.grid, s = SP.rq().spots[0]; if (!s) return null; const at = f => s.db[0][g.findIndex(x => x >= f)]; return { lo: at(500), hi: at(6000) }; }); };
    const plain = await measure('none'), withCal = await measure(ld.pick);
    const shift = plain && withCal ? (withCal.hi - withCal.lo) - (plain.hi - plain.lo) : NaN;
    ok(Math.abs(shift + 6) < 1.2, `Room EQ takes the mic's error off: above 2 kHz it measures ${isNaN(shift) ? '?' : shift.toFixed(1)} dB against the uncorrected mic (the file says the mic reads 6 dB high)`);
    await sp(() => { SP.rqClear(); SP.rqs.sec = 5; SP.E.simulateRoom(null); });
    await sp(() => { window.__askYes = true; });
    await sp(() => { SP.S.settings.micProfile = SP.S.settings.micProfiles[0].id; SP.renderMicProfiles(); });
    ok(await sp(() => !document.getElementById('rcProfDel').hidden), 'a loaded file can be removed (the built-in one can\'t)');
    await sp(() => { SP.S.settings.micProfiles = []; SP.S.settings.micProfile = 'auto'; SP.renderMicProfiles(); });
    await win.keyboard.press('Escape');
  }

  // A Launchpad Mini (pretend device: it records what the app sends and lets the test press pads)
  await sp(() => { SP.stopNow(false); SP.S.live.state = 'standby'; SP.S.live.played = new Set(); window.__lp = SP.lp.attachTest('LPMiniMK3 MIDI'); });
  await sleep(400);
  ok(await sp(() => JSON.stringify(__lp.sent[0]) === JSON.stringify([240, 0, 32, 41, 2, 13, 14, 1, 247]) && /connected/.test(SP.lp.status)), 'a Launchpad Mini MK3 is switched to programmer mode and the app says it is connected');
  await sp(() => { __lp.raw([0xA0, 71, 10]); }); await sleep(150);
  ok(await sp(() => /A0 47 0A from Test port: ignored/.test(SP.lp.diag().join(' '))), 'Settings shows the last message the Launchpad sent, even one the app ignores');
  const lpL = () => sp(() => ({ st: SP.S.live.state, cur: SP.S.live.currentId, next: SP.S.live.nextId, sb: SP.S.live.standbyId, go: __lp.lit('grid', 7, 0), p2: __lp.lit('grid', 1, 2) }));
  const lpIds = await sp(() => SP.S.show.tracks.filter(t => t.enabled).map(t => t.id));
  await sp(() => __lp.press('grid', 1, 2)); await sleep(40);
  ok(await sp(() => /^white/.test(__lp.lit('grid', 1, 2)) && /row 2, pad 3 pressed/.test(SP.lp.diag().join(' '))), 'a pressed pad flashes white for a moment, and Settings shows the press arrived');
  await sleep(260);
  let lps = await lpL();
  ok(lps.st === 'standby' && lps.sb === lpIds[2] && /^amber\/flash/.test(lps.p2) && /^green\/pulse/.test(lps.go), `a song pad cues that song (it flashes amber, GO pulses green): ${JSON.stringify(lps)}`);
  await sp(() => __lp.press('grid', 7, 0)); await sleep(1200);
  lps = await lpL();
  ok(lps.st === 'playing' && lps.cur === lpIds[2] && /^green\/pulse/.test(lps.p2), 'the GO pad plays it (its pad pulses green)');
  await sp(() => { __lp.press('grid', 7, 7); __lp.release('grid', 7, 7); }); await sleep(700);
  ok((await lpL()).st === 'playing', 'a quick tap on Stop does nothing (it must be held)');
  await sp(() => __lp.press('grid', 7, 7)); await sleep(900);
  ok((await lpL()).st !== 'playing', 'holding Stop for half a second stops');
  const lpM = await sp(() => SP.S.settings.masterDb); await sp(() => __lp.press('grid', 6, 7)); await sleep(200);
  ok(await sp(() => SP.S.settings.masterDb) === Math.min(12, (+lpM || 0) + 1), 'the master + pad turns it up 1 dB');
  await sp(() => __lp.press('grid', 6, 6)); await sleep(200);
  // the Launchpad button in the top bar, and beat mode (the pads flash and pulse to the music)
  ok(await win.isVisible('#bLp') && (await win.textContent('#lpText')) === 'Launchpad', 'a Launchpad button shows in the top bar once one is connected');
  await win.click('#bLp'); await sleep(200);
  ok(await sp(() => SP.S.settings.lpBeat === true && document.getElementById('bLp').getAttribute('aria-pressed') === 'true' && /^purple/.test(__lp.lit('top', 0, 7))), 'clicking it turns on beat mode (its top-right pad lights purple too)');
  const beatSong = ff('Beat 120.wav', ['-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*(50+80*exp(-30*mod(t,0.5)))*mod(t,0.5))*exp(-9*mod(t,0.5))+0.05*sin(2*PI*220*t)|0.8*sin(2*PI*(50+80*exp(-30*mod(t,0.5)))*mod(t,0.5))*exp(-9*mod(t,0.5))+0.05*sin(2*PI*220*t)':s=48000:d=12"]);
  await sp(async p => SP.addFiles(await window.desk.statMedia([p]), 'show'), beatSong); await sleep(1500);
  await sp(() => { const t = SP.S.show.tracks.find(t => /Beat 120/.test(t.file || t.title || t.name || '')) || SP.S.show.tracks[SP.S.show.tracks.length - 1]; window.__beatId = t.id; SP.cueNext(t.id); }); await sleep(300);
  await sp(() => SP.go()); await sleep(6000);
  const beat = await sp(() => ({ ...SP.lp.beatInfo(), side: __lp.lit('side', 3, 0), state: SP.S.live.state }));
  ok(beat.active && beat.beats >= 6 && beat.bpm >= 100 && beat.bpm <= 140 && !/^off/.test(beat.side), `with music playing, the pads follow the beat (heard ${beat.beats} beats at about ${beat.bpm} BPM in a 120 BPM song; side light ${beat.side})`);
  await sp(() => SP.stopNow(true)); await sleep(500);
  ok(await sp(() => !SP.lp.beatInfo().active && /^off/.test(__lp.lit('side', 3, 0))), 'when the music stops the pads go back to plain lights');
  await sp(() => { const t = SP.S.show.tracks.find(t => t.id === window.__beatId); if (t) SP.removeTrack(t); });
  await win.click('#bLp'); await sleep(200);
  ok(await sp(() => SP.S.settings.lpBeat === false && document.getElementById('bLp').getAttribute('aria-pressed') === 'false'), 'clicking it again turns beat mode off');
  const lpOld = await sp(() => { __lp.detach(); const d = SP.lp.attachTest('Launchpad Mini'); const r = { go: d.addr('grid', 7, 0), up: d.addr('top', 0, 0), pad: d.addr('grid', 1, 2), sysex: d.sent.some(b => b[0] === 240) }; d.detach(); return r; });
  ok(await win.isVisible('#bLp') && /unplugged/.test(await win.textContent('#lpText')), 'when the Launchpad goes, the button says it was unplugged');
  ok(lpOld.go.n === 112 && !lpOld.go.cc && lpOld.up.n === 104 && lpOld.up.cc && lpOld.pad.n === 18 && !lpOld.sysex, 'an older Launchpad Mini (MK1/MK2) uses its own pad numbers');
  await sp(() => SP.openSettings('playback')); await sleep(300);
  ok(await win.isVisible('#lpBox') && await win.isChecked('#sLpOn') && /Launchpad/.test(await win.textContent('#lpBox')), 'Settings → Playback has the Launchpad box, on by default');
  await win.keyboard.press('Escape'); await sleep(200);

  // Stream Deck: the app's control server, and the real plugin driven by a stand-in for Elgato's Stream Deck app
  const sdGet = (p, headers = {}) => new Promise(res => {
    const r = http.get({ host: '127.0.0.1', port: sdPort, path: p, headers }, x => { let b = ''; x.on('data', c => { b += c; }); x.on('end', () => res({ code: x.statusCode, body: b })); });
    r.on('error', e => res({ code: 0, body: e.message })); r.setTimeout(3000, () => r.destroy());
  });
  const sdRes = await sdGet('/state');
  ok(sdRes.code === 200 && /"state":/.test(sdRes.body) && /"hots":/.test(sdRes.body), 'the Stream Deck control server on this computer reports the show');
  ok((await sdGet('/state', { Origin: 'https://example.com' })).code === 403, "a web page can't use it (anything with an Origin header is turned away)");
  const sdFake = { sock: null, got: [] }, fakeSd = http.createServer();
  fakeSd.on('upgrade', (req, sock) => {
    const acc = require('crypto').createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
    sdFake.sock = sock; let buf = Buffer.alloc(0);
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) break;
        let n = buf[1] & 0x7f, off = 2;
        if (n === 126) { if (buf.length < 4) break; n = buf.readUInt16BE(2); off = 4; } else if (n === 127) { if (buf.length < 10) break; n = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + 4 + n) break;
        const mk = buf.subarray(off, off + 4), pl = Buffer.from(buf.subarray(off + 4, off + 4 + n)), op = buf[0] & 15;
        for (let i = 0; i < n; i++) pl[i] ^= mk[i & 3];
        buf = buf.subarray(off + 4 + n);
        if (op === 1) { try { sdFake.got.push(JSON.parse(pl.toString())); } catch (_) {} }
      }
    });
    sock.on('error', () => {});
  });
  const sdTx = o => { const d = Buffer.from(JSON.stringify(o)); const h = d.length < 126 ? Buffer.from([0x81, d.length]) : Buffer.from([0x81, 126, d.length >> 8, d.length & 255]); sdFake.sock.write(Buffer.concat([h, d])); };
  await new Promise(r => fakeSd.listen(0, '127.0.0.1', r));
  const plug = require('child_process').spawn(process.execPath, [path.join(__dirname, '..', 'streamdeck', 'com.streamingidiot.recitalshow.sdPlugin', 'plugin.js'), '-port', String(fakeSd.address().port), '-pluginUUID', 'TESTUUID', '-registerEvent', 'registerPlugin', '-info', '{}'], { env: { ...process.env, SHOW_PLAYER_SD_PORT: String(sdPort) }, stdio: 'ignore' });
  const waitSd = async (fn, ms = 6000) => { for (const until = Date.now() + ms; Date.now() < until; await sleep(50)) { const m = sdFake.got.slice().reverse().find(fn); if (m) return m; } return null; };
  ok(!!await waitSd(m => m.event === 'registerPlugin' && m.uuid === 'TESTUUID'), 'the Stream Deck plugin starts and registers with the Stream Deck app');
  await waitFor(() => SP.sdS.clients >= 1, null, 6000).catch(() => {});
  ok(await sp(() => SP.sdS.clients >= 1) && await win.isVisible('#bSd'), 'the app sees the plugin connect (a Stream Deck button shows in the top bar)');
  await sp(() => { SP.stopNow(false); SP.S.live.state = 'standby'; SP.cueNext(SP.S.show.tracks.filter(t => t.enabled)[1].id); });
  const U = 'com.streamingidiot.recitalshow';
  const sdImg = ctx => { const ms = sdFake.got.filter(m => m.event === 'setImage' && m.context === ctx); return ms.length ? decodeURIComponent(ms[ms.length - 1].payload.image.split(',')[1]) : ''; };
  for (const [ctx, a, settings, controller] of [['kGo', 'go'], ['kNow', 'now'], ['kStop', 'stop'], ['kHot', 'hot', { slot: 1 }], ['kNext', 'cuenext'], ['kMaster', 'master', { step: 1 }], ['kDial', 'master', {}, 'Encoder']])
    sdTx({ event: 'willAppear', action: `${U}.${a}`, context: ctx, payload: { settings: settings || {}, controller: controller || 'Keypad' } });
  await sleep(900);
  ok(/STANDING BY/.test(sdImg('kGo')) && />2\. /.test(sdImg('kGo')) && /2fd47c|33e08a/.test(sdImg('kGo')), 'the GO key shows the song standing by (number 2), lit green');
  sdTx({ event: 'keyDown', action: `${U}.cuenext`, context: 'kNext', payload: {} }); sdTx({ event: 'keyUp', action: `${U}.cuenext`, context: 'kNext', payload: {} });
  await sleep(700);
  ok(await sp(() => SP.S.live.standbyId === SP.S.show.tracks.filter(t => t.enabled)[2].id) && />3\. /.test(sdImg('kGo')), 'Cue next stands by on the next song, and GO shows it');
  sdTx({ event: 'keyDown', action: `${U}.go`, context: 'kGo', payload: {} }); sdTx({ event: 'keyUp', action: `${U}.go`, context: 'kGo', payload: {} });
  await waitFor(() => SP.S.live.state === 'playing', null, 5000).catch(() => {}); await sleep(1300);
  ok(await sp(() => SP.S.live.state === 'playing') && /NO\. 3/.test(sdImg('kNow')) && /\d:\d\d/.test(sdImg('kNow')), 'the GO key plays it, and Now playing shows its number and the time left');
  sdTx({ event: 'keyDown', action: `${U}.stop`, context: 'kStop', payload: {} }); await sleep(120); sdTx({ event: 'keyUp', action: `${U}.stop`, context: 'kStop', payload: {} }); await sleep(500);
  ok(await sp(() => SP.S.live.state === 'playing') && /HOLD IT/.test(sdImg('kStop')), 'a tap on Stop does nothing (the key says to hold it)');
  sdTx({ event: 'keyDown', action: `${U}.stop`, context: 'kStop', payload: {} }); await sleep(1000); sdTx({ event: 'keyUp', action: `${U}.stop`, context: 'kStop', payload: {} });
  ok(await sp(() => SP.S.live.state !== 'playing') && !!await waitSd(m => m.event === 'showOk' && m.context === 'kStop', 1000), 'holding Stop for half a second stops (and the key shows a tick)');
  const sdM0 = await sp(() => +SP.S.settings.masterDb || 0);
  sdTx({ event: 'keyDown', action: `${U}.master`, context: 'kMaster', payload: {} }); await sleep(400);
  sdTx({ event: 'dialRotate', action: `${U}.master`, context: 'kDial', payload: { ticks: 2 } }); await sleep(700);
  const sdM1 = await sp(() => +SP.S.settings.masterDb || 0), sdFb = await waitSd(m => m.event === 'setFeedback' && m.context === 'kDial', 1000);
  ok(Math.abs(sdM1 - Math.min(12, sdM0 + 2)) < 0.01 && sdFb && /dB/.test(sdFb.payload.value), `the Master key and a Stream Deck+ dial turn the volume up (${sdM0} → ${sdM1} dB, the dial shows ${sdFb && sdFb.payload.value})`);
  await sp(d => { SP.S.settings.masterDb = d; SP.applySettings(); SP.syncMaster(); }, sdM0);
  if (await sp(() => !!SP.S.show.hotCues[0])) {
    ok(/HOT 1/.test(sdImg('kHot')) && /♪/.test(sdImg('kHot')), 'a Hot sound key shows its slot and name');
    sdTx({ event: 'keyDown', action: `${U}.hot`, context: 'kHot', payload: {} }); await sleep(500);
    ok(await sp(() => SP.E.hotPlaying(SP.S.show.hotCues[0].id)) && /▶ HOT 1/.test(sdImg('kHot')), 'pressing it plays the hot sound (the key shows it playing)');
    sdTx({ event: 'keyDown', action: `${U}.hot`, context: 'kHot', payload: {} }); await sleep(400);
  }
  await sp(() => SP.openSettings('playback')); await sleep(300);
  ok(await win.isVisible('#sdBox') && /connected/.test(await win.textContent('#sdStatus')), 'Settings → Playback has the Stream Deck box, saying it is connected');
  await win.click('#sSdOn'); await sleep(2500);
  ok((await sdGet('/state')).code === 0 && /not running/.test(sdImg('kGo')) && !await win.isVisible('#bSd'), 'turning it off stops the server (the keys say the show player is not running)');
  await win.click('#sSdOn'); await sleep(3500);
  ok(await sp(() => SP.sdS.clients >= 1) && !/not running/.test(sdImg('kGo')), 'turning it back on: the plugin reconnects by itself');
  const sdZip = await sp(() => desk.sdInstall());
  let sdEntries = []; try { sdEntries = new AdmZip(sdZip.file).getEntries().map(e => e.entryName); } catch (_) {}
  ok(sdZip.ok && sdEntries.includes('com.streamingidiot.recitalshow.sdPlugin/manifest.json') && sdEntries.includes('com.streamingidiot.recitalshow.sdPlugin/plugin.js') && sdEntries.includes('com.streamingidiot.recitalshow.sdPlugin/keys.js') && sdEntries.some(e => /imgs\/keys\/go@2x\.png$/.test(e)), 'Install the Stream Deck plugin makes a .streamDeckPlugin file with the plugin in it');
  await win.keyboard.press('Escape'); await sleep(200);
  plug.kill(); fakeSd.close();

  // Song editor (wavesurfer.js): a big zoomable waveform of one song, to drag where it starts and ends, its fades and its cues
  const we = await sp(async () => {
    const nap = ms => new Promise(r => setTimeout(r, ms));
    SP.stopNow(false); await nap(200);
    const t = SP.S.show.tracks.filter(x => x.enabled)[0], keep = JSON.parse(JSON.stringify({ startAt: t.startAt, endAt: t.endAt, fadeIn: t.fadeIn || 0, fadeOut: t.fadeOut || 0, cues: t.cues }));
    t.startAt = 0; t.endAt = 0; SP.S.selectedId = t.id; SP.renderInspector();
    document.getElementById('iEditWave').click();
    const R = () => SP.songEd.ws && SP.songEd.ws.plugins.find(p => p.getRegions);
    for (let i = 0; i < 150 && !(R() && R().getRegions().some(r => r.id === 'play')); i++) await nap(100);
    const reg = id => R().getRegions().find(x => x.id === id), d = t.duration;
    const out = { open: document.getElementById('dlgWave').open, ids: R().getRegions().map(r => r.id), cueMarks: R().getRegions().filter(r => r.id.startsWith('cue:')).length, cues: t.cues.length, canvas: !!SP.songEd.ws.getWrapper().querySelector('canvas') || !!SP.songEd.ws.getWrapper().shadowRoot };
    // what wavesurfer reports when the regions are dragged
    reg('play').setOptions({ start: 1, end: d - 1 }); SP.songEd.onRegion(reg('play'));
    reg('fadein').setOptions({ start: 1, end: 3 }); SP.songEd.onRegion(reg('fadein'));
    reg('fadeout').setOptions({ start: d - 3.5, end: d - 1 }); SP.songEd.onRegion(reg('fadeout'));
    const n0 = t.cues.length; SP.songEd.ws.setTime(4.25); document.getElementById('weCue').click(); await nap(100);
    const c = t.cues.find(x => Math.abs(x.t - 4.3) < 0.01); if (c) { reg('cue:' + c.id).setOptions({ start: 5.04 }); SP.songEd.onRegion(reg('cue:' + c.id)); }
    document.getElementById('weFadeIn').value = '1.5'; document.getElementById('weFadeIn').dispatchEvent(new Event('change'));
    Object.assign(out, { startAt: t.startAt, endAt: t.endAt, fadeIn: t.fadeIn, fadeOut: t.fadeOut, added: t.cues.length - n0, moved: c ? c.t : null, insp: [document.getElementById('iStart').value, document.getElementById('iFadeIn').value, document.getElementById('iFadeOut').value], listen: !document.getElementById('wePlay').disabled, dims: !!reg('cut-start') && !!reg('cut-end') });
    document.getElementById('dlgWave').close(); await nap(100);
    out.closed = !document.getElementById('dlgWave').open && !SP.songEd.ws;
    // the fades when it plays: GO fades it up from its start point; it fades away into its end point
    SP.cueNext(t.id); SP.go();
    for (let i = 0; i < 60 && SP.S.live.state !== 'playing'; i++) await nap(50);
    const g = () => Math.round(SP.active.fader.gain.value * 100) / 100;
    await nap(250); out.gStart = g();
    await nap(1700); out.gMid = g();
    // playing: the editor can be opened, but listening there is off (it would go out to the speakers)
    SP.songEd.open(t); await nap(700); out.listenPlaying = !document.getElementById('wePlay').disabled; out.note = document.getElementById('wePlayNote').textContent; document.getElementById('dlgWave').close(); await nap(100);
    SP.active.el.currentTime = d - 2.25; await nap(400); out.gTail = g(); out.tailAt = Math.round(SP.active.time * 10) / 10;
    SP.stopNow(false); await nap(200);
    Object.assign(t, keep); SP.renderInspector();
    return out;
  });
  ok(we.open && we.ids.includes('play') && we.ids.includes('fadein') && we.ids.includes('fadeout') && we.cueMarks === we.cues && we.canvas, `Edit on waveform opens the song editor with the part that plays, both fades and a mark per cue: ${JSON.stringify({ ids: we.ids, cues: we.cues })}`);
  ok(we.startAt === 1 && Math.abs(we.endAt - (8 - 1)) < 0.11 && we.fadeOut === 2.5 && we.fadeIn === 1.5 && we.dims, `dragging the edges sets Start at and End at, and the fade handles set the fades (typing one works too): ${JSON.stringify({ startAt: we.startAt, endAt: we.endAt, fadeIn: we.fadeIn, fadeOut: we.fadeOut })}`);
  ok(we.added === 1 && we.moved === 5, `"+ Cue here" adds a cue at the playhead, and dragging its flag moves it (to ${we.moved})`);
  ok(we.insp[0] === '0:01.0' && we.insp[1] === '1.5' && we.insp[2] === '2.5' && we.listen && we.closed, `the song details show the new values; listening works while nothing plays; Done closes it: ${JSON.stringify(we.insp)}`);
  ok(we.gStart < 0.6 && we.gMid > 0.95, `GO fades the song in over its fade-in time (level ${we.gStart} just after GO, ${we.gMid} after it)`);
  ok(we.gTail > 0.2 && we.gTail < 0.75, `it fades away over its fade-out time into its end point (level ${we.gTail} at ${we.tailAt} s, ending at 7 s)`);
  ok(!we.listenPlaying && /off while a song is playing/.test(we.note), 'while a song plays, listening in the song editor is off, so nothing extra goes out to the speakers');

  // A Stream Deck plugged straight in over USB (pretend decks: they record the reports the app sends)
  await sp(() => { SP.stopNow(false); SP.S.live.state = 'standby'; SP.cueNext(SP.S.show.tracks.filter(t => t.enabled)[1].id); window.__sd = SP.sdu.attachTest(0x0080); });
  // A slow computer can take several seconds to draw all 15 pictures, so wait for them rather than a fixed time.
  await waitFor(() => new Set(__sd.sent.map(r => r.d[1])).size >= 15, null, 20000).catch(() => {});
  const usb = await sp(() => ({ feats: __sd.feats.map(f => [f.id, f.d[0], f.d[1]]), keys: [...new Set(__sd.sent.map(r => r.d[1]))].length, hdr: __sd.sent[0].d.slice(0, 9), status: SP.sdu.status }));
  ok(JSON.stringify(usb.feats.slice(0, 2)) === '[[3,2,0],[3,8,70]]' && usb.keys === 15 && usb.hdr[0] === 7 && usb.hdr[7] === 0xff && usb.hdr[8] === 0xd8 && /connected over USB/.test(usb.status), `a Stream Deck MK.2 over USB is reset, set to 70% brightness and all 15 keys get their pictures (JPEG): ${JSON.stringify(usb)}`);
  await sp(() => __sd.keys([1])); await sleep(100); await sp(() => __sd.keys([])); // key 2: GO in the standard layout
  await waitFor(() => SP.S.live.state === 'playing', null, 5000).catch(() => {});
  ok(await sp(() => SP.S.live.state === 'playing'), 'its GO key (second key, top row) plays the song standing by');
  await sp(() => __sd.keys([4])); await sleep(150); await sp(() => __sd.keys([])); await sleep(500);
  ok(await sp(() => SP.S.live.state === 'playing'), 'a tap on its Stop key does nothing');
  await sp(() => __sd.keys([4])); await sleep(800); await sp(() => __sd.keys([])); await sleep(300);
  ok(await sp(() => SP.S.live.state !== 'playing'), 'holding its Stop key for half a second stops');
  await sp(() => SP.openSettings('playback')); await sleep(400);
  ok(await sp(() => document.querySelectorAll('#sdLayout select').length === 15 && document.querySelector('#sdLayout select').value === 'now') && await win.isVisible('#bSd'), 'Settings shows the 15 keys\' jobs, laid out like the keys');
  const usbN = await sp(() => __sd.sent.length);
  await win.selectOption('#sdLayout select[data-k="0"]', 'hot:2'); await sleep(900);
  ok(await sp(n => SP.S.settings.sdLayouts.mk2[0] === 'hot:2' && __sd.sent.slice(n).some(r => r.d[1] === 0), usbN), 'changing a key\'s job saves it and redraws that key');
  await win.click('#sdLayoutReset'); await sleep(300);
  ok(await sp(() => !SP.S.settings.sdLayouts.mk2), 'Standard layout puts it back');
  await win.keyboard.press('Escape'); await sleep(200);
  const mini = await sp(async () => { __sd.detach(); const d = SP.sdu.attachTest(0x0063); for (let i = 0; i < 200 && new Set(d.sent.map(x => x.d[4])).size < 6; i++) await new Promise(r => setTimeout(r, 100)); const r = { feats: d.feats.map(f => [f.id, f.d[0]]), len: d.sent[0] && d.sent[0].d.length, hdr: d.sent[0] && d.sent[0].d.slice(0, 5), bm: d.sent[0] && [d.sent[0].d[15], d.sent[0].d[16]], keys: [...new Set(d.sent.map(x => x.d[4]))].length }; d.detach(); return r; });
  ok(mini.feats[0][0] === 0x0b && mini.feats[1][0] === 0x05 && mini.len === 1023 && mini.hdr[0] === 1 && mini.bm[0] === 0x42 && mini.bm[1] === 0x4d && mini.keys === 6, `a Stream Deck Mini gets its own format (BMP pictures in 1 KB pages, keys numbered from 1): ${JSON.stringify(mini)}`);
  const plus = await sp(async () => { const d = SP.sdu.attachTest(0x0084); for (let i = 0; i < 200 && !d.sent.some(x => x.d[0] === 0x0c); i++) await new Promise(r => setTimeout(r, 100)); const m0 = +SP.S.settings.masterDb || 0; d.input([0x03, 0, 0, 0x01, 2, 0, 0, 0]); await new Promise(r => setTimeout(r, 300)); const strip = (d.sent.find(x => x.d[0] === 0x0c) || { d: [] }).d, r = { lcd: d.sent.some(x => x.d[0] === 0x0c), w: strip[5] | (strip[6] << 8), h: strip[7], d: (+SP.S.settings.masterDb || 0) - m0 }; SP.S.settings.masterDb = m0; SP.applySettings(); SP.syncMaster(); d.detach(); return r; });
  ok(plus.lcd && plus.w === 800 && plus.h === 100 && Math.abs(plus.d - 1) < 0.01, `a Stream Deck+ gets its whole touch strip drawn (${plus.w} x ${plus.h}), and turning dial 1 two clicks turns the master up 1 dB`);
  const neo = await sp(async () => {
    const d = SP.sdu.attachTest(0x009a);
    for (let i = 0; i < 200 && !d.sent.some(x => x.d[0] === 0x0b && x.d[2] === 1); i++) await new Promise(r => setTimeout(r, 100)); // until the info screen's last piece is sent
    const info = d.sent.filter(x => x.d[0] === 0x0b), snap = SP.sdSnapshot();
    const svg = SP.sdu.infoSvg(snap), clock = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const len = info.reduce((n, x) => n + (x.d[3] | (x.d[4] << 8)), 0), jpg = info.length ? info[0].d.slice(7, 9) : [];
    d.detach();
    return { n: info.length, last: info.length && info[info.length - 1].d[2] === 1, len, jpg, snapClock: snap.clock, clock, ends: snap.ends, hasEnds: svg.includes('SHOW ENDS') && svg.includes(snap.ends), hasTime: svg.includes(clock), off: SP.sdu.infoSvg(null).includes(clock) && !SP.sdu.infoSvg(null).includes('ENDS') };
  });
  ok(neo.n > 0 && neo.last && neo.len > 500 && neo.jpg[0] === 0xff && neo.jpg[1] === 0xd8, `a Stream Deck Neo gets a picture on its info screen (${neo.n} reports, ${neo.len} bytes of JPEG)`);
  ok(neo.snapClock === neo.clock && /\d:\d\d/.test(neo.ends) && neo.hasEnds && neo.hasTime && neo.off, `the Neo info screen shows the time (${neo.clock}) and when the show should end (${neo.ends}); with the deck switched off from the app it shows just the time`);
  // (The pretend deck has no report descriptor, so the lights' report isn't padded to the 31 bytes a real Neo pads it to.)
  const leds = await sp(async () => {
    const d = SP.sdu.attachTest(0x009a);
    for (let i = 0; i < 100 && !(d.feats.some(f => f.d[0] === 0x06 && f.d[1] === 8) && d.feats.some(f => f.d[0] === 0x06 && f.d[1] === 9)); i++) await new Promise(r => setTimeout(r, 100));
    const led = n => { const f = d.feats.filter(x => x.id === 0x03 && x.d[0] === 0x06 && x.d[1] === n).pop(); return f ? f.d.slice(2, 5) : null; };
    const want = SP.sdu.ledColours(SP.sdSnapshot());
    const C = (o, t) => SP.sdu.ledColours({ state: 'idle', ready: false, ...o }, t);
    d.detach();
    return { left: led(8), right: led(9), want, len: (d.feats.find(f => f.d[0] === 0x06) || { d: [] }).d.length,
      playing: C({ state: 'playing' })[0], waiting: C({ state: 'standby', ready: true })[0], paused: C({ state: 'paused' })[0], none: C({})[0], brk: C({ state: 'playing', intermission: true })[0],
      cueOn: C({ state: 'playing', cueSoon: true }, 0)[1], cueOff: C({ state: 'playing', cueSoon: true }, 500)[1], quiet: C({ state: 'playing' }, 0)[1], off: SP.sdu.ledColours(null) };
  });
  ok(leds.left && leds.right && JSON.stringify(leds.left) === JSON.stringify(leds.want[0]) && leds.len >= 5, `the Neo's two lights are set (left ${leds.left}, right ${leds.right}, as the show is now: ${JSON.stringify(leds.want)})`);
  ok(leds.playing.join() === '0,200,70' && leds.waiting.join() === '255,140,0' && leds.paused.join() === '255,140,0' && leds.none.join() === '220,0,0' && leds.brk.join() === '0,90,255',
    'Neo left light: green while a song plays, amber while one waits for GO or is paused, red with nothing to play, blue in an intermission');
  ok(leds.cueOn.join() === '255,200,0' && leds.cueOff.join() === '0,0,0' && leds.quiet.join() === '0,0,0' && leds.off.flat().every(v => v === 0),
    'Neo right light: flashes yellow just before a cue and is dark otherwise; both dark with the deck switched off');
  const soon = await sp(() => { const s = SP.sdSnapshot(); return 'cueSoon' in s && 'intermission' in s; });
  ok(soon, 'the Stream Deck snapshot says whether a cue is coming up and whether it\'s the intermission');
  // Models the open-source Stream Deck library (@elgato-stream-deck/webhid) brought in: each opens, gets a picture on
  // every key, and its keys and dials run the show.
  const more = await sp(async () => {
    const out = {};
    for (const [id, want] of [[0x00aa, 32], [0x00c6, 36], [0x00b9, 15], [0x00e4, 15], [0x00ba, 32], [0x00b8, 6], ['1b1c:2b18', 12]]) {
      const d = SP.sdu.attachTest(id); await d.opened;
      const keyOf = r => d.model.model === '6-module' ? r.d[4] - 1 : r.d[1];
      // every key's picture, and the strip or screen too where there is one (it's drawn after the keys)
      for (let i = 0; i < 300 && (new Set(d.sent.filter(r => r.d[0] === 7 || r.d[0] === 1).map(keyOf)).size < want || (d.model.lcd && !d.sent.some(r => r.d[0] === 0x0c))); i++) await new Promise(r => setTimeout(r, 100));
      out[id] = { name: d.model.name, keys: new Set(d.sent.filter(r => r.d[0] === 7 || r.d[0] === 1).map(keyOf)).size, lcd: d.sent.some(r => r.d[0] === 0x0c), grid: `${d.model.cols}x${d.model.rows}`, family: d.model.id };
      if (id === 0x00aa) { // Stream Deck Studio: dial 1 turns the master, the GO key (second on the top row) is found by its place
        const m0 = +SP.S.settings.masterDb || 0; d.input([0x03, 0, 0, 0x01, 2, 0]); await new Promise(r => setTimeout(r, 300));
        out[id].dial = (+SP.S.settings.masterDb || 0) - m0; SP.S.settings.masterDb = m0; SP.applySettings(); SP.syncMaster();
        out[id].go = SP.sdu.layoutOf(d.model)[1];
      }
      d.detach();
    }
    const snap = SP.sdSnapshot(), cnt = svg => (svg.match(/<rect width=/g) || []).length - 1;
    out.strips = { plus: cnt(SP.sdu.stripSvg(snap, 800, 100, 4)), plusxl: cnt(SP.sdu.stripSvg(snap, 1200, 100, 6)), xlNext: SP.sdu.stripSvg(snap, 1200, 100, 6).includes('NEXT'), galleon: SP.sdu.stripSvg(snap, 720, 384, 2) };
    out.galleonRows = (out.strips.galleon.match(/translate\([\d.]+,100\)/g) || []).length; delete out.strips.galleon;
    return out;
  });
  ok(more[0x00aa].keys === 32 && more[0x00aa].grid === '16x2' && Math.abs(more[0x00aa].dial - 1) < 0.01 && more[0x00aa].go === 'go', `a Stream Deck Studio gets all 32 keys drawn (16 x 2), and its first dial turns the master: ${JSON.stringify(more[0x00aa])}`);
  ok(more[0x00c6].keys === 36 && more[0x00c6].lcd && more[0x00c6].grid === '9x4', `a Stream Deck + XL gets all 36 keys and its touch strip drawn: ${JSON.stringify(more[0x00c6])}`);
  ok(more[0x00b9].keys === 15 && more[0x00b9].family === 'mk2' && more[0x00e4].keys === 15 && more[0x00ba].keys === 32 && more[0x00ba].family === 'xl' && more[0x00b8].keys === 6 && more[0x00b8].family === 'mini',
    `the Stream Deck Modules (6, 15, 15 scissor, 32) work and share the layouts of the decks with the same keys: ${JSON.stringify([more[0x00b8], more[0x00b9], more[0x00e4], more[0x00ba]])}`);
  ok(more['1b1c:2b18'].keys === 12 && more['1b1c:2b18'].lcd && more['1b1c:2b18'].grid === '3x4', `the Corsair Galleon K100 SD's 12 Stream Deck keys and its screen are drawn: ${JSON.stringify(more['1b1c:2b18'])}`);
  ok(more.strips.plus === 4 && more.strips.plusxl === 6 && more.strips.xlNext && more.galleonRows === 2, `the touch strip has a panel per dial (4 on the +, 6 on the + XL) and the Galleon's screen shows them two by two: ${JSON.stringify(more.strips)}`);
  ok(await sp(() => !SP.sdu.devices.length) && /No Stream Deck/.test(await sp(() => SP.sdu.status)), 'unplugging: the app says no Stream Deck is plugged in');


  { // a new fade in the middle of a fade curve (Restart, GO or Stop during a crossfade) mustn't throw
    const clash = await sp(async () => {
      const d = SP.decks.find(x => x !== SP.active) || SP.decks[0], out = [];
      for (const [a, b, gap] of [[['out', 3], [1, 0.12], 120], [['in', 2], [0, 0.04], 120], [['lin', 1.5], [0.5, 0], 120], [['out', 0.02], [0.2, 0.03], 0], [['in', 0.05], [0, 0.02], 1]]) {
        try { d.fade(0.8, a[1], a[0]); if (gap) await new Promise(r => setTimeout(r, gap)); d.fade(b[0], b[1]); out.push('ok'); } catch (e) { out.push(e.message); }
      }
      try { d.fade(0, 0); } catch (_) { /* leave the deck silent */ }
      return out;
    });
    ok(clash.every(x => x === 'ok'), `a fade started during another fade takes over cleanly (Restart / GO / Stop mid-crossfade): ${clash.join(' | ')}`);
  }
  { // the stream's progress lines are statistics, not errors: they mustn't fill the log (it ran for several minutes above)
    const dir = path.join(tmp, 'data', 'logs'), lines = fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').split('\n'));
    const prog = lines.filter(l => / stream (frame|size)=|stream .*speed=\s*[\d.]+x/.test(l));
    ok(prog.length === 0, `the stream's progress lines don't go into the log as errors (${prog.length}${prog.length ? ': ' + prog[0].slice(0, 120) : ''})`);
  }

  // Crash the page during a song: it reloads and carries on
  await sp(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Hip Hop Crew'); t.endAt = 0; SP.S.live.state = 'standby'; SP.stopNow(false); SP.cueNext(t.id); });
  await sleep(300);
  await sp(() => SP.go());
  await waitFor(() => SP.S.live.state === 'playing');
  await sleep(1500);
  const before = await sp(() => ({ id: SP.S.live.currentId, t: SP.active.time }));
  // End the page's process the way the system would in a real crash (Electron's forcefullyCrashRenderer can
  // leave the page frozen instead of crashed on Windows).
  const crashPid = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(w => /\/index\.html/.test(w.webContents.getURL())) || BrowserWindow.getAllWindows()[0]; const pid = w.webContents.getOSProcessId();
    globalThis.crashTest = { pid, at: Date.now() };
    w.webContents.once('render-process-gone', (_e, d) => { globalThis.crashTest.gone = d.reason; });
    w.webContents.once('did-start-loading', () => { globalThis.crashTest.reloadStarted = Date.now() - globalThis.crashTest.at; });
    w.webContents.once('did-finish-load', () => { globalThis.crashTest.reloadFinished = Date.now() - globalThis.crashTest.at; });
    setTimeout(() => { try { globalThis.crashTest.killed = process.kill(pid, 'SIGKILL'); } catch (e) { globalThis.crashTest.killError = e.message; w.webContents.forcefullyCrashRenderer(); } }, 50);
    return pid;
  });
  // Playwright can't follow a page through a crash, so ask the window directly from the main process.
  const inPage = js => Promise.race([app.evaluate(({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find(w => /\/index\.html/.test(w.webContents.getURL())) || BrowserWindow.getAllWindows()[0]).webContents.executeJavaScript(code), js).catch(() => null), sleep(5000).then(() => null)]); // a reloading page on a busy runner can take seconds to answer
  let afterCrash = null;
  for (const until = Date.now() + 150000; Date.now() < until;) {
    await sleep(250);
    afterCrash = await inPage('window.SP && SP.S.live.state === "playing" && SP.active ? { id: SP.S.live.currentId, t: SP.active.time, banner: !!document.querySelector(".banner[data-id=recovered]") } : null');
    if (afterCrash) break;
  }
  ok(afterCrash && afterCrash.id === before.id && afterCrash.t > before.t, `after a crash the page reloads and carries on (${before.t.toFixed(1)} s → ${afterCrash ? afterCrash.t.toFixed(1) : '?'} s)`);
  ok(afterCrash && afterCrash.banner, 'a banner says it carried on');
  if (!afterCrash) { // say why, so a failure on a build machine can be diagnosed
    const wd = JSON.stringify(await inPage('({ url: location.href, sp: !!window.SP, state: window.SP && SP.S.live.state, active: !!(window.SP && SP.active), banners: [...document.querySelectorAll(".banner")].map(b => b.dataset.id + ": " + b.textContent.slice(0, 80)) })'));
    console.log('  window:', wd); note('crash test, the page: ' + wd);
    const md = (JSON.stringify(await Promise.race([app.evaluate(({ BrowserWindow, app }) => ({
      windows: BrowserWindow.getAllWindows().map(w => ({ url: w.webContents.getURL(), crashed: w.webContents.isCrashed(), destroyed: w.isDestroyed(), loading: w.webContents.isLoading(), pid: w.webContents.getOSProcessId() })),
      procs: app.getAppMetrics().map(m => `${m.type}:${m.pid}`), crashTest: globalThis.crashTest })).catch(e => 'error ' + e.message), sleep(5000).then(() => 'no answer from the main process')])));
    console.log('  main process:', md); note('crash test, the main process: ' + md);
    try { const dir = path.join(tmp, 'data', 'logs'), tail = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').split('\n').slice(-25); console.log(tail.map(l => '  log: ' + l).join('\n')); note('crash test, the log: ' + tail.slice(-12).join(' | ')); } catch (_) {}
  }

  // Screenshot for the README
  const shots = process.env.SHOTS;
  if (shots) {
    await inPage(`(() => { const t = SP.S.show.tracks.find(t => t.dance === 'Hip Hop Crew'); t.cues = [{ id: 'x1', t: 3, type: 'light', text: 'LX 22 go' }, { id: 'x2', t: 7.5, type: 'prop', text: 'Crew strike chairs' }]; t.props = [{ id: 'q', text: 'Boombox DSR' }]; SP.S.selectedId = t.id; return 1; })()`);
    await sleep(1200);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await (BrowserWindow.getAllWindows().find(w => /\/index\.html/.test(w.webContents.getURL())) || BrowserWindow.getAllWindows()[0]).webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.join(shots, 'show-player.png'), Buffer.from(png, 'base64'));
  }

  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await app.evaluate(({ app }) => { app.forceQuit = true; });
  await Promise.race([app.close().catch(() => {}), sleep(15000)]); // never let closing hang the build
  wp.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} // Windows can keep a file locked a moment after closing
  process.exit(process.exitCode || 0);
})().catch(err => { console.error(err); note(err && err.stack || err); process.exit(1); });
