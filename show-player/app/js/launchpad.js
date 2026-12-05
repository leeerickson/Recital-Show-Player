// Novation Launchpad as a show controller (Launchpad Mini MK3, Launchpad X, and the older Launchpad Mini MK1/MK2).
// The pads run the show and their lights show what's happening. Uses Web MIDI; the Launchpad is put in Programmer
// mode (every pad and light belongs to the app) and back to its normal mode when the app closes.
//
// Layout (the 8x8 grid, top row first):
//   row 1          hot sounds 1-8 (their colour; pulsing green while playing)
//   rows 2-6       the next 40 numbers of the show: press one to cue it next (it doesn't start it).
//                  green pulsing = playing, amber flashing = next on GO, dim white = played, red = file missing
//   row 7          pre-show music play / fade out, next pre-show song; master volume -1 / +1 dB
//   row 8          GO GO, Fade to next, Pause, Restart, Fade out, -, Stop (hold half a second)
//   top ▲ ▼        scroll the numbers a row at a time (it follows the show again when the song changes)
//   top, far right beat mode on/off (also the Launchpad button in the top bar): while music plays, the song pads
//                  and the side lights flash and pulse to the beat. The playing and next songs keep their colours.
'use strict';
(function () {
  // logical colours -> [MK3/X palette index, old Mini velocity (12 + red + 16 * green)]
  const COL = {
    off: [0, 12], white: [3, 63], dim: [1, 29], red: [5, 15], dimred: [7, 13], orange: [9, 31], amber: [13, 63], yellow: [13, 62],
    green: [21, 60], dimgreen: [23, 28], cyan: [37, 28], blue: [45, 29], purple: [53, 13], pink: [57, 47], dimcyan: [39, 28], dimpurple: [55, 13],
    dimpink: [59, 14], dimorange: [11, 30], dimblue: [47, 29]
  };
  const TAPE = ['amber', 'pink', 'cyan', 'green', 'orange', 'purple']; // the hot sounds' tape colours 1-6
  const BEAT = [['pink', 'dimpink'], ['cyan', 'dimcyan'], ['purple', 'dimpurple'], ['orange', 'dimorange'], ['green', 'dimgreen'], ['blue', 'dimblue']]; // light show colours, bright on the beat then a glow
  // the models: how to recognise them, their Programmer mode SysEx and how pads are numbered
  const MODELS = [
    { id: 'mk3', name: 'Launchpad Mini MK3', match: /LPMiniMK3|Launchpad Mini MK3/i, dev: 0x0D },
    { id: 'x', name: 'Launchpad X', match: /LPX\b|Launchpad X/i, dev: 0x0C },
    { id: 'old', name: 'Launchpad Mini', match: /Launchpad Mini/i }
  ];
  const modelOf = name => MODELS.find(m => m.match.test(name || '')) || null;

  // addresses: grid (r 0-7 from the top, c 0-7), top buttons (c), side buttons (r)
  function addr(model, kind, r, c) {
    if (model.id === 'old') {
      if (kind === 'grid') return { cc: false, n: r * 16 + c };
      if (kind === 'top') return { cc: true, n: 104 + c };
      return { cc: false, n: r * 16 + 8 };
    }
    if (kind === 'grid') return { cc: false, n: (8 - r) * 10 + c + 1 };
    if (kind === 'top') return { cc: true, n: 91 + c };
    return { cc: true, n: (8 - r) * 10 + 9 };
  }
  function decode(model, status, n) {
    const cc = (status & 0xF0) === 0xB0;
    if (model.id === 'old') {
      if (cc) return n >= 104 && n <= 111 ? { kind: 'top', c: n - 104 } : null;
      const r = n >> 4, c = n & 15;
      return r < 8 ? (c < 8 ? { kind: 'grid', r, c } : c === 8 ? { kind: 'side', r } : null) : null;
    }
    const row = Math.floor(n / 10), col = n % 10;
    if (cc && row === 9 && col >= 1 && col <= 8) return { kind: 'top', c: col - 1 };
    if (row >= 1 && row <= 8 && col === 9) return { kind: 'side', r: 8 - row };
    if (!cc && row >= 1 && row <= 8 && col >= 1 && col <= 8) return { kind: 'grid', r: 8 - row, c: col - 1 };
    return null;
  }

  window.Launchpad = function (api) {
    const st = { access: null, devs: [], scroll: 0, scrollKey: '', last: new Map(), holdStop: 0, lastPress: new Map(), timer: 0, status: 'Looking for a Launchpad…', test: null, seen: false, rx: { count: 0, last: '', ports: null, openErr: '' }, blink: new Map(),
      beat: { active: false, hist: [], last: 0, lastReal: 0, ivs: [], period: 0, n: 0, phase: '' } };
    const enabledOn = () => api.enabled();

    // ---- what each pad does and how it looks ----
    function windowStart(list) {
      const L = api.live(), cur = list.findIndex(t => t.id === (L.currentId || L.standbyId || L.nextId));
      const key = `${L.currentId}|${L.standbyId}`;
      if (key !== st.scrollKey) { st.scrollKey = key; st.scroll = 0; } // a new song: follow the show again
      const base = Math.max(0, Math.floor(Math.max(0, cur) / 8) - 1) * 8;
      return Math.max(0, Math.min(base + st.scroll * 8, Math.max(0, Math.ceil(list.length / 8) * 8 - 40)));
    }
    function layout() {
      const L = api.live(), out = new Map(), set = (kind, r, c, col, mode = 'static') => out.set(`${kind}:${r}:${c}`, { kind, r, c, col, mode });
      api.hots().forEach((hc, c) => { if (!hc) set('grid', 0, c, 'off'); else if (api.hotPlaying(hc.id)) set('grid', 0, c, 'green', 'pulse'); else set('grid', 0, c, hc.bad ? 'dimred' : TAPE[((hc.color || 1) - 1) % 6]); });
      const list = api.tracks(), w0 = windowStart(list);
      for (let i = 0; i < 40; i++) {
        const t = list[w0 + i], r = 1 + Math.floor(i / 8), c = i % 8;
        if (!t) { set('grid', r, c, 'off'); continue; }
        if (t.id === L.currentId && (L.state === 'playing' || L.state === 'paused')) set('grid', r, c, 'green', L.state === 'paused' ? 'flash' : 'pulse');
        else if (t.id === L.standbyId || t.id === L.nextId) set('grid', r, c, 'amber', 'flash');
        else if (t.missing) set('grid', r, c, 'red');
        else if (L.played.has(t.id)) set('grid', r, c, 'dim');
        else set('grid', r, c, 'blue');
      }
      const f = api.filler();
      set('grid', 6, 0, f.has ? 'cyan' : 'off', f.playing ? 'pulse' : 'static');
      set('grid', 6, 1, f.has ? 'dimcyan' : 'off');
      for (let c = 2; c < 6; c++) set('grid', 6, c, 'off');
      set('grid', 6, 6, 'dimpurple'); set('grid', 6, 7, 'purple');
      const ready = L.state === 'standby' || ((L.state === 'playing' || L.state === 'paused') && !!L.nextId);
      set('grid', 7, 0, ready ? 'green' : 'dimgreen', ready && L.state === 'standby' ? 'pulse' : 'static');
      set('grid', 7, 1, ready ? 'green' : 'dimgreen', ready && L.state === 'standby' ? 'pulse' : 'static');
      const playing = L.state === 'playing' || L.state === 'paused';
      set('grid', 7, 2, playing ? 'amber' : 'dim');
      set('grid', 7, 3, L.state === 'paused' ? 'yellow' : playing ? 'yellow' : 'dim', L.state === 'paused' ? 'flash' : 'static');
      set('grid', 7, 4, 'blue');
      set('grid', 7, 5, playing ? 'orange' : 'dim');
      set('grid', 7, 6, 'off');
      set('grid', 7, 7, st.holdStop ? 'red' : playing ? 'red' : 'dimred', st.holdStop ? 'flash' : 'static');
      const canUp = w0 > 0, canDown = w0 + 40 < list.length;
      set('top', 0, 0, canUp ? 'white' : 'off'); set('top', 0, 1, canDown ? 'white' : 'off');
      for (let c = 2; c < 7; c++) set('top', 0, c, 'off');
      set('top', 0, 7, api.beatOn() ? 'purple' : 'dimpurple', api.beatOn() && !st.beat.active ? 'pulse' : 'static');
      for (let r = 0; r < 8; r++) set('side', r, 0, 'off');
      const b = st.beat;
      if (b.active && b.phase) { // the light show: song pads (not the playing or next song) and the side lights
        const pair = BEAT[b.n % BEAT.length], col = b.phase === 'hit' ? pair[0] : pair[1];
        for (let r = 1; r <= 5; r++) for (let c = 0; c < 8; c++) {
          const k = `grid:${r}:${c}`, s = out.get(k); if (s && (s.col === 'green' || s.col === 'amber')) continue;
          const gap = b.n % 2 && (r + c) % 2 && b.phase === 'hit'; // every other beat a checkerboard
          set('grid', r, c, gap ? pair[1] : col);
        }
        for (let r = 0; r < 8; r++) set('side', r, 0, b.phase === 'hit' && b.n % 4 === 0 ? 'white' : col);
      }
      const now = Date.now();
      for (const [k, until] of st.blink) { if (until < now) { st.blink.delete(k); continue; } const s = out.get(k); if (s) out.set(k, { ...s, col: 'white', mode: 'static' }); }
      return { out, list, w0 };
    }
    function press(p) {
      const k = `${p.kind}:${p.r}:${p.c}`, now = Date.now();
      if (now - (st.lastPress.get(k) || 0) < 120) return; // one press (both of the Launchpad's ports, or a bounce)
      st.lastPress.set(k, now);
      const { list, w0 } = layout();
      if (p.kind === 'top') { if (p.c === 0 && w0 > 0) st.scroll--; else if (p.c === 1 && w0 + 40 < list.length) st.scroll++; else if (p.c === 7) api.beatToggle(); return draw(); }
      if (p.kind !== 'grid') return;
      if (p.r === 0) { const hc = api.hots()[p.c]; if (hc) api.fireHot(p.c); }
      else if (p.r >= 1 && p.r <= 5) { const t = list[w0 + (p.r - 1) * 8 + p.c]; if (t && t.id !== api.live().currentId) api.cueNext(t.id); }
      else if (p.r === 6) { if (p.c === 0) api.fillerToggle(); else if (p.c === 1) api.fillerNext(); else if (p.c === 6) api.master(-1); else if (p.c === 7) api.master(+1); }
      else if (p.r === 7) {
        if (p.c === 0 || p.c === 1) { if (now - (st.lastGo || 0) > 400) { st.lastGo = now; api.go(); } }
        else if (p.c === 2) api.fadeToNext();
        else if (p.c === 3) api.pause();
        else if (p.c === 4) api.restart();
        else if (p.c === 5) api.fadeOut();
        else if (p.c === 7) { st.holdStop = now; setTimeout(() => { if (st.holdStop === now) { st.holdStop = 0; api.stop(); draw(); } }, 500); }
      }
      api.log('launchpad', p.kind, p.r, p.c);
      setTimeout(draw, 30);
    }
    function release(p) { if (p.kind === 'grid' && p.r === 7 && p.c === 7 && st.holdStop) { st.holdStop = 0; api.toast('Hold Stop for half a second to stop.'); draw(); } }

    // ---- beat mode: flash on each beat the music makes ----
    // An onset is a jump in the music's energy well above its recent average. Once a tempo is heard the lights keep
    // time through a quiet bar or two (a little late, so a real beat always wins and keeps them in step).
    function beatTick() {
      const b = st.beat, L = api.live();
      if (!(api.beatOn() && L.state === 'playing' && st.devs.length && enabledOn())) {
        if (b.active) { b.active = false; b.phase = ''; b.hist = []; b.ivs = []; b.period = 0; api.onBeat(false); draw(); }
        return;
      }
      if (!b.active) { b.active = true; b.last = 0; }
      const f = +api.beatFlux() || 0, now = performance.now();
      b.hist.push(f); if (b.hist.length > 50) b.hist.shift(); // the last second
      const mean = b.hist.reduce((a, x) => a + x, 0) / b.hist.length;
      const sd = Math.sqrt(b.hist.reduce((a, x) => a + (x - mean) * (x - mean), 0) / b.hist.length);
      const gap = now - b.last;
      let hit = b.hist.length > 10 && f > mean + 1.5 * sd && f > 1e-4 && gap > 260;
      if (hit) {
        if (gap > 280 && gap < 1100) { b.ivs.push(gap); if (b.ivs.length > 12) b.ivs.shift(); }
        if (b.ivs.length >= 4) { const v = b.ivs.slice().sort((x, y) => x - y); b.period = v[v.length >> 1]; }
        b.lastReal = now;
      } else if (b.period && gap >= b.period * 1.08 && now - b.lastReal < 4000) hit = true; // keep time
      if (hit) { b.last = now; b.n++; b.phase = 'hit'; api.onBeat(true); draw(); }
      else if (b.phase === 'hit' && gap > 100) { b.phase = 'glow'; api.onBeat(false); draw(); }
    }
    function beatInfo() { const b = st.beat; return { active: b.active, beats: b.n, bpm: b.period ? Math.round(60000 / b.period) : 0 }; }

    // ---- sending the lights ----
    function send(dev, bytes) { try { dev.out.forEach(o => o.send(bytes)); } catch (_) {} }
    function light(dev, a, col, mode) {
      const v = (COL[col] || COL.off)[dev.model.id === 'old' ? 1 : 0];
      if (dev.model.id === 'old') return send(dev, [a.cc ? 0xB0 : 0x90, a.n, v]);
      const st0 = a.cc ? 0xB0 : 0x90;
      if (mode === 'pulse') send(dev, [st0 + 2, a.n, v]);
      else if (mode === 'flash') { send(dev, [st0, a.n, 0]); send(dev, [st0 + 1, a.n, v]); }
      else send(dev, [st0, a.n, v]);
    }
    function draw() {
      if (!st.devs.length) return;
      const on = enabledOn(), { out } = on ? layout() : { out: new Map() };
      for (const dev of st.devs) {
        for (const [k, s] of out) {
          const sig = `${s.col}/${s.mode}`; if (dev.lit.get(k) === sig) continue;
          dev.lit.set(k, sig); light(dev, addr(dev.model, s.kind, s.r, s.c), s.col, s.mode);
        }
        if (!on && !dev.cleared) { clear(dev); dev.cleared = true; } else if (on) dev.cleared = false;
        const logo = !on ? 0 : st.beat.active && st.beat.phase ? COL[BEAT[st.beat.n % BEAT.length][st.beat.phase === 'hit' ? 0 : 1]][0] : 9;
        if (dev.model.id !== 'old' && dev.logo !== logo) { dev.logo = logo; send(dev, [0xB0, 99, logo]); } // the logo glows orange while the app has it (and follows the beat)
      }
    }
    function clear(dev) {
      if (dev.model.id === 'old') send(dev, [0xB0, 0, 0]);
      else { for (let r = 0; r < 8; r++) { for (let c = 0; c < 8; c++) send(dev, [0x90, (8 - r) * 10 + c + 1, 0]); send(dev, [0xB0, (8 - r) * 10 + 9, 0]); } for (let c = 0; c < 8; c++) send(dev, [0xB0, 91 + c, 0]); send(dev, [0xB0, 99, 0]); }
      dev.lit.clear(); dev.logo = 0;
    }
    function programmer(dev, on) { if (dev.model.dev != null) send(dev, [0xF0, 0x00, 0x20, 0x29, 0x02, dev.model.dev, 0x0E, on ? 1 : 0, 0xF7]); }

    // ---- finding the Launchpad (and when it's plugged in or out) ----
    // What came in from the Launchpad, for Settings (so a press that does nothing can be told apart from one that never arrived)
    const hex = d => Array.from(d.slice(0, 3), b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    function heard(port, d, what) {
      st.rx.count++; st.rx.last = `${hex(d)} from ${port ? port.name : '?'}: ${what}`;
      if (st.rx.count <= 20) api.log('launchpad in', st.rx.last);
      clearTimeout(st.rx.t); st.rx.t = setTimeout(() => api.changed(), 60);
    }
    function onMessage(dev, e, port) {
      const d = e.data; if (!d || !d.length || d[0] === 0xF8 || d[0] === 0xFE) return; // clock and active sensing
      if (d.length < 3) return heard(port, d, 'ignored');
      const s = d[0] & 0xF0;
      if (s !== 0x90 && s !== 0x80 && s !== 0xB0) return heard(port, d, 'ignored (not a pad)');
      let p = decode(dev.model, d[0], d[1]);
      if (!p && dev.model.id === 'old') { const alt = decode(MODELS[0], d[0], d[1]); if (alt) { p = alt; dev.model = MODELS[0]; dev.lit.clear(); api.log('launchpad', 'pads look like a Mini MK3: switching'); } }
      const down = s !== 0x80 && d[2] > 0;
      if (!p) return heard(port, d, 'not a pad the app uses');
      const where = p.kind === 'grid' ? `row ${p.r + 1}, pad ${p.c + 1}` : p.kind === 'top' ? `top button ${p.c + 1}` : `side button ${p.r + 1}`;
      if (!enabledOn()) return heard(port, d, `${where} (the Launchpad is turned off in Settings)`);
      heard(port, d, `${where} ${down ? 'pressed' : 'released'}`);
      if (down) { blink(p); press(p); } else release(p);
    }
    // every press flashes its pad white for a moment, so it's clear the app got it
    function blink(p) { st.blink.set(`${p.kind}:${p.r || 0}:${p.c || 0}`, Date.now() + 150); draw(); setTimeout(draw, 160); }
    function portName(p) { return `${p.name}${p.connection === 'open' ? '' : p.connection === 'pending' ? ' (waiting)' : ' (not open)'}`; }
    function scan() {
      const a = st.access; if (!a) return;
      const ins = [...a.inputs.values()], outs = [...a.outputs.values()], found = new Map();
      for (const port of [...ins, ...outs]) {
        const m = modelOf(port.name); if (!m || port.state === 'disconnected') continue;
        const key = m.id + ':' + (port.manufacturer || '') ; const d = found.get(key) || { model: m, name: m.name, in: [], out: [] };
        (port.type === 'input' ? d.in : d.out).push(port); found.set(key, d);
      }
      const before = st.devs.map(d => d.name).join(','), now = [...found.values()];
      st.devs.forEach(d => d.in.forEach(p => { p.onmidimessage = null; }));
      st.devs = now.map(d => ({ ...d, lit: new Map(), logo: null }));
      // a Launchpad's input and output can show up with different maker names: then it's one Launchpad, not two
      if (st.devs.length > 1) { const byModel = new Map(); for (const d of st.devs) { const k = d.model.id, m = byModel.get(k); if (m) { m.in.push(...d.in); m.out.push(...d.out); } else byModel.set(k, d); } st.devs = [...byModel.values()]; }
      for (const dev of st.devs) {
        // open the ports outright (setting onmidimessage is meant to, but say so if another program has them)
        dev.in.forEach(p => { p.onmidimessage = e => onMessage(dev, e, p); if (p.open) p.open().catch(err => { st.rx.openErr = `${p.name}: ${err.message || err}`; api.log('launchpad open failed', st.rx.openErr); api.changed(); }); });
        dev.out.forEach(p => { if (p.open) p.open().catch(() => {}); });
        programmer(dev, true); if (dev.model.id === 'old') send(dev, [0xB0, 0, 0]);
      }
      st.rx.ports = { in: ins.filter(p => modelOf(p.name)), out: outs.filter(p => modelOf(p.name)), other: [...ins, ...outs].filter(p => !modelOf(p.name)).map(p => p.name) };
      if (st.devs.length) api.log('launchpad ports', 'in: ' + st.rx.ports.in.map(p => p.name).join(', '), 'out: ' + st.rx.ports.out.map(p => p.name).join(', '));
      const names = st.devs.map(d => d.name).join(',');
      if (st.devs.length) st.seen = true;
      st.status = st.devs.length ? `${st.devs.map(d => d.name).join(' and ')} connected: the pads run the show.` : 'No Launchpad connected. Plug one in with its USB cable.';
      if (names !== before) { api.log('launchpad', names || 'none'); if (names) api.toast(`${names} connected: the pads run the show.`, 4000); else if (before) api.toast('The Launchpad was unplugged. The show carries on; use the keyboard or mouse.', 5000); api.changed(); }
      setTimeout(draw, 150);
    }
    async function start() {
      if (st.access || !navigator.requestMIDIAccess) { if (!navigator.requestMIDIAccess) st.status = 'MIDI isn\'t available on this computer.'; return; }
      try { st.access = await navigator.requestMIDIAccess({ sysex: true }); }
      catch (err) { st.access = null; st.status = `MIDI isn't available on this computer right now (${String(err.message).replace(/\.$/, "")}). Untick and tick the box above to try again.`; api.log('launchpad midi failed', err.message); api.changed(); return; }
      st.access.onstatechange = () => { clearTimeout(st.rescan); st.rescan = setTimeout(scan, 300); };
      scan();
      st.timer = setInterval(draw, 120);
      if (!st.beatTimer) st.beatTimer = setInterval(beatTick, 20);
    }
    function stop() { for (const dev of st.devs) { clear(dev); programmer(dev, false); } }
    window.addEventListener('beforeunload', stop);

    // For the automated test (no real Launchpad there): a pretend device that records what it's sent.
    function attachTest(name) {
      const m = modelOf(name), sent = [], listeners = [];
      const dev = { model: m, name: m.name, in: [], out: [{ send: b => sent.push(Array.from(b)) }], lit: new Map(), logo: null };
      st.devs = [dev]; st.seen = true; if (!st.beatTimer) st.beatTimer = setInterval(beatTick, 20); programmer(dev, true); st.status = `${m.name} connected: the pads run the show.`; draw(); api.changed();
      return {
        sent, raw: bytes => onMessage(dev, { data: Uint8Array.from(bytes) }, { name: 'Test port', connection: 'open' }), press: (kind, r, c) => { const a = addr(m, kind, r, c); onMessage(dev, { data: [a.cc ? 0xB0 : 0x90, a.n, 127] }); },
        release: (kind, r, c) => { const a = addr(m, kind, r, c); onMessage(dev, { data: [a.cc ? 0xB0 : 0x90, a.n, 0] }); },
        lit: (kind, r, c) => dev.lit.get(`${kind}:${r}:${c}`) || '', addr: (kind, r, c) => addr(m, kind, r, c), detach: () => { st.devs = []; api.changed(); }, listeners
      };
    }
    function diag() {
      const r = st.rx, P = r.ports, out = [];
      if (P && (P.in.length || P.out.length)) out.push(`Launchpad ports: in ${P.in.map(portName).join(', ') || 'none'} · out ${P.out.map(portName).join(', ') || 'none'}`);
      if (P && P.other.length) out.push(`Other MIDI devices: ${P.other.join(', ')}`);
      if (r.openErr) out.push(`Couldn't open ${r.openErr}. Another program may be using the Launchpad: close Ableton Live, Novation Components or any other music app, then unplug it and plug it back in.`);
      if (st.devs.length) out.push(r.count ? `Last received (${r.count}): ${r.last}` : 'Nothing received from the Launchpad yet: press a pad. If this stays empty, another program has the Launchpad\'s input. Close other music apps, then unplug it and plug it back in.');
      return out;
    }
    return { start, stop, draw, scan, attachTest, beatInfo, diag, get seen() { return st.seen; }, get status() { return st.status; }, get devices() { return st.devs.map(d => d.name); }, modelOf };
  };
})();
