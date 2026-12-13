// Audio engine: two show decks (so one song can crossfade into the next), a filler deck,
// hot sounds with ducking, EQ, the Audio Fixer and Mid Verb (the StreamingIdiot plugins, run as effect modules), a safety
// limiter, L/R balance, meters, test signals and microphone calibration. Uses the Web Audio API (and WebAssembly for the effects).
//
//  deck A ─┐
//  deck B ─┼─ program ─ duck ─┐
//  filler ─┘                  ├─ mix ─ high-pass ─ EQ ×5 ─ 32-band EQ ─ Audio Fixer ─ Mid Verb ─ limiter ─ master ─ balance ─ out
//  hot sounds ─ hotBus ───────┘
//  test signals ───────────────────────────────────────────────────────────────── master
//  … balance ─ Surround Wrap ─ room correction ─ show mic touch-up and ride ─ polarity ─ speaker limiter ─ speakers
'use strict';
const Engine = (() => {
  const ctx = new AudioContext({ latencyHint: 'playback' });
  const db2g = db => Math.pow(10, db / 20);
  const g2db = g => g > 0.0000001 ? 20 * Math.log10(g) : -140;
  const gain = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
  // A splitter keeps a mono signal on the left only, so anything split into L/R goes through this first:
  // fixed at two channels with speaker upmixing, a mono file arrives as the same signal on both sides.
  const stereo = () => { const g = gain(); g.channelCount = 2; g.channelCountMode = 'explicit'; g.channelInterpretation = 'speakers'; return g; };
  const now = () => ctx.currentTime;

  /* ---------- graph ---------- */
  const program = gain(), duck = gain(), hotBus = gain(), mix = gain();
  program.connect(duck); duck.connect(mix); hotBus.connect(mix);
  const hpf = ctx.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = 20; hpf.Q.value = 0.707;
  mix.connect(hpf);
  const EQ_BANDS = [
    { type: 'lowshelf', f: 80 }, { type: 'peaking', f: 250, q: 1 }, { type: 'peaking', f: 1000, q: 1 }, { type: 'peaking', f: 4000, q: 1 }, { type: 'highshelf', f: 10000 }
  ];
  const eq = EQ_BANDS.map(b => { const n = ctx.createBiquadFilter(); n.type = b.type; n.frequency.value = b.f; if (b.q) n.Q.value = b.q; n.gain.value = 0; return n; });
  hpf.connect(eq[0]); for (let i = 1; i < eq.length; i++) eq[i - 1].connect(eq[i]);
  // 32-band graphic EQ, 20 Hz to 20 kHz (a band every third of an octave), for flattening the room. Off = bypassed.
  const GEQ_FREQS = Array.from({ length: 32 }, (_, i) => 20 * Math.pow(1000, i / 31));
  const GEQ_Q = (() => { const n = Math.log2(GEQ_FREQS[1] / GEQ_FREQS[0]), r = Math.pow(2, n); return Math.sqrt(r) / (r - 1); })();
  const peak = f => { const n = ctx.createBiquadFilter(); n.type = 'peaking'; n.frequency.value = f; n.Q.value = GEQ_Q; n.gain.value = 0; return n; };
  const geq = GEQ_FREQS.map(peak);
  const geqIn = gain(), geqOn = gain(0), geqOff = gain(1), eqOut = gain();
  eq[eq.length - 1].connect(geqIn);
  geqIn.connect(geq[0]); for (let i = 1; i < geq.length; i++) geq[i - 1].connect(geq[i]);
  geq[geq.length - 1].connect(geqOn); geqOn.connect(eqOut);
  geqIn.connect(geqOff); geqOff.connect(eqOut);
  // A second, unconnected set used only to work out what a set of gains would do (for room calibration).
  const geqModel = GEQ_FREQS.map(peak);
  // Combined response in dB at the given frequencies, of the gains given (or of the EQ as it is now).
  function geqResponse(freqs, gains) {
    const f = Float32Array.from(freqs), mag = new Float32Array(f.length), ph = new Float32Array(f.length), out = new Float64Array(f.length);
    const nodes = gains ? geqModel : geq;
    nodes.forEach((n, i) => {
      if (gains) n.gain.value = gains[i] || 0;
      n.getFrequencyResponse(f, mag, ph);
      for (let k = 0; k < f.length; k++) out[k] += 20 * Math.log10(Math.max(1e-9, mag[k]));
    });
    if (!gains && geqOn.gain.value < 0.5) out.fill(0);
    return Array.from(out);
  }

  /* Audio Fixer and Mid Verb: the StreamingIdiot plugins' own processing, run as effect modules (WebAssembly built
     by SI-VST-Plugins, loaded by main.js from app/modules or the Effects folder) in an AudioWorklet each.
     Settings reach a module by the plugin's parameter symbols, so a newer module with more parameters still works.
     Off is the plugin's own click-free bypass. While no module is running the sound goes straight through.
       eqOut ─ Audio Fixer ─ fxOut ─ Mid Verb ─ verbOut ─ limiter */
  const fxIn = stereo(), fxOut = gain(), verbIn = stereo(), verbOut = gain();
  eqOut.connect(fxIn); fxOut.connect(verbIn);
  function fxSlot(id, input, output) {
    const dry = gain(1); input.connect(dry); dry.connect(output);
    const s = { id, mod: null, node: null, wet: null, vals: {}, sym: {}, meters: {}, bypass: true, error: '' };
    s.load = mod => {
      const sym = {}; mod.params.forEach((p, i) => { sym[p.symbol] = i; });
      const params = Object.entries(s.vals).filter(([k]) => k in sym).map(([k, v]) => [sym[k], v]);
      const node = new AudioWorkletNode(ctx, 'si-module', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
        processorOptions: { module: mod.module, params, bypass: s.bypass } });
      const wet = gain(0), meters = {};
      node.port.onmessage = e => {
        const d = e.data || {};
        if (d.meters) for (const [i, v] of d.meters) meters[i] = v;
        if (d.error) { s.error = d.error; try { console.warn(`${mod.name} stopped`, d.error); window.desk && window.desk.log('effect error', mod.id, d.error); } catch (_) {} }
      };
      // If the processor itself breaks, the node goes silent: bring the dry sound back at once.
      node.onprocessorerror = () => { s.error = 'the effect stopped'; try { window.desk && window.desk.log('effect processor error', mod.id); } catch (_) {} if (s.node === node) { ramp(wet.gain, 0, 0.01); ramp(dry.gain, 1, 0.01); } };
      input.connect(node); node.connect(wet); wet.connect(output);
      // crossfade from what was running (nothing, or the older module) to the new one
      ramp(wet.gain, 1, 0.03); ramp(dry.gain, 0, 0.03);
      if (s.node) { const on = s.node, ow = s.wet; ramp(ow.gain, 0, 0.03); setTimeout(() => { try { input.disconnect(on); on.disconnect(); ow.disconnect(); on.port.close(); } catch (_) {} }, 300); }
      Object.assign(s, { mod, node, wet, sym, meters, error: '' });
    };
    // values by parameter symbol; only changes are sent
    s.set = vals => {
      const list = [];
      for (const [k, v] of Object.entries(vals)) {
        if (!isFinite(v) || s.vals[k] === v) continue;
        s.vals[k] = v; if (k in s.sym) list.push([s.sym[k], v]);
      }
      if (s.node && list.length) s.node.port.postMessage({ set: list });
    };
    s.setBypass = b => { b = !!b; if (b === s.bypass) return; s.bypass = b; if (s.node) s.node.port.postMessage({ bypass: b }); };
    s.meter = (k, d = -140) => { const i = s.sym[k], v = i == null ? undefined : s.meters[i]; return isFinite(v) ? v : d; };
    s.info = () => s.mod ? { id: s.mod.id, name: s.mod.name, version: s.mod.version, source: s.mod.source, error: s.error } : { id, name: id, version: '', source: 'none', error: s.error || 'not loaded' };
    return s;
  }
  const fixer = fxSlot('si.audiofixer', fxIn, fxOut), verb = fxSlot('si.midverb', verbIn, verbOut);
  const slots = { 'si.audiofixer': fixer, 'si.midverb': verb };
  const fxWasi = { wasi_snapshot_preview1: { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0, proc_exit: () => 0 } };
  async function fxPrepare(m) { // compile, and read the parameter table
    const module = await WebAssembly.compile(m.bytes), inst = await WebAssembly.instantiate(module, fxWasi), e = inst.exports;
    if (e._initialize) e._initialize();
    const str = p => { const b = new Uint8Array(e.memory.buffer); let s = ''; for (let i = p; b[i] && s.length < 200; i++) s += String.fromCharCode(b[i]); return s; };
    const params = []; for (let i = 0, n = e.si_param_count(); i < n; i++) params.push({ symbol: str(e.si_param_symbol(i)), min: e.si_param_min(i), max: e.si_param_max(i), def: e.si_param_def(i), flags: e.si_param_flags(i) });
    return { ...m, module, params, bytes: undefined };
  }
  // Room EQ's measurement and fit, a module too (no audio: the Room EQ worker in app.js runs it). Kept compiled here.
  const roomTool = { id: 'si.roomeq', mod: null, error: '' };
  roomTool.info = () => roomTool.mod ? { id: roomTool.id, name: roomTool.mod.name, version: roomTool.mod.version, source: roomTool.mod.source, error: roomTool.error } : { id: roomTool.id, name: 'Room EQ', version: '', source: 'none', error: roomTool.error || 'not loaded' };
  let fxWorklet = null, fxLoads = 0;
  // Loads (or, after an update, reloads) the newest module of each effect. Resolves to what's running.
  async function loadEffects() {
    if (!fxWorklet) fxWorklet = ctx.audioWorklet.addModule('js/si-module-worklet.js');
    await fxWorklet;
    const r = await window.desk.fxModules();
    for (const m of (r && r.modules) || []) {
      if (m.id === roomTool.id) {
        if (roomTool.mod && roomTool.mod.version === m.version && roomTool.mod.source === m.source) continue;
        try { roomTool.mod = { id: m.id, name: m.name, version: m.version, source: m.source, module: await WebAssembly.compile(m.bytes) }; roomTool.error = ''; }
        catch (err) { roomTool.error = String(err.message || err); try { window.desk.log('effect failed to load', m.id, m.version, roomTool.error); } catch (_) {} }
        // Surround Wrap is the same module's live part (modules from 1.12.0 have it)
        if (!roomTool.error && WebAssembly.Module.exports(roomTool.mod.module).some(x => x.name === 'si_process'))
          try { wrapFx.load(await fxPrepare(m)); } catch (err) { wrapFx.error = String(err.message || err); try { window.desk.log('Surround Wrap failed to load', m.version, wrapFx.error); } catch (_) {} }
        continue;
      }
      const s = slots[m.id]; if (!s) continue;
      if (s.mod && s.mod.version === m.version && s.mod.source === m.source) continue;
      try { s.load(await fxPrepare(m)); } catch (err) { s.error = String(err.message || err); try { window.desk.log('effect failed to load', m.id, m.version, s.error); } catch (_) {} }
    }
    fxLoads++;
    return effects();
  }
  const fxReady = loadEffects().catch(err => { try { console.warn('Effects unavailable', err); window.desk.log('effects unavailable', String(err.message || err)); } catch (_) {} return []; });
  // The picture of the four bands: each band's level and gain reduction from the Fixer's meters, and the
  // stereo width it is set to (shown only while the band has sound).
  let fxWidths = [1, 1, 1, 1];
  function fxBands() {
    return [1, 2, 3, 4].map(n => {
      const level = fixer.meter(`lvl${n}`, -90);
      return { level, width: level > -59 ? clamp01(0.25 * fxWidths[n - 1]) : 0, gr: -fixer.meter(`gr${n}`, 0) };
    });
  }
  const clamp01 = v => Math.max(0, Math.min(1, v));
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1.5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.15;
  const limiterBypass = gain(0), limiterOn = gain(1);
  function verbLevel() { return verb.bypass ? -140 : verb.meter('wetlvl', -140); }
  const wideOut = verbOut;
  wideOut.connect(limiter); limiter.connect(limiterOn); wideOut.connect(limiterBypass);
  const master = gain();
  limiterOn.connect(master); limiterBypass.connect(master);
  const testBus = gain(); testBus.connect(master);
  const splitter = ctx.createChannelSplitter(2), merger = ctx.createChannelMerger(2);
  const balL = gain(), balR = gain();
  const masterStereo = stereo(); master.connect(masterStereo); masterStereo.connect(splitter); splitter.connect(balL, 0); splitter.connect(balR, 1); balL.connect(merger, 0, 0); balR.connect(merger, 0, 1);
  /* Room correction (Room EQ 2.0, from the StreamingIdiot Room EQ plugin): per speaker, up to 20 parametric filters,
     a level trim and an alignment delay, fitted to the room by the measurement (roomeq-worker.js). It sits after
     the balance, on the way to the speakers only: the live stream and recordings (taken from the merger) don't get
     the room's correction. A new correction is built beside the old one and crossfaded in over 30 ms. A last
     safety limiter catches any peak a bass boost could push past full scale.
       merger ─ roomIn ─┬─ correction A ─┬─ roomSum ─ speaker limiter ─ speakers
                        ├─ correction B ─┤
                        └─ straight ─────┘                                              */
  const roomIn = stereo(), roomSum = gain(), roomStraight = gain(1);
  // Surround Wrap (the Room EQ plugin's virtual surround, from its module) goes just before the correction, as in the
  // plugin; speakers only, like the correction. Off (bypassed) by default and while the room is being measured.
  const wrapIn = stereo(), wrapOut = stereo();
  merger.connect(wrapIn); wrapOut.connect(roomIn);
  const wrapFx = fxSlot('si.roomeq', wrapIn, wrapOut);
  let wrapWant = false, wrapMeasuring = false;
  const wrapBypassUpdate = () => wrapFx.setBypass(!wrapWant || wrapMeasuring);
  function wrapApply(w) {
    w = w || {};
    wrapFx.set({ wrap: +w.amount || 0, wraprear: w.rear == null ? 50 : +w.rear, wrapheight: w.height == null ? 30 : +w.height, spkangle: w.angle == null ? 30 : +w.angle, seat: w.seat == null ? 1 : +w.seat });
    wrapWant = (+w.amount || 0) > 0; wrapBypassUpdate();
  }
  roomIn.connect(roomStraight); roomStraight.connect(roomSum);
  const spkLim = ctx.createDynamicsCompressor();
  spkLim.threshold.value = -0.3; spkLim.knee.value = 0; spkLim.ratio.value = 20; spkLim.attack.value = 0.001; spkLim.release.value = 0.1;
  // Chromium's compressor adds make-up gain ((1/gain at 0 dBFS)^0.6); this takes it back off, so below the threshold nothing changes
  const spkMakeup = gain(db2g(-0.6 * (0.3 - 0.3 / 20)));
  // Polarity per speaker (Room EQ: "Flip polarity"), for a speaker wired backwards that can't be rewired. Always in, like the wiring.
  const flipSplit = ctx.createChannelSplitter(2), flipJoin = ctx.createChannelMerger(2), flipG = [gain(1), gain(1)];
  /* Show mic (live room monitoring): a gentle touch-up of five broad filters and a small level ride, on the way
     to the speakers only, after the room correction. Both sit at 0 dB (doing nothing) unless the show mic asks,
     and every change glides over seconds. The safety limiter after them still catches any peak.
       roomSum ─ touch-up ×5 ─ ride ─ polarity ─ speaker limiter */
  const TOUCH = [{ type: 'lowshelf', f: 120 }, { type: 'peaking', f: 350, q: 0.8 }, { type: 'peaking', f: 1100, q: 0.8 }, { type: 'peaking', f: 3200, q: 0.8 }, { type: 'highshelf', f: 7500 }];
  const touchF = TOUCH.map(t => { const b = ctx.createBiquadFilter(); b.type = t.type; b.frequency.value = t.f; if (t.q) b.Q.value = t.q; b.gain.value = 0; return b; });
  const rideG = gain(1);
  roomSum.connect(touchF[0]); for (let i = 1; i < touchF.length; i++) touchF[i - 1].connect(touchF[i]);
  touchF[touchF.length - 1].connect(rideG); rideG.connect(flipSplit); flipG.forEach((g, c) => { flipSplit.connect(g, c); g.connect(flipJoin, 0, c); });
  flipJoin.connect(spkLim); spkLim.connect(spkMakeup);
  const spkOut = gain(); spkMakeup.connect(spkOut); spkOut.connect(ctx.destination);
  // gains in dB, at most ±4 each; glides over sec (never faster than half a second)
  let touchNow = [0, 0, 0, 0, 0], rideNow = 0;
  const glide = (p, v, sec) => { const n = now(); p.cancelScheduledValues(n); p.setValueAtTime(p.value, n); p.linearRampToValueAtTime(v, n + Math.max(0.5, sec)); };
  function touchSet(gains, sec = 4) {
    touchNow = TOUCH.map((_, i) => Math.max(-4, Math.min(4, +(gains && gains[i]) || 0)));
    touchF.forEach((b, i) => glide(b.gain, touchNow[i], sec));
  }
  function rideSet(db, sec = 4) { rideNow = Math.max(-6, Math.min(6, +db || 0)); glide(rideG.gain, db2g(rideNow), sec); }
  // The touch-up as built, in dB at the given frequencies (for the picture and the tests)
  function touchResponse(freqs) {
    const fa = new Float32Array(freqs), mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length), out = freqs.map(() => 0);
    touchF.forEach(b => { b.getFrequencyResponse(fa, mag, ph); mag.forEach((m, i) => { out[i] += 20 * Math.log10(Math.max(1e-9, m)); }); });
    return out;
  }
  let roomCur = null, roomKey = '', roomBypassed = false;
  // One complete correction: { pk: [[{f,g,q}…], […]], trimDb: [l, r], delayMs: [l, r] }, scaled by amount (0..1)
  function roomChain(fit, amount, align) {
    const split = ctx.createChannelSplitter(2), join = ctx.createChannelMerger(2), out = gain(0), nodes = [split, join, out];
    roomIn.connect(split);
    for (let c = 0; c < 2; c++) {
      let last = null; const link = n => { if (last) last.connect(n); else split.connect(n, c); last = n; nodes.push(n); };
      const d = align ? Math.min(20, Math.max(0, +fit.delayMs[c] || 0)) : 0;
      if (d > 0) { const dl = ctx.createDelay(0.05); dl.delayTime.value = Math.round(d / 1000 * ctx.sampleRate) / ctx.sampleRate; link(dl); }
      for (const p of (fit.pk[c] || []).slice(0, 20)) {
        const b = ctx.createBiquadFilter(); b.type = 'peaking'; b.frequency.value = Math.max(5, Math.min(ctx.sampleRate * 0.49, p.f)); b.Q.value = p.q; b.gain.value = p.g * amount; link(b);
      }
      link(gain(db2g((+fit.trimDb[c] || 0) * amount)));
      last.connect(join, 0, c);
    }
    join.connect(out); out.connect(roomSum);
    return { out, nodes, eq: nodes.filter(n => n instanceof BiquadFilterNode), parts: nodes };
  }
  // r: { on, fit, amount (0..1), align } or null. Builds and crossfades only when something changed.
  function roomSet(r) {
    const on = !!(r && r.on && r.fit && !roomBypassed);
    const amount = r && r.amount != null ? Math.max(0, Math.min(1, +r.amount)) : 1, align = !r || r.align !== false;
    const key = on ? JSON.stringify([r.fit, amount, align]) : 'off';
    if (key === roomKey) return;
    roomKey = key;
    const t = now(), F = 0.03, old = roomCur;
    roomCur = on ? roomChain(r.fit, amount, align) : null;
    if (roomCur) { roomCur.out.gain.setValueAtTime(0, t); roomCur.out.gain.linearRampToValueAtTime(1, t + F); }
    roomStraight.gain.cancelScheduledValues(t); roomStraight.gain.setValueAtTime(roomStraight.gain.value, t); roomStraight.gain.linearRampToValueAtTime(on ? 0 : 1, t + F);
    if (old) {
      old.out.gain.cancelScheduledValues(t); old.out.gain.setValueAtTime(old.out.gain.value, t); old.out.gain.linearRampToValueAtTime(0, t + F);
      setTimeout(() => { try { roomIn.disconnect(old.nodes[0]); } catch (_) {} old.nodes.forEach(n => { try { n.disconnect(); } catch (_) {} }); }, 200);
    }
  }
  // f: [left, right] true = flipped. The gain glides through zero in 20 ms, so there's no click.
  let flipNow = [false, false];
  function speakerFlip(f) {
    const nf = [!!(f && f[0]), !!(f && f[1])]; if (nf[0] === flipNow[0] && nf[1] === flipNow[1]) return;
    flipNow = nf; const t = now();
    flipG.forEach((g, c) => { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(nf[c] ? -1 : 1, t + 0.02); });
  }
  const flipInfo = () => flipG.map(g => g.gain.value < 0);
  let roomLast = null;
  function roomApply(r) { roomLast = r; roomSet(r); }
  // Takes the correction out (for measuring the room as it is) and puts it back.
  function roomBypass(b) { roomBypassed = !!b; roomKey = ''; roomSet(roomLast); }
  function wrapMeasure(b) { wrapMeasuring = !!b; wrapBypassUpdate(); }
  // The correction as built, in dB at the given frequencies, for one speaker (0 left, 1 right). For checks and tests.
  function roomResponse(freqs, ch = 0) {
    const out = freqs.map(() => 0); if (!roomCur) return out;
    const fa = new Float32Array(freqs), mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length);
    // the chain's nodes are in order: split, join, out, then the left speaker's (delay?, filters…, trim), then the right's
    const parts = roomCur.parts.slice(3); let c = 0;
    for (const n of parts) {
      if (c === ch && n instanceof BiquadFilterNode) { n.getFrequencyResponse(fa, mag, ph); mag.forEach((m, i) => { out[i] += 20 * Math.log10(m); }); }
      if (c === ch && n instanceof GainNode) { const g = 20 * Math.log10(Math.max(1e-9, n.gain.value)); for (let i = 0; i < out.length; i++) out[i] += g; }
      if (n instanceof GainNode) c++;
    }
    return out;
  }
  const roomInfo = () => ({ on: !!roomCur, bypassed: roomBypassed, filters: roomCur ? roomCur.eq.length : 0, delays: roomCur ? roomCur.nodes.filter(n => n instanceof DelayNode).map(n => +(n.delayTime.value * 1000).toFixed(3)) : [] });
  // What the audience hears, for live streaming: the exact samples, taken on the audio thread (see stream-tap-worklet.js).
  let tapNode = null, tapCb = null;
  async function pcmTapStart(cb) {
    if (!tapNode) {
      await ctx.audioWorklet.addModule('js/stream-tap-worklet.js');
      tapNode = new AudioWorkletNode(ctx, 'stream-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
      merger.connect(tapNode);
      const silent = gain(0); tapNode.connect(silent); silent.connect(ctx.destination); // keeps the tap running
      tapNode.port.onmessage = e => { if (tapCb) tapCb(e.data); };
    }
    tapCb = cb;
    tapNode.port.postMessage({ on: true });
  }
  function pcmTapStop() { tapCb = null; if (tapNode) tapNode.port.postMessage({ on: false }); }
  const anL = ctx.createAnalyser(), anR = ctx.createAnalyser(); anL.fftSize = anR.fftSize = 2048;
  balL.connect(anL); balR.connect(anR);
  const bufL = new Float32Array(anL.fftSize), bufR = new Float32Array(anR.fftSize);

  // smooth parameter change, never a click
  // Clears what's scheduled on a level from now on. A fade curve already under way must be cut off at this moment
  // (cancelAndHoldAtTime): cancelScheduledValues leaves it running, and the next change would then overlap it and
  // throw (pressing Restart, GO or Stop in the middle of a crossfade).
  const cut = (p, n) => { if (p.cancelAndHoldAtTime) { try { p.cancelAndHoldAtTime(n); return; } catch (_) { /* fall back */ } } p.cancelScheduledValues(n); };
  const ramp = (param, v, t = 0.05) => { const n = now(); param.cancelScheduledValues(n); param.setValueAtTime(param.value, n); param.linearRampToValueAtTime(v, n + t); };

  /* ---------- decks ---------- */
  class Deck {
    constructor(name, el, bus) {
      this.name = name; this.el = el; this.track = null; this.url = '';
      this.src = ctx.createMediaElementSource(el);
      this.trim = gain(); this.fader = gain(0);
      this.src.connect(this.trim); this.trim.connect(this.fader); this.fader.connect(bus || program);
      this.fadeEnd = 0; this.onError = null;
      el.preload = 'auto';
      el.addEventListener('error', () => { if (this.url && this.onError) this.onError(this, el.error); });
    }
    get playing() { return !this.el.paused && !this.el.ended; }
    get time() { return this.el.currentTime || 0; }
    // Loads a file and waits until it can play. Rejects after a timeout so a bad file can't hang the show.
    load(track, url, trimDb, startAt = 0) {
      this.track = track; this.url = url;
      this.trim.gain.value = db2g(trimDb || 0);
      const el = this.el;
      return new Promise((resolve, reject) => {
        let done = false;
        const finish = (ok, err) => { if (done) return; done = true; clearTimeout(timer); el.removeEventListener('canplay', onReady); el.removeEventListener('error', onErr); ok ? resolve() : reject(err); };
        const onReady = () => {
          if (startAt > 0 && Math.abs(el.currentTime - startAt) > 0.05) { el.currentTime = startAt; return; } // wait for the seek's canplay
          finish(true);
        };
        const onErr = () => finish(false, new Error(el.error ? `Can't play this file (${['', 'loading was interrupted', 'the file could not be read', 'the file is damaged', 'the file is missing or not a format this app can play'][el.error.code] || el.error.code})` : "Can't play this file"));
        const timer = setTimeout(() => finish(false, new Error('The file took too long to load.')), 12000);
        el.addEventListener('canplay', onReady); el.addEventListener('error', onErr);
        if (el.src !== url) { el.src = url; el.load(); }
        else if (el.readyState >= 3) { if (startAt > 0 || el.currentTime > 0) { el.currentTime = startAt; } else onReady(); }
        else el.load();
      });
    }
    async play(level = 1, fadeIn = 0) {
      this.token = (this.token || 0) + 1; clearTimeout(this.stopTimer);
      const n = now();
      cut(this.fader.gain, n);
      if (fadeIn > 0) { this.fader.gain.setValueAtTime(0, n); this.fade(level, fadeIn, 'in'); }
      else this.fader.gain.setValueAtTime(level, n);
      await this.el.play();
    }
    // Fades to a level. Equal-power curves for crossfades so the mix doesn't dip in the middle.
    fade(to, sec, shape = 'lin') {
      const n = now(), p = this.fader.gain, from = p.value;
      cut(p, n);
      if (sec <= 0.01) { p.setValueAtTime(to, n); this.fadeEnd = n; return; }
      // The equal-power shape is drawn as short straight steps rather than one setValueCurveAtTime: a curve can't be
      // interrupted cleanly (a new level inside it throws), while straight steps can be cancelled at any moment, so a
      // press of GO, Stop or Restart in the middle of a fade always takes over.
      const steps = Math.max(4, Math.min(48, Math.round(sec * 24)));
      p.setValueAtTime(from, n);
      for (let i = 1; i <= steps; i++) {
        const x = i / steps;
        const w = shape === 'in' ? Math.sin(x * Math.PI / 2) : x;
        const v = shape === 'out' ? to + (from - to) * Math.cos(x * Math.PI / 2) : from + (to - from) * w;
        p.linearRampToValueAtTime(i === steps ? to : v, n + sec * x);
      }
      this.fadeEnd = n + sec;
    }
    pause() { this.el.pause(); }
    resume() { return this.el.play(); }
    // Stops with a tiny fade so there's no click. A play() before the fade ends cancels the stop.
    stop(fadeSec = 0.04) {
      const token = this.token = (this.token || 0) + 1;
      this.fade(0, fadeSec);
      clearTimeout(this.stopTimer);
      this.stopTimer = setTimeout(() => { if (this.token === token) this.el.pause(); }, fadeSec * 1000 + 40);
    }
    unload() { clearTimeout(this.stopTimer); this.el.pause(); this.el.removeAttribute('src'); this.el.load(); this.track = null; this.url = ''; const g = this.fader.gain; try { g.cancelScheduledValues(0); g.value = 0; } catch (_) { try { g.setValueAtTime(0, ctx.currentTime + 0.05); } catch (__) { /* silent anyway: the source is gone */ } } } // a fade still running mustn't make this throw
  }

  /* ---------- hot sounds with ducking ---------- */
  const hot = new Map(); // id -> { src, g }
  let duckDb = -12;
  function updateDuck() {
    const ducking = [...hot.values()].some(h => h.duck);
    const target = ducking ? db2g(duckDb) : 1;
    const n = now(); duck.gain.cancelScheduledValues(n); duck.gain.setValueAtTime(duck.gain.value, n);
    duck.gain.linearRampToValueAtTime(target, n + (ducking ? 0.15 : 0.8));
  }
  function playHot(id, buffer, levelDb = 0, onEnd, duckIt = true) {
    stopHot(id, 0.02);
    const src = ctx.createBufferSource(); src.buffer = buffer;
    const g = gain(db2g(levelDb)); src.connect(g); g.connect(hotBus);
    const item = { src, g, duck: duckIt, started: now() + 0.02, dur: buffer.duration }; hot.set(id, item);
    src.onended = () => { if (hot.get(id) === item) { hot.delete(id); updateDuck(); } try { g.disconnect(); } catch (_) {} if (onEnd) onEnd(); };
    updateDuck();
    src.start(now() + 0.02);
  }
  function stopHot(id, fadeSec = 0.15) {
    const item = hot.get(id); if (!item) return;
    hot.delete(id);
    ramp(item.g.gain, 0, fadeSec);
    try { item.src.stop(now() + fadeSec + 0.01); } catch (_) {}
    updateDuck();
  }
  const hotPlaying = id => hot.has(id);
  const hotProgress = id => { const h = hot.get(id); return h ? Math.max(0, Math.min(1, (now() - h.started) / h.dur)) : 0; };

  /* ---------- test signals ---------- */
  let testNodes = [];
  function pinkNoise(seconds = 8) {
    const n = Math.floor(ctx.sampleRate * seconds), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, sum = 0;
    for (let i = 0; i < n; i++) { // Paul Kellet's pink filter
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926; sum += d[i] * d[i];
    }
    const k = 0.25 / Math.sqrt(sum / n); // -12 dBFS RMS, so peaks rarely reach full scale; the level gain adds the rest
    for (let i = 0; i < n; i++) d[i] = Math.max(-1, Math.min(1, d[i] * k));
    return b;
  }
  let pinkBuf = null;
  // kind: tone | pink | sweep | voice ; channel: L | R | both | phase ; levelDb: RMS level in dBFS
  function testStart(kind, channel = 'both', levelDb = -20, { viaGeq = false } = {}) {
    testStop();
    wrapMeasure(true);   // test sounds skip Surround Wrap, as in the plugin (Left only must stay on the left)
    let src;
    if (kind === 'pink') { pinkBuf = pinkBuf || pinkNoise(); src = ctx.createBufferSource(); src.buffer = pinkBuf; src.loop = true; }
    else {
      src = ctx.createOscillator(); src.type = 'sine';
      if (kind === 'sweep') { src.frequency.setValueAtTime(20, now()); src.frequency.exponentialRampToValueAtTime(20000, now() + 12); }
      else src.frequency.value = kind === 'low' ? 60 : 1000;
    }
    const lvl = gain(kind === 'pink' ? db2g(levelDb + 12.04) : db2g(levelDb) * Math.SQRT2); // sine: peak = RMS × √2
    const merge = ctx.createChannelMerger(2);
    src.connect(lvl);
    if (channel === 'L' || channel === 'both' || channel === 'phase') lvl.connect(merge, 0, 0);
    if (channel === 'R' || channel === 'both') lvl.connect(merge, 0, 1);
    let inv = null;
    if (channel === 'phase') { inv = gain(-1); lvl.connect(inv); inv.connect(merge, 0, 1); }
    const env = gain(0); merge.connect(env); env.connect(viaGeq ? geqIn : testBus); env.connect(refTap);
    ramp(env.gain, 1, 0.05);
    src.start();
    if (kind === 'sweep') src.stop(now() + 12.2);
    testNodes = [src, lvl, merge, env, inv].filter(Boolean);
    testNodes.env = env;
    return src;
  }
  function testStop() {
    if (!sweepRec) wrapMeasure(false);
    const nodes = testNodes; testNodes = [];
    if (!nodes.length) return;
    ramp(nodes.env.gain, 0, 0.05);
    setTimeout(() => nodes.forEach(n => { try { n.stop && n.stop(); } catch (_) {} try { n.disconnect(); } catch (_) {} }), 120);
  }

  /* ---------- microphone (PA calibration) ---------- */
  let mic = null;
  async function micStart(deviceId) {
    micStop();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser(); an.fftSize = 4096; src.connect(an);
    const spec = ctx.createAnalyser(); spec.fftSize = 32768; spec.smoothingTimeConstant = 0; src.connect(spec);
    mic = { stream, src, an, spec, buf: new Float32Array(an.fftSize), smooth: -100, label: (stream.getAudioTracks()[0] || {}).label || '' };
    return true;
  }
  // Power in each third-octave band around the given centre frequencies, in dB, from one look at the mic, and the
  // same for what is being sent to the speakers at that moment. Mic minus sent = what the speakers and room do.
  let simRoom = null, outSpec = null;
  function micBands(freqs) {
    const an = simRoom ? simRoom.an : mic && mic.spec; if (!an) return null;
    if (!outSpec) { outSpec = ctx.createAnalyser(); outSpec.fftSize = 32768; outSpec.smoothingTimeConstant = 0; spkOut.connect(outSpec); }
    return { mic: bandsOf(an, freqs), out: bandsOf(outSpec, freqs) };
  }
  const binBufs = new WeakMap();
  function bandsOf(an, freqs) {
    let db = binBufs.get(an); if (!db || db.length !== an.frequencyBinCount) { db = new Float32Array(an.frequencyBinCount); binBufs.set(an, db); }
    an.getFloatFrequencyData(db);
    const hz = ctx.sampleRate / an.fftSize, half = Math.pow(2, 1 / 6);
    return freqs.map(f => {
      const lo = Math.max(1, Math.floor(f / half / hz)), hi = Math.min(db.length - 1, Math.max(lo, Math.ceil(f * half / hz)));
      let p = 0; for (let k = lo; k <= hi; k++) p += Math.pow(10, db[k] / 10);
      return 10 * Math.log10(p + 1e-20);
    });
  }
  // For the automated test only: a pretend room between the speakers and a pretend (mono) microphone. bands: filters
  // for both speakers. Options: delayMs (the sound's travel time and the sound card's delay), echo { ms, db } (a late
  // reflection), noiseDb (pink background noise at the mic, dBFS RMS), tone { f, db } (a ring), gainDb (how much quieter the mic is than what's
  // sent), right { bands, delayMs, gainDb } (the right speaker's own filters instead, extra distance and level).
  function simulateRoom(bands, o = {}) {
    if (simRoom) { try { spkOut.disconnect(simRoom.split); } catch (_) {} try { simRoom.nodes.forEach(n => n.disconnect()); } catch (_) {} try { if (simRoom.noise) simRoom.noise.stop(); } catch (_) {} try { if (simRoom.tone) { simRoom.tone.stop(); simRoom.tone.disconnect(); } } catch (_) {} simRoom = null; }
    if (!bands) return;
    const mk = list => list.map(b => { const n = ctx.createBiquadFilter(); n.type = b.type || 'peaking'; n.frequency.value = b.f; n.Q.value = b.q || 1.4; n.gain.value = b.gain || 0; return n; });
    const smp = ms => Math.round(ms / 1000 * ctx.sampleRate) / ctx.sampleRate; // whole samples: a fractional delay would dull the treble
    const split = ctx.createChannelSplitter(2), sum = gain(); sum.channelCount = 1; sum.channelCountMode = 'explicit';
    const R = o.right || {}, filt = [mk(bands), mk(R.bands || bands)], extra = [split, sum];
    spkOut.connect(split);
    filt.forEach((list, c) => {
      let last = null; const link = n => { if (last) last.connect(n); else split.connect(n, c); last = n; extra.push(n); };
      list.forEach(link);
      if (c === 1 && R.delayMs) { const d = ctx.createDelay(0.1); d.delayTime.value = smp(R.delayMs); link(d); }
      if (c === 1 && R.invert) link(gain(-1)); // a speaker wired backwards
      link(gain(db2g(c === 1 ? R.gainDb || 0 : 0)));
      last.connect(sum);
    });
    const an = ctx.createAnalyser(); an.fftSize = 32768; an.smoothingTimeConstant = 0;
    const dl = ctx.createDelay(1), out = gain(db2g(o.gainDb || 0)); dl.delayTime.value = smp(o.delayMs == null ? 10 : o.delayMs);
    sum.connect(dl); dl.connect(out); out.connect(an); extra.push(dl, out);
    if (o.echo) { const ed = ctx.createDelay(2), eg = gain(db2g(o.echo.db)); ed.delayTime.value = smp(o.echo.ms); dl.connect(ed); ed.connect(eg); eg.connect(out); extra.push(ed, eg); }
    let noise = null;
    if (o.noiseDb != null) { noise = ctx.createBufferSource(); noise.buffer = pinkNoise(4); noise.loop = true; const ng = gain(db2g(o.noiseDb + 12.04)); noise.connect(ng); ng.connect(out); noise.start(); extra.push(ng, noise); }
    // a steady tone at the mic only (a microphone on the mixer feeding back), dBFS RMS
    let tone = null;
    if (o.tone) { tone = ctx.createOscillator(); tone.frequency.value = o.tone.f; const tg = gain(db2g(o.tone.db) * Math.SQRT2); tone.connect(tg); tg.connect(out); tone.start(); extra.push(tg); }
    simRoom = { nodes: extra, split, filt, an, out, noise, tone };
  }
  // For the automated test: the pretend room's own filters for one speaker (0 left, 1 right), in dB (no echo, no noise).
  function simRoomResponse(freqs, ch = 0) {
    if (!simRoom) return freqs.map(() => 0);
    const fa = new Float32Array(freqs), mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length), tot = freqs.map(() => 0);
    simRoom.filt[ch].forEach(nd => { nd.getFrequencyResponse(fa, mag, ph); mag.forEach((m, i) => { tot[i] += 20 * Math.log10(m); }); });
    return tot;
  }
  const micLabel = () => simRoom ? 'simulated room' : mic ? mic.label : '';
  /* ---------- room measurement (Room EQ 2.0) ---------- */
  const refTap = gain(); // the plain test signal, before any processing (testStart feeds it)
  let rcModule = null, sweepRec = null;
  function sweepStop() { if (sweepRec) sweepRec.cancel(); }
  /* Room EQ 2.0 measurement: background-noise silence, a log sweep on the left speaker, a pause, a sweep on the
     right, a pause (the signal comes from roomeq-worker.js, the Room EQ plugin's own). The microphone and the
     plain signal are recorded sample for sample; the recording is cut to start where the signal started, so the
     analysis sees it exactly as the plugin does. through: measure through the correction (Check result);
     otherwise the correction is taken out while measuring, so the room is measured as it is.
     Resolves { rec, peak } or null if stopped. */
  async function roomMeasure({ sweep, pre, sweepLen, gap, total, amp = 0.1, through = false, onProgress } = {}) {
    if (!rcModule) rcModule = ctx.audioWorklet.addModule('js/rc-worklet.js').catch(e => { rcModule = null; throw e; });
    await rcModule;
    sweepStop(); testStop();
    const micNode = simRoom ? simRoom.out : mic && mic.src;
    if (!micNode) throw new Error('the microphone is not open');
    const sr = ctx.sampleRate, n = total + Math.round(1.5 * sr);
    const buf = ctx.createBuffer(2, total, sr);
    buf.getChannelData(0).set(sweep, pre); buf.getChannelData(1).set(sweep, pre + sweepLen + gap);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const node = new AudioWorkletNode(ctx, 'rc-recorder', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', processorOptions: { length: n } });
    const silent = gain(0); node.connect(silent); silent.connect(ctx.destination);
    micNode.connect(node, 0, 0); refTap.connect(node, 0, 1);
    const env = gain(1); src.connect(env); env.connect(testBus); src.connect(refTap);
    roomBypass(!through); wrapMeasure(true);
    return new Promise(res => {
      const cleanup = () => {
        try { src.stop(); } catch (_) {} [src, env].forEach(x => { try { x.disconnect(); } catch (_) {} });
        try { micNode.disconnect(node); } catch (_) {} try { refTap.disconnect(node); } catch (_) {} try { node.disconnect(); silent.disconnect(); } catch (_) {}
        node.port.onmessage = null; sweepRec = null; roomBypass(false); if (!testNodes.length) wrapMeasure(false);
      };
      sweepRec = { cancel: () => { try { node.port.postMessage('stop'); } catch (_) {} cleanup(); res(null); } };
      node.port.onmessage = e => {
        const d = e.data;
        if (d.progress != null) { if (onProgress) onProgress(d.progress); return; }
        cleanup();
        // where the signal starts in the recording: the first sample over 1% of the sweep's peak, in both the plain
        // signal as recorded (an average of left and right) and the signal as made
        const thr = amp * 0.01, ref = d.ref, L = buf.getChannelData(0);
        let a = 0; while (a < d.n && Math.abs(ref[a]) <= thr * 0.5) a++;
        let b = 0; while (b < total && Math.abs(L[b]) <= thr) b++;
        const off = a - b;
        if (a >= d.n || off < 0 || off + total > d.n) { res({ rec: null, peak: d.peak, error: 'The test signal didn\'t reach the recorder. Try again.' }); return; }
        res({ rec: d.mic.slice(off, off + total), peak: d.peak });
      };
      src.start(now() + 0.15);
    });
  }
  // Live spectrum of what is going to the speakers (after every setting, the master and the balance), in the
  // 32 bands of the room EQ. Its own small analyser, made the first time it's asked for.
  // Beat detection for the Launchpad light show: how much the music's energy jumped since the last look
  // (spectral flux up to 2.5 kHz, with the kick-drum range counted three times). Its own small analyser.
  let beatAn = null, beatBuf = null, beatPrev = null;
  function beatFlux() {
    if (!beatAn) { beatAn = ctx.createAnalyser(); beatAn.fftSize = 2048; beatAn.smoothingTimeConstant = 0; merger.connect(beatAn); beatBuf = new Float32Array(beatAn.frequencyBinCount); beatPrev = new Float32Array(beatAn.frequencyBinCount); }
    beatAn.getFloatFrequencyData(beatBuf);
    const hz = ctx.sampleRate / beatAn.fftSize; let flux = 0;
    for (let i = 1; i * hz < 2500; i++) {
      const m = Math.pow(10, Math.max(-120, beatBuf[i]) / 20), d = m - beatPrev[i]; beatPrev[i] = m;
      if (d > 0) flux += i * hz < 160 ? d * 3 : d;
    }
    return flux;
  }
  let liveAn = null;
  function spectrum(freqs) {
    if (!liveAn) { liveAn = ctx.createAnalyser(); liveAn.fftSize = 8192; liveAn.smoothingTimeConstant = 0.6; merger.connect(liveAn); }
    return bandsOf(liveAn, freqs);
  }
  function micLevel() {
    if (!mic) return null;
    mic.an.getFloatTimeDomainData(mic.buf);
    let s = 0; for (const v of mic.buf) s += v * v;
    const db = g2db(Math.sqrt(s / mic.buf.length));
    mic.smooth = mic.smooth < -99 ? db : mic.smooth * 0.9 + db * 0.1;
    return { now: db, avg: mic.smooth };
  }
  function micStop() { if (!mic) return; mic.stream.getTracks().forEach(t => t.stop()); try { mic.src.disconnect(); } catch (_) {} mic = null; }

  /* ---------- show mic (live room monitoring) ----------
     The Room EQ microphone left in place during the show. Its own stream (so measuring the room can still open
     the mic as before), fed with the speaker feed to the show mic tap on the audio thread, which hands both to
     the analysis worker without passing through the page (showmic-worklet.js, showmic-worker.js). */
  let sm = null, smModule = null;
  async function showMicStart({ deviceId, baseline, onReport } = {}) {
    showMicStop();
    if (!smModule) smModule = ctx.audioWorklet.addModule('js/showmic-worklet.js').catch(e => { smModule = null; throw e; });
    await smModule;
    let stream = null, src;
    if (simRoom) src = simRoom.out; // the automated test's pretend room and mic
    else {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      src = ctx.createMediaStreamSource(stream);
    }
    const node = new AudioWorkletNode(ctx, 'show-mic-tap', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCountMode: 'explicit', channelInterpretation: 'speakers', channelCount: 2 });
    const silent = gain(0); node.connect(silent); silent.connect(ctx.destination); // keeps it running
    const micIn = gain(); micIn.channelCount = 1; micIn.channelCountMode = 'explicit';
    src.connect(micIn); micIn.connect(node, 0, 0); spkOut.connect(node, 0, 1);
    const worker = new Worker('js/showmic-worker.js'), ch = new MessageChannel();
    node.port.postMessage({ port: ch.port1 }, [ch.port1]);
    worker.postMessage({ op: 'init', sr: ctx.sampleRate, baseline: baseline || null, port: ch.port2 }, [ch.port2]);
    sm = { stream, src, node, silent, micIn, worker, paused: false, label: simRoom ? 'simulated room' : ((stream.getAudioTracks()[0] || {}).label || '') };
    worker.onmessage = e => { if (onReport) onReport(e.data); };
    worker.onerror = e => { if (onReport) onReport({ error: e.message || 'the show mic analysis stopped' }); };
    node.port.postMessage({ on: true });
    return { label: sm.label };
  }
  function showMicStop() {
    if (!sm) return;
    const s = sm; sm = null;
    try { s.node.port.postMessage({ on: false }); } catch (_) {}
    try { s.worker.terminate(); } catch (_) {}
    if (s.stream) s.stream.getTracks().forEach(t => t.stop());
    [s.micIn, s.node, s.silent].forEach(n => { try { n.disconnect(); } catch (_) {} });
    try { spkOut.disconnect(s.node); } catch (_) {}
    try { s.src.disconnect(s.micIn); } catch (_) {}
  }
  // For the automated test: after the pretend room is rebuilt, listen to its new microphone
  function showMicRelink() { if (!sm || sm.stream || !simRoom) return; try { sm.src.disconnect(sm.micIn); } catch (_) {} sm.src = simRoom.out; sm.src.connect(sm.micIn); }
  // to the analysis: { op: 'learn', sec } | { op: 'cancelLearn' } | { op: 'baseline', baseline } | { op: 'every', n }
  function showMicCmd(msg) { if (sm) sm.worker.postMessage(msg); }
  // paused: the tap on the audio thread stops handing anything over (no work anywhere)
  function showMicPause(p) { if (!sm || sm.paused === !!p) return; sm.paused = !!p; sm.node.port.postMessage({ on: !p }); }
  const showMicInfo = () => sm ? { on: true, paused: sm.paused, label: sm.label, live: !sm.stream || sm.stream.getAudioTracks().some(t => t.readyState === 'live') } : { on: false };
  const speakerLimiterGr = () => spkLim.reduction || 0;
  const testRunning = () => testNodes.length > 0 || !!sweepRec;

  /* ---------- meters ---------- */
  const meter = { peakL: -90, peakR: -90, holdL: -90, holdR: -90, holdT: 0 };
  function meters() {
    anL.getFloatTimeDomainData(bufL); anR.getFloatTimeDomainData(bufR);
    let pl = 0, pr = 0, sl = 0, sr = 0;
    for (let i = 0; i < bufL.length; i++) { const a = bufL[i], b = bufR[i]; sl += a * a; sr += b * b; const aa = Math.abs(a), bb = Math.abs(b); if (aa > pl) pl = aa; if (bb > pr) pr = bb; }
    const PL = g2db(pl), PR = g2db(pr);
    meter.peakL = Math.max(PL, meter.peakL - 1.2); meter.peakR = Math.max(PR, meter.peakR - 1.2);
    const t = performance.now();
    if (PL > meter.holdL || PR > meter.holdR || t - meter.holdT > 1500) { meter.holdL = Math.max(PL, t - meter.holdT > 1500 ? -90 : meter.holdL); meter.holdR = Math.max(PR, t - meter.holdT > 1500 ? -90 : meter.holdR); meter.holdT = t; }
    return { peakL: meter.peakL, peakR: meter.peakR, rmsL: g2db(Math.sqrt(sl / bufL.length)), rmsR: g2db(Math.sqrt(sr / bufR.length)), holdL: meter.holdL, holdR: meter.holdR, gr: limiter.reduction || 0 };
  }

  /* ---------- phase scope ---------- */
  // The goniometer and correlation meter. 'program' is the mix after the master and the balance (what the meters,
  // the live stream and recordings get); 'speakers' is what really leaves for the speakers, after Surround Wrap, the
  // room correction and any speaker polarity flip. Correlation: +1 the same in both speakers (mono), 0 unrelated,
  // -1 one speaker pushing while the other pulls (out of phase: the bass and the centre vanish between them).
  // monoDb: how much quieter the mix gets summed to one speaker (0 dB mono, -3 dB unrelated, far below if out of phase).
  let scopeSpk = null;
  const scopeSt = { slow: null, t: 0, src: '' };
  function scope(src) {
    if (scopeSt.src !== src) { scopeSt.src = src; scopeSt.slow = null; }
    let L = bufL, R = bufR;
    if (src === 'speakers') {
      if (!scopeSpk) {
        const sp = ctx.createChannelSplitter(2), a = ctx.createAnalyser(), b = ctx.createAnalyser(); a.fftSize = b.fftSize = 2048;
        spkOut.connect(sp); sp.connect(a, 0); sp.connect(b, 1);
        scopeSpk = { a, b, L: new Float32Array(2048), R: new Float32Array(2048) };
      }
      scopeSpk.a.getFloatTimeDomainData(scopeSpk.L); scopeSpk.b.getFloatTimeDomainData(scopeSpk.R); L = scopeSpk.L; R = scopeSpk.R;
    } else { anL.getFloatTimeDomainData(bufL); anR.getFloatTimeDomainData(bufR); }
    let sl = 0, sr = 0, slr = 0, pk = 0;
    for (let i = 0; i < L.length; i++) { const a = L[i], b = R[i]; sl += a * a; sr += b * b; slr += a * b; const m = Math.max(Math.abs(a), Math.abs(b)); if (m > pk) pk = m; }
    const n = L.length, quiet = 1e-6 * n; // -60 dBFS
    let corr = null, side = '';
    if (sl > quiet && sr > quiet) corr = Math.max(-1, Math.min(1, slr / Math.sqrt(sl * sr)));
    else if (sl > quiet * 10) side = 'L'; else if (sr > quiet * 10) side = 'R';
    const monoDb = sl + sr > quiet ? 10 * Math.log10(Math.max(1e-9, (sl + sr + 2 * slr) / (2 * (sl + sr)))) : null;
    // the slow reading (about 1.2 s), so a moment of wide reverb doesn't look like a fault
    const t = performance.now(), dt = Math.min(0.5, (t - (scopeSt.t || t)) / 1000); scopeSt.t = t;
    if (corr == null) { if (!side && scopeSt.slow != null) scopeSt.slow = null; }
    else scopeSt.slow = scopeSt.slow == null ? corr : scopeSt.slow + (corr - scopeSt.slow) * (1 - Math.exp(-dt / 1.2));
    return { L, R, peak: pk, corr, slow: scopeSt.slow, monoDb, side, src: src === 'speakers' ? 'speakers' : 'program' };
  }

  /* ---------- settings ---------- */
  function apply(s) {
    s = s || {};
    const eqOn = s.eqOn !== false;
    (s.eq || [0, 0, 0, 0, 0]).forEach((v, i) => { if (eq[i]) ramp(eq[i].gain, eqOn ? Math.max(-12, Math.min(12, +v || 0)) : 0, 0.1); });
    const gOn = !!s.geqOn;
    (s.geq || []).forEach((v, i) => { if (geq[i]) ramp(geq[i].gain, Math.max(-12, Math.min(12, +v || 0)), 0.1); });
    ramp(geqOn.gain, gOn ? 1 : 0, 0.08); ramp(geqOff.gain, gOn ? 0 : 1, 0.08);
    ramp(hpf.frequency, s.hpf ? 60 : 20, 0.1);
    applyFx(s.fx || {}); applyVerb(s.verb);
    const limOn = s.limiterOn !== false;
    limiter.threshold.value = Math.max(-12, Math.min(0, s.ceiling == null ? -1.5 : +s.ceiling));
    ramp(limiterOn.gain, limOn ? 1 : 0, 0.05); ramp(limiterBypass.gain, limOn ? 0 : 1, 0.05);
    ramp(master.gain, db2g(Math.max(-60, Math.min(12, +s.masterDb || 0))), 0.1);
    const bal = Math.max(-1, Math.min(1, +s.balance || 0)); // -1 left … +1 right
    const trimL = db2g(+s.trimL || 0), trimR = db2g(+s.trimR || 0);
    ramp(balL.gain, trimL * (bal > 0 ? 1 - bal : 1), 0.1); ramp(balR.gain, trimR * (bal < 0 ? 1 + bal : 1), 0.1);
    duckDb = Math.max(-40, Math.min(0, s.duckDb == null ? -12 : +s.duckDb));
    ramp(hotBus.gain, db2g(+s.hotDb || 0), 0.1);
    updateDuck();
    const rm = s.room;
    roomApply(rm && rm.fit ? { on: !!rm.on, fit: rm.fit, amount: (rm.amount == null ? 100 : +rm.amount) / 100, align: rm.align !== false } : null);
    wrapApply(rm && rm.wrap);
    speakerFlip(rm && rm.flip);
  }
  const setMasterDb = db => ramp(master.gain, db2g(db), 0.2);
  const FX_DEFAULT = { on: false, glue: 0.5, tone: 0, width: 1, weight: 0, air: 0, xover: [120, 1000, 6000], weightSrc: 120, airSrc: 5000, bassCentre: true,
    depth: 0, depthSrc: 120, clean: 0, smooth: 0, level: 0, lufs: -16, lowCut: 80, hum: 60, gateThr: -50, gateRel: 150, deFreq: 6500, levelSpeed: 3,
    bands: [{ thr: -24, ratio: 2.5, att: 30, rel: 300, gain: 0, width: 1 }, { thr: -22, ratio: 2.5, att: 15, rel: 200, gain: 0, width: 1 },
      { thr: -22, ratio: 2.5, att: 8, rel: 150, gain: 0, width: 1.15 }, { thr: -24, ratio: 2.5, att: 4, rel: 120, gain: 0, width: 1.3 }] };
  const cl = (v, a, b, d) => { v = +v; return isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
  // The page's settings, as the plugin's parameters. Glue, Tone and Width scale the detailed settings in the plugin.
  // The plugin's own limiter stays off: the app's safety limiter (with its Ceiling) comes after Mid Verb.
  const LUFS_TARGETS = [-14, -16, -18, -23];
  function applyFx(f) {
    const on = !!f.on;
    const xo = (f.xover || FX_DEFAULT.xover), x1 = cl(xo[0], 40, 500, 120), x2 = cl(xo[1], 300, 4000, 1000), x3 = cl(xo[2], 2000, 14000, 6000);
    const v = { input: 0, output: 0, limiter: 0, ceiling: 0,
      glue: cl(f.glue, 0, 1, 0.5) * 100, tone: cl(f.tone, -1, 1, 0) * 100, width: cl(f.width, 0, 2, 1) * 100,
      sub_amt: cl(f.weight, 0, 1, 0) * 100, sub_freq: cl(f.weightSrc, 50, 250, 120), depth: cl(f.depth, 0, 1, 0) * 100,
      air_amt: cl(f.air, 0, 1, 0) * 100, air_freq: cl(f.airSrc, 2000, 10000, 5000), xover1: x1, xover2: x2, xover3: x3,
      clean: cl(f.clean, 0, 1, 0) * 100, smooth: cl(f.smooth, 0, 1, 0) * 100, level: cl(f.level, 0, 1, 0) * 100,
      lowcut: cl(f.lowCut, 20, 200, 80), hum: f.hum == 50 ? 1 : f.hum == 60 ? 2 : 0, gate_thr: cl(f.gateThr, -80, -20, -50),
      gate_rel: cl(f.gateRel, 20, 1000, 150), deess: cl(f.deFreq, 3000, 10000, 6500), lvl_spd: cl(f.levelSpeed, 0.5, 10, 3) };
    // the loudness target: the nearest of the plugin's four
    const lufs = cl(f.lufs, -30, -8, -16); v.lvl_tgt = LUFS_TARGETS.reduce((b, t, i) => Math.abs(t - lufs) < Math.abs(LUFS_TARGETS[b] - lufs) ? i : b, 0);
    const bassC = f.bassCentre !== false, W = cl(f.width, 0, 2, 1);
    for (let i = 0; i < 4; i++) {
      const p = (f.bands || [])[i] || FX_DEFAULT.bands[i], n = i + 1;
      let w = cl(p.width, 0, 2, 1); if (i === 0 && bassC) w = Math.min(1, w); // lows stay centred
      Object.assign(v, { [`b${n}_thr`]: cl(p.thr, -60, 0, -24), [`b${n}_ratio`]: cl(p.ratio, 1, 20, 2.5), [`b${n}_att`]: cl(p.att, 0.1, 100, 10),
        [`b${n}_rel`]: cl(p.rel, 10, 1000, 200), [`b${n}_gain`]: cl(p.gain, -12, 12, 0), [`b${n}_width`]: w * 100 });
      fxWidths[i] = i === 0 ? w * Math.min(1, W) : Math.min(2.5, w * W);
    }
    fixer.set(v); fixer.setBypass(!on);
  }
  const VERB_DEFAULT = { on: false, mix: 0.2, length: 1.8, predelay: 20, width: 1, lo: 300, hi: 5000 };
  function applyVerb(v) {
    v = { ...VERB_DEFAULT, ...(v || {}) };
    const lo = cl(v.lo, 100, 1000, 300), hi = cl(v.hi, 2000, 12000, 5000);
    verb.set({ mix: cl(v.mix, 0, 1, 0.2) * 100, length: cl(v.length, 0.3, 10, 1.8), predelay: cl(v.predelay, 0, 200, 20), lowcut: lo, highcut: hi, width: cl(v.width, 0, 1.5, 1) * 100 });
    verb.setBypass(!v.on);
  }
  // What's running: [{ id, name, version, source ('built-in' or 'added'), error }]
  const effects = () => [fixer.info(), verb.info(), roomTool.info()];
  // The compiled Room EQ module and its version, for the Room EQ worker (null if it didn't load)
  const roomEqModule = () => roomTool.mod && !roomTool.error ? { module: roomTool.mod.module, version: roomTool.mod.version, source: roomTool.mod.source } : null;

  /* ---------- output device ---------- */
  async function outputs() {
    let list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput');
    return list.map(d => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? 'System default' : 'Output ' + d.deviceId.slice(0, 6)) }));
  }
  async function inputs() {
    return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput').map(d => ({ id: d.deviceId, label: d.label || 'Microphone ' + d.deviceId.slice(0, 6) }));
  }
  let sinkId = '';
  async function setOutput(id) {
    if (typeof ctx.setSinkId !== 'function') return false;
    await ctx.setSinkId(id && id !== 'default' ? id : '');
    sinkId = id || '';
    return true;
  }

  /* ---------- analysis ---------- */
  let worker = null, wid = 0;
  const waiting = new Map();
  function getWorker() {
    if (worker) return worker;
    worker = new Worker('js/loudness-worker.js');
    worker.onmessage = e => { const w = waiting.get(e.data.id); if (w) { waiting.delete(e.data.id); e.data.error ? w.reject(new Error(e.data.error)) : w.resolve(e.data); } };
    worker.onerror = e => { waiting.forEach(w => w.reject(new Error('Analysis stopped: ' + (e.message || 'worker error')))); waiting.clear(); worker = null; };
    return worker;
  }
  // Decodes a file and measures it. Returns { lufs, peak, peaks, duration }, and the decoded buffer if keep is set (for hot sounds).
  async function analyze(url, { keep = false, maxBytes = 700 * 1024 * 1024 } = {}) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('File not found');
    const len = +res.headers.get('content-length') || 0;
    if (len > maxBytes) { res.body && res.body.cancel(); throw new Error('too-large'); }
    const data = await res.arrayBuffer();
    // Time limits, so one file that never finishes can't hold up measuring every song after it.
    const limit = (p, ms, what, onTimeout) => { let tm; return Promise.race([p, new Promise((_, rej) => { tm = setTimeout(() => { if (onTimeout) onTimeout(); rej(new Error(what)); }, ms); })]).finally(() => clearTimeout(tm)); };
    const secs = Math.max(60, Math.round(data.byteLength / (1024 * 1024)) * 2); // generous: 2 s per MB, at least a minute
    let buf = await limit(ctx.decodeAudioData(data), secs * 1000, `decoding took more than ${secs} s (audio state: ${ctx.state})`);
    const channels = [];
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) channels.push(new Float32Array(buf.getChannelData(c)));
    const rate = buf.sampleRate, kept = keep ? buf : null; buf = null; // the decoded copy can go now unless it's kept (hot sounds)
    const id = ++wid;
    const result = await limit(new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      getWorker().postMessage({ id, rate, channels, buckets: 2400 }, channels.map(c => c.buffer));
    }), secs * 1000, `measuring took more than ${secs} s`, () => { waiting.delete(id); if (worker) { worker.terminate(); worker = null; } });
    if (kept) result.buffer = kept;
    return result;
  }
  async function decode(url) { const res = await fetch(url); if (!res.ok) throw new Error('File not found'); return ctx.decodeAudioData(await res.arrayBuffer()); }

  // Keeps the audio running: Chromium can suspend a context after device changes.
  setInterval(() => { if (ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {}); }, 1000);

  return { ctx, Deck, program, db2g, g2db, ramp, apply, setMasterDb, playHot, stopHot, hotPlaying, hotProgress, testStart, testStop, micStart, micLevel, micStop, meters,
    outputs, inputs, setOutput, pcmTapStart, pcmTapStop, get sinkId() { return sinkId; }, analyze, decode, duckGain: duck, master, EQ_BANDS,
    GEQ_FREQS, geqResponse, micBands, micLabel, simulateRoom, simRoomResponse, roomMeasure, roomApply, roomBypass, roomResponse, roomInfo, speakerFlip, flipInfo, scope, beatFlux, sweepStop, spectrum, fxBands, FX_DEFAULT, VERB_DEFAULT, verbLevel, effects, loadEffects, fxReady,
    get liveStats() { const lufs = fixer.meter('lufs', -70); return { lufs, inLufs: lufs, rider: fixer.meter('rider', 0), gateGr: fixer.meter('gate_gr', 0), deGr: fixer.meter('deess_gr', 0) }; },
    get fixerReady() { return !!fixer.node && !fixer.error; }, get verbReady() { return !!verb.node && !verb.error; }, get roomEqReady() { return !!roomEqModule(); }, roomEqModule,
    showMicStart, showMicStop, showMicCmd, showMicPause, showMicInfo, showMicRelink, touchSet, rideSet, touchResponse, get touchNow() { return touchNow.slice(); }, get rideNow() { return rideNow; }, TOUCH, speakerLimiterGr, testRunning,
    get wrapReady() { return !!wrapFx.node && !wrapFx.error; }, wrapApply, wrapMeasure, wrapInfo: () => ({ ...wrapFx.info(), bypass: wrapFx.bypass, vals: { ...wrapFx.vals } }) };
})();
