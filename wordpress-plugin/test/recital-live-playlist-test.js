// End to end: the studio builds the show on the website (Recital Live on the PHP stand-in for WordPress), the real
// Recital Show Player downloads it, then follows changes: the change banner, the review with a conflict, applying
// (desk sound settings and desk cues kept), sending cues back, show safety while a song plays, a download cut off
// and resumed, and a damaged file caught by its fingerprint.
// Needs php, ffmpeg and (on Linux) xvfb-run:   xvfb-run -a node wordpress-plugin/test/recital-live-playlist-test.js
const { _electron: electron } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');

const root = path.join(__dirname, '..', '..');
const KEY = 'listlistlistlistlistlistlistlist';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-pl-'));
  const db = path.join(tmp, 'db.json');
  fs.writeFileSync(db, JSON.stringify({ options: {}, posts: [{ ID: 1, post_type: 'recital_show', post_name: 'spring-2027', post_title: 'Spring Recital 2027', post_status: 'publish' }], meta: { 1: { _rl_key: KEY, _rl_crew_code: 'STAGE' } } }));
  const port = await new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const php = spawn('php', ['-d', 'display_errors=stderr', '-d', 'error_reporting=-1', '-d', 'post_max_size=64M', '-S', `127.0.0.1:${port}`, path.join(__dirname, 'recital-live-harness.php')], { env: { ...process.env, RL_DB: db, PHP_CLI_SERVER_WORKERS: '4' }, stdio: ['ignore', 'ignore', 'pipe'] });
  let phpLog = ''; php.stderr.on('data', d => { phpLog += d; });
  const base = `http://127.0.0.1:${port}`, api = base + '/wp-json/recital-live/v1';
  for (let i = 0; i < 50; i++) { try { if ((await fetch(api + '/ping')).ok) break; } catch (_) {} await sleep(100); }

  // The studio's music, put in the Media Library.
  const wav = (name, freq, secs) => { const f = path.join(tmp, name); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${secs}`, '-af', 'volume=6dB', f]); return f; };
  const media = async (file, name) => (await (await fetch(`${base}/__media?parent=1&name=${encodeURIComponent(name || path.basename(file))}`, { method: 'POST', body: fs.readFileSync(file) })).json()).id;
  const f1 = wav('01_Rise_Up.wav', 330, 20), f2 = wav('02_Hallelujah.wav', 410, 22), f3 = wav('03_Happy_Feet.wav', 490, 24), fHot = wav('Fanfare.wav', 880, 2), fLobby = wav('Preshow.wav', 220, 15);
  const id1 = await media(f1), id2 = await media(f2), id3 = await media(f3), idHot = await media(fHot), idLobby = await media(fLobby);
  const draftPost = d => fetch(`${api}/admin/shows/1/playlist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft: d }) }).then(r => r.json());
  const publish = () => fetch(`${api}/admin/shows/1/publish`, { method: 'POST' }).then(r => r.json());
  let draft = {
    show: { date: '2027-05-15', time: '18:00', doors: '17:30', venue: 'Riverside Theatre', notes: '' },
    items: [
      { id: 'w1', kind: 'track', title: 'Rise Up', dance: 'Senior Jazz', class: 'Jazz 4', transition: 'stop', props: ['2 chairs SL'], cues: [{ id: 'c1', t: 6, type: 'light', text: 'LX 12 go' }], file: id1 },
      { id: 'w2', kind: 'track', title: 'Hallelujah', dance: 'Senior Lyrical', class: 'Lyrical 3', transition: 'crossfade', xfade: 4, notes: 'Haze on', file: id2 },
      { id: 'b1', kind: 'break', minutes: 15, message: 'Snacks in the lobby' },
      { id: 'w3', kind: 'track', title: 'Happy Feet', dance: 'Tiny Tots Tap', class: 'Tap 1', file: id3 },
    ],
    lobby: [{ id: 'l1', title: 'Preshow mix', file: idLobby }],
    hots: [{ id: 'h1', label: 'Fanfare', color: 2, file: idHot }, null, null, null, null, null, null, null],
  };
  await draftPost(draft);
  let pub = await publish();
  ok(pub.rev === 1, 'the studio publishes version 1 on the website');

  const shows = path.join(tmp, 'shows');
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(root, 'show-player'), '--no-sandbox', `--user-data-dir=${path.join(tmp, 'p')}`], env: { ...process.env, SHOW_PLAYER_DATA: path.join(tmp, 'd'), SHOW_PLAYER_PL_DIR: shows, SHOW_PLAYER_NO_OPEN: '1' } });
  // the main window, not the startup splash (which can open first and then closes)
  const win = await (async a => { for (let i = 0; i < 300; i++) { const w = a.windows().find(p => /index\.html/.test(p.url())); if (w) return w; await new Promise(r => setTimeout(r, 100)); } return a.firstWindow(); })(app);
  const errs = []; win.on('pageerror', e => errs.push(e.message));
  await win.waitForFunction(() => window.SP);
  await win.evaluate(() => { window.confirm = () => true; });
  const code = Buffer.from(JSON.stringify({ url: base, show: 'spring-2027', key: KEY })).toString('base64');

  // 1. Get the show from the website.
  await win.click('#bWeb');
  await win.fill('#webCode', 'not a code');
  await win.click('#webLook');
  await win.locator('.web-err').waitFor();
  ok(/doesn't look like a connection code/.test(await win.textContent('.web-err')), 'a wrong connection code is caught before asking the website');
  await win.fill('#webCode', Buffer.from(JSON.stringify({ url: base, show: 'spring-2027', key: 'wrongwrongwrongwrongwrongwrong12' })).toString('base64'));
  await win.click('#webLook');
  await win.waitForFunction(() => /refused the desktop key/.test((document.querySelector('.web-err') || {}).textContent || ''));
  ok(true, 'a connection code with the wrong key says the website refused it');
  await win.fill('#webCode', code);
  await win.click('#webLook');
  await win.locator('#webPreview').waitFor({ timeout: 10000 });
  const SHOTS = process.env.SHOTS;
  if (SHOTS) await win.screenshot({ path: path.join(SHOTS, 'show-from-website-preview.png') });
  const prev = await win.textContent('#webPreview');
  ok(/Spring Recital 2027/.test(prev) && /3 songs/.test(prev) && /1 intermission/.test(prev) && /5 files/.test(prev) && /version 1/.test(prev) && prev.includes(shows), `the preview shows the show, its songs, files, version and folder (${prev.replace(/\s+/g, ' ').slice(0, 160)})`);
  await win.click('#webGet');
  await win.waitForFunction(() => SP.S.show.wp && SP.S.show.tracks.length === 3 && SP.S.filePath, null, { timeout: 30000 });
  let st = await win.evaluate(() => ({ name: SP.S.show.name, file: SP.S.filePath, rev: SP.S.show.wp.rev, info: SP.S.show.wp.info, tracks: SP.S.show.tracks.map(t => ({ id: t.id, title: t.title, dance: t.dance, cls: t.cls, path: t.path, tr: t.transition, xf: t.xfade, notes: t.notes, props: t.props.map(p => p.text), cues: t.cues.map(c => c.text) })), breaks: SP.S.show.breaks, hot: SP.S.show.hotCues[0] && { label: SP.S.show.hotCues[0].label, color: SP.S.show.hotCues[0].color, path: SP.S.show.hotCues[0].path }, filler: SP.S.show.filler.map(f => ({ title: f.title, path: f.path })), wpCode: SP.S.settings.wpCode }));
  ok(st.name === 'Spring Recital 2027' && st.rev === 1 && st.file.startsWith(path.join(shows, 'Spring Recital 2027')) && fs.existsSync(st.file), `the show is built and saved in its own folder (${st.file})`);
  ok(st.tracks.map(t => t.title).join('|') === 'Rise Up|Hallelujah|Happy Feet' && st.tracks[0].dance === 'Senior Jazz' && st.tracks[0].cls === 'Jazz 4' && st.tracks[1].tr === 'crossfade' && st.tracks[1].xf === 4 && st.tracks[1].notes === 'Haze on', 'songs come in with titles, dances, classes, transitions and notes');
  ok(st.tracks[0].props.join() === '2 chairs SL' && st.tracks[0].cues.join() === 'LX 12 go' && st.breaks.length === 1 && st.breaks[0].afterId === 'w2' && st.breaks[0].minutes === 15, 'props, cues and the intermission (after song 2) come in too');
  ok(st.hot && st.hot.label === 'Fanfare' && st.hot.color === 2 && st.filler.length === 1 && st.filler[0].title === 'Preshow mix', 'the hot sound and the lobby music come in');
  ok(st.tracks.every(t => fs.existsSync(t.path) && t.path.includes(path.join('Spring Recital 2027', 'Music'))) && sha(st.tracks[0].path) === sha(f1) && sha(st.hot.path) === sha(fHot), 'the music is downloaded into the show folder and matches the website byte for byte');
  ok(st.info.venue === 'Riverside Theatre' && st.wpCode === code, 'show details are kept, and phones get the same connection code');
  await win.waitForFunction(() => SP.queue() === 0, null, { timeout: 60000 });
  await win.click('#webClose');

  // 2. Changes on both sides.
  await win.evaluate(() => {
    const [a, b] = SP.S.show.tracks;
    a.trimDb = -3;                                     // desk sound: never touched by the website
    b.cues.push({ id: 'desk1', t: 9, type: 'spot', text: 'Spot 2 pick up' }); // a desk cue
    b.title = 'Hallelujah (desk name)';                // conflict with the website below
  });
  const f3b = wav('03_Happy_Feet_v2.wav', 520, 18), id3b = await media(f3b), f4 = wav('04_Finale.wav', 600, 16), id4 = await media(f4);
  draft = (await (await fetch(`${api}/admin/shows/1/playlist`)).json()).draft;
  const W = id => draft.items.find(i => i.id === id);
  W('w1').dance = 'Senior Jazz Company';
  W('w2').title = 'Hallelujah (website name)';
  W('w3').file = id3b;
  W('w1').cues.push({ id: 'c2', t: 14, type: 'sound', text: 'Thunder' });
  draft.items = [W('w1'), W('w3'), draft.items.find(i => i.kind === 'break'), W('w2'), { id: 'w4', kind: 'track', title: 'Finale', dance: 'Everyone', file: id4 }];
  await draftPost(draft);
  pub = await publish();
  ok(pub.rev === 2, `the studio publishes version 2 (${pub.changes.join('; ')})`);

  // The desk hears about it on the phones status reply.
  await win.evaluate(() => { SP.S.settings.wpOn = true; });
  await win.click('#bSettings'); await win.click('.set-tab[data-pane=phones]');
  await win.check('#sWpOn'); await win.click('#dlgSettings button[value=close]');
  await win.locator('.banner[data-id="web"]').waitFor({ timeout: 15000 });
  const bannerText = await win.textContent('.banner[data-id="web"]');
  ok(/changed \(version 2\)/.test(bannerText) && /Review/.test(bannerText), `a banner says the website show changed (${bannerText.slice(0, 140)})`);
  ok(await win.isVisible('#webDot'), 'the Website button shows a dot');
  ok(await win.evaluate(() => SP.S.show.tracks[0].dance === 'Senior Jazz'), 'nothing has changed by itself');
  await win.click('.banner[data-id="web"] button:has-text("Review")');
  await win.locator('#dlgWeb .web-list').waitFor({ timeout: 10000 });
  if (SHOTS) await win.screenshot({ path: path.join(SHOTS, 'show-from-website-review.png') });
  const rows = await win.$$eval('#dlgWeb .web-list > li', els => els.map(e => ({ text: e.innerText, conflict: e.classList.contains('conflict'), key: e.querySelector('input[type=checkbox]').dataset.key, on: e.querySelector('input[type=checkbox]').checked })));
  const row = k => rows.find(r => r.key === k) || {};
  ok(/Senior Jazz → Senior Jazz Company/.test(row('edit:w1').text), 'review: the dance change shows old → new');
  ok(row('edit:w2').conflict && /Hallelujah \(desk name\)/.test(row('edit:w2').text), 'review: the song title changed in both places is flagged, with the desk\'s version');
  ok(row('music:w3').on && row('add:w4').on && row('order').on && /Thunder/.test(row('cues:w1').text), 'review: new music, the added song, the new order and the new cue are all ticked');
  ok(!rows.some(r => /desk1|Spot 2/.test(r.text)), 'review: the desk\'s own cue isn\'t offered for removal');
  await win.check('input[name="wc-edit:w2"][value=mine]');
  await win.click('#webApply');
  await win.waitForFunction(() => SP.S.show.wp.rev === 2, null, { timeout: 30000 });
  st = await win.evaluate(() => SP.S.show.tracks.map(t => ({ id: t.id, title: t.title, dance: t.dance, trim: t.trimDb, path: t.path, cues: t.cues.map(c => c.text) })));
  ok(st.map(t => t.id).join() === 'w1,w3,w2,w4', `applied: the running order follows the website and the new song is in place (${st.map(t => t.id).join()})`);
  ok(st[0].dance === 'Senior Jazz Company' && st[0].trim === -3 && st[0].cues.join() === 'LX 12 go,Thunder', 'applied: the dance and the new cue changed; the desk\'s level for that song stayed');
  ok(st[2].title === 'Hallelujah (desk name)' && st[2].cues.includes('Spot 2 pick up'), 'applied: "Keep mine" kept the desk\'s title, and the desk\'s cue is still there');
  ok(fs.existsSync(st[1].path) && sha(st[1].path) === sha(f3b) && fs.existsSync(st[3].path) && sha(st[3].path) === sha(f4), `applied: the new music was downloaded first and checked (${st[1].path} ${st[3].path})`);
  const folder = path.dirname(await win.evaluate(() => SP.S.filePath));
  ok(fs.readdirSync(folder).some(n => /before website version 2/.test(n)), 'a copy of the show from before the changes is kept next to the show file');
  ok(await win.locator('.banner[data-id="web-done"]').filter({ hasText: 'Undo' }).count() === 1 && !(await win.isVisible('#webDot')), 'a banner offers Undo, and the dot is gone');
  ok(await win.evaluate(() => SP.S.show.breaks.length === 1 && SP.S.show.breaks[0].afterId === 'w3'), 'the intermission moved with the running order (now after Happy Feet)');

  // 3. Desk cues back to the website (the Website window is still open after applying).
  await win.evaluate(() => SP.openWeb());
  await win.locator('#webSendCues').waitFor();
  ok(/1 song/.test(await win.textContent('#webSendCues')), 'the Website window offers to send the cues changed here (1 song)');
  await win.click('#webSendCues');
  await win.waitForFunction(() => SP.S.show.wp.rev === 3, null, { timeout: 10000 });
  let doc = await (await fetch(`${api}/shows/spring-2027/playlist`, { headers: { 'X-Recital-Key': KEY } })).json();
  ok(doc.rev === 3 && doc.items.find(i => i.id === 'w2').cues.some(c => c.text === 'Spot 2 pick up' && c.t === 9) && doc.history[0].by === 'desk', 'the website now has the desk\'s cue, as version 3 "from the desk"');
  await win.evaluate(() => SP.webCheck(true));
  await sleep(500);
  ok(!(await win.locator('.banner[data-id="web"]').count()) && await win.evaluate(() => SP.S.show.wp.rev === 3 && SP.webCueChanges && Object.keys(SP.webCueChanges()).length === 0), 'no banner for the desk\'s own change, and nothing left to send');
  await win.click('#webClose');

  // 4. Show safety: a song is playing; the website replaces its music.
  await win.evaluate(() => { SP.cueNext('w1'); SP.go(); });
  await win.waitForFunction(() => SP.S.live.state === 'playing', null, { timeout: 10000 });
  const f1b = wav('01_Rise_Up_v2.wav', 300, 20), id1b = await media(f1b);
  draft = (await (await fetch(`${api}/admin/shows/1/playlist`)).json()).draft;
  draft.items.find(i => i.id === 'w1').file = id1b;
  draft.items.find(i => i.id === 'w4').notes = 'Everyone on stage';
  await draftPost(draft); pub = await publish();
  await win.evaluate(() => SP.webCheck(true));
  await win.locator('.banner[data-id="web"]').waitFor({ timeout: 10000 });
  await win.evaluate(() => SP.openWeb('review'));
  await win.locator('#dlgWeb .web-list').waitFor({ timeout: 10000 });
  const lockedMusic = await win.locator('input[data-key="music:w1"]').isDisabled();
  const noteOk = await win.locator('input[data-key="edit:w4"]').isChecked();
  ok(lockedMusic && noteOk && /Playing or standing by now/.test(await win.textContent('#dlgWeb .web-list')), 'while a song plays, new music for it is locked; other changes can still be applied');
  await win.click('#webApply');
  await win.waitForFunction(() => SP.S.show.wp.rev === 4, null, { timeout: 15000 });
  ok(await win.evaluate(() => SP.S.live.state === 'playing' && SP.active && SP.active.track.id === 'w1' && SP.S.show.tracks.find(t => t.id === 'w4').notes === 'Everyone on stage'), 'the music kept playing; the unlocked change was applied');
  await win.evaluate(() => SP.stopNow && SP.stopNow());
  await sleep(500);

  // 5. A download cut off part way resumes; a damaged file is caught.
  const big = wav('Lobby_long.wav', 250, 240), idBig = await media(big); // about 21 MB
  const fBad = wav('05_Encore.wav', 700, 12), idBad = await media(fBad);
  draft = (await (await fetch(`${api}/admin/shows/1/playlist`)).json()).draft;
  draft.lobby.push({ id: 'l2', title: 'Long lobby mix', file: idBig });
  draft.items.push({ id: 'w5', kind: 'track', title: 'Encore', file: idBad });
  await draftPost(draft); pub = await publish();
  // Damage the encore on the website after publishing (same size, different bytes).
  const badPath = path.join(tmp, 'uploads', 'media', '05_Encore.wav'); const bytes = fs.readFileSync(badPath); bytes[bytes.length - 10] ^= 0xff; fs.writeFileSync(badPath, bytes);
  fs.writeFileSync(path.join(tmp, 'slow'), '40');
  await win.evaluate(() => SP.openWeb('review'));
  await win.locator('#dlgWeb .web-list').waitFor({ timeout: 10000 });
  await win.click('#webApply');
  await win.waitForFunction(() => SP.web.prog && SP.web.prog.bytes > 3e6 && /Lobby_long/.test(SP.web.prog.name), null, { timeout: 60000 });
  ok(await win.isVisible('#webProg') && /Downloading/.test(await win.textContent('#webProg')), 'the download shows progress with the file name and size');
  await win.click('#webProg button:has-text("Cancel")');
  await win.waitForFunction(() => !SP.web.busy, null, { timeout: 20000 });
  const parts = fs.readdirSync(path.join(folder, 'Music')).filter(n => n.endsWith('.part'));
  ok(parts.length === 1 && fs.statSync(path.join(folder, 'Music', parts[0])).size > 1e6 && await win.evaluate(() => SP.S.show.wp.rev === 4), `Cancel stops it, nothing changes, and the part already downloaded is kept (${parts.join()})`);
  fs.rmSync(path.join(tmp, 'slow'));
  await win.evaluate(() => SP.openWeb('review'));
  await win.locator('#dlgWeb .web-list').waitFor({ timeout: 10000 });
  await win.click('#webApply');
  await win.waitForFunction(() => SP.S.show.wp.rev === 5, null, { timeout: 60000 });
  const ranges = fs.existsSync(path.join(tmp, 'ranges.log')) ? fs.readFileSync(path.join(tmp, 'ranges.log'), 'utf8') : '';
  const lobby = await win.evaluate(() => SP.S.show.filler.map(f => ({ title: f.title, path: f.path })));
  const long = lobby.find(f => f.title === 'Long lobby mix');
  ok(/Lobby_long\.wav bytes=[1-9]\d*-/.test(ranges) && long && sha(long.path) === sha(big), 'trying again carries on from where it stopped (a Range request) and the file checks out');
  const done = await win.textContent('.banner[data-id="web-done"]');
  ok(/couldn't be downloaded: 05_Encore\.wav/.test(done) && await win.evaluate(() => !SP.S.show.tracks.find(t => t.id === 'w5') || !SP.S.show.tracks.find(t => t.id === 'w5').path), `the damaged file is refused by its fingerprint and reported (${done.slice(0, 120)})`);
  ok(!fs.readdirSync(path.join(folder, 'Music')).some(n => /05_Encore/.test(n) && !n.endsWith('.part')), 'the damaged file is not kept in the show folder');

  // 6. Undo goes back to before the last applied version.
  if (await win.evaluate(() => document.getElementById('dlgWeb').open)) await win.click('#webClose');
  await win.click('.banner[data-id="web-done"] button:has-text("Undo")');
  await win.waitForFunction(() => SP.S.show.wp.rev === 4, null, { timeout: 10000 });
  ok(await win.evaluate(() => !SP.S.show.filler.some(f => f.title === 'Long lobby mix')), 'Undo puts the show back as it was before version 5');

  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await app.close();
  php.kill();
  const bad = phpLog.split('\n').filter(l => /Fatal|Warning|Notice|Deprecated/.test(l));
  ok(!bad.length, 'PHP printed no warnings' + (bad.length ? ': ' + bad.slice(0, 3).join(' | ') : ''));
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exit(1); });
