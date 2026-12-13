// Room EQ worker: runs the Room EQ plugin's measurement analysis and correction fit (the si-room-eq.wasm module from
// SI-VST-Plugins, built in or updated with the effects) off the page's thread, so a fit never makes the screen stutter.
// Messages: { id, op, ... } in, { id, ok, result } or { id, ok: false, error } out.
//   init    { module }                      → takes the compiled module (WebAssembly.Module); must come first
//   spec    { fs, sec, levelDb }            → the measurement signal: { total, pre, sweepLen, gap, amp, sweep }
//   analyse { rec, cal }                    → one measurement: { problem, peakDbfs, noiseDbfs, ch: [L, R] }
//   fit     { settings, spots, verify, custom } → the correction and everything to draw
//   curve   { fit, ch, freqs, amount, fs }  → the correction's response (dB) for one speaker
'use strict';
function RoomEqCore(mod) {
  const noop = () => 0;
  const inst = new WebAssembly.Instance(mod instanceof WebAssembly.Module ? mod : new WebAssembly.Module(mod), { wasi_snapshot_preview1: { fd_close: noop, fd_seek: noop, fd_write: noop } });
  const X = inst.exports;
  if (X._initialize) X._initialize();
  const L = i => X.rq_layout(i);
  const O = { n: L(0), pk: L(1), trim: L(2), delay: L(3), room: L(4), spread: L(5), target: L(6), skip: L(7), stats: L(8), skipped: L(9), pred: L(10), dev: L(11), verify: L(12), end: L(13), spot: L(14), G: L(15), maxFilters: L(16), maxSpots: L(17),
    decay: L(18), modesOut: L(19), modeBlock: L(20) };   // Bass decay (modules from 1.12.0; -1 in older ones)
  const hasDecay = O.decay > 0 && O.modesOut > 0 && O.modeBlock > 0, perCh = hasDecay ? O.modeBlock / 2 : 0, maxModes = (perCh - 1) / 3;
  const G = O.G;
  const buf = n => new Float32Array(X.memory.buffer, X.rq_buf(n), n);   // view of the shared buffer (re-made after every call)
  const grid = Array.from({ length: G }, (_, i) => X.rq_grid_freq(i));
  let spec = null;

  function setSpec({ fs, sec, levelDb }) {
    const total = X.rq_spec(fs, sec, levelDb);
    spec = { fs, sec, levelDb, total, pre: X.rq_spec_part(0), sweepLen: X.rq_spec_part(1), gap: X.rq_spec_part(2), amp: X.rq_spec_part(3) };
    const p = X.rq_sweep();
    return { ...spec, sweep: new Float32Array(X.memory.buffer, p, spec.sweepLen).slice() };
  }
  function analyse({ rec, cal, spec: sp }) {
    if (sp && (!spec || spec.fs !== sp.fs || spec.sec !== sp.sec || spec.levelDb !== sp.levelDb)) setSpec(sp);
    if (!spec) throw new Error('no measurement signal set');
    const len = Math.min(rec.length, spec.total + 16);
    const b = buf(G + len);
    if (cal) b.set(cal.subarray ? cal.subarray(0, G) : cal.slice(0, G), 0); else b.fill(0, 0, G);
    b.set(rec.subarray(0, len), G);
    X.rq_analyse(len, cal ? 1 : 0);
    const o = buf(hasDecay ? O.modesOut + O.modeBlock : 3 + 2 * (6 + G));
    const ch = [0, 1].map(c => { const q = 3 + c * (6 + G); return { ok: o[q] > 0.5, arrivalMs: o[q + 1], polarity: o[q + 2] < 0 ? -1 : 1, thdPct: o[q + 3], snrDb: o[q + 4], snrBassDb: o[q + 5], db: Array.from(o.subarray(q + 6, q + 6 + G)) }; });
    // the bass notes that ring on (for Bass decay): { f Hz, t60 s, promDb }
    if (hasDecay) ch.forEach((x, c) => { const m = O.modesOut + c * perCh, n = Math.min(maxModes, o[m] | 0); x.modes = Array.from({ length: n }, (_, k) => ({ f: o[m + 1 + 3 * k], t60: o[m + 2 + 3 * k], promDb: o[m + 3 + 3 * k] })); });
    return { problem: o[0], peakDbfs: o[1], noiseDbfs: o[2], ch };
  }
  // A spot as the fit takes it, from an analysis (the plugin's spotFrom: the noise margin is the lower of broadband and bass)
  const spotOf = r => ({ db: [r.ch[0].db, r.ch[1].db], arrivalMs: [r.ch[0].arrivalMs, r.ch[1].arrivalMs], polarity: [r.ch[0].polarity, r.ch[1].polarity], thdPct: [r.ch[0].thdPct, r.ch[1].thdPct], snrDb: [Math.min(r.ch[0].snrDb, r.ch[0].snrBassDb), Math.min(r.ch[1].snrDb, r.ch[1].snrBassDb)],
    ...(r.ch[0].modes ? { modes: [r.ch[0].modes, r.ch[1].modes] } : {}) });
  function writeModes(b, at, s) {
    for (let c = 0; c < 2; c++) {
      const m = at + c * perCh, list = (s.modes && s.modes[c]) || [], n = Math.min(maxModes, list.length);
      b.fill(0, m, m + perCh); b[m] = n;
      for (let k = 0; k < n; k++) { b[m + 1 + 3 * k] = list[k].f; b[m + 2 + 3 * k] = list[k].t60; b[m + 3 + 3 * k] = list[k].promDb || 0; }
    }
  }
  function writeSpot(b, at, s) {
    b.set(s.db[0], at); b.set(s.db[1], at + G);
    const m = at + 2 * G;
    b[m] = s.arrivalMs[0]; b[m + 1] = s.arrivalMs[1]; b[m + 2] = s.polarity[0]; b[m + 3] = s.polarity[1];
    b[m + 4] = s.thdPct[0]; b[m + 5] = s.thdPct[1]; b[m + 6] = s.snrDb[0]; b[m + 7] = s.snrDb[1];
  }
  function fit({ settings: st, spots, verify = [], custom = null }) {
    spots = spots.slice(0, O.maxSpots); verify = verify.slice(0, O.maxSpots);
    const modes = hasDecay && spots.concat(verify).some(s => s.modes);
    const n = 16 + (custom ? G : 0) + (spots.length + verify.length) * (O.spot + (modes ? O.modeBlock : 0));
    const b = buf(Math.max(n, O.end));
    b.fill(0, 0, 16);
    b[0] = st.lowLimit; b[1] = st.highLimit; b[2] = st.maxBoost; b[3] = st.maxCut; b[4] = st.target | 0; b[5] = st.bassShelfDb || 0;
    b[6] = st.align ? 1 : 0; b[7] = st.amount == null ? 1 : st.amount; b[8] = custom ? 1 : 0;
    if (hasDecay) { b[9] = st.decay || 0; b[10] = modes ? 1 : 0; }
    let at = 16;
    if (custom) { b.set(custom, at); at += G; }
    for (const s of spots) { writeSpot(b, at, s); at += O.spot; }
    for (const s of verify) { writeSpot(b, at, s); at += O.spot; }
    if (modes) for (const s of spots.concat(verify)) { writeModes(b, at, s); at += O.modeBlock; }
    const ok = X.rq_fit(spots.length, verify.length);
    const o = buf(O.end), A = (off, len) => Array.from(o.subarray(off, off + len));
    if (!ok) return null;
    const pk = [0, 1].map(c => Array.from({ length: o[O.n + c] }, (_, k) => { const q = O.pk + (c * O.maxFilters + k) * 3; return { f: o[q], g: o[q + 1], q: o[q + 2] }; }));
    const ns = o[O.stats + 7];
    return {
      fit: { pk, trimDb: A(O.trim, 2), delayMs: A(O.delay, 2) },
      room: [A(O.room, G), A(O.room + G, G)], spread: [A(O.spread, G), A(O.spread + G, G)], target: A(O.target, G),
      skip: [A(O.skip, G).map(v => v > 0.5), A(O.skip + G, G).map(v => v > 0.5)],
      skipped: Array.from({ length: ns }, (_, k) => ({ f: o[O.skipped + k * 3], depthDb: o[O.skipped + k * 3 + 1], ch: o[O.skipped + k * 3 + 2] })),
      balanceDb: o[O.stats], arrivalDiffMs: o[O.stats + 1], polarityMismatch: o[O.stats + 2] > 0.5, worstThd: o[O.stats + 3], worstSnr: o[O.stats + 4], refLo: o[O.stats + 5], refHi: o[O.stats + 6],
      predicted: [A(O.pred, G), A(O.pred + G, G)],
      dev: { before: A(O.dev, 2), predicted: A(O.dev + 2, 2), check: verify.length ? A(O.dev + 4, 2) : null },
      check: verify.length ? [A(O.verify, G), A(O.verify + G, G)] : null,
      // Bass decay: whether the spots carry ringing times, and each note it shortens (its filter is among pk)
      modeData: hasDecay && o[O.decay] > 0.5,
      decay: hasDecay ? Array.from({ length: o[O.decay + 1] | 0 }, (_, k) => { const q = O.decay + 2 + k * 4; return { f: o[q], before: o[q + 1], after: o[q + 2], ch: o[q + 3] }; }) : []
    };
  }
  function curve({ fit: F, ch, freqs, amount = 1, fs = 48000 }) {
    const n = freqs.length, b = buf(O.end + 2 * n);
    b.fill(0, 0, O.end);
    b[O.n + ch] = F.pk[ch].length; b[O.trim + ch] = F.trimDb[ch];
    F.pk[ch].forEach((p, k) => { const q = O.pk + (ch * O.maxFilters + k) * 3; b[q] = p.f; b[q + 1] = p.g; b[q + 2] = p.q; });
    b.set(freqs, O.end);
    X.rq_curve(ch, n, amount, fs);
    return Array.from(buf(O.end + 2 * n).subarray(O.end + n, O.end + 2 * n));
  }
  return { grid, setSpec, analyse, spotOf, fit, curve, layout: O, hasDecay };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { RoomEqCore };
else {
  let core = null;
  self.onmessage = e => {
    const { id, op } = e.data;
    try {
      let result;
      if (op === 'init') { core = RoomEqCore(e.data.module); result = true; }
      else if (!core) throw new Error('the Room EQ module is not loaded');
      else if (op === 'grid') result = core.grid;
      else if (op === 'spec') { result = core.setSpec(e.data); self.postMessage({ id, ok: true, result }, [result.sweep.buffer]); return; }
      else if (op === 'analyse') { const r = core.analyse(e.data); result = { ...r, spot: core.spotOf(r) }; }
      else if (op === 'fit') result = core.fit(e.data);
      else if (op === 'curve') result = core.curve(e.data);
      else throw new Error(`unknown op ${op}`);
      self.postMessage({ id, ok: true, result });
    } catch (err) { self.postMessage({ id, ok: false, error: String(err && err.message || err) }); }
  };
}
