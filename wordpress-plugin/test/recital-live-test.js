// Tests the Recital Live plugin: the REST API from PROTOCOL.md and the phone page in a browser.
//   Local (PHP stand-in for WordPress):  node wordpress-plugin/test/recital-live-test.js
//   Real WordPress site (shows made by the workflow, see .github/workflows/recital-live-plugin.yml):
//     WP_URL=http://localhost:8888 RL_KEY=<spring-2027 desktop key> RL_DRAFT_KEY=<draft-show key> node wordpress-plugin/test/recital-live-test.js
// Screenshots: SHOTS=<folder> (also writes recital-live-phone.png to SHOT_FILE if set).
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');

const KEY = process.env.RL_KEY || 'k3yK3yk3yK3yk3yK3yk3yK3yk3yK3y12';
const DRAFT_KEY = process.env.RL_DRAFT_KEY || 'draftdraftdraftdraftdraftdraft12';
const SHOT_FILE = process.env.SHOT_FILE || '';
const SHOTS = process.env.SHOTS || '';

const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const program = {
  show: 'Spring Recital 2027',
  updated: 1767225600000,
  tracks: [
    { id: 't1', n: 1, title: 'Twinkle Toes', dance: 'Tiny Tots Ballet', class: 'Pre-Ballet', duration: 125, type: 'audio', transition: 'stop', notes: 'Bring the tiny tots from Room 2', cues: [{ t: 2, type: 'light', text: 'LX 3 go' }] },
    { id: 't2', n: 2, title: 'Shake It Off', dance: 'Junior Hip Hop', class: 'Hip Hop 1', duration: 150, type: 'audio', transition: 'stop' },
    { id: 't3', n: 3, title: 'Moon River', dance: 'Lyrical Duet', class: 'Lyrical 3', duration: 180, type: 'audio', transition: 'straight' },
    {
      id: 't4', n: 4, title: 'Rise Up', dance: 'Senior Jazz', class: 'Jazz 4', duration: 192.4, type: 'audio', transition: 'stop',
      notes: 'Teacher: Ms Kim — quote "test" \\ backslash', show_props: true, props: ['2 chairs SL', 'Red umbrella'],
      cues: [
        { t: 12, type: 'light', text: 'LX 14 go' },
        { t: 40, type: 'light', text: 'LX 22 go' },
        { t: 58.5, type: 'spot', text: 'Spot 1 pick up Ava DSL' },
        { t: 70, type: 'sound', text: 'Thunder SFX' },
        { t: 95, type: 'light', text: 'LX 23 go' },
        { t: 120, type: 'prop', text: 'Strike umbrella' },
        { t: 150, type: 'stage', text: 'Fly in star drop' },
        { t: 180, type: 'note', text: 'Bows' },
      ],
    },
    { id: 't5', n: 5, title: 'Hallelujah', dance: 'Senior Lyrical', class: 'Lyrical 5', duration: 210, type: 'audio', transition: 'crossfade', show_props: true, props: ['Bench CS'], cues: [{ t: 5, type: 'light', text: 'LX 30 go' }] },
    { id: 't6', n: 6, title: '<img src=x onerror="window.__xss=1">', dance: 'Finale & Bows <b>bold</b>', class: 'Everyone', duration: 240, type: 'audio', transition: 'stop' },
  ],
};

const playing = position => ({
  state: 'playing', sent_at: Date.now(), index: 3, track_id: 't4', position, duration: 192.4, rate: 1,
  show_remaining: 900, next_track_id: 't5',
  cue: { t: 40, type: 'light', text: 'LX 22 go' },
  next_cue: { t: 58.5, type: 'spot', text: 'Spot 1 pick up Ava DSL' },
  upcoming_cues: [{ t: 58.5, type: 'spot', text: 'Spot 1 pick up Ava DSL' }, { t: 70, type: 'sound', text: 'Thunder SFX' }, { t: 95, type: 'light', text: 'LX 23 go' }],
  props: ['2 chairs SL', 'Red umbrella'],
  message: 'Please silence your phones',
});

function freePort() {
  return new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}

async function startHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recital-live-'));
  const db = path.join(dir, 'db.json');
  const show = (ID, post_name, post_title, post_status = 'publish') => ({ ID, post_type: 'recital_show', post_name, post_title, post_status });
  fs.writeFileSync(db, JSON.stringify({
    options: {},
    posts: [
      show(1, 'spring-2027', 'Spring Recital 2027'),
      show(2, 'winter-2026', 'Winter Showcase 2026'),
      show(3, 'secret-show', 'Secret Rehearsal'),
      show(4, 'draft-show', 'Draft Show', 'draft'),
      { ID: 5, post_type: 'page', post_name: 'about', post_title: 'About', post_status: 'publish' },
    ],
    meta: {
      1: { _rl_key: KEY, _rl_crew_code: 'STAGE', _rl_listed: '1' },
      2: { _rl_key: 'winterwinterwinterwinterwinter12' },
      3: { _rl_key: 'secretsecretsecretsecretsecret12', _rl_listed: '0' },
      4: { _rl_key: DRAFT_KEY },
    },
  }));
  const port = await freePort();
  const php = spawn('php', ['-d', 'display_errors=stderr', '-d', 'error_reporting=-1', '-S', `127.0.0.1:${port}`, path.join(__dirname, 'recital-live-harness.php')], {
    env: { ...process.env, RL_DB: db, PHP_CLI_SERVER_WORKERS: '4' }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let log = ''; php.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + '/wp-json/recital-live/v1/ping'); if (r.ok) break; } catch (e) { /* not up yet */ }
    await sleep(100);
  }
  return { base, php, log: () => log, dir };
}

const api = base => base + '/wp-json/recital-live/v1';

async function post(base, slug, what, body, key = KEY) {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['X-Recital-Key'] = key;
  const r = await fetch(`${api(base)}/shows/${slug}/${what}`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  let json = null; try { json = await r.json(); } catch (e) { /* not JSON */ }
  return { status: r.status, json };
}
async function get(base, p, headers = {}) {
  const r = await fetch(api(base) + p, { headers });
  let json = null; try { json = await r.json(); } catch (e) { /* not JSON */ }
  return { status: r.status, json, headers: r.headers };
}

async function apiTests(base, harness) {
  const ping = await get(base, '/ping');
  ok(ping.status === 200 && ping.json.ok === true && ping.json.plugin === 'recital-live' && typeof ping.json.version === 'string' && typeof ping.json.server_now === 'number', 'GET /ping answers with ok, plugin, version and server_now');

  let r = await post(base, 'spring-2027', 'program', program, 'wrong-key-wrong-key-wrong-key-00');
  ok(r.status === 403 && r.json && r.json.code === 'recital_bad_key', 'POST program with the wrong key → 403 recital_bad_key');
  r = await post(base, 'spring-2027', 'status', playing(1), null);
  ok(r.status === 403 && r.json && r.json.code === 'recital_bad_key', 'POST status with no key → 403 recital_bad_key');
  r = await post(base, 'no-such-show', 'status', playing(1));
  ok(r.status === 404, 'POST to an unknown show → 404');
  r = await post(base, 'spring-2027', 'program', '[1,2,3]');
  ok(r.status === 400, 'POST program that is not a JSON object → 400');
  r = await post(base, 'spring-2027', 'program', 'not json at all');
  ok(r.status === 400, 'POST program that is not JSON → 400');
  r = await post(base, 'spring-2027', 'program', JSON.stringify({ show: 'x', pad: 'a'.repeat(530 * 1024) }));
  ok(r.status === 413, 'POST program over 512 KB → 413');

  r = await post(base, 'spring-2027', 'program', program);
  ok(r.status === 200 && r.json.ok === true && typeof r.json.server_now === 'number', 'POST program with the right key → ok + server_now');
  const before = Date.now();
  r = await post(base, 'spring-2027', 'status', playing(41.2));
  ok(r.status === 200 && r.json.ok === true && typeof r.json.server_now === 'number', 'POST status with the right key → ok + server_now');
  r = await post(base, 'draft-show', 'status', { state: 'idle' }, DRAFT_KEY);
  ok(r.status === 200, 'the desk can send to a show that is still a draft');

  const pub = await get(base, '/shows/spring-2027');
  const cc = pub.headers.get('cache-control') || '';
  ok(pub.status === 200 && /no-store/.test(cc), `GET show sends Cache-Control: no-store (${cc})`);
  ok(pub.json.show && pub.json.show.slug === 'spring-2027' && pub.json.show.title === 'Spring Recital 2027' && pub.json.show.has_code === true, 'GET show has show {slug, title, has_code}');
  ok(pub.json.crew === false, 'no crew code given → crew:false');
  const t4 = pub.json.program.tracks[3];
  ok(pub.json.program.tracks.length === 6 && t4.title === 'Rise Up' && !('cues' in t4) && !('props' in t4) && !('notes' in t4) && !('notes' in pub.json.program.tracks[0]), 'not crew: cues, props and notes are removed from every track');
  const s = pub.json.status;
  ok(s && s.state === 'playing' && !('cue' in s) && !('next_cue' in s) && !('upcoming_cues' in s) && !('props' in s) && s.message === 'Please silence your phones' && s.show_remaining === 900, 'not crew: cue, next_cue, upcoming_cues and props are removed from the status, the rest is kept');
  ok(typeof pub.json.received_at === 'number' && pub.json.received_at >= before - 5000 && pub.json.server_now >= pub.json.received_at, 'received_at is server time in ms, server_now is after it');

  const crew = await get(base, '/shows/spring-2027', { 'X-Recital-Code': ' stage ' });
  ok(crew.json.crew === true && crew.json.program.tracks[3].cues.length === 8 && crew.json.status.next_cue.text === 'Spot 1 pick up Ava DSL' && crew.json.status.props.length === 2, 'crew code in X-Recital-Code (any case, spaces trimmed) → crew:true with cues and props');
  ok(crew.json.program.tracks[3].notes === program.tracks[3].notes, 'quotes, dashes and backslashes in the program come back exactly');
  const crewQ = await get(base, '/shows/spring-2027?code=STAGE');
  ok(crewQ.json.crew === true && Array.isArray(crewQ.json.status.upcoming_cues), 'crew code as ?code= also works');
  const wrong = await get(base, '/shows/spring-2027', { 'X-Recital-Code': 'nope' });
  ok(wrong.json.crew === false && !('cues' in wrong.json.program.tracks[3]), 'wrong crew code → crew:false, no cues');
  const winter = await get(base, '/shows/winter-2026');
  ok(winter.status === 200 && winter.json.crew === true && winter.json.show.has_code === false && winter.json.program === null && winter.json.status === null && winter.json.received_at === null, 'show without a crew code: everyone is crew; nothing sent yet → program/status/received_at null');
  ok((await get(base, '/shows/draft-show')).status === 404, 'a draft show is not readable (404)');
  ok((await get(base, '/shows/nothing-here')).status === 404, 'unknown show → 404');

  const list = await get(base, '/shows');
  const slugs = (list.json.shows || []).map(x => x.slug);
  ok(list.status === 200 && slugs.includes('spring-2027') && slugs.includes('winter-2026') && !slugs.includes('secret-show') && !slugs.includes('draft-show'), `GET /shows lists listed, published shows only (${slugs.join(', ')})`);
  const sp = list.json.shows.find(x => x.slug === 'spring-2027');
  ok(sp && sp.title === 'Spring Recital 2027' && /\/recital\/spring-2027\/$/.test(sp.url), 'each listed show has {slug, title, url}');

  const pr = await fetch(base + '/?rest_route=/recital-live/v1/shows/spring-2027');
  ok(pr.status === 200 && (await pr.json()).show.slug === 'spring-2027', 'the API also works with ?rest_route= (sites without pretty permalinks)');

  // Manifest, service worker, pages
  const man = await fetch(base + '/recital/spring-2027/manifest.webmanifest');
  const mj = await man.json();
  ok(man.status === 200 && /manifest\+json/.test(man.headers.get('content-type')) && mj.name === 'Spring Recital 2027' && /\/recital\/spring-2027\/$/.test(mj.start_url) && /\/recital\/spring-2027\/$/.test(mj.scope) && mj.display === 'standalone', 'manifest: show name, start_url and scope /recital/{slug}/, standalone');
  const icon = mj.icons.find(i => i.sizes === '512x512');
  const ir = await fetch(new URL(icon.src, base));
  ok(ir.status === 200 && /png/.test(ir.headers.get('content-type')) && mj.icons.some(i => i.sizes === '192x192'), 'manifest icons (192 and 512 PNG) are served');
  const sw = await fetch(base + '/recital/sw.js');
  const swText = await sw.text();
  ok(sw.status === 200 && /javascript/.test(sw.headers.get('content-type')) && !swText.includes('__RL_') && swText.includes('app.js'), '/recital/sw.js is served with the page files filled in');
  const swFile = path.join(os.tmpdir(), `rl-sw-${process.pid}.js`); fs.writeFileSync(swFile, swText);
  let swOk = true; try { execFileSync(process.execPath, ['--check', swFile], { stdio: 'pipe' }); } catch (e) { swOk = false; } fs.unlinkSync(swFile);
  ok(swOk, 'the served service worker is valid JavaScript');
  const page = await fetch(base + '/recital/spring-2027/');
  const html = await page.text();
  ok(page.status === 200 && html.includes('<title>Spring Recital 2027</title>') && html.includes('manifest.webmanifest') && !html.includes('wp-content/themes'), '/recital/{slug}/ serves the standalone phone page');
  ok((await fetch(base + '/recital/nothing-here/')).status === 404, 'phone page for an unknown show → 404');
  if (harness) {
    ok((await fetch(base + '/?recital_show=spring-2027')).status === 200, '?recital_show=slug works without pretty permalinks');
    const fm = await fetch(base + '/?recital_manifest=spring-2027');
    ok(fm.status === 200 && (await fm.json()).name === 'Spring Recital 2027', '?recital_manifest=slug works');
    const fs2 = await fetch(base + '/?recital_sw=1');
    ok(fs2.status === 200 && (await fs2.text()).includes("'recital-live-'") && /javascript/.test(fs2.headers.get('content-type')), '?recital_sw=1 works');
    ok((await fetch(base + '/some-other-page/')).status === 404, 'other addresses are left to WordPress');

    const sc = await (await fetch(base + '/__shortcode?show=spring-2027')).text();
    ok(/<iframe class="recital-live-frame" src="http:\/\/127\.0\.0\.1:\d+\/recital\/spring-2027\/"[^>]*height:700px/.test(sc), '[recital_live show="spring-2027" height="700"] embeds the phone page');
    const adm = await (await fetch(base + '/__admin?id=1')).text();
    const code = (/id="rl_connection"[^>]*>([^<]+)</.exec(adm) || [])[1] || '';
    let decoded = {}; try { decoded = JSON.parse(Buffer.from(code, 'base64').toString('utf8')); } catch (e) { /* bad code */ }
    ok(decoded.url === base && decoded.show === 'spring-2027' && decoded.key === KEY, 'connection code is base64 of {url, show, key}');
    ok(/Last update from the desk<\/th>\s*<td>\d+ seconds? ago<\/td>/.test(adm) && adm.includes('href="' + base + '/recital/spring-2027/"'), 'settings box shows the phone link and "N seconds ago"');
    const adm2 = await (await fetch(base + '/__admin?id=2')).text();
    ok(/Last update from the desk<\/th>\s*<td>Never<\/td>/.test(adm2), 'settings box says "Never" before the desk has sent anything');
  }
}

async function pageTests(base) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const url = base + '/recital/spring-2027/';
  const text = sel => page.locator(sel).textContent();
  const secs = s => { const m = /(-?)(\d+):(\d\d)/.exec(s || ''); return m ? (+m[2] * 60 + +m[3]) : NaN; };

  // Clock correction: the status was sent 3 s before the phone opens the page.
  await post(base, 'spring-2027', 'status', playing(41.2));
  await sleep(3000);
  await page.goto(url);
  await page.locator('#nowDance').filter({ hasText: 'Senior Jazz' }).waitFor({ timeout: 10000 });
  const e0 = secs(await text('#elapsed'));
  ok(e0 >= 44 && e0 <= 47, `timers include how old the status is (elapsed ${await text('#elapsed')}, sent at 0:41 three seconds ago)`);
  ok((await text('#nowNum')) === '#4 of 6' && (await text('#nowTitle')) === 'Rise Up' && (await text('#nowClass')) === 'Jazz 4', 'NOW card: dance, track title, class, #4 of 6');
  ok((await text('#state')) === 'Playing', 'state label says Playing');
  const r0 = secs(await text('#remaining'));
  await sleep(2100);
  const e1 = secs(await text('#elapsed')), r1 = secs(await text('#remaining'));
  ok(e1 - e0 >= 1 && e1 - e0 <= 4 && r0 - r1 >= 1, `elapsed counts up and remaining counts down (${e0}→${e1}, ${r0}→${r1})`);
  ok((await text('#nextDance')) === 'Senior Lyrical' && (await text('#nextTitle')) === 'Hallelujah', 'UP NEXT shows the next dance and title');
  ok(/^\d+:\d\d$/.test(await text('#showLeft')) && secs(await text('#showLeft')) < 900, `whole show time left counts down (${await text('#showLeft')})`);
  ok((await text('#msgText')) === 'Please silence your phones' && await page.locator('#banner').isVisible(), 'message from the desk shows in the banner');
  ok((await text('#connText')) === 'Live', 'connection light says Live');
  ok(!(await page.locator('#cues').isVisible()) && !(await page.locator('#props').isVisible()), 'no crew code: cues and props are hidden');
  ok(await page.locator('#crewBox').isVisible() && (await text('#crewBox label')).includes('Crew? Enter the code'), 'crew code box is offered');
  const items = page.locator('#programList > li');
  ok(await items.count() === 6 && (await items.nth(3).getAttribute('class')) === 'current' && (await items.nth(0).getAttribute('class')) === 'done' && (await items.nth(5).getAttribute('class')) === null, 'running order: 6 numbers, current highlighted, finished ones dimmed');
  ok((await items.nth(3).locator('.dur').textContent()) === '3:12', 'running order shows durations');
  ok((await items.nth(5).locator('.pd').textContent()) === 'Finale & Bows <b>bold</b>' && (await page.evaluate(() => window.__xss)) === undefined && await page.locator('#programList img').count() === 0, 'text from the desk is shown as text, never as HTML');

  // Crew code
  await page.fill('#crewCode', 'wrong');
  await page.click('#crewForm button[type=submit]');
  await page.locator('#crewMsg').filter({ hasText: "isn't right" }).waitFor({ timeout: 5000 });
  ok(true, 'a wrong crew code says "That code isn\'t right"');
  await page.fill('#crewCode', 'Stage');
  await page.click('#crewForm button[type=submit]');
  await page.locator('#cues').waitFor({ state: 'visible', timeout: 5000 });
  ok(await page.locator('#props').isVisible() && await page.locator('#crewOn').isVisible(), 'the right crew code unlocks cues and props');
  ok((await page.evaluate(() => localStorage.getItem('recital-live-code:spring-2027'))) === 'Stage', 'crew code is remembered for this show');
  ok((await text('#cueNow .cue-text')) === 'LX 22 go' && (await page.locator('#cueNow').getAttribute('class')).includes('t-light'), 'current cue shows, colored by type');
  ok((await text('#cueNext')) === 'Spot 1 pick up Ava DSL' && /^in 0:1\d$/.test(await text('#cueIn')), `next cue with a countdown (${await text('#cueIn')})`);
  ok(await page.locator('#cueList li').count() >= 3, 'upcoming cues are listed');
  ok((await page.locator('#propsNow li').allTextContents()).join('|') === '2 chairs SL|Red umbrella' && (await page.locator('#propsNext li').allTextContents()).join('|') === 'Bench CS', 'props for this number and the next one');

  await page.click('#chips .chip[data-type="light"]');
  ok((await text('#cueNext')) === 'LX 23 go' && (await text('#cueNow .cue-text')) === 'LX 22 go' && (await page.locator('#cueList li.t-spot').count()) === 0, 'Lighting filter: only lighting cues');
  await page.click('#chips .chip[data-type="light"]');
  await page.click('#chips .chip[data-type="spot"]');
  ok((await text('#cueNext')) === 'Spot 1 pick up Ava DSL' && (await text('#cueNow .cue-text')) === 'No cue yet', 'Spots filter: only spot cues');
  ok((await page.evaluate(() => localStorage.getItem('recital-live-cue-types'))) === '["spot"]', 'cue filter is remembered');
  await page.reload();
  await page.locator('#cues').waitFor({ state: 'visible', timeout: 10000 });
  ok((await page.locator('#chips .chip[data-type="spot"]').getAttribute('aria-pressed')) === 'true' && (await text('#cueNext')) === 'Spot 1 pick up Ava DSL', 'after reloading, crew view and the Spots filter are still on');
  await page.click('#chips .chip[data-type="spot"]');

  // The number on now opens by itself; tapping another number opens that one too.
  const det = items.nth(3).locator('.details');
  ok(await det.isVisible() && (await det.textContent()).includes('Strike umbrella') && (await det.textContent()).includes('Red umbrella'), 'the number on now is opened in the running order, with its cues and props');
  await items.nth(4).locator('button').click();
  const det5 = items.nth(4).locator('.details');
  ok(await det5.isVisible() && (await det5.textContent()).includes('LX 30 go') && (await det5.textContent()).includes('Bench CS'), 'tapping a number in the running order shows its cues and props');

  // A cue passing while the phone watches: the current cue changes and flashes.
  await post(base, 'spring-2027', 'status', { ...playing(30), message: '' });
  await page.locator('#cueNow .cue-text').filter({ hasText: 'LX 14 go' }).waitFor({ timeout: 6000 });
  await post(base, 'spring-2027', 'status', { ...playing(39.5), message: '' });
  await page.locator('#cueNow .cue-text').filter({ hasText: 'LX 22 go' }).waitFor({ timeout: 6000 });
  ok((await page.locator('#cueNow').getAttribute('class')).includes('flash'), 'when the cue changes, the current cue flashes');
  ok(!(await page.locator('#banner').isVisible()), 'banner hides when there is no message');

  if (SHOT_FILE || SHOTS) {
    await post(base, 'spring-2027', 'status', playing(41.2));
    await page.reload();
    await page.locator('#cues').waitFor({ state: 'visible', timeout: 10000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(600);
    if (SHOT_FILE) {
      await page.screenshot({ path: SHOT_FILE });
      await page.screenshot({ path: SHOT_FILE.replace(/\.png$/, '-full.png'), fullPage: true });
    }
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'recital-live-phone.png') });
  }

  // Intermission with a countdown
  await post(base, 'spring-2027', 'status', { state: 'intermission', sent_at: Date.now(), index: 3, track_id: 't4', next_track_id: 't5', show_remaining: 1500, filler: { playing: true, title: 'Intermission mix' }, message: 'Intermission — 15 minutes', countdown_left: 900 });
  await page.locator('#state').filter({ hasText: 'Intermission' }).waitFor({ timeout: 6000 });
  const c0 = secs(await text('#countdown'));
  await sleep(1600);
  const c1 = secs(await text('#countdown'));
  ok((await text('#msgText')) === 'Intermission — 15 minutes' && c0 <= 900 && c0 >= 890 && c1 < c0, `intermission message and countdown (${c0}→${c1})`);
  ok((await text('#nowTitle')) === 'Playing: Intermission mix' && secs(await text('#showLeft')) === 1500, 'intermission: filler music shows, show time left holds still');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'recital-live-intermission.png') });

  await post(base, 'spring-2027', 'status', { state: 'ended', sent_at: Date.now(), index: 5 });
  await page.locator('#state').filter({ hasText: 'Show over' }).waitFor({ timeout: 6000 });
  ok(await items.nth(5).getAttribute('class') === 'done', 'show over: everything in the running order is dimmed');

  // Other shows menu
  const opts = await page.locator('#otherShows option').allTextContents();
  ok(await page.locator('#otherShows').isVisible() && opts.includes('Winter Showcase 2026') && !opts.includes('Secret Rehearsal') && !opts.includes('Spring Recital 2027'), `Other shows menu lists the other listed shows (${opts.join(', ')})`);
  await page.selectOption('#otherShows', { label: 'Winter Showcase 2026' });
  await page.waitForURL(/\/recital\/winter-2026\/$/, { timeout: 10000 });
  await page.locator('#emptyTitle').filter({ hasText: "The show hasn't started yet" }).waitFor({ timeout: 10000 });
  ok(await page.locator('#empty').isVisible() && !(await page.locator('#now').isVisible()) && (await text('#showTitle')) === 'Winter Showcase 2026', 'choosing another show opens it; with nothing sent yet it says "The show hasn\'t started yet"');
  ok(!(await page.locator('#crewBox').isVisible()), 'a show without a crew code asks for no code');

  // Offline: the service worker keeps the last update.
  const scheme = new URL(base);
  if (scheme.hostname === '127.0.0.1' || scheme.hostname === 'localhost' || scheme.protocol === 'https:') {
    await page.goto(url);
    await page.locator('#nowDance').filter({ hasText: "That's the show!" }).waitFor({ timeout: 10000 });
    let swReady = false;
    try { swReady = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise(r => setTimeout(() => r(false), 8000))])); } catch (e) { swReady = false; }
    ok(swReady, 'the service worker installs (scope ' + (await page.evaluate(() => navigator.serviceWorker.controller ? 'controlled' : 'not yet controlling')) + ')');
    await page.reload(); // now the page is controlled, so its data goes through the service worker
    await page.locator('#nowDance').filter({ hasText: "That's the show!" }).waitFor({ timeout: 10000 });
    await sleep(2500);
    await context.setOffline(true);
    await page.locator('#connText').filter({ hasText: 'Offline' }).waitFor({ timeout: 8000 });
    const offlineBanner = await page.locator('#offline').isVisible();
    ok(offlineBanner && (await text('#offline')).includes('Offline — showing the last update') && (await text('#nowDance')) === "That's the show!", 'offline: says "Offline — showing the last update" and keeps the last update on screen');
    await page.reload().catch(() => {});
    let shell = false;
    try { await page.locator('#showTitle').filter({ hasText: 'Spring Recital 2027' }).waitFor({ timeout: 8000 }); shell = true; } catch (e) { shell = false; }
    ok(shell, 'offline: the page itself still opens from the service worker cache');
    await context.setOffline(false);
  }

  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));

  // Landscape: what's playing on the left, the running order on the right, following the show. Always dark.
  {
    await post(base, 'spring-2027', 'program', { ...program, updated: Date.now() });
    await post(base, 'spring-2027', 'status', playing(30));
    const lctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
    const lp = await lctx.newPage();
    const lerr = []; lp.on('pageerror', e => lerr.push(e.message));
    await lp.goto(url);
    await lp.locator('#programList li.current .details').waitFor({ timeout: 10000 });
    await lp.waitForTimeout(2600); // the list scrolls smoothly once the page has settled
    const lay = await lp.evaluate(() => {
      const main = document.querySelector('main'), left = document.querySelector('.col-main').getBoundingClientRect(), right = document.querySelector('.col-list').getBoundingClientRect();
      const list = document.getElementById('programList'), cur = list.querySelector('li.current'), r = cur.getBoundingClientRect(), lr = list.getBoundingClientRect();
      return { grid: getComputedStyle(main).display === 'grid', sideBySide: right.left >= left.right - 1 && Math.abs(right.top - left.top) < 40, nowLeft: document.getElementById('now').getBoundingClientRect().right <= left.right + 1,
        curText: cur.textContent, inView: r.top >= lr.top - 1 && r.top < lr.bottom, gap: Math.round(r.top - document.getElementById('now').getBoundingClientRect().top), open: list.querySelectorAll('.details').length, bg: getComputedStyle(document.body).backgroundColor };
    });
    ok(lay.grid && lay.sideBySide && lay.nowLeft, 'landscape: two columns, what\'s playing on the left and the running order on the right');
    ok(/Rise Up/.test(lay.curText) && lay.inView && lay.open === 1, `landscape: the number on now is highlighted, opened with its details and scrolled into view (${lay.open} open)`);
    ok(Math.abs(lay.gap) <= 3, `landscape: the number on now lines up with the top of the Now box, so nobody has to scroll (${lay.gap} px apart)`);
    ok(lay.bg === 'rgb(13, 15, 20)', `the phone page stays dark even when the phone prefers light (${lay.bg})`);
    await post(base, 'spring-2027', 'status', { ...playing(2), index: 4, track_id: 't5', next_track_id: 't6', duration: 210 });
    await lp.waitForFunction(() => { const c = document.querySelector('#programList li.current'); return c && /Hallelujah/.test(c.textContent) && c.querySelector('.details'); }, null, { timeout: 15000 });
    const nxt = await lp.evaluate(() => [...document.querySelectorAll('#programList li')].filter(li => li.querySelector('.details')).map(li => li.querySelector('.pt, .pd').textContent));
    ok(nxt.length === 1, `landscape: when the song finishes it closes and the next one opens (${nxt.join(', ')})`);
    await lp.waitForTimeout(2600); // the list scrolls smoothly
    const gap2 = await lp.evaluate(() => Math.round(document.querySelector('#programList li.current').getBoundingClientRect().top - document.getElementById('now').getBoundingClientRect().top));
    ok(Math.abs(gap2) <= 3, `landscape: the next number lines up with the Now box too (${gap2} px apart)`);
    const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pp = await pctx.newPage();
    await pp.goto(url);
    await pp.locator('#programList li.current').waitFor({ timeout: 10000 });
    ok(await pp.evaluate(() => getComputedStyle(document.querySelector('main')).display === 'flex' && document.querySelector('.program').getBoundingClientRect().top > document.getElementById('now').getBoundingClientRect().bottom), 'portrait: one column, the running order below what\'s playing');
    ok(await pp.evaluate(() => { const y = id => document.getElementById(id).getBoundingClientRect().top; return y('now') < y('cues') && y('cues') < y('next'); }) || await pp.evaluate(() => { const a = document.getElementById('now'), c = document.getElementById('cues'), n = document.getElementById('next'); return !!(a.compareDocumentPosition(c) & 4) && !!(c.compareDocumentPosition(n) & 4); }), 'the Cues box sits under Now playing, above Up next');
    const cq = [{ t: 0, type: 'light', text: 'Full stage' }, { t: 40, type: 'spot', text: 'Spot on the soloist' }, { t: 90, type: 'sound', text: 'Stinger' }, { t: 120, type: 'stage', text: 'Bench off SL' }, { t: 150, type: 'light', text: 'Blackout' }];
    await post(base, 'spring-2027', 'status', { ...playing(30), cue: cq[0], next_cue: cq[1], upcoming_cues: cq.slice(1) });
    for (const [w, h] of [[1024, 552], [1280, 720]]) { // Fire tablets on their side, with the browser's bars showing
      const tctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      const tp = await tctx.newPage();
      await tp.goto(url);
      await tp.locator('#programList li.current').waitFor({ timeout: 10000 });
      await tp.fill('#crewCode', 'Stage'); await tp.locator('#crewForm button[type="submit"]').click(); await tp.locator('#cues:not([hidden])').waitFor({ timeout: 10000 });
      await tp.waitForTimeout(1500); if (process.env.SHOTS) await tp.screenshot({ path: process.env.SHOTS + '/tab-' + w + '.png', fullPage: true });
      const fit = await tp.evaluate(() => { const n = document.getElementById('next'), r = n.getBoundingClientRect(), c = document.getElementById('cues');
        return { bottom: Math.round(r.bottom), h: innerHeight, shown: !n.hidden && r.height > 40, cues: !c.hidden && c.getBoundingClientRect().height > 0, name: n.textContent.replace(/\s+/g, ' ').trim().slice(0, 60) }; });
      ok(fit.shown && fit.cues && fit.bottom <= fit.h, `tablet ${w}×${h} on its side: the whole Up next box fits on the screen${fit.cues ? " under the Cues box" : ""} (Up next ends at ${fit.bottom} of ${fit.h}: "${fit.name}")`);
      await tctx.close();
    }
    { // Battery, top right: a pretend battery, then a browser that doesn't share it (like an iPhone)
      const bctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await bctx.addInitScript(() => {
        const b = window.__batt = { level: 0.64, charging: false, l: {}, addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }, fire(t) { (this.l[t] || []).forEach(f => f()); } };
        Object.defineProperty(Navigator.prototype, 'getBattery', { configurable: true, value: () => Promise.resolve(b) });
      });
      const bp = await bctx.newPage(); const berr = []; bp.on('pageerror', e => berr.push(e.message));
      await bp.goto(url);
      await bp.locator('#batt:not([hidden])').waitFor({ timeout: 10000 });
      const look = () => bp.evaluate(() => { const b = document.getElementById('batt'), c = document.getElementById('conn').getBoundingClientRect(), r = b.getBoundingClientRect();
        return { text: document.getElementById('battText').textContent, cls: b.className, banner: !document.getElementById('battLow').hidden, right: r.left >= c.right - 1 && Math.abs((r.top + r.bottom) / 2 - (c.top + c.bottom) / 2) < 8, label: b.getAttribute('aria-label') }; });
      const set = (level, charging) => bp.evaluate(([l, c]) => { const b = window.__batt, ch = b.charging !== c; b.level = l; b.charging = c; b.fire('levelchange'); if (ch) b.fire('chargingchange'); }, [level, charging]);
      const b1 = await look();
      ok(b1.text === '64%' && b1.right && !/warn|low|charging/.test(b1.cls) && !b1.banner && b1.label === 'Battery 64%', `battery: the phone's battery shows top right, next to Live (${b1.text})`);
      await set(0.25, false); const b2 = await look();
      ok(/warn/.test(b2.cls) && !/low/.test(b2.cls) && !b2.banner, `battery: below 30% it turns amber (${b2.text})`);
      await set(0.10, false); const b3 = await look();
      ok(/low/.test(b3.cls) && b3.banner, `battery: below 15% it turns red and says to plug the phone in (${b3.text})`);
      await bp.click('#battLowOk'); await set(0.09, false); const b4 = await look();
      ok(!b4.banner && /low/.test(b4.cls), 'battery: OK hides the warning, and it doesn\'t come back while the battery keeps dropping');
      await set(0.09, true); const b5 = await look();
      ok(/charging/.test(b5.cls) && !/low|warn/.test(b5.cls) && !b5.banner && /charging/.test(b5.label), `battery: plugged in, it shows it's charging (${b5.label})`);
      ok(berr.length === 0, 'battery: no page errors' + (berr.length ? ': ' + berr.join(' | ') : ''));
      await bctx.close();
      const nctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await nctx.addInitScript(() => { delete Navigator.prototype.getBattery; });
      const np = await nctx.newPage(); await np.goto(url); await np.locator('#programList li').first().waitFor({ timeout: 10000 }); await np.waitForTimeout(500);
      ok(await np.evaluate(() => document.getElementById('batt').hidden && !navigator.getBattery), 'battery: on a browser that doesn\'t share it (like an iPhone) nothing shows');
      await nctx.close();
    }
    ok(lerr.length === 0, 'landscape: no page errors' + (lerr.length ? ': ' + lerr.join(' | ') : ''));
    await lctx.close(); await pctx.close();
  }
  await browser.close();
}

/* ---------- the playlist built on the website (show player pulls it) ---------- */

// A real WAV (a sine tone), so WordPress accepts it as music. 60 s mono is about 5 MB: three upload pieces.
function makeWav(seconds, freq = 440) {
  const rate = 44100, n = Math.round(seconds * rate), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * 8000), 44 + i * 2);
  return buf;
}
const sha256 = b => require('crypto').createHash('sha256').update(b).digest('hex');

async function playlistTests(base, harness) {
  // Signed-in requests: the stand-in lets everything through; a real site needs an application password.
  const auth = process.env.RL_ADMIN_AUTH ? { Authorization: 'Basic ' + Buffer.from(process.env.RL_ADMIN_AUTH).toString('base64') } : {};
  const showId = +(process.env.RL_SHOW_ID || 1);
  if (!harness && !process.env.RL_ADMIN_AUTH) { console.log('SKIP playlist tests (set RL_ADMIN_AUTH and RL_SHOW_ID for a real site)'); return; }
  const admin = async (p, opts = {}) => {
    const r = await fetch(api(base) + p, { ...opts, headers: { ...auth, ...(opts.headers || {}) } });
    let json = null; try { json = await r.json(); } catch (e) { /* not JSON */ }
    return { status: r.status, json };
  };
  const desk = async (p, opts = {}, key = KEY) => {
    const r = await fetch(api(base) + '/shows/spring-2027' + p, { ...opts, headers: { 'X-Recital-Key': key, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    let json = null; try { json = await r.json(); } catch (e) { /* not JSON */ }
    return { status: r.status, json };
  };

  let r = await desk('/playlist');
  ok(r.status === 404 && r.json && r.json.code === 'recital_no_playlist', 'GET playlist before anything is published → 404 recital_no_playlist');
  if (!harness) {
    const anon = await fetch(`${api(base)}/admin/shows/${showId}/playlist`);
    ok(anon.status === 401 || anon.status === 403, `the editor's playlist needs a signed-in user (${anon.status})`);
  }

  // Chunked upload: three pieces, one sent twice (409 says where to carry on), then it lands in the Media Library.
  const wav = makeWav(60), id = 'up' + Date.now() + 'abcdefgh', CH = 2 * 1024 * 1024;
  const piece = (offset, body, name = 'Rise_Up.wav', uid = id, total = wav.length) => admin(`/admin/upload?show=${showId}`, {
    method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream', 'X-RL-Upload': uid, 'X-RL-Offset': String(offset), 'X-RL-Total': String(total), 'X-RL-Name': encodeURIComponent(name) } });
  r = await piece(0, wav.subarray(0, CH));
  ok(r.status === 200 && r.json.received === CH, 'upload: the first 2 MB piece is kept');
  r = await piece(0, wav.subarray(0, CH));
  ok(r.status === 409 && r.json.received === CH, 'upload: a piece sent again gets 409 with how much the site has, so the browser carries on from there');
  r = await piece(CH, wav.subarray(CH, 2 * CH));
  r = await piece(2 * CH, wav.subarray(2 * CH));
  const up = r.json || {};
  ok(r.status === 200 && up.done === true && up.file && up.file.id > 0 && up.sha256 === sha256(wav), `upload: the last piece makes a Media Library file with the right fingerprint (#${up.file && up.file.id})`);
  r = await piece(0, Buffer.from('hello'), 'notes.txt', 'txt' + id, 5);
  ok(r.status === 415, 'upload: a file that isn\'t music or video is refused (415)');
  r = await piece(0, wav.subarray(0, 10), 'x.wav', 'bad id!');
  ok(r.status === 400, 'upload: a malformed upload id is refused (400)');
  const second = await piece(0, makeWav(2, 660), 'Fanfare.wav', 'fan' + id, makeWav(2, 660).length);
  const fanfare = second.json && second.json.file ? second.json.file.id : 0;

  // The draft, cleaned on the way in.
  const draft = {
    show: { date: '2027-05-15', time: '18:00', doors: '17:30', venue: 'Riverside Theatre', notes: 'Hand mic on stand' },
    items: [
      { id: 's1', kind: 'track', title: 'Rise Up', dance: 'Senior Jazz', class: 'Jazz 4', notes: 'Ms Kim', transition: 'crossfade', xfade: 4, props: ['2 chairs SL', ''], cues: [{ id: 'c1', t: 12, type: 'light', text: 'LX 14 go' }, { t: 5, type: 'bogus', text: 'House to half' }], file: up.file.id },
      { id: 'b1', kind: 'break', minutes: 15, message: 'Snacks in the lobby' },
      { id: 's2', kind: 'track', title: '<b>Moon</b> River', dance: 'Lyrical Duet', transition: 'sideways', file: 0 },
      { id: 's3', kind: 'track', title: 'Warm-up', enabled: false, file: 0 },
    ],
    lobby: [{ id: 'l1', title: 'Pre-show', file: fanfare }, { id: 'l2', title: 'no file' }],
    hots: [{ id: 'h1', label: 'Fanfare for the finale and bows', color: 9, file: fanfare }, null, null, null, null, null, null, null, { label: 'ninth', file: fanfare }],
  };
  r = await admin(`/admin/shows/${showId}/playlist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft }) });
  const d = r.json && r.json.draft;
  ok(r.status === 200 && d && d.items.length === 4 && r.json.dirty === true && r.json.rev === 0, 'saving the draft keeps 4 items and says it isn\'t published');
  ok(d.items[0].cues.length === 2 && d.items[0].cues[0].t === 5 && d.items[0].cues[0].type === 'note' && d.items[0].cues[0].id && d.items[0].props.join('|') === '2 chairs SL', 'cues are sorted by time, get ids, an unknown cue type becomes a note; empty props are dropped');
  ok(d.items[2].title === 'Moon River' && d.items[2].transition === 'stop' && d.items[3].enabled === false, 'tags are stripped, an unknown transition becomes "wait for GO", "not in the show" is kept');
  ok(d.lobby.length === 1 && d.hots.length === 8 && d.hots[0].label.length === 24 && d.hots[0].color === 6, 'lobby music without a file is dropped; 8 hot sounds; label cut to 24 characters; colour kept in range');
  ok(r.json.files[String(up.file.id)] && r.json.files[String(up.file.id)].name.endsWith('.wav'), 'the editor gets the file names it needs');

  // Publish.
  r = await admin(`/admin/shows/${showId}/publish`, { method: 'POST' });
  ok(r.status === 200 && r.json.rev === 1 && r.json.changes[0] === 'First version: 2 songs' && r.json.warnings.length === 1 && /#2 Moon River.*no music/.test(r.json.warnings[0]), `publish: version 1, "First version: 2 songs", warns that #2 has no music (${JSON.stringify(r.json.warnings)})`);
  r = await desk('/playlist', {}, 'wrong-key-wrong-key-wrong-key-00');
  ok(r.status === 403, 'GET playlist with the wrong key → 403');
  r = await desk('/playlist?have=1');
  const doc = r.json || {};
  const f = doc.files && doc.files[String(up.file.id)];
  ok(r.status === 200 && doc.v === 1 && doc.rev === 1 && doc.show.title === 'Spring Recital 2027' && doc.show.venue === 'Riverside Theatre' && doc.items.length === 4, 'GET playlist with the key: version 1 with the show details and 4 items');
  ok(f && f.size === wav.length && f.sha256 === sha256(wav) && /^https?:/.test(f.url) && f.mime.startsWith('audio/'), 'the file list has size, SHA-256, address and type for each file');
  ok(doc.history && doc.history[0].rev === 1 && doc.history[0].by === 'website', 'the publish history rides along');
  if (f) {
    const dl = Buffer.from(await (await fetch(f.url)).arrayBuffer());
    ok(sha256(dl) === f.sha256, 'downloading the file gives the same fingerprint');
    const part = await fetch(f.url, { headers: { Range: 'bytes=100-199' } });
    ok(part.status === 206 && Buffer.from(await part.arrayBuffer()).length === 100, 'the file can be fetched in parts (Range), so a download can resume');
  }
  r = await post(base, 'spring-2027', 'status', { state: 'idle', sent_at: Date.now() });
  ok(r.json && r.json.playlist_rev === 1, 'the status reply tells the desk the playlist version (playlist_rev 1)');
  if (harness) {
    // Crew phones can listen to the published music; nobody else gets the addresses.
    const pub = await get(base, '/shows/spring-2027');
    const crew = await get(base, '/shows/spring-2027?code=STAGE');
    const pageHtml = await (await fetch(base + '/recital/spring-2027/')).text();
    const fastUrl = (JSON.parse((/<script[^>]*id="rl-config"[^>]*>([\s\S]*?)<\/script>/.exec(pageHtml) || [0, '{}'])[1]).fast) || '';
    const fast = fastUrl ? await fetch(new URL(fastUrl, base)).then(x => x.ok ? x.text() : '').catch(() => '') : '';
    ok(pub.json && pub.json.songs === undefined && fast.length > 0 && !/"songs"/.test(fast), `phone: without the crew code there are no songs to play (not in the reply, not in the public file: ${fast.length} bytes checked)`);
    const sg = crew.json && crew.json.songs;
    ok(Array.isArray(sg) && sg.length === 1 && sg[0].id === 's1' && sg[0].n === 1 && sg[0].url === f.url && (sg[0].length === null || Math.round(sg[0].length) === 60), `phone: with the crew code, the songs in the show that have music come with their address (and length, when the site could measure it) (${JSON.stringify(sg)})`);
    // The phone page: a play button on the song with music, it plays, and pressing it again stops.
    await post(base, 'spring-2027', 'program', { ...program, updated: Date.now(), tracks: [{ id: 's1', n: 1, title: 'Rise Up', dance: 'Senior Jazz', duration: 60, type: 'audio', transition: 'stop' }, { id: 't2', n: 2, title: 'Shake It Off', dance: 'Junior Hip Hop', duration: 150, type: 'audio', transition: 'stop' }] });
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
    const pg = await ctx.newPage();
    const perr = []; pg.on('pageerror', e => perr.push(e.message));
    await pg.goto(base + '/recital/spring-2027/');
    await pg.locator('#programList li').first().waitFor({ timeout: 10000 });
    ok(await pg.locator('#programList .play').count() === 0, 'phone: no play buttons before the crew code is typed');
    await pg.fill('#crewCode', 'Stage');
    await pg.locator('#crewForm button[type="submit"], #crewForm button').first().click();
    await pg.locator('#programList .play').first().waitFor({ timeout: 10000 });
    ok(await pg.locator('#programList .play').count() === 1, 'phone: with the crew code, the song with music on the website gets a play button (only that one)');
    await pg.locator('#programList .play').click();
    // a slow machine can take a moment to start the audio: wait until the time moves (up to 8 s)
    await pg.waitForFunction(() => /^0:0[1-9] \/ /.test((document.querySelector('.song-time') || {}).textContent || ''), null, { timeout: 8000 }).catch(() => {});
    const t1 = await pg.locator('.song-time').textContent();
    ok(await pg.locator('#programList .play.on').count() === 1 && /^0:0[1-9] \/ 1:00$/.test(t1), `phone: pressing ▶ plays the song, with a bar and the time (${t1})`);
    if (process.env.SHOTS) await pg.screenshot({ path: path.join(process.env.SHOTS, 'recital-live-phone-listen.png') });
    const tb = await pg.locator('.song-track').boundingBox();
    await pg.mouse.click(tb.x + tb.width * 0.5, tb.y + tb.height / 2); await pg.waitForTimeout(300);
    const t2 = await pg.locator('.song-time').textContent();
    ok(/^0:(29|3\d) \/ 1:00$/.test(t2), `phone: tapping the middle of the bar jumps to the middle (${t2})`);
    await pg.locator('#programList .play').click(); await pg.waitForTimeout(200);
    ok(await pg.locator('.song-bar').count() === 0 && await pg.locator('#programList .play.on').count() === 0, 'phone: pressing it again stops the song');
    await pg.locator('#programList .play').click(); await pg.waitForTimeout(500);
    await pg.click('#crewForget'); await pg.waitForTimeout(800);
    ok(await pg.locator('#programList .play').count() === 0 && await pg.locator('.song-bar').count() === 0, 'phone: turning crew view off stops the music and takes the play buttons away');
    ok(perr.length === 0, 'phone: no page errors while listening' + (perr.length ? ': ' + perr.join(' | ') : ''));
    await browser.close();
    await post(base, 'spring-2027', 'program', program);
  }
  r = await admin(`/admin/shows/${showId}/playlist`);
  ok(r.json && r.json.dirty === false && r.json.synced_rev === 1, 'after publishing there are no unpublished changes, and the editor knows the desk has version 1');
  r = await admin(`/admin/shows/${showId}/publish`, { method: 'POST' });
  ok(r.json && r.json.nothing === true && r.json.rev === 1, 'publishing again with no changes makes no new version');

  // Second version: reorder, rename, new cue, remove a song, new music.
  const d2 = JSON.parse(JSON.stringify(d));
  d2.items = [d2.items[2], d2.items[1], d2.items[0]];
  d2.items[2].cues.push({ id: 'c9', t: 40, type: 'spot', text: 'Spot 1 pick up' });
  d2.items[0].title = 'Moon River (reprise)';
  d2.items[0].file = fanfare;
  r = await admin(`/admin/shows/${showId}/publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft: d2 }) });
  const ch = (r.json && r.json.changes) || [];
  ok(r.json && r.json.rev === 2 && ch.some(c => /New music for #1 Moon River \(reprise\)/.test(c)) && ch.some(c => /Changed #2 Rise Up.*cues/.test(c)) && ch.some(c => /Removed Warm-up/.test(c)) && ch.includes('Running order changed'), `publish version 2 lists new music, changed cues, the removed song and the new order (${ch.join('; ')})`);

  // Cues from the desk.
  r = await desk('/playlist/cues', { method: 'POST', body: JSON.stringify({ rev: 1, items: { s1: [] } }) });
  ok(r.status === 409 && r.json.code === 'recital_old_rev' && r.json.rev === 2, 'desk cues based on an old version → 409, so the desk never overwrites changes it hasn\'t seen');
  r = await desk('/playlist/cues', { method: 'POST', body: JSON.stringify({ rev: 2, items: { s1: [{ id: 'c1', t: 12, type: 'light', text: 'LX 14 go' }, { id: 'k1', t: 30, type: 'sound', text: 'Thunder' }] } }) }, 'wrong-key-wrong-key-wrong-key-00');
  ok(r.status === 403, 'desk cues with the wrong key → 403');
  // The studio is editing the cues of s2 (not published yet); the desk sends cues for s1 and s2.
  const d3 = (await admin(`/admin/shows/${showId}/playlist`)).json.draft;
  d3.items.find(x => x.id === 's2').cues = [{ id: 'mine', t: 1, type: 'note', text: 'studio edit' }];
  await admin(`/admin/shows/${showId}/playlist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft: d3 }) });
  r = await desk('/playlist/cues', { method: 'POST', body: JSON.stringify({ rev: 2, items: { s1: [{ id: 'c1', t: 12, type: 'light', text: 'LX 14 go' }, { id: 'k1', t: 30, type: 'sound', text: 'Thunder' }], s2: [{ id: 'dk', t: 2, type: 'light', text: 'desk' }] } }) });
  ok(r.status === 200 && r.json.rev === 3 && r.json.changed.length === 2 && r.json.kept.join() === 's2', 'desk cues make version 3; the studio\'s unpublished cue edits on another song are kept');
  r = await admin(`/admin/shows/${showId}/playlist`);
  const s1 = r.json.draft.items.find(x => x.id === 's1'), s2 = r.json.draft.items.find(x => x.id === 's2');
  ok(s1.cues.some(c => c.text === 'Thunder') && s2.cues[0].text === 'studio edit' && r.json.history[0].by === 'desk' && r.json.synced_rev === 3, 'the draft gets the desk\'s cues where the studio hadn\'t changed them; history says "from the desk"');
  r = await desk('/playlist');
  ok(r.json.rev === 3 && r.json.items.find(x => x.id === 's1').cues.length === 2 && r.json.items.find(x => x.id === 's2').cues[0].text === 'desk', 'the published playlist has the desk\'s cues');
  return { showId, wavFileId: up.file.id };
}

async function editorTests(base) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  const stateOf = async () => (await (await fetch(`${api(base)}/admin/shows/2/playlist`)).json());
  await page.goto(base + '/__admin?id=2');
  await page.locator('#rl-pl .rl-status').waitFor();
  ok(await page.locator('.rl-pub').filter({ hasText: 'Not published yet' }).isVisible(), 'editor: a new show says "Not published yet"');

  // Add a song by typing, then music by upload (5 MB, three pieces, with a progress bar).
  await page.click('[data-a="add-song"]');
  await page.keyboard.type('Shake It Off');
  await page.locator('.rl-save').filter({ hasText: 'Draft saved' }).waitFor({ timeout: 8000 });
  let s = await stateOf();
  ok(s.draft.items.length === 1 && s.draft.items[0].title === 'Shake It Off', 'editor: typing a song title saves the draft by itself');
  const wavPath = path.join(os.tmpdir(), '02_Twinkle_Toes.wav'); fs.writeFileSync(wavPath, makeWav(60, 520));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-a="add-songs"]')]);
  await chooser.setFiles(wavPath);
  let sawBar = false;
  try { await page.locator('.rl-up-txt').first().waitFor({ timeout: 3000 }); sawBar = true; } catch (e) { sawBar = false; }
  await page.locator('.rl-track .rl-fname').filter({ hasText: '02_Twinkle_Toes' }).waitFor({ timeout: 20000 });
  await page.locator('.rl-save').filter({ hasText: 'Draft saved' }).waitFor({ timeout: 8000 });
  s = await stateOf();
  const tw = s.draft.items.find(x => x.title === 'Twinkle Toes');
  ok(sawBar && tw && tw.file > 0, 'editor: "Add songs…" uploads in pieces with a progress bar and makes a song named from the file ("Twinkle Toes")');

  // Listening: play the uploaded music to check it's the right song, jump with the bar, then stop.
  const twRow = page.locator('.rl-track').filter({ has: page.locator('.rl-fname', { hasText: '02_Twinkle_Toes' }) });
  await twRow.locator('[data-a="play"]').click();
  await page.locator('.rl-pv-time').filter({ hasText: '/ 1:00' }).waitFor({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const pv = await page.evaluate(() => ({ pressed: document.querySelector('[data-a="play"].rl-on') ? document.querySelector('[data-a="play"].rl-on').getAttribute('aria-pressed') : null, time: (document.querySelector('.rl-pv-time') || {}).textContent || '', fill: parseFloat((document.querySelector('.rl-pv-fill') || { style: {} }).style.width) || 0 }));
  ok(pv.pressed === 'true' && /^0:0[1-9] \/ 1:00$/.test(pv.time) && pv.fill > 0, `editor: the play button plays the uploaded song so the teacher can check it (${pv.time}, bar ${pv.fill.toFixed(1)}%)`);
  const bar = await page.locator('.rl-pv-bar').boundingBox();
  await page.mouse.click(bar.x + bar.width * 0.5, bar.y + bar.height / 2); await page.waitForTimeout(300);
  const jumped = await page.locator('.rl-pv-time').textContent();
  ok(/^0:(29|3\d) \/ 1:00$/.test(jumped), `editor: clicking the middle of the bar jumps to the middle of the song (${jumped})`);
  await twRow.locator('[data-a="play"]').click(); await page.waitForTimeout(200);
  ok(await page.locator('.rl-pv').count() === 0 && await twRow.locator('[data-a="play"][aria-pressed="false"]').count() === 1, 'editor: pressing it again stops the music');

  // Intermission, reorder, cue.
  await page.click('[data-a="add-break"]');
  await page.locator('.rl-row').nth(0).locator('[data-a="down"]').click();
  s = await (async () => { await page.locator('.rl-save').filter({ hasText: 'Draft saved' }).waitFor({ timeout: 8000 }); return stateOf(); })();
  ok(s.draft.items.map(x => x.kind === 'break' ? 'break' : x.title).join(',') === 'Twinkle Toes,Shake It Off,break', `editor: Move down and Add intermission (${s.draft.items.map(x => x.title || x.kind).join(',')})`);
  ok((await page.locator('.rl-track .rl-num').allTextContents()).join(',') === '1,2', 'editor: songs are numbered in running order');
  await page.locator('.rl-track').nth(0).locator('.rl-more').click();
  await page.locator('.rl-details button', { hasText: 'Add cue' }).click();
  await page.locator('.rl-cue-text').last().fill('LX 5 go');
  await page.locator('.rl-cue-t').last().fill('1:05.5');
  await page.locator('.rl-cue-t').last().press('Tab');
  await page.locator('.rl-save').filter({ hasText: 'Draft saved' }).waitFor({ timeout: 8000 });
  s = await stateOf();
  const c = s.draft.items[0].cues[0];
  ok(c && c.t === 65.5 && c.text === 'LX 5 go' && c.type === 'light', `editor: a cue typed as 1:05.5 is kept as 65.5 s (${JSON.stringify(c)})`);
  await page.locator('.rl-chk-enabled').uncheck();
  await page.locator('.rl-save').filter({ hasText: 'Draft saved' }).waitFor({ timeout: 8000 });
  ok((await stateOf()).draft.items[0].enabled === false && (await page.locator('.rl-track .rl-num').allTextContents()).join(',') === '–,1', 'editor: "In the show" off takes the song out of the numbering');
  await page.locator('.rl-chk-enabled').check();

  // Publish.
  await page.click('.rl-publish');
  await page.locator('.rl-result .rl-big').waitFor({ timeout: 10000 });
  const res = await page.locator('.rl-result').innerText();
  ok(/Published version 1/.test(res) && /no music yet/.test(res), `editor: Publish shows the new version and warns about songs without music (${res.replace(/\s+/g, ' ').slice(0, 160)})`);
  ok(await page.locator('.rl-pub').filter({ hasText: 'Published: version 1' }).isVisible() && !(await page.locator('.rl-dirty').count()), 'editor: the status line says version 1 and no unpublished changes');

  // Print rundown: a cover, then one page per number (and per intermission), each fitting on its page.
  const [rd] = await Promise.all([page.waitForEvent('popup'), page.click('.rl-print')]);
  await rd.waitForURL(/admin-post\.php\?action=recital_live_rundown/, { timeout: 8000 });
  await rd.locator('.sheet').first().waitFor();
  await rd.waitForTimeout(300);
  const rdi = await rd.evaluate(() => ({
    sheets: [...document.querySelectorAll('.sheet')].map(s => ({ num: s.dataset.num || '', over: s.scrollHeight > s.clientHeight + 1, text: s.innerText })),
    title: document.title, warn: !!document.querySelector('.bar .warn'),
  }));
  const rdNums = rdi.sheets.map(s => s.num).filter(Boolean).join(',');
  ok(rdi.sheets.length === 4 && rdNums === '1,2' && /INTERMISSION/.test(rdi.sheets[3].text) && /^Rundown: \S/.test(rdi.title), `rundown: a cover, a page for each number and one for the intermission (${rdi.sheets.length} pages, numbers ${rdNums})`);
  ok(rdi.sheets.every(s => !s.over), 'rundown: no page runs over (a number never spills onto a second page)');
  ok(/1:05\.5/.test(rdi.sheets[1].text) && /LX 5 go/.test(rdi.sheets[1].text) && /NEXT UP[\s\S]*Shake It Off/.test(rdi.sheets[1].text) && !rdi.warn, 'rundown: the cue time and text, and what comes next, are on the number\'s page; no "unpublished" warning right after publishing');
  await rd.emulateMedia({ media: 'print' });
  const pdf = await rd.pdf({ preferCSSPageSize: true, printBackground: true });
  const pdfPages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  ok(pdfPages === 4, `rundown: printed, every number starts on a new page and nothing spills (${pdfPages} printed pages for 4 sheets)`);
  await rd.close();
  const denied = await fetch(base + '/wp-admin/admin-post.php?action=recital_live_rundown&show=1&_wpnonce=nope');
  ok(denied.status === 403, `rundown: a link without the right nonce is refused (${denied.status})`);

  // Typing then clicking Update straight away still keeps the change (the JSON rides along with the form).
  await page.locator('.rl-track').nth(1).locator('.rl-dance').fill('Junior Hip Hop');
  await Promise.all([page.waitForNavigation(), page.click('#update')]);
  await page.locator('#rl-pl .rl-status').waitFor();
  s = await stateOf();
  ok(s.draft.items[1].dance === 'Junior Hip Hop' && s.dirty === true && await page.locator('.rl-dirty').isVisible(), 'editor: Update saves the playlist too, and it then says "Changes not published yet"');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'recital-live-playlist-editor.png'), fullPage: true });
  ok(errors.length === 0, 'editor: no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  fs.rmSync(wavPath, { force: true });
  await browser.close();
}

(async () => {
  let h = null, base = process.env.WP_URL;
  if (!base) { h = await startHarness(); base = h.base; }
  try {
    await apiTests(base, !!h);
    await pageTests(base);
    await playlistTests(base, !!h);
    if (h) await editorTests(base);
  } finally {
    if (h) {
      h.php.kill();
      if (/Fatal|Warning|Notice|Deprecated/.test(h.log())) { console.log(h.log().split('\n').filter(l => /Fatal|Warning|Notice|Deprecated/.test(l)).join('\n')); ok(false, 'PHP printed no warnings'); } else ok(true, 'PHP printed no warnings');
      fs.rmSync(h.dir, { recursive: true, force: true });
    }
  }
})().catch(e => { console.error(e); process.exit(1); });
