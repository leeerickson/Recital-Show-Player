// The phase scope in the Desk's Output panel: goniometer and correlation meter, program and speaker feeds.
// Run: xvfb-run -a node test/scope-test.js   (pass a folder to also save a picture of the Output panel)
const path = require('path'), fs = require('fs'), os = require('os');
const { _electron: electron } = require('playwright');
const OUT = process.argv[2] || null; if (OUT) fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--autoplay-policy=no-user-gesture-required'], env: { ...process.env, SHOW_PLAYER_DATA: tmp, SHOW_PLAYER_MAXIMIZE: '0', SHOW_PLAYER_NO_SPLASH: '1', SHOW_PLAYER_NO_GUARDIAN: '1' } });
  const win = await app.firstWindow(); await win.waitForFunction(() => window.SP && SP.E, null, { timeout: 30000 });
  const errs = []; win.on('pageerror', e => errs.push(e.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1600, height: 950 }));
  const sp = fn => win.evaluate(fn);
  // A test signal straight into the master: kind = mono | anti | left | wide | music
  const play = kind => win.evaluate(k => {
    const E = SP.E, c = E.ctx; if (window.__sig) window.__sig.forEach(n => { try { n.stop(); } catch (_) {} try { n.disconnect(); } catch (_) {} });
    const nodes = [], m = c.createChannelMerger(2), gl = c.createGain(), gr = c.createGain(); gl.connect(m, 0, 0); gr.connect(m, 0, 1); m.connect(E.master); nodes.push(m, gl, gr);
    const osc = (f, to, g = 0.3) => { const o = c.createOscillator(), a = c.createGain(); o.frequency.value = f; a.gain.value = g; o.connect(a); to.forEach(t => a.connect(t)); o.start(); nodes.push(o, a); return a; };
    const noise = (to, g) => { const b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const s = c.createBufferSource(); s.buffer = b; s.loop = true; const a = c.createGain(); a.gain.value = g; s.connect(a); a.connect(to); s.start(); nodes.push(s, a); };
    if (k === 'mono') osc(220, [gl, gr]);
    if (k === 'anti') { const inv = c.createGain(); inv.gain.value = -1; inv.connect(gr); nodes.push(inv); osc(220, [gl, inv]); }
    if (k === 'left') osc(220, [gl]);
    if (k === 'wide') { noise(gl, 0.2); noise(gr, 0.2); }
    if (k === 'music') { osc(110, [gl, gr], 0.25); osc(330, [gl, gr], 0.12); osc(441, [gl], 0.08); osc(553, [gr], 0.08); noise(gl, 0.05); noise(gr, 0.05); }
    window.__sig = nodes;
  }, kind);
  const read = async () => { await sleep(4000); return sp(() => { const s = SP.scope.last; return s && { corr: s.corr, slow: s.slow, mono: s.monoDb, side: s.side, src: s.src, txt: document.getElementById('scopeTxt').textContent, cls: document.getElementById('scopeTxt').className, drawn: SP.scope.drawn }; }); };
  ok(await win.isVisible('#gonio') && await win.isVisible('#corrCv'), 'the scope is in the Output panel');
  await sp(() => SP.E.ctx.resume());
  let r = await read();
  ok(r && r.corr == null && /Quiet/.test(r.txt), 'silence reads Quiet: ' + JSON.stringify(r));
  await play('mono'); r = await read();
  ok(r.drawn > 20 && r.corr > 0.98 && r.slow > 0.95 && Math.abs(r.mono) < 0.2 && /^Mono/.test(r.txt), 'a mono tone reads +1 and loses nothing in mono: ' + r.txt);
  await play('anti'); r = await read();
  ok(r.corr < -0.98 && r.slow < -0.9 && /Out of phase/.test(r.txt) && /mono lost/.test(r.txt) && /bad/.test(r.cls), 'one side flipped reads -1, Out of phase, in red: ' + r.txt);
  await play('left'); r = await read();
  ok(r.side === 'L' && /Left only/.test(r.txt), 'only the left channel reads Left only: ' + r.txt);
  await play('wide'); r = await read();
  ok(Math.abs(r.slow) < 0.1 && /Very wide/.test(r.txt) && Math.abs(r.mono + 3) < 0.6, 'unrelated noise reads about 0, Very wide, mono about -3 dB: ' + r.txt);
  // the speaker feed sees a speaker polarity flip that the program doesn't
  await play('mono'); await sp(() => SP.E.speakerFlip([false, true]));
  r = await read(); ok(r.src === 'program' && r.slow > 0.95, 'program feed ignores the speaker flip: ' + r.txt);
  await win.click('#scopeSrc'); r = await read();
  ok(r.src === 'speakers' && r.slow < -0.9 && await win.textContent('#scopeSrc') === 'Speakers', 'the Speakers feed shows the flipped speaker out of phase: ' + r.txt);
  await sp(() => SP.E.speakerFlip([false, false])); r = await read();
  ok(r.slow > 0.85, 'and in phase again once the flip is off: ' + r.txt);
  await win.click('#scopeSrc');
  ok(await sp(() => SP.S.settings.scopeSrc) === 'program', 'the button goes back to Program');
  // hide and show
  await win.click('#gonio');
  ok(await sp(() => !SP.S.settings.scopeOn && document.getElementById('scopeBox').classList.contains('off')), 'clicking the scope hides it');
  const d0 = await sp(() => SP.scope.drawn); await sleep(500);
  ok(await sp(() => SP.scope.drawn) === d0, 'and it stops drawing while hidden');
  await win.click('#gonio');
  ok(await sp(() => SP.S.settings.scopeOn), 'clicking again shows it');
  // timing: one scope frame should be cheap
  const ms = await sp(() => { const t = performance.now(); for (let i = 0; i < 50; i++) SP.E.scope('program'); return (performance.now() - t) / 50; });
  ok(ms < 2, `reading the scope takes ${ms.toFixed(2)} ms`);
  await play('music'); await sleep(2500);
  if (OUT) { const el = await win.$('.panel.meters'); await el.screenshot({ path: path.join(OUT, 'output-panel-scope.png') });
    await play('anti'); await sleep(2600); await el.screenshot({ path: path.join(OUT, 'output-panel-scope-out-of-phase.png') });
    await play('music');
    for (const th of ['clearlight', 'lcars', 'rack', 'cartoon']) { await win.evaluate(t => { if (t === 'lcars') SP.S.settings.lcars = true; else { SP.S.settings.lcars = false; SP.S.settings.uiTheme = t; } SP.applyTheme(); }, th); await sleep(1500); await (await win.$('.panel.meters')).screenshot({ path: path.join(OUT, `output-panel-scope-${th}.png`) }); } }
  ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
