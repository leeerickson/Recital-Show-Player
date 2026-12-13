// The help guide (Help → Help guide, F1, the ? button): its window, contents, links, pictures, search, the tutorial ticks and F1 opening the part in use.
// Run: xvfb-run -a node test/help-test.js
const path = require('path'), fs = require('fs'), os = require('os');
const sp = path.join(__dirname, '..');
const { _electron: electron } = require('playwright');
// Pass a folder to also save pictures of the help window: node test/help-test.js /tmp/help-shots
const OUT = process.argv[2] || null; if (OUT) fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-'));
  const app = await electron.launch({ executablePath: require('electron'), args: [sp, '--no-sandbox', '--force-device-scale-factor=1.5'], env: { ...process.env, SHOW_PLAYER_DATA: tmp, SHOW_PLAYER_MAXIMIZE: '0', SHOW_PLAYER_NO_SPLASH: '1' } });
  const win = await app.firstWindow(); await win.waitForFunction(() => window.SP, null, { timeout: 30000 });
  const errs = [];
  const helpWin = async () => { for (let i = 0; i < 50; i++) { const w = app.windows().find(p => p.url().includes('/help/')); if (w) return w; await sleep(200); } };
  ok(await win.isVisible('#bHelp'), 'the ? button is in the top bar');
  ok(await win.evaluate(() => SP.helpTopic()) === 'tutorial', 'with an empty show, help opens at the tutorial');
  await win.click('#bHelp');
  const h = await helpWin(); h.on('pageerror', e => errs.push(e.message)); h.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await h.waitForLoadState('load'); await sleep(1200);
  ok(/#tutorial$/.test(h.url()) && new RegExp('v=' + require('../package.json').version.replace(/\./g, '\\.')).test(h.url()), 'the help window opened at #tutorial with the version: ' + h.url());
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(b => b.webContents.getURL().includes('/help/')); w.setBounds({ x: 0, y: 0, width: 1280, height: 860 }); });
  await sleep(500);
  ok(await h.evaluate(() => document.querySelectorAll('#toc a').length) > 60, 'contents list built: ' + await h.evaluate(() => document.querySelectorAll('#toc a').length) + ' links');
  // every internal link and picture works
  const bad = await h.evaluate(() => [...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href').slice(1)).filter(id => id && !document.getElementById(id)));
  ok(!bad.length, 'every link inside the guide goes somewhere ' + JSON.stringify(bad));
  await h.evaluate(() => Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))));
  const noimg = await h.evaluate(() => [...document.images].filter(i => !i.naturalWidth).map(i => i.getAttribute('src')));
  ok(!noimg.length, `all ${await h.evaluate(() => document.images.length)} pictures load ` + JSON.stringify(noimg));
  const dup = await h.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map(e => e.id); return ids.filter((x, i) => ids.indexOf(x) !== i); });
  ok(!dup.length, 'no duplicate ids ' + JSON.stringify(dup));
  // tutorial ticks
  await h.evaluate(() => location.hash = 'tutorial'); await sleep(400);
  await h.click('#tutReset'); // ticks are kept between runs
  for (const id of ['tut-gather', 'tut-new', 'tut-add']) await h.click(`#${id} .tick`);
  ok(/3 of \d+ done/.test(await h.textContent('#tutCount')), 'ticking steps counts them: ' + await h.textContent('#tutCount'));
  await h.click('#tutNext'); await sleep(500);
  if (OUT) await h.screenshot({ path: path.join(OUT, 'help-tutorial.png') });
  // ticks survive closing
  // search
  await h.click('#q'); await h.keyboard.type('bass decay'); await sleep(300);
  const n = await h.evaluate(() => document.querySelectorAll('#results a').length);
  ok(n > 0 && /Bass decay/.test(await h.textContent('#results a')), `search finds Bass decay first (${n} results)`);
  if (OUT) await h.screenshot({ path: path.join(OUT, 'help-search.png') });
  await h.keyboard.press('Enter'); await sleep(800);
  ok(/#bass-decay$/.test(h.url()) && await h.evaluate(() => document.querySelectorAll('#bass-decay mark.found').length > 0), 'Enter goes there and highlights the words');
  if (OUT) await h.screenshot({ path: path.join(OUT, 'help-bass-decay.png') });
  // welcome page and main screen
  await h.click('#bTop'); await sleep(400);
  if (OUT) await h.screenshot({ path: path.join(OUT, 'help-welcome.png') });
  await h.evaluate(() => location.hash = 'top-bar'); await sleep(800);
  if (OUT) await h.screenshot({ path: path.join(OUT, 'help-main-screen.png') });
  // F1 opens the part you're on: Settings → EQ
  await win.bringToFront(); await win.evaluate(() => SP.openSettings('tone')); await sleep(400);
  await win.keyboard.press('F1'); await sleep(1000);
  ok(/#settings-eq$/.test(h.url()), 'F1 in Settings → EQ opens the guide at the EQ page: ' + h.url().split('#')[1]);
  ok(app.windows().filter(p => p.url().includes('/help/')).length === 1, 'still one help window');
  if (OUT) await h.screenshot({ path: path.join(OUT, 'help-settings-eq.png') });
  await win.keyboard.press('Escape');
  await win.evaluate(() => document.getElementById('bTest').click()); await sleep(300);
  ok(await win.evaluate(() => SP.helpTopic()) === 'test', 'Test & calibrate maps to its chapter');
  await win.keyboard.press('Escape');
  // the menu item
  await app.evaluate(({ Menu }) => { const help = Menu.getApplicationMenu().items.find(i => i.label === 'Help'); help.submenu.items.find(i => i.label === 'Troubleshooting').click(); }); await sleep(800);
  ok(/#troubleshooting$/.test(h.url()), 'Help → Troubleshooting opens that chapter');
  const labels = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(i => i.label === 'Help').submenu.items.map(i => i.label + (i.accelerator ? ` [${i.accelerator}]` : '')));
  console.log('Help menu:', labels.join(' | '));
  // an outside link is not opened inside the help window
  ok(await h.evaluate(() => { try { location.href = 'https://example.com'; } catch (_) {} return true; }) && (await sleep(500), h.url().startsWith('show://app/help/')), 'the help window stays on the guide');
  ok(!errs.length, 'no errors in the help window ' + JSON.stringify(errs.slice(0, 3)));
  await app.evaluate(({ app }) => { app.forceQuit = true; }); await app.close();
})().catch(e => { console.error(e); process.exit(1); });
