#!/usr/bin/env node
// Tests the phone app's page (www/, made by tools/build-www.js) in Chromium as a phone: 390 x 844, touch.
// Adds songs through the phone's file picker, reloads (everything must still be there), plays a show with GO,
// fade to next and stop, saves and opens the show, brings in a .dance file, holds a row for its menu, drags a row
// to a new place with a finger, checks the screens and the settings fit, and takes screenshots (SHOTS=folder).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const www = path.join(root, 'www');
const shots = process.env.SHOTS || '';
if (shots) fs.mkdirSync(shots, { recursive: true });
let pass = 0, fail = 0;
const ok = (cond, what, extra = '') => { if (cond) { pass++; console.log('PASS ' + what); } else { fail++; console.log('FAIL ' + what + (extra ? ' (' + extra + ')' : '')); } };

/* ---------- test files ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-test-'));
function wav(file, freq, secs) {
  const rate = 22050, n = rate * secs, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * 9000 * Math.min(1, i / 2000)), 44 + i * 2);
  fs.writeFileSync(file, b); return file;
}
// A tiny zip writer (stored and deflated entries), for a .dance file like the Choreography Workbook's.
function zip(file, entries) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xFFFFFFFF; for (const x of buf) c = crcT[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const locals = [], centrals = []; let off = 0;
  for (const [name, data, deflate] of entries) {
    const nm = Buffer.from(name), body = deflate ? zlib.deflateRawSync(data) : data, c = crc(data), method = deflate ? 8 : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(c, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(c, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, body); centrals.push(ch, nm); off += 30 + nm.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  fs.writeFileSync(file, Buffer.concat([...locals, cd, end])); return file;
}
const songs = [wav(path.join(tmp, 'Opening Number.wav'), 440, 14), wav(path.join(tmp, 'Senior Jazz.wav'), 550, 14), wav(path.join(tmp, 'Tiny Tap.wav'), 660, 14)];
const project = { app: 'choreo-workbook', project: { title: 'Junior Hip Hop', uid: 'dance-123', bpm: 120, offset: 0.5, phrase: 8, style: 'Hip Hop', sections: [{ name: 'Intro', start: 1 }, { name: 'Chorus', start: 2 }], formations: [{ name: 'V shape', at: 4 }], props: [{ name: '4 chairs' }], audio: { name: 'Hip Hop Mix.wav' } } };
const dance = zip(path.join(tmp, 'Junior Hip Hop.dance'), [['project.json', Buffer.from(JSON.stringify(project)), true], ['media/audio.wav', fs.readFileSync(wav(path.join(tmp, 'a.wav'), 330, 12)), false]]);

/* ---------- a web server for www/ ---------- */
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };
const server = http.createServer((req, res) => {
  const p = path.join(www, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(www) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-S938U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { const t = m.text(); if (m.type() === 'error' && !/Failed to load resource/.test(t)) errors.push(t); if (/\[show\].*(error|rejection)/i.test(t)) errors.push(t); });
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };
  const sp = (fn, arg) => page.evaluate(fn, arg);
  const ready = () => page.waitForFunction(() => window.SP && document.documentElement.classList.contains('booted'), null, { timeout: 20000 });
  const pickFiles = async (click, files) => { const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), click()]); await fc.setFiles(files); };
  const visible = sel => page.locator(sel).first().isVisible();
  const fits = sel => page.evaluate(s => { const el = document.querySelector(s); return el ? el.scrollWidth <= el.clientWidth + 1 : false; }, sel);

  try {
    await page.goto(url); await ready();
    ok(await page.evaluate(() => document.body.classList.contains('phone') && document.body.dataset.ph === 'show'), 'opens on the Show screen');
    ok(await page.evaluate(() => Engine.ctx.baseLatency > 0.1), 'Android gets a big sound buffer (no skips)', String(await page.evaluate(() => Engine.ctx.baseLatency)));
    ok(await visible('#bGo') && !(await visible('#plist')), 'only the Show screen is visible');
    ok(!(await visible('#bVideo')) && !(await visible('#bStream')) && !(await visible('#sysBox')), 'desktop-only buttons are hidden');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'nothing is wider than the phone');
    await shot('01-show-empty');

    // add songs
    await page.tap('.ph-tabs [data-ph="list"]');
    ok(await visible('#plist') && !(await visible('#bGo')), 'Playlist tab shows the playlist');
    await pickFiles(() => page.tap('#bAdd'), songs);
    await page.waitForFunction(() => SP.S.show.tracks.length === 3, null, { timeout: 10000 });
    ok(true, 'three songs added through the phone file picker');
    ok(await sp(() => SP.S.show.tracks.every(t => t.path.startsWith('phone:/'))), 'songs are kept in the phone storage');
    await page.waitForFunction(() => SP.queue() === 0 && SP.S.show.tracks.every(t => t.duration > 10), null, { timeout: 20000 });
    ok(true, 'loudness and length measured from the phone storage');
    await shot('02-playlist');

    // everything comes back after the app is closed and opened again
    await sp(() => SP.save());
    await page.reload(); await ready();
    await page.waitForFunction(() => SP.S.show.tracks.length === 3, null, { timeout: 10000 }).catch(() => {});
    ok(await sp(() => SP.S.show.tracks.length) === 3, 'the show is still there after reopening');
    const st = await sp(() => desk.statMedia(SP.S.show.tracks.map(t => t.path)));
    ok(st.every(x => x.exists && x.size > 1000), 'its music files are still there after reopening');
    ok(await sp(() => !SP.S.show.tracks.some(t => t.missing)), 'no song marked missing');

    // play the show
    await page.tap('.ph-tabs [data-ph="show"]');
    await page.tap('#bGo');
    await page.waitForFunction(() => SP.S.live.state === 'playing', null, { timeout: 8000 });
    ok(true, 'GO plays the first song');
    await page.waitForTimeout(1600);
    const pos = await sp(() => SP.active && SP.active.pos ? SP.active.pos() : (SP.decks && SP.decks[0] && SP.decks[0].pos ? SP.decks[0].pos() : -1));
    const elapsed = await page.textContent('#tElapsed');
    ok(elapsed !== '0:00' || pos > 1, 'the song is playing (time moves)', `elapsed ${elapsed}, pos ${pos}`);
    ok(await page.evaluate(() => document.body.classList.contains('ph-playing')), 'the Show tab shows the playing light');
    await shot('03-show-playing');
    const first = await sp(() => SP.S.live.currentId);
    await page.tap('#bFade');
    await page.waitForFunction(f => SP.S.live.currentId && SP.S.live.currentId !== f, first, { timeout: 12000 });
    ok(true, 'Fade to next moves to the second song');
    await page.tap('#bStop');
    await page.waitForFunction(() => SP.S.live.state !== 'playing', null, { timeout: 8000 });
    ok(true, 'Stop stops the music');

    // the desk and song screens
    await page.tap('.ph-tabs [data-ph="desk"]');
    ok(await visible('#meterCv') && await visible('#hots') && !(await visible('#inspBody')), 'Desk shows the level, hot sounds and pre-show music');
    ok(!(await visible('#chatBox')) && !(await visible('.phonebox')), 'Desk hides the WordPress phone parts');
    await shot('04-desk');
    await page.tap('.ph-tabs [data-ph="list"]');
    await page.tap('#plist .row >> nth=1');
    await page.tap('.ph-tabs [data-ph="song"]');
    ok(await visible('#inspBody') && !(await visible('#meterCv')), 'Song shows the selected song\'s details');
    ok(await fits('.col.right'), 'Song details fit the width');
    await shot('05-song');

    // hold a row for its menu
    await page.tap('.ph-tabs [data-ph="list"]');
    const cdp = await context.newCDPSession(page);
    const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const box = await page.locator('#plist .row').nth(0).boundingBox();
    await touch('touchStart', box.x + 60, box.y + box.height / 2); await page.waitForTimeout(650); await touch('touchEnd');
    await page.waitForTimeout(200);
    ok(await page.evaluate(() => { const c = document.querySelector('.ctx'); return !!c && !c.hidden; }), 'holding a row opens its menu');
    await shot('06-row-menu');
    await sp(() => SP.ctxClose && SP.ctxClose());

    // hold and drag the first row below the third
    const order0 = await sp(() => SP.S.show.tracks.map(t => t.name));
    const b0 = await page.locator('#plist .row').nth(0).boundingBox(), b2 = await page.locator('#plist .row').nth(2).boundingBox();
    const x = b0.x + 60;
    await touch('touchStart', x, b0.y + b0.height / 2); await page.waitForTimeout(600);
    for (let y = b0.y + b0.height / 2; y <= b2.y + b2.height - 4; y += 12) { await touch('touchMove', x, y); await page.waitForTimeout(16); }
    await touch('touchEnd'); await page.waitForTimeout(300);
    const order1 = await sp(() => SP.S.show.tracks.map(t => t.name));
    ok(order1[2] === order0[0] && order1[0] === order0[1], 'dragging a row with a finger moves it', order1.join(', '));

    // save, then open from the shows on this phone
    await sp(() => { SP.S.show.name = 'Spring Recital'; });
    await sp(() => SP.save(true));
    ok(await sp(async () => (await desk._phone.savedShows()).includes('Spring Recital')), 'Save keeps the show on the phone');
    await page.tap('#bOpen');
    await page.waitForSelector('.ph-sheet', { timeout: 5000 });
    ok(await page.isVisible('.ph-sheet >> text=Spring Recital'), 'Open lists the shows on this phone');
    await shot('07-open');
    await page.click('.ph-sheet .ph-list button');
    await page.waitForFunction(() => SP.S.show.name === 'Spring Recital' && SP.S.show.tracks.length === 3, null, { timeout: 8000 });
    ok(true, 'opening a saved show works');

    // a .recital file from the desktop app: songs found by file name
    const desktopShow = { app: 'recital-show-player', format: 1, show: { ...(await sp(() => JSON.parse(JSON.stringify(SP.S.show)))), id: 'desktop-show', name: 'From the laptop' } };
    desktopShow.show.tracks.forEach(t => { t.path = 'C:\\Shows\\Music\\' + t.name; });
    const recital = path.join(tmp, 'From the laptop.recital'); fs.writeFileSync(recital, JSON.stringify(desktopShow));
    await page.tap('#bOpen'); await page.waitForSelector('.ph-sheet');
    await pickFiles(() => page.click('.ph-sheet >> text=Open a .recital file'), [recital]);
    await page.waitForFunction(() => SP.S.show.name === 'From the laptop', null, { timeout: 8000 });
    ok(await sp(() => SP.S.show.tracks.every(t => t.path.startsWith('phone:/'))), 'a desktop .recital file finds its songs on the phone by name');

    // .dance from the Choreography Workbook
    await page.tap('.ph-tabs [data-ph="list"]');
    await pickFiles(() => page.tap('#bAdd'), [dance]);
    await page.waitForSelector('#dlgAsk[open]', { timeout: 5000 });
    await page.click('#askYes');
    await page.waitForFunction(() => SP.S.show.tracks.some(t => t.dance === 'Junior Hip Hop'), null, { timeout: 10000 });
    const jt = await sp(() => { const t = SP.S.show.tracks.find(x => x.dance === 'Junior Hip Hop'); return { cues: t.cues.length, props: t.props.map(p => p.text), uid: t.counts && t.counts.uid, path: t.path }; });
    ok(jt.cues === 3 && jt.props[0] === '4 chairs' && jt.uid === 'dance-123' && jt.path.startsWith('phone:/'), 'a .dance file brings its song, cues, props and counts', JSON.stringify(jt));

    // Add a .dance: the SI Dance Files folder first, then "Look elsewhere…"
    await page.tap('#bAddDance');
    await page.waitForSelector('dialog.si-files[open] .si-files-row', { timeout: 5000 });
    ok(await page.isVisible('dialog.si-files >> text=Junior Hip Hop'), 'Add a .dance lists the SI Dance Files folder first');
    ok(await page.evaluate(() => { const d = document.querySelector('dialog.si-files').getBoundingClientRect(); return d.width <= innerWidth + 1 && d.height <= innerHeight + 1; }), 'the .dance list fills the phone screen');
    await shot('07b-dance-folder');
    const nBefore = await sp(() => SP.S.show.tracks.length);
    await page.tap('dialog.si-files .si-files-row');
    await page.tap('dialog.si-files [data-a="open"]');
    await page.waitForSelector('#dlgAsk[open]', { timeout: 5000 }); await page.click('#askYes');
    await page.waitForTimeout(800);
    ok(await sp(() => SP.S.show.tracks.length) === nBefore, 'opening it from the folder updates the dance already in the show');
    await page.tap('#bAddDance');
    await page.waitForSelector('dialog.si-files[open]');
    const dance2 = zip(path.join(tmp, 'Senior Lyrical.dance'), [['project.json', Buffer.from(JSON.stringify({ ...project, project: { ...project.project, title: 'Senior Lyrical', uid: 'dance-456' } })), true], ['media/audio.wav', fs.readFileSync(wav(path.join(tmp, 'b.wav'), 370, 12)), false]]);
    await pickFiles(() => page.tap('dialog.si-files [data-a="browse"]'), [dance2]);
    await page.waitForSelector('#dlgAsk[open]', { timeout: 5000 }); await page.click('#askNo');
    await page.waitForFunction(() => SP.S.show.tracks.some(t => t.dance === 'Senior Lyrical'), null, { timeout: 10000 });
    ok(true, '"Look elsewhere…" opens the phone\'s file picker');
    await page.tap('#bAddDance');
    await page.waitForSelector('dialog.si-files[open] .si-files-row');
    ok(await page.isVisible('dialog.si-files >> text=Senior Lyrical'), 'a .dance from elsewhere is in the folder list next time');
    await page.tap('dialog.si-files [data-a="cancel"]');

    // settings fit the phone
    await page.tap('.ph-tabs [data-ph="show"]');
    await page.tap('#bSettings');
    await page.waitForSelector('#dlgSettings[open]');
    ok(await page.evaluate(() => { const d = document.getElementById('dlgSettings').getBoundingClientRect(); return d.width <= innerWidth + 1 && d.height <= innerHeight + 1; }), 'Settings fill the screen');
    ok(!(await visible('.set-tab[data-pane="stream"]')) && !(await visible('#sdBox')), 'Settings hide streaming and Stream Deck');
    await shot('08-settings');
    await page.evaluate(() => document.getElementById('dlgSettings').close());

    // show mode hides the Song tab and editing
    await sp(() => SP.setShowMode(true));
    await page.waitForTimeout(200);
    ok(!(await visible('.ph-tabs [data-ph="song"]')) && !(await visible('#bAdd')), 'Show mode hides the Song tab and editing');
    await shot('09-show-mode');
    await sp(() => SP.setShowMode(false));

    // help opens on the phone
    await page.tap('#bHelp');
    await page.waitForSelector('.ph-sheet iframe', { timeout: 5000 });
    ok(true, 'Help opens in a full-screen sheet');
    await page.click('.ph-sheet .ph-sheet-head .btn');

    // landscape
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(300);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'a phone on its side fits too');
    await shot('10-landscape');

    ok(!errors.length, 'no errors on the page', errors.slice(0, 5).join(' | '));
  } catch (err) {
    fail++; console.log('FAIL ' + (err && err.stack || err));
    await shot('zz-failure').catch(() => {});
  }
  await browser.close(); server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
