/* Show mic analysis: what the Room EQ microphone hears during the show, set against what the app sends to the
   speakers. Runs in its own worker (showmic-worker.js), never on the audio thread or the page, and works the
   same in Node for the tests (test/showmic-dsp-test.js).

   Every hop (half a frame, about 85 ms) it takes a frame of the mic and the same frame of the left and right
   speaker feeds, moved later by the sound's travel time (the delay, found by itself), and keeps running
   averages of their spectra and cross-spectra in every FFT bin:
     - the transfer from each speaker to the mic (two inputs, one output: left and right are told apart from
       whatever differs between them in the music), and how much of the mic the music explains (coherence);
     - a slow average (about 20 s) for how the room sounds, and a fast one (about 4 s) for the speaker check
       and the crowd.
   From those:
     room drift   the room's response now against the one learned at sound check, in third octaves (an audience
                  soaks up treble and changes the sound), and a gentle five-filter touch-up that would undo it;
     crowd        the part of the mic that is not the music (minus the room's own reverb, learned at sound
                  check): the audience. Its level against the music's level at the mic;
     speakers     each speaker's level against sound check (silent = dropped out), and whether left and right
                  still have the same polarity relative to each other in the bass;
     ringing      a single steady tone in the mic that the music doesn't have, with no harmonics, that keeps
                  going or grows: a microphone on the mixer starting to feed back.
   Nothing here changes the sound; the page decides what to do with the reports. */
'use strict';
const ShowMicDSP = (() => {
  /* ---------- FFT: in-place radix-2, complex ---------- */
  function makeFFT(n) {
    const levels = Math.round(Math.log2(n)), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0, x = i; b < levels; b++, x >>= 1) r = (r << 1) | (x & 1); rev[i] = r; }
    // sign -1 forward, +1 inverse (not scaled)
    return (re, im, sign = -1) => {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const c = cos[k], s = sign * sin[k], l = j + half;
            const tr = re[l] * c - im[l] * s, ti = re[l] * s + im[l] * c;
            re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
          }
        }
      }
    };
  }
  const db = p => 10 * Math.log10(p + 1e-30);
  const clock = () => typeof performance !== 'undefined' ? performance.now() : Date.now();

  // Third-octave bands, 50 Hz to 12.5 kHz
  const BANDS = Array.from({ length: 25 }, (_, i) => 1000 * Math.pow(2, (i - 13) / 3));
  // The touch-up's five broad filters (the engine builds the same): low shelf, three bells, high shelf
  const TOUCH = [{ type: 'lowshelf', f: 120 }, { type: 'peaking', f: 350, q: 0.8 }, { type: 'peaking', f: 1100, q: 0.8 }, { type: 'peaking', f: 3200, q: 0.8 }, { type: 'highshelf', f: 7500 }];
  // A filter's response in dB at f for 1 dB of gain (RBJ cookbook, at 48 kHz; shelves with slope 1). Close to
  // linear in the gain for small gains, which is all the touch-up uses.
  function touchShape(filt, f, gainDb = 1) {
    const fs = 48000, A = Math.pow(10, gainDb / 40), w0 = 2 * Math.PI * filt.f / fs, c = Math.cos(w0), s = Math.sin(w0);
    let b0, b1, b2, a0, a1, a2;
    if (filt.type === 'peaking') { const al = s / (2 * filt.q); b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
    else {
      const al = s / 2 * Math.SQRT2, sq = 2 * Math.sqrt(A) * al;
      if (filt.type === 'lowshelf') { b0 = A * ((A + 1) - (A - 1) * c + sq); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - sq); a0 = (A + 1) + (A - 1) * c + sq; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - sq; }
      else { b0 = A * ((A + 1) + (A - 1) * c + sq); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - sq); a0 = (A + 1) - (A - 1) * c + sq; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - sq; }
    }
    const w = 2 * Math.PI * f / fs;
    const nr = b0 + b1 * Math.cos(w) + b2 * Math.cos(2 * w), ni = -b1 * Math.sin(w) - b2 * Math.sin(2 * w), dr = a0 + a1 * Math.cos(w) + a2 * Math.cos(2 * w), di = -a1 * Math.sin(w) - a2 * Math.sin(2 * w);
    return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
  }
  const SHAPES = TOUCH.map(t => BANDS.map(f => touchShape(t, f, 1)));

  /* The touch-up for a drift (dB per band, null where unknown): five gains (dB) whose combined response is
     closest to undoing it, a little less than all of it (75%), each kept within ±maxDb. Only 150 Hz to 10 kHz:
     below that an audience changes little and the Room EQ's bass work stays as it is. */
  function fitTouch(drift, maxDb = 3, part = 0.75) {
    const use = BANDS.map((f, i) => drift[i] != null && isFinite(drift[i]) && f >= 150 && f <= 10000);
    if (use.filter(Boolean).length < 4) return null;
    let gains = [0, 0, 0, 0, 0], free = [true, true, true, true, true];
    for (let pass = 0; pass < 3; pass++) {
      // least squares with a little ridge (keeps the bells from fighting each other)
      const idx = [0, 1, 2, 3, 4].filter(j => free[j]), n = idx.length;
      if (!n) break;
      const A = Array.from({ length: n }, () => new Float64Array(n)), b = new Float64Array(n);
      for (let i = 0; i < BANDS.length; i++) {
        if (!use[i]) continue;
        let t = -part * drift[i];
        for (let j = 0; j < 5; j++) if (!free[j]) t -= gains[j] * SHAPES[j][i];
        for (let p = 0; p < n; p++) { b[p] += SHAPES[idx[p]][i] * t; for (let q = 0; q < n; q++) A[p][q] += SHAPES[idx[p]][i] * SHAPES[idx[q]][i]; }
      }
      for (let p = 0; p < n; p++) A[p][p] += 0.15;
      const x = solve(A, b);
      let clamped = false;
      idx.forEach((j, p) => { gains[j] = x[p]; if (Math.abs(x[p]) > maxDb) { gains[j] = Math.sign(x[p]) * maxDb; free[j] = false; clamped = true; } });
      if (!clamped) break;
    }
    gains = gains.map(g => Math.round(g * 10) / 10);
    const resp = BANDS.map((_, i) => gains.reduce((s, g, j) => s + g * SHAPES[j][i], 0));
    return { gains, resp };
  }
  function solve(A, b) { // Gaussian elimination, small and well-conditioned (ridge)
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) { if (r === c || !M[c][c]) continue; const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((r, i) => r[i] ? r[n] / r[i] : 0);
  }

  /* ---------- the analyser ---------- */
  class Analyser {
    constructor(sr, o = {}) {
      this.sr = sr;
      this.N = sr > 60000 ? 16384 : 8192; this.hop = this.N / 2; this.K = this.N / 2 + 1;
      this.fft = makeFFT(this.N);
      this.win = new Float64Array(this.N); for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.N);
      this.RB = 1 << 18; this.mask = this.RB - 1; // about 5 s of each signal
      this.rm = new Float32Array(this.RB); this.rl = new Float32Array(this.RB); this.rr = new Float32Array(this.RB);
      this.w = 0; this.next = this.N + Math.round(0.6 * sr);
      this.maxDelay = Math.round(0.5 * sr);
      this.D = null; this.rate = 0; this.lastGcc = -1e9; this.gccEvery = sr * 3;
      this.tk0 = Math.round(300 * this.N / sr); this.tk1 = Math.round(3000 * this.N / sr);
      this.tr = this.acc0(this.tk1 + 1); this.ref = null;
      this.tauSlow = o.tauSlow || 20; this.tauFast = o.tauFast || 4;
      const K = this.K, acc = () => this.acc0(K);
      this.slow = acc(); this.fast = acc(); this.learnAcc = null; this.acc = acc;
      this.fr = new Float64Array(this.N); this.fi = new Float64Array(this.N); this.gr = new Float64Array(this.N); this.gi = new Float64Array(this.N);
      this.bins = BANDS.map(f => { const lo = Math.max(1, Math.round(f / Math.pow(2, 1 / 6) * this.N / sr)), hi = Math.min(K - 1, Math.max(lo, Math.round(f * Math.pow(2, 1 / 6) * this.N / sr) - 1)); return [lo, hi]; });
      this.baseline = null; this.learning = null;
      this.music = 0; this.musicHops = 0; this.hops = 0; this.every = 1; this.skip = 0;
      this.micDb = -140; this.outDb = -140; this.gapDb = null; this.quietFor = 0; this.silentMicFor = 0;
      this.tracks = []; this.alarms = [];
      this.dbM = new Float64Array(K); this.dbO = new Float64Array(K); this.cs = new Float64Array(K + 1); this.csO = new Float64Array(K + 1);
      this.costMs = 0; this.t = 0;
    }
    acc0(K) { return { ll: new Float64Array(K), rr: new Float64Array(K), mm: new Float64Array(K), lrR: new Float64Array(K), lrI: new Float64Array(K), lmR: new Float64Array(K), lmI: new Float64Array(K), rmR: new Float64Array(K), rmI: new Float64Array(K), w: 0 }; }
    /* Feed mic, left and right samples (same length). Runs whatever hops are due. */
    push(m, l, r) {
      const n = m.length;
      for (let i = 0; i < n; i++) { const j = (this.w + i) & this.mask; this.rm[j] = m[i]; this.rl[j] = l[i]; this.rr[j] = r[i]; }
      this.w += n; this.t = this.w / this.sr;
      while (this.w >= this.next) { this.step(this.next); this.next += this.hop; }
    }
    // one hop ending at sample `end` (of the mic)
    step(end) {
      const t0 = clock();
      this.hops++;
      if (this.every > 1 && (this.skip = (this.skip + 1) % this.every)) return;
      const N = this.N, K = this.K, mask = this.mask, fr = this.fr, fi = this.fi, gr = this.gr, gi = this.gi, win = this.win;
      // levels of this hop (the newest half frame): is there music, is the mic alive
      let pm = 0, po = 0;
      for (let i = end - this.hop; i < end; i++) { const j = i & mask; pm += this.rm[j] * this.rm[j]; const o = this.rl[j] + this.rr[j]; po += o * o * 0.25; }
      this.micDb = db(pm / this.hop); this.outDb = db(po / this.hop);
      const music = this.outDb > -62;
      this.silentMicFor = this.micDb < -100 ? this.silentMicFor + this.hop / this.sr * this.every : 0;
      if (music) { this.musicHops++; this.quietFor = 0; } else this.quietFor += this.hop / this.sr * this.every;
      if (music && (this.D == null || end - this.lastGcc > this.gccEvery)) this.findDelay(end);
      // the mic's spectrum (and with music, the speakers', lined up)
      for (let i = 0; i < N; i++) { fr[i] = this.rm[(end - N + i) & mask] * win[i]; fi[i] = 0; }
      this.fft(fr, fi);
      // the speakers' frame, lined up: whole samples by where it's read from, the fraction as a phase turn below
      if (this.D != null && music) this.D += this.rate * this.every;
      const Di = this.D == null ? 0 : Math.floor(this.D), frac = this.D == null ? 0 : this.D - Di;
      for (let i = 0; i < N; i++) { const j = (end - Di - N + i) & mask; gr[i] = this.rl[j] * win[i]; gi[i] = this.rr[j] * win[i]; }
      this.fft(gr, gi);
      const fc = Math.cos(-2 * Math.PI * frac / N), fsn = Math.sin(-2 * Math.PI * frac / N); let pc = 1, ps = 0;
      const dbM = this.dbM, dbO = this.dbO;
      const ready = music && this.D != null;
      const sa = Math.exp(-this.hop * this.every / this.sr / this.tauSlow), fa = Math.exp(-this.hop * this.every / this.sr / this.tauFast);
      const S = this.slow, F = this.fast, Lr = this.learnAcc;
      for (let k = 0; k < K; k++) {
        const mr = fr[k], mi = fi[k];
        // separate the packed left (real part) and right (imaginary part)
        const k2 = (N - k) % N, zr = gr[k], zi = gi[k], wr = gr[k2], wi = -gi[k2];
        let lr = 0.5 * (zr + wr), li = 0.5 * (zi + wi), rr = 0.5 * (zi - wi), ri = -0.5 * (zr - wr);
        if (frac) { const a1 = lr * pc - li * ps, a2 = lr * ps + li * pc, b1 = rr * pc - ri * ps, b2 = rr * ps + ri * pc; lr = a1; li = a2; rr = b1; ri = b2; const t = pc * fc - ps * fsn; ps = pc * fsn + ps * fc; pc = t; }
        const pmm = mr * mr + mi * mi, pll = lr * lr + li * li, prr = rr * rr + ri * ri;
        dbO[k] = db(Math.max(pll, prr));
        // for spotting ringing: the mic with the music taken out (what the room's response predicts the music
        // sounds like at the mic), so a ring shows up well before it's louder than the music
        let er = mr, ei = mi;
        if (ready && S.w > 0.3) {
          const ll = S.ll[k], rs = S.rr[k], det = ll * rs - (S.lrR[k] * S.lrR[k] + S.lrI[k] * S.lrI[k]);
          if (det / (ll * rs + 1e-30) > 0.1) {
            const hlR = (S.lmR[k] * rs - (S.lrR[k] * S.rmR[k] - S.lrI[k] * S.rmI[k])) / det, hlI = (S.lmI[k] * rs - (S.lrR[k] * S.rmI[k] + S.lrI[k] * S.rmR[k])) / det;
            const hrR = (ll * S.rmR[k] - (S.lrR[k] * S.lmR[k] + S.lrI[k] * S.lmI[k])) / det, hrI = (ll * S.rmI[k] - (S.lrR[k] * S.lmI[k] - S.lrI[k] * S.lmR[k])) / det;
            er -= hlR * lr - hlI * li + hrR * rr - hrI * ri; ei -= hlR * li + hlI * lr + hrR * ri + hrI * rr;
          } else {
            const oo = ll + rs + 2 * S.lrR[k];
            if (oo > 0) { const hr = (S.lmR[k] + S.rmR[k]) / oo, hi = (S.lmI[k] + S.rmI[k]) / oo, or = lr + rr, oi = li + ri; er -= hr * or - hi * oi; ei -= hr * oi + hi * or; }
          }
        }
        dbM[k] = db(er * er + ei * ei);
        if (!ready) continue;
        const lrRe = lr * rr + li * ri, lrIm = lr * ri - li * rr, lmRe = lr * mr + li * mi, lmIm = lr * mi - li * mr, rmRe = rr * mr + ri * mi, rmIm = rr * mi - ri * mr;
        for (const [A, a] of k >= this.tk0 && k <= this.tk1 ? [[S, sa], [F, fa], [this.tr, 0.88]] : [[S, sa], [F, fa]]) {
          const b = 1 - a;
          A.ll[k] = a * A.ll[k] + b * pll; A.rr[k] = a * A.rr[k] + b * prr; A.mm[k] = a * A.mm[k] + b * pmm;
          A.lrR[k] = a * A.lrR[k] + b * lrRe; A.lrI[k] = a * A.lrI[k] + b * lrIm;
          A.lmR[k] = a * A.lmR[k] + b * lmRe; A.lmI[k] = a * A.lmI[k] + b * lmIm;
          A.rmR[k] = a * A.rmR[k] + b * rmRe; A.rmI[k] = a * A.rmI[k] + b * rmIm;
        }
        if (Lr) { Lr.ll[k] += pll; Lr.rr[k] += prr; Lr.mm[k] += pmm; Lr.lrR[k] += lrRe; Lr.lrI[k] += lrIm; Lr.lmR[k] += lmRe; Lr.lmI[k] += lmIm; Lr.rmR[k] += rmRe; Lr.rmI[k] += rmIm; }
      }
      if (ready) {
        S.w = sa * S.w + 1 - sa; F.w = fa * F.w + 1 - fa;
        if (Lr) { Lr.w++; if (Lr.w >= this.learning.hops) this.finishLearn(); }
        this.trackDelay();
      }
      if (!music) { // between songs: the room's own noise (the audience, mostly)
        const p = this.bandPow(dbM, 300, 4000);
        this.gapDb = this.gapDb == null ? p : this.gapDb + (p - this.gapDb) * 0.05;
      }
      this.ringing(this.hop / this.sr * this.every);
      this.costMs += clock() - t0;
    }
    bandPow(dbArr, f0, f1) { const k0 = Math.round(f0 * this.N / this.sr), k1 = Math.round(f1 * this.N / this.sr); let p = 0; for (let k = k0; k <= k1; k++) p += Math.pow(10, dbArr[k] / 10); return db(p / (this.N * this.N / 4)); }

    /* The delay from the speaker feed to the mic: generalised cross-correlation (phase transform) over 0.7 s,
       between 150 Hz and 4 kHz. Accepted when two looks agree (or one is very clear). */
    findDelay(end) {
      this.lastGcc = end;
      const n = 1 << 16, L = 1 << 15, fft = this.gccFFT || (this.gccFFT = makeFFT(n));
      const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
      for (let i = 0; i < L; i++) { const j = (end - L + i) & this.mask, w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / L); ar[i] = this.rm[j] * w; br[i] = (this.rl[j] + this.rr[j]) * w; }
      fft(ar, ai); fft(br, bi);
      const k0 = Math.round(150 * n / this.sr), k1 = Math.round(4000 * n / this.sr);
      for (let k = 0; k < n; k++) {
        if (k < k0 || k > k1) { ar[k] = 0; ai[k] = 0; continue; } // (one side only: the real part of the result is the correlation)
        const xr = ar[k] * br[k] + ai[k] * bi[k], xi = ai[k] * br[k] - ar[k] * bi[k], m = Math.hypot(xr, xi) + 1e-20;
        ar[k] = xr / m; ai[k] = xi / m;
      }
      fft(ar, ai, 1);
      let best = 0, bv = -1, sum = 0;
      for (let d = 0; d <= this.maxDelay; d++) { const v = Math.abs(ar[d]); sum += v; if (v > bv) { bv = v; best = d; } } // (either polarity)
      const clarity = bv / (sum / (this.maxDelay + 1) + 1e-20);
      if (clarity < 6) return;
      // the first time, or the mic (or the speakers) moved: start the averages again at the new delay
      if (this.cand != null && Math.abs(this.cand - best) <= 2 || clarity > 25) {
        // (a speaker dropping out moves the strongest arrival too, but everything stays in step: only a big
        // jump, or the music no longer matching the mic, starts over)
        const jump = this.D == null ? Infinity : Math.abs(best - this.D);
        if (jump > this.sr * 0.03 || (jump > this.sr * 0.002 && this.midCoh(this.fast) < 0.3)) {
          const was = this.D; this.D = best; this.rate = 0; this.tr = this.acc0(this.tk1 + 1); this.ref = null;
          if (was != null) { this.slow = this.acc(); this.fast = this.acc(); if (this.learning) this.learn(this.learning.sec); this.delayMoved = (this.delayMoved || 0) + 1; }
          this.gccEvery = this.sr * 15;
        }
      }
      this.cand = best;
    }
    // how much of the mic the music explains, 300 Hz to 3 kHz
    midCoh(A) { let c = 0, m = 0; for (let k = this.tk0; k <= this.tk1; k++) { const oo = A.ll[k] + A.rr[k] + 2 * A.lrR[k], r = A.lmR[k] + A.rmR[k], i = A.lmI[k] + A.rmI[k]; if (oo > 0) c += (r * r + i * i) / oo; m += A.mm[k]; } return m > 0 ? c / m : 0; }
    /* Follows the delay as it creeps (two sound cards' clocks drift apart by up to about 100 ppm, which moves the
       sound 5 samples a second): a phase-locked loop on the slope of the last second's cross-spectrum phase,
       which also learns the creep rate, so each hop is lined up as it's taken and the long averages stay in step. */
    trackDelay() {
      // against the long average (the same room, lined up as it was then): the room's own phase (two speakers
      // at different distances, its echoes) is the same in both, so what's left is only how the line-up slipped
      const T = this.tr; T.w = T.w * 0.88 + 0.12;
      if (T.w < 0.7) return;
      // each speaker's own response over the last second (the two speakers told apart, so it doesn't matter how
      // the music is spread between them)
      const H = [], n = this.tk1 - this.tk0 + 1; let good = 0;
      for (let k = this.tk0; k <= this.tk1; k++) {
        const ll = T.ll[k], rr = T.rr[k], det = ll * rr - (T.lrR[k] * T.lrR[k] + T.lrI[k] * T.lrI[k]);
        if (det / (ll * rr + 1e-30) <= 0.1) { H.push(null); continue; }
        good++;
        H.push([(T.lmR[k] * rr - (T.lrR[k] * T.rmR[k] - T.lrI[k] * T.rmI[k])) / det, (T.lmI[k] * rr - (T.lrR[k] * T.rmI[k] + T.lrI[k] * T.rmR[k])) / det,
          (ll * T.rmR[k] - (T.lrR[k] * T.lmR[k] + T.lrI[k] * T.lmI[k])) / det, (ll * T.rmI[k] - (T.lrR[k] * T.lmI[k] - T.lrI[k] * T.lmR[k])) / det, det / rr]);
      }
      if (good < n * 0.3) return; // nearly mono just now: keep going at the learned rate
      if (!this.ref) { this.ref = H; return; } // the room's own phase, as it was when the delay was found
      // now against then, both speakers (conj(then)·now), weighted by how well they're told apart
      const zr = new Float64Array(n), zi = new Float64Array(n);
      H.forEach((h, i) => {
        const g = this.ref[i]; if (!h || !g) return;
        const w = Math.sqrt(h[4] * g[4]);
        zr[i] = w * (h[0] * g[0] + h[1] * g[1] + h[2] * g[2] + h[3] * g[3]); zi[i] = w * (h[1] * g[0] - h[0] * g[1] + h[3] * g[2] - h[2] * g[3]);
      });
      // a slip of τ samples turns bin k by −2π·k·τ/N: find the τ (within ±24 samples) that turns it all back
      const C = t => { const st = 2 * Math.PI * t / this.N, sc = Math.cos(st), ss = Math.sin(st); let c = Math.cos(st * this.tk0), sn = Math.sin(st * this.tk0), ar = 0, ai = 0;
        for (let i = 0; i < n; i++) { ar += zr[i] * c - zi[i] * sn; ai += zr[i] * sn + zi[i] * c; const t2 = c * sc - sn * ss; sn = c * ss + sn * sc; c = t2; }
        return Math.hypot(ar, ai); };
      let bt = 0, bv = -1; const vals = {};
      for (let t = -24; t <= 24; t += 2) { const v = vals[t] = C(t); if (v > bv) { bv = v; bt = t; } }
      for (const t of [bt - 1, bt + 1]) { const v = vals[t] = C(t); if (v > bv) { bv = v; bt = t; } }
      if (!(bv > 0)) return;
      const y0 = vals[bt - 1] != null ? vals[bt - 1] : C(bt - 1), y2 = vals[bt + 1] != null ? vals[bt + 1] : C(bt + 1), den = y0 - 2 * bv + y2;
      let tau = bt + (den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0);
      this.lastTau = tau; tau = Math.max(-4, Math.min(4, tau));
      const step = 0.15 * tau;
      this.rate = Math.max(-1, Math.min(1, this.rate + 0.004 * tau / this.every)); // samples a hop (1 is 240 ppm)
      this.D += step;
      // the short tracking average now reads the line-up as moved by `step` (the rate follows the sound itself
      // moving, so it doesn't turn what was heard before)
      const dd = step;
      for (let k = this.tk0; k <= this.tk1; k++) {
        const ph = 2 * Math.PI * k * dd / this.N, c = Math.cos(ph), s = Math.sin(ph);
        let re = T.lmR[k], im = T.lmI[k]; T.lmR[k] = re * c - im * s; T.lmI[k] = re * s + im * c;
        re = T.rmR[k]; im = T.rmI[k]; T.rmR[k] = re * c - im * s; T.rmI[k] = re * s + im * c;
      }
    }

    /* ---------- per-band numbers from an accumulator ---------- */
    bandsOf(A) {
      const out = { pow: [], sum: [], L: [], R: [], coh: [], incoh: [], coher: [], sep: [] };
      for (const [lo, hi] of this.bins) {
        let pm = 0, pco = 0, po = 0, wsum = 0, pw = 0, pl = 0, pr = 0, nsep = 0, n = 0, osum = 0, hs = 0;
        for (let k = lo; k <= hi; k++) {
          n++;
          const ll = A.ll[k], rr = A.rr[k], mm = A.mm[k];
          const omR = A.lmR[k] + A.rmR[k], omI = A.lmI[k] + A.rmI[k], oo = ll + rr + 2 * A.lrR[k];
          pm += mm; let c1 = 0; if (oo > 1e-30) { c1 = (omR * omR + omI * omI) / oo; hs += c1; } osum += oo;
          po += ll + rr;
          const det = ll * rr - (A.lrR[k] * A.lrR[k] + A.lrI[k] * A.lrI[k]), cond = det / (ll * rr + 1e-30);
          if (cond > 0.1) { // left and right differ enough here to tell the speakers apart
            const hlR = (A.lmR[k] * rr - (A.lrR[k] * A.rmR[k] - A.lrI[k] * A.rmI[k])) / det, hlI = (A.lmI[k] * rr - (A.lrR[k] * A.rmI[k] + A.lrI[k] * A.rmR[k])) / det;
            const hrR = (ll * A.rmR[k] - (A.lrR[k] * A.lmR[k] + A.lrI[k] * A.lmI[k])) / det, hrI = (ll * A.rmI[k] - (A.lrR[k] * A.lmI[k] - A.lrI[k] * A.lmR[k])) / det;
            const w = cond * (ll + rr);
            pl += w * (hlR * hlR + hlI * hlI); pr += w * (hrR * hrR + hrI * hrI); wsum += w; nsep++;
            // what both speakers together explain of the mic (multiple coherence), more than the sum alone does
            c1 = Math.max(c1, Math.min(mm, hlR * A.lmR[k] + hlI * A.lmI[k] + hrR * A.rmR[k] + hrI * A.rmI[k]));
          }
          pco += c1;
        }
        const coh = pm > 0 ? Math.min(1, pco / pm) : 0;
        out.coh.push(coh);
        out.coher.push(db(pco)); out.incoh.push(db(Math.max(0, pm - pco)));
        out.sum.push(osum > 0 ? db(hs / osum) : null);
        const sep = n ? nsep / n : 0; out.sep.push(sep);
        if (nsep >= 2 && sep >= 0.25) { out.L.push(db(pl / wsum)); out.R.push(db(pr / wsum)); out.pow.push(db((pl + pr) / 2 / wsum)); }
        else { out.L.push(null); out.R.push(null); out.pow.push(null); }
      }
      return out;
    }
    // left against right in the bass (below 400 Hz): the relative phase per bin, from the speaker split
    relPhase(A) {
      const k0 = Math.max(1, Math.round(60 * this.N / this.sr)), k1 = Math.round(400 * this.N / this.sr), rel = [];
      for (let k = k0; k <= k1; k++) {
        const ll = A.ll[k], rr = A.rr[k], det = ll * rr - (A.lrR[k] * A.lrR[k] + A.lrI[k] * A.lrI[k]), cond = det / (ll * rr + 1e-30);
        if (cond <= 0.1) { rel.push(null); continue; }
        const hlR = (A.lmR[k] * rr - (A.lrR[k] * A.rmR[k] - A.lrI[k] * A.rmI[k])) / det, hlI = (A.lmI[k] * rr - (A.lrR[k] * A.rmI[k] + A.lrI[k] * A.rmR[k])) / det;
        const hrR = (ll * A.rmR[k] - (A.lrR[k] * A.lmR[k] + A.lrI[k] * A.lmI[k])) / det, hrI = (ll * A.rmI[k] - (A.lrR[k] * A.lmI[k] - A.lrI[k] * A.lmR[k])) / det;
        const zr = hlR * hrR + hlI * hrI, zi = hlI * hrR - hlR * hrI, m = Math.hypot(zr, zi);
        if (!(m > 0)) { rel.push(null); continue; }
        rel.push([zr / m, zi / m, cond * (ll + rr)]);
      }
      return rel;
    }

    /* ---------- learning the room (sound check) ---------- */
    learn(sec = 60) { this.learnAcc = this.acc(); this.learning = { hops: Math.round(sec * this.sr / this.hop / this.every), sec }; }
    cancelLearn() { this.learnAcc = null; this.learning = null; }
    finishLearn() {
      const A = this.learnAcc, b = this.bandsOf(A);
      this.baseline = { v: 1, at: Date.now(), sr: this.sr, N: this.N, delay: this.D, bands: BANDS.slice(), pow: b.pow, sum: b.sum, L: b.L, R: b.R, coh: b.coh,
        resid: b.incoh.map((v, i) => v - b.coher[i]), rel: this.relPhase(A), sec: this.learning.sec };
      this.learnAcc = null; this.learning = null; this.justLearned = true;
    }
    setBaseline(bl) { this.baseline = bl && bl.v === 1 && bl.N === this.N && bl.sr === this.sr ? bl : null; return !!this.baseline; }

    /* ---------- ringing (feedback) ---------- */
    ringing(dt) {
      const K = this.K, dbM = this.dbM, dbO = this.dbO, cs = this.cs, co = this.csO, hzPer = this.sr / this.N;
      for (let k = 0; k < K; k++) { cs[k + 1] = cs[k] + dbM[k]; co[k + 1] = co[k] + dbO[k]; }
      const bg = (c, k, W) => { const a = Math.max(0, k - W), b = Math.min(K - 1, k + W), e0 = Math.max(a, k - 2), e1 = Math.min(b, k + 2); const n = (b - a + 1) - (e1 - e0 + 1); return n > 0 ? ((c[b + 1] - c[a]) - (c[e1 + 1] - c[e0])) / n : -300; };
      const k0 = Math.round(100 / hzPer), k1 = Math.min(K - 3, Math.round(10000 / hzPer)), found = [];
      // the mic's level a single sine would have at bin k (Hann, full scale = 0 dB)
      const ref = db(this.N * this.N / 16);
      for (let k = k0; k <= k1; k++) {
        const v = dbM[k];
        if (v < dbM[k - 1] || v < dbM[k + 1] || v < dbM[k - 2] || v < dbM[k + 2]) continue;
        if (v - ref < -75) continue; // too quiet to matter
        const W = Math.max(8, Math.min(64, Math.round(k * 0.115))), prom = v - bg(cs, k, W);
        if (prom < 15) continue;
        // the music has this tone too: not feedback
        let o = -300; for (let j = k - 2; j <= k + 2; j++) o = Math.max(o, dbO[j]);
        if (o - bg(co, k, W) > 8 && o - ref > -90) continue;
        // harmonics or a fundamental below: a voice or an instrument, not feedback
        const peakAt = x => { const c = Math.round(x); if (c < 4 || c > K - 3) return false; let p = -300; for (let j = c - 2; j <= c + 2; j++) p = Math.max(p, dbM[j]); return p - bg(cs, c, Math.max(8, Math.min(64, Math.round(c * 0.115)))) > 12; };
        if (peakAt(2 * k) || peakAt(k / 2) || peakAt(k / 3) || peakAt(2 * k / 3) || peakAt(3 * k / 2)) continue;
        const a = dbM[k - 1], c = dbM[k + 1], d = 0.5 * (a - c) / (a - 2 * v + c || 1);
        found.push({ k, f: (k + Math.max(-0.5, Math.min(0.5, d))) * hzPer, db: v - ref, prom });
      }
      found.sort((a, b) => b.prom - a.prom); found.length = Math.min(found.length, 6);
      for (const tr of this.tracks) tr.seen = false;
      for (const c of found) {
        let tr = this.tracks.find(t => Math.abs(t.k - c.k) <= 2);
        if (!tr) { tr = { k: c.k, f: c.f, age: 0, hit: 0, max: c.db, first: c.db, db: c.db, miss: 0 }; this.tracks.push(tr); }
        Object.assign(tr, { k: c.k, f: c.f, db: c.db, seen: true, miss: 0 }); tr.hit += dt; tr.max = Math.max(tr.max, c.db);
      }
      for (const tr of this.tracks) { tr.age += dt; if (!tr.seen) tr.miss += dt; }
      this.tracks = this.tracks.filter(t => t.miss < 0.35);
      // a ring: there a second or more, nearly all the time, and not dying away
      this.alarms = this.tracks.filter(t => t.age >= 1 && t.hit / t.age > 0.8 && t.db > t.max - 6).map(t => ({ f: Math.round(t.f), db: Math.round(t.db), grow: Math.round(t.db - t.first), sec: +t.age.toFixed(1) }));
    }

    /* ---------- the report (a few times a second) ---------- */
    report() {
      const r = { t: +this.t.toFixed(2), delayMs: this.D == null ? null : +(this.D / this.sr * 1000).toFixed(2), music: this.outDb > -62, micDb: +this.micDb.toFixed(1), outDb: +this.outDb.toFixed(1),
        micSilent: this.silentMicFor > 5, musicSec: +(this.musicHops * this.hop / this.sr).toFixed(1), slowW: +this.slow.w.toFixed(3), fastW: +this.fast.w.toFixed(3),
        learning: this.learning ? { sec: this.learning.sec, done: this.learnAcc ? +(this.learnAcc.w / this.learning.hops).toFixed(3) : 0 } : null, baseline: !!this.baseline,
        ringing: this.alarms, gapDb: this.gapDb == null ? null : +this.gapDb.toFixed(1), every: this.every };
      if (this.justLearned) { r.learned = this.baseline; this.justLearned = false; }
      if (this.D == null || this.slow.w < 0.05) return r;
      const s = this.bandsOf(this.slow), f = this.bandsOf(this.fast), B = this.baseline;
      r.coh = s.coh.map(v => +v.toFixed(2));
      // the crowd: what the mic hears that isn't the music, less the room's own reverb as heard at sound check (300 Hz to 4 kHz)
      if (this.fast.w > 0.3) {
        let mus = 0, crowd = 0;
        BANDS.forEach((fc, i) => {
          if (fc < 300 || fc > 4000) return;
          const coher = Math.pow(10, f.coher[i] / 10), inc = Math.pow(10, f.incoh[i] / 10), res = B && B.resid[i] != null ? Math.pow(10, B.resid[i] / 10) : 0.1;
          mus += coher; crowd += Math.max(0, inc - res * coher);
        });
        const norm = this.N * this.N / 4;
        r.crowd = { musicDb: +db(mus / norm).toFixed(1), crowdDb: +db(crowd / norm).toFixed(1), snrDb: +Math.min(60, db(mus) - db(crowd)).toFixed(1) };
      }
      if (!B) return r;
      // room drift: slow average against sound check, where both are sure of it
      r.drift = BANDS.map((_, i) => {
        if (s.coh[i] < 0.4 || !(B.coh[i] >= 0.4)) return null;
        const now = s.pow[i] != null && B.pow[i] != null ? s.pow[i] - B.pow[i] : s.sum[i] != null && B.sum[i] != null ? s.sum[i] - B.sum[i] : null;
        return now == null ? null : +now.toFixed(2);
      });
      // the overall level change (the median over the bands it knows), so the drift is about the shape: moving
      // the mic or changing the master level isn't a change in the room's sound
      const known = r.drift.filter((v, i) => v != null && BANDS[i] >= 150 && BANDS[i] <= 10000).sort((a, b) => a - b);
      r.levelDb = known.length ? +known[Math.floor(known.length / 2)].toFixed(2) : null;
      if (r.levelDb != null) r.drift = r.drift.map(v => v == null ? null : +(v - r.levelDb).toFixed(2));
      r.touch = this.slow.w > 0.5 ? fitTouch(r.drift) : null;
      const big = r.drift.filter((v, i) => v != null && BANDS[i] >= 150 && BANDS[i] <= 10000).map(Math.abs);
      r.driftMax = big.length ? +Math.max(...big).toFixed(1) : null;
      // speakers: each one's level against sound check (fast), over the bands both can see, 200 Hz to 8 kHz
      if (this.fast.w > 0.4) {
        const side = key => { const d = []; BANDS.forEach((fc, i) => { if (fc >= 200 && fc <= 8000 && f[key][i] != null && B[key][i] != null && f.coh[i] > 0.3) d.push(f[key][i] - B[key][i]); }); d.sort((a, b) => a - b); return d.length >= 4 ? +d[Math.floor(d.length / 2)].toFixed(1) : null; };
        const L = side('L'), R = side('R');
        // the speakers together (also when the music is the same on both, so the speakers can't be told apart)
        const tot = []; BANDS.forEach((fc, i) => { if (fc >= 200 && fc <= 8000 && f.sum[i] != null && B.sum[i] != null && B.coh[i] > 0.3) tot.push(f.sum[i] - B.sum[i]); }); tot.sort((a, b) => a - b);
        r.spk = { L, R, both: tot.length >= 4 ? +tot[Math.floor(tot.length / 2)].toFixed(1) : null, sep: +(f.sep.reduce((a, b) => a + b, 0) / f.sep.length).toFixed(2) };
        // polarity, left against right, compared with sound check
        const rel = this.relPhase(this.fast); let num = 0, den = 0;
        rel.forEach((z, i) => { const z0 = B.rel && B.rel[i]; if (!z || !z0) return; const w = Math.min(z[2], z0[2]); num += w * (z[0] * z0[0] + z[1] * z0[1]); den += w; });
        r.spk.pol = den > 0 && rel.filter(Boolean).length >= 3 ? +(num / den).toFixed(2) : null;
      }
      return r;
    }
    // how much of the time it does the work: 1 every hop, 2 every other hop, …
    setEvery(n) { this.every = Math.max(1, Math.min(8, n | 0)); }
    takeCost() { const c = this.costMs; this.costMs = 0; return c; }
  }
  return { Analyser, BANDS, TOUCH, fitTouch, touchShape, makeFFT };
})();
if (typeof module !== 'undefined') module.exports = ShowMicDSP;
