// Audio Fixer "Live tools", as in the StreamingIdiot plugin. All three add no delay and do nothing at 0%.
//   Clean (the gate part): a gentle gate that lowers room noise between phrases.
//   Smooth: a de-esser. A band-pass at the S frequency listens for harsh S sounds; while they stand out
//           above the rest of the sound, the highs (everything above the S frequency) are turned down.
//   Level:  rides the volume toward a loudness target (LUFS), measured K-weighted over about 3 seconds.
//           It holds still in silence, so quiet gaps aren't pumped up.
// Settings come in by message; every ~100 ms it sends back the loudness and how hard each tool is working.
// No memory is allocated while running.
'use strict';
class Biquad {
  constructor() { this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = [0, 0]; this.z2 = [0, 0]; }
  set(type, f, q, gainDb) {
    const w = 2 * Math.PI * Math.min(f, sampleRate * 0.45) / sampleRate, cs = Math.cos(w), sn = Math.sin(w), al = sn / (2 * q);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; }
    else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; }
    else { // high shelf
      const A = Math.pow(10, gainDb / 40), s2 = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) + (A - 1) * cs + s2); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - s2);
      a0 = (A + 1) - (A - 1) * cs + s2; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - s2;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }
  run(x, c) { // transposed direct form II, channel c
    const y = this.b0 * x + this.z1[c];
    this.z1[c] = this.b1 * x - this.a1 * y + this.z2[c]; this.z2[c] = this.b2 * x - this.a2 * y;
    return y;
  }
}
const db = g => g > 1e-10 ? 20 * Math.log10(g) : -200, lin = d => Math.pow(10, d / 20);
const coef = ms => Math.exp(-1 / (sampleRate * ms / 1000));
class LiveTools extends AudioWorkletProcessor {
  constructor() {
    super();
    this.p = { clean: 0, gateThr: -50, gateRel: 150, smooth: 0, deFreq: 6500, level: 0, target: -16, speed: 3 };
    this.gEnv = 0; this.gGain = 1; this.gOpen = false;
    this.sBp = new Biquad().set('bp', 6500, 1.4); this.shelf = new Biquad().set('hs', 5200, 0.707, 0); this.shelfDb = 0;
    this.sEnv = 0; this.fEnv = 0; this.sGain = 1;
    this.kHs = new Biquad().set('hs', 1681, 0.707, 4); this.kHp = new Biquad().set('hp', 38, 0.5);
    this.ms = 0; this.rider = 0; this.loud = -70;
    this.n = 0; this.gGrMax = 0; this.sGrMax = 0;
    this.port.onmessage = e => {
      Object.assign(this.p, e.data);
      this.sBp.set('bp', this.p.deFreq, 1.4); this.shelfDb = 99; // recomputed next block
    };
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    if (!out || !out[0]) return true;
    const L = inp && inp[0], R = inp && (inp[1] || inp[0]), oL = out[0], oR = out[1] || out[0], N = oL.length;
    if (!L) { oL.fill(0); if (oR !== oL) oR.fill(0); return true; }
    const p = this.p;
    // gate: open above the threshold, close 4 dB below it (so it doesn't chatter), at most clean × 18 dB down
    const gRange = lin(-18 * p.clean), gThr = lin(p.gateThr), gClose = lin(p.gateThr - 4);
    const aDet = coef(1), rDet = coef(40), aG = coef(2), rG = coef(Math.max(10, p.gateRel));
    // de-esser
    const aS = coef(1), rS = coef(60), sMax = 12 * p.smooth;
    // level rider: loudness over ~3 s, gain moves toward target at the chosen speed, within ±12 dB × level
    const tauMs = Math.exp(-N / (sampleRate * 3)), rideK = 1 - Math.exp(-N / (sampleRate * Math.max(0.5, p.speed)));
    let msAcc = 0;
    const r0 = this.rider;
    // the highs are turned down with a high shelf just below the S frequency, set once per block (about 3 ms)
    const shDb = sMax > 0 ? Math.round(db(this.sGain) * 4) / 4 : 0;
    if (shDb !== this.shelfDb) { this.shelfDb = shDb; this.shelf.set('hs', p.deFreq * 0.8, 0.707, shDb); }
    let gEnv = this.gEnv, gGain = this.gGain, gOpen = this.gOpen, sEnv = this.sEnv, fEnv = this.fEnv, sGain = this.sGain;
    for (let i = 0; i < N; i++) {
      const l = L[i], r = R[i], m = (l + r) * 0.5, pk = Math.max(Math.abs(l), Math.abs(r));
      // loudness (before the rider, K-weighted)
      const kl = this.kHp.run(this.kHs.run(l, 0), 0), kr = this.kHp.run(this.kHs.run(r, 1), 1);
      msAcc += kl * kl + kr * kr;
      let g = 1;
      if (p.clean > 0) {
        gEnv = pk > gEnv ? aDet * gEnv + (1 - aDet) * pk : rDet * gEnv + (1 - rDet) * pk;
        if (!gOpen && gEnv > gThr) gOpen = true; else if (gOpen && gEnv < gClose) gOpen = false;
        const tgt = gOpen ? 1 : gRange;
        gGain = tgt > gGain ? aG * gGain + (1 - aG) * tgt : rG * gGain + (1 - rG) * tgt;
        g *= gGain;
      } else gGain = 1;
      let yl = l, yr = r;
      if (sMax > 0) {
        const s = Math.abs(this.sBp.run(m, 0)), am = Math.abs(m);
        sEnv = s > sEnv ? aS * sEnv + (1 - aS) * s : rS * sEnv + (1 - rS) * s;
        fEnv = am > fEnv ? aS * fEnv + (1 - aS) * am : rS * fEnv + (1 - rS) * am;
        // how far the S band stands out: it normally sits well below the whole; over the line, turn the highs down
        const excess = db(sEnv) - (db(fEnv) - 6), want = sEnv > 0.003 && excess > 0 ? lin(-Math.min(sMax, excess * 1.5)) : 1;
        sGain = want < sGain ? 0.7 * sGain + 0.3 * want : 0.999 * sGain + 0.001 * want;
        yl = this.shelf.run(l, 0); yr = this.shelf.run(r, 1);
      } else sGain = 1;
      const rg = lin(r0 + (this.rider - r0) * (i / N));
      oL[i] = yl * g * rg; if (oR !== oL) oR[i] = yr * g * rg;
      if (1 - gGain > this.gGrMax) this.gGrMax = 1 - gGain;
      if (1 - sGain > this.sGrMax) this.sGrMax = 1 - sGain;
    }
    this.gEnv = gEnv; this.gGain = gGain; this.gOpen = gOpen; this.sEnv = sEnv; this.fEnv = fEnv; this.sGain = sGain;
    this.ms = tauMs * this.ms + (1 - tauMs) * (msAcc / N);
    this.loud = -0.691 + 10 * Math.log10(this.ms + 1e-12);
    // ride only while something is playing (louder than −50 LUFS)
    const want = p.level > 0 && this.loud > -50 ? Math.max(-12, Math.min(12, p.target - this.loud)) * p.level : (p.level > 0 ? this.rider : 0);
    this.rider += (want - this.rider) * rideK;
    if ((this.n += N) >= sampleRate / 10) {
      this.port.postMessage({ lufs: this.loud + this.rider, inLufs: this.loud, rider: this.rider, gateGr: db(1 - this.gGrMax), deGr: db(1 - this.sGrMax) });
      this.n = 0; this.gGrMax = 0; this.sGrMax = 0;
    }
    return true;
  }
}
registerProcessor('live-tools', LiveTools);
