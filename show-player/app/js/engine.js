// Audio engine: two show decks (so one song can crossfade into the next), a filler deck,
// hot sounds with ducking, EQ, the Audio Fixer (4-band compressor, width, sub and air octaves), a safety limiter, L/R balance,
// meters, test signals and microphone calibration. Uses the Web Audio API only.
//
//  deck A ─┐
//  deck B ─┼─ program ─ duck ─┐
//  filler ─┘                  ├─ mix ─ high-pass ─ EQ ×5 ─ 32-band EQ ─┬─ dry ────────┬─ limiter ─ master ─ balance ─ out
//  hot sounds ─ hotBus ───────┘                           └─ 3-band comp ─┘
//  test signals ───────────────────────────────────────────────────────────────── master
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

  /* Audio Fixer (the StreamingIdiot plugin's processing): tone tilt, then four bands split by Linkwitz-Riley
     crossovers (allpass-compensated, so the bands add back up flat), each with its own compressor and stereo
     width, plus Weight (an octave below the bass) and Air (an octave above the highs). Off = a straight dry path.
       tone ─┬─ LR4 low/high at X2 ─┬─ allpass X3 ─ split X1 ─ lows, low mids  ─┐
             │                      └─ allpass X1 ─ split X3 ─ high mids, highs ─┼─ each: compressor ─ gain ─ width ─┐
             ├─ low-pass (Weight source) ─ sub octave ─ smooth ─ Weight ─────────────────────────────────────────────┤
             └─ high-pass (Air source) ─ rectify (octave up) ─ high-pass ─ Air ──────────────────────────────────────┴─ sum */
  const fxDry = gain(1), fxWet = gain(0), fxOut = gain(), limiterIn = fxOut;
  eqOut.connect(fxDry); fxDry.connect(fxOut);
  // Butterworth sections. Low/high-pass Q is in dB in Web Audio (−3.01 dB = Q 0.707); all-pass Q is plain.
  const BW_DB = 20 * Math.log10(Math.SQRT1_2);
  const biq = (type, f) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = type === 'allpass' ? Math.SQRT1_2 : BW_DB; return n; };
  const lr4 = (type, f) => { const a = biq(type, f), b = biq(type, f); a.connect(b); return { in: a, out: b, set: v => { a.frequency.value = b.frequency.value = v; } }; };
  const fxIn = stereo(); eqOut.connect(fxIn);
  const toneLo = biq('lowshelf', 250), toneHi = biq('highshelf', 4000); toneLo.gain.value = 0; toneHi.gain.value = 0;
  // Live tools, first in line: Clean's low cut and hum notches here, then the gate, de-esser and level rider (worklet)
  const cleanHp = [biq('highpass', 10), biq('highpass', 10)];
  const hum = [1, 2, 3, 4, 5].map(() => { const n = ctx.createBiquadFilter(); n.type = 'peaking'; n.frequency.value = 60; n.Q.value = 18; n.gain.value = 0; return n; });
  fxIn.connect(cleanHp[0]); cleanHp[0].connect(cleanHp[1]);
  [cleanHp[1], ...hum].reduce((a, b) => { a.connect(b); return b; });
  const humOut = hum[hum.length - 1];
  humOut.connect(toneLo); toneLo.connect(toneHi);
  let liveNode = null, liveStats = { lufs: -70, inLufs: -70, rider: 0, gateGr: 0, deGr: 0 }, livePending = null;
  ctx.audioWorklet.addModule('js/live-worklet.js').then(() => {
    liveNode = new AudioWorkletNode(ctx, 'live-tools', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    liveNode.port.onmessage = e => { liveStats = e.data; };
    if (livePending) liveNode.port.postMessage(livePending);
    humOut.disconnect(); humOut.connect(liveNode); liveNode.connect(toneLo);
  }).catch(err => { try { console.warn('Live tools unavailable', err); } catch (_) {} });
  // Weight, Air and Depth are added to the bands after their compressors (fxSum), before the limiter.
  // Air's gentle lift (a high shelf, rising from about 6 kHz) is on that sum too.
  const fxSum = gain(), airShelf = ctx.createBiquadFilter(); airShelf.type = 'highshelf'; airShelf.frequency.value = 9000; airShelf.gain.value = 0;
  fxSum.connect(airShelf); airShelf.connect(fxWet); fxWet.connect(fxOut);
  // per-band stereo width: mid = (L+R)/2, side = (L-R)/2, L' = mid + side·w, R' = mid - side·w
  const widthStage = () => {
    const inp = stereo(), split = ctx.createChannelSplitter(2), out = ctx.createChannelMerger(2);
    const lm = gain(0.5), rm = gain(0.5), ls = gain(0.5), rs = gain(-0.5), mid = gain(), side = gain(), w = gain(1), inv = gain(-1);
    inp.connect(split); split.connect(lm, 0); split.connect(rm, 1); split.connect(ls, 0); split.connect(rs, 1);
    lm.connect(mid); rm.connect(mid); ls.connect(side); rs.connect(side); side.connect(w);
    mid.connect(out, 0, 0); mid.connect(out, 0, 1); w.connect(out, 0, 0); w.connect(inv); inv.connect(out, 0, 1);
    return { in: inp, out, w };
  };
  const X = { lowHigh: [lr4('lowpass', 1000), lr4('highpass', 1000)], ap3: biq('allpass', 6000), ap1: biq('allpass', 120),
    s1: [lr4('lowpass', 120), lr4('highpass', 120)], s3: [lr4('lowpass', 6000), lr4('highpass', 6000)] };
  toneHi.connect(X.lowHigh[0].in); toneHi.connect(X.lowHigh[1].in);
  X.lowHigh[0].out.connect(X.ap3); X.ap3.connect(X.s1[0].in); X.ap3.connect(X.s1[1].in);
  X.lowHigh[1].out.connect(X.ap1); X.ap1.connect(X.s3[0].in); X.ap1.connect(X.s3[1].in);
  const bandSrc = [X.s1[0].out, X.s1[1].out, X.s3[0].out, X.s3[1].out];
  const fxBand = bandSrc.map(src => {
    const c = ctx.createDynamicsCompressor(); c.threshold.value = -24; c.knee.value = 6; c.ratio.value = 1; c.attack.value = 0.01; c.release.value = 0.25;
    const g = gain(), ws = widthStage();
    src.connect(c); c.connect(g); g.connect(ws.in); ws.out.connect(fxSum);
    // for the picture: left and right of this band after everything
    const sp = ctx.createChannelSplitter(2), aL = ctx.createAnalyser(), aR = ctx.createAnalyser(); aL.fftSize = aR.fftSize = 1024;
    ws.out.connect(sp); sp.connect(aL, 0); sp.connect(aR, 1);
    return { c, g, ws, aL, aR, bL: new Float32Array(1024), bR: new Float32Array(1024), lvl: -90, wid: 0 };
  });
  // Air: an octave above the highs (full-wave rectifying the highs doubles their frequency)
  const airSrc = lr4('highpass', 5000), airShape = ctx.createWaveShaper(), airHp1 = biq('highpass', 8000), airHp2 = biq('highpass', 8000), airGain = gain(0);
  { const n = 2049, cv = new Float32Array(n); for (let i = 0; i < n; i++) cv[i] = Math.abs(i / (n - 1) * 2 - 1); airShape.curve = cv; airShape.oversample = '4x'; }
  toneHi.connect(airSrc.in); airSrc.out.connect(airShape); airShape.connect(airHp1); airHp1.connect(airHp2); airHp2.connect(airGain); airGain.connect(fxSum);
  // Air's exciter: harmonics of the highs above ~3 kHz (worklet, stereo), keeping only what lands above ~5 kHz
  const excSrc = lr4('highpass', 3000), excHp = lr4('highpass', 5000), excGain = gain(0);
  toneHi.connect(excSrc.in); excHp.out.connect(excGain); excGain.connect(fxSum);
  // Weight: an octave below the bass (AudioWorklet), smoothed to a round tone and kept above 28 Hz
  const subSrc = lr4('lowpass', 120), subSmooth = lr4('lowpass', 90), subHp = biq('highpass', 28), subGain = gain(0);
  toneHi.connect(subSrc.in); subSmooth.out.connect(subHp); subHp.connect(subGain); subGain.connect(fxSum);
  // Depth: harmonics of the bass (worklet), kept between 90 and 320 Hz
  const depthSrc = lr4('lowpass', 120), depthHp = lr4('highpass', 90), depthLp = lr4('lowpass', 320), depthGain = gain(0);
  toneHi.connect(depthSrc.in); depthHp.out.connect(depthLp.in); depthLp.out.connect(depthGain); depthGain.connect(fxSum);
  let subNode = null, subReady = false, depthNode = null, excNode = null;
  ctx.audioWorklet.addModule('js/octave-worklet.js').then(() => {
    subNode = new AudioWorkletNode(ctx, 'sub-octave', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    subSrc.out.connect(subNode); subNode.connect(subSmooth.in); subReady = true;
    depthNode = new AudioWorkletNode(ctx, 'bass-harmonics', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    depthSrc.out.connect(depthNode); depthNode.connect(depthHp.in);
    excNode = new AudioWorkletNode(ctx, 'high-exciter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    excSrc.out.connect(excNode); excNode.connect(excHp.in);
  }).catch(err => { try { console.warn('Weight (sub octave) unavailable', err); } catch (_) {} });
  // Live picture of the four bands: level, stereo width (side against mid) and how much each is compressing.
  function fxBands() {
    return fxBand.map(b => {
      b.aL.getFloatTimeDomainData(b.bL); b.aR.getFloatTimeDomainData(b.bR);
      let m = 0, sd = 0; for (let i = 0; i < b.bL.length; i++) { const l = b.bL[i], r = b.bR[i]; m += (l + r) * (l + r); sd += (l - r) * (l - r); }
      m = Math.sqrt(m / b.bL.length) / 2; sd = Math.sqrt(sd / b.bL.length) / 2;
      const lvl = g2db(Math.sqrt(m * m + sd * sd)), wid = m + sd > 1e-6 ? sd / (m + sd) : 0;
      return { level: lvl, width: wid, gr: b.c.reduction || 0 };
    });
  }
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1.5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.15;
  const limiterBypass = gain(0), limiterOn = gain(1);
  /* Mid Verb: a reverb that stays out of the lows and highs. Pre-delay, a band filter (12 dB/octave each side),
     a generated room tail, the band filter again (24 dB/octave overall), stereo width, then an equal-power mix. */
  const verbDry = gain(1), verbWetG = gain(0), verbOut = gain(), verbPre = ctx.createDelay(0.25);
  const vHp1 = biq('highpass', 300), vLp1 = biq('lowpass', 5000), vHp2 = biq('highpass', 300), vLp2 = biq('lowpass', 5000);
  const verbConv = ctx.createConvolver(); verbConv.normalize = false;
  const verbW = widthStage(), verbAn = ctx.createAnalyser(); verbAn.fftSize = 2048; const verbBuf = new Float32Array(2048);
  fxOut.connect(verbDry); verbDry.connect(verbOut);
  fxOut.connect(verbPre); verbPre.connect(vHp1); vHp1.connect(vLp1); vLp1.connect(verbConv); verbConv.connect(vHp2); vHp2.connect(vLp2);
  vLp2.connect(verbW.in); verbW.out.connect(verbWetG); verbWetG.connect(verbOut); verbWetG.connect(verbAn);
  let verbLen = 0, verbTimer = 0;
  function verbTail(len) { // decorrelated noise per side, falling 60 dB over the length, scaled to unit energy
    const sr = ctx.sampleRate, n = Math.max(256, Math.round(sr * len)), b = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c); let e = 0;
      for (let i = 0; i < n; i++) { const t = i / sr, v = (Math.random() * 2 - 1) * Math.exp(-6.91 * t / len) * Math.min(1, t / 0.004); d[i] = v; e += v * v; }
      const k = 1 / Math.sqrt(e); for (let i = 0; i < n; i++) d[i] *= k;
    }
    return b;
  }
  function verbLevel() { verbAn.getFloatTimeDomainData(verbBuf); let s = 0; for (const v of verbBuf) s += v * v; return g2db(Math.sqrt(s / verbBuf.length)); }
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
  merger.connect(roomIn); roomIn.connect(roomStraight); roomStraight.connect(roomSum);
  const spkLim = ctx.createDynamicsCompressor();
  spkLim.threshold.value = -0.3; spkLim.knee.value = 0; spkLim.ratio.value = 20; spkLim.attack.value = 0.001; spkLim.release.value = 0.1;
  // Chromium's compressor adds make-up gain ((1/gain at 0 dBFS)^0.6); this takes it back off, so below the threshold nothing changes
  const spkMakeup = gain(db2g(-0.6 * (0.3 - 0.3 / 20)));
  // Polarity per speaker (Room EQ: "Flip polarity"), for a speaker wired backwards that can't be rewired. Always in, like the wiring.
  const flipSplit = ctx.createChannelSplitter(2), flipJoin = ctx.createChannelMerger(2), flipG = [gain(1), gain(1)];
  roomSum.connect(flipSplit); flipG.forEach((g, c) => { flipSplit.connect(g, c); g.connect(flipJoin, 0, c); });
  flipJoin.connect(spkLim); spkLim.connect(spkMakeup);
  const spkOut = gain(); spkMakeup.connect(spkOut); spkOut.connect(ctx.destination);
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
  // reflection), noiseDb (pink background noise at the mic, dBFS RMS), gainDb (how much quieter the mic is than what's
  // sent), right { bands, delayMs, gainDb } (the right speaker's own filters instead, extra distance and level).
  function simulateRoom(bands, o = {}) {
    if (simRoom) { try { spkOut.disconnect(simRoom.split); } catch (_) {} try { simRoom.nodes.forEach(n => n.disconnect()); } catch (_) {} try { if (simRoom.noise) simRoom.noise.stop(); } catch (_) {} simRoom = null; }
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
    simRoom = { nodes: extra, split, filt, an, out, noise };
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
    roomBypass(!through);
    return new Promise(res => {
      const cleanup = () => {
        try { src.stop(); } catch (_) {} [src, env].forEach(x => { try { x.disconnect(); } catch (_) {} });
        try { micNode.disconnect(node); } catch (_) {} try { refTap.disconnect(node); } catch (_) {} try { node.disconnect(); silent.disconnect(); } catch (_) {}
        node.port.onmessage = null; sweepRec = null; roomBypass(false);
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
    speakerFlip(rm && rm.flip);
  }
  const setMasterDb = db => ramp(master.gain, db2g(db), 0.2);
  const FX_DEFAULT = { on: false, glue: 0.5, tone: 0, width: 1, weight: 0, air: 0, xover: [120, 1000, 6000], weightSrc: 120, airSrc: 5000, bassCentre: true,
    depth: 0, depthSrc: 120, clean: 0, smooth: 0, level: 0, lufs: -16, lowCut: 80, hum: 60, gateThr: -50, gateRel: 150, deFreq: 6500, levelSpeed: 3,
    bands: [{ thr: -24, ratio: 2.5, att: 30, rel: 300, gain: 0, width: 1 }, { thr: -22, ratio: 2.5, att: 15, rel: 200, gain: 0, width: 1 },
      { thr: -22, ratio: 2.5, att: 8, rel: 150, gain: 0, width: 1.15 }, { thr: -24, ratio: 2.5, att: 4, rel: 120, gain: 0, width: 1.3 }] };
  const cl = (v, a, b, d) => { v = +v; return isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
  // Glue, Tone and Width (the simple knobs) scale the detailed settings, as in the plugin.
  function applyFx(f) {
    const on = !!f.on;
    ramp(fxDry.gain, on ? 0 : 1, 0.08); ramp(fxWet.gain, on ? 1 : 0, 0.08);
    const tone = cl(f.tone, -1, 1, 0); ramp(toneLo.gain, -tone * 4, 0.1); ramp(toneHi.gain, tone * 4, 0.1);
    const xo = (f.xover || FX_DEFAULT.xover), x1 = cl(xo[0], 40, 400, 120), x2 = cl(xo[1], x1 * 1.5, 4000, 1000), x3 = cl(xo[2], x2 * 1.5, 16000, 6000);
    X.lowHigh[0].set(x2); X.lowHigh[1].set(x2); X.s1[0].set(x1); X.s1[1].set(x1); X.s3[0].set(x3); X.s3[1].set(x3); X.ap1.frequency.value = x1; X.ap3.frequency.value = x3;
    const scale = cl(f.glue, 0, 1, 0.5) / 0.5, W = cl(f.width, 0, 2, 1), bassC = f.bassCentre !== false;
    fxBand.forEach((b, i) => {
      const p = (f.bands || [])[i] || FX_DEFAULT.bands[i];
      b.c.threshold.value = cl(p.thr, -60, 0, -24);
      b.c.ratio.value = Math.max(1, Math.min(20, 1 + (cl(p.ratio, 1, 20, 2.5) - 1) * scale));
      b.c.attack.value = cl(p.att, 0.5, 500, 10) / 1000; b.c.release.value = cl(p.rel, 10, 2000, 200) / 1000;
      ramp(b.g.gain, db2g(cl(p.gain, -12, 12, 0)), 0.1);
      let w = Math.min(3, cl(p.width, 0, 2, 1) * W); if (i === 0 && bassC) w = Math.min(1, w); // lows stay centred
      ramp(b.ws.w.gain, w, 0.1);
    });
    subSrc.set(cl(f.weightSrc, 50, 250, 120)); ramp(subGain.gain, Math.pow(cl(f.weight, 0, 1, 0), 0.6) * 1.8, 0.1); // strong early on the knob: 30% is clearly there
    depthSrc.set(cl(f.depthSrc, 60, 200, 120)); ramp(depthGain.gain, Math.pow(cl(f.depth, 0, 1, 0), 0.6) * 1.6, 0.1);
    const as = cl(f.airSrc, 1500, 12000, 5000); airSrc.set(as); airHp1.frequency.value = airHp2.frequency.value = Math.min(18000, as * 1.6);
    const air = cl(f.air, 0, 1, 0);
    ramp(airGain.gain, Math.pow(air, 0.6) * 4.5, 0.1);
    excSrc.set(Math.max(1500, as * 0.6)); excHp.set(Math.min(16000, as)); ramp(excGain.gain, Math.pow(air, 0.6) * 0.9, 0.1);
    ramp(airShelf.gain, air * 4.5, 0.1); // the gentle lift: up to +4.5 dB in the top end, starting around 6 kHz
    // Live tools. Clean scales the low cut (up to its frequency) and how deep the hum notches go.
    const clean = cl(f.clean, 0, 1, 0), humHz = f.hum === 50 || f.hum === '50' ? 50 : f.hum === 60 || f.hum === '60' ? 60 : 0;
    const lc = clean > 0 ? Math.max(10, cl(f.lowCut, 20, 200, 80) * Math.sqrt(clean)) : 10;
    cleanHp.forEach(n => { n.frequency.value = lc; });
    hum.forEach((n, i) => { if (humHz) n.frequency.value = humHz * (i + 1); ramp(n.gain, humHz ? -30 * clean / (1 + i * 0.35) : 0, 0.1); });
    const msg = { clean, gateThr: cl(f.gateThr, -80, -20, -50), gateRel: cl(f.gateRel, 20, 1000, 150), smooth: cl(f.smooth, 0, 1, 0),
      deFreq: cl(f.deFreq, 3000, 12000, 6500), level: on ? cl(f.level, 0, 1, 0) : 0, target: cl(f.lufs, -30, -8, -16), speed: cl(f.levelSpeed, 0.5, 20, 3) };
    if (liveNode) liveNode.port.postMessage(msg); else livePending = msg;
  }
  const VERB_DEFAULT = { on: false, mix: 0.2, length: 1.8, predelay: 20, width: 1, lo: 300, hi: 5000 };
  function applyVerb(v) {
    v = { ...VERB_DEFAULT, ...(v || {}) };
    const on = !!v.on, mix = cl(v.mix, 0, 1, 0.2);
    ramp(verbDry.gain, on ? Math.cos(mix * Math.PI / 2) : 1, 0.08); ramp(verbWetG.gain, on ? Math.sin(mix * Math.PI / 2) : 0, 0.08);
    verbPre.delayTime.setTargetAtTime(cl(v.predelay, 0, 200, 20) / 1000, now(), 0.02);
    const lo = cl(v.lo, 40, 2000, 300), hi = Math.max(lo * 1.5, cl(v.hi, 1000, 16000, 5000));
    [vHp1, vHp2].forEach(n => { n.frequency.value = lo; }); [vLp1, vLp2].forEach(n => { n.frequency.value = hi; });
    ramp(verbW.w.gain, cl(v.width, 0, 2, 1), 0.1);
    const len = Math.round(cl(v.length, 0.3, 10, 1.8) * 10) / 10;
    if (on && len !== verbLen) { // a new tail only when the length changes (and not on every step of a drag)
      clearTimeout(verbTimer);
      verbTimer = setTimeout(() => { verbLen = len; verbConv.buffer = verbTail(len); }, verbConv.buffer ? 150 : 0);
    }
  }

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
    GEQ_FREQS, geqResponse, micBands, micLabel, simulateRoom, simRoomResponse, roomMeasure, roomApply, roomBypass, roomResponse, roomInfo, speakerFlip, flipInfo, beatFlux, sweepStop, spectrum, fxBands, FX_DEFAULT, VERB_DEFAULT, verbLevel, get liveStats() { return liveStats; }, get liveReady() { return !!liveNode; }, get verbReady() { return !!verbConv.buffer; }, get subReady() { return subReady; }, get depthReady() { return !!depthNode; }, get excReady() { return !!excNode; } };
})();
