// Audio Fixer "Weight": an octave below the bass. The bass (already filtered down to the source band) is
// followed with hysteresis; each time it crosses zero going up, a square wave flips, so the square runs at
// half the bass's frequency. Its level follows the bass's own envelope, so the sub note starts and stops
// with the note that made it. The engine smooths the square into a round sub tone with low-pass filters.
// No memory is allocated while running.
class SubOctave extends AudioWorkletProcessor {
  constructor() {
    super();
    this.env = 0; this.flip = 1; this.state = -1;
    this.att = Math.exp(-1 / (sampleRate * 0.003));
    this.rel = Math.exp(-1 / (sampleRate * 0.08));
  }
  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0]; if (!out) return true;
    const inp = inputs[0], a = inp && inp[0], b = inp && inp[1];
    if (!a) { out.fill(0); this.env *= 0.5; return true; }
    let env = this.env, flip = this.flip, state = this.state;
    const att = this.att, rel = this.rel;
    for (let i = 0; i < out.length; i++) {
      const x = b ? (a[i] + b[i]) * 0.5 : a[i], ax = x < 0 ? -x : x;
      env = ax > env ? att * env + (1 - att) * ax : rel * env + (1 - rel) * ax;
      if (env < 1e-9) env = 0;
      const hys = env * 0.2 + 1e-6;
      if (state < 0 && x > hys) { state = 1; flip = -flip; } else if (state > 0 && x < -hys) state = -1;
      out[i] = flip * env;
    }
    this.env = env; this.flip = flip; this.state = state;
    return true;
  }
}
registerProcessor('sub-octave', SubOctave);

// Audio Fixer "Depth": harmonics of the bass, like hardware bass enhancers. The bass (already filtered down to
// the source band) is divided by its own envelope so it swings ±1 whatever its level, then Chebyshev polynomials
// turn that into its 2nd, 3rd and 4th harmonics (T2, T3, T4 of a sine are exactly its 2×, 3× and 4× tones), and
// the result is put back at the bass's level. The engine keeps 90–320 Hz of it, where small speakers still play;
// the ear fills in the deep note from them. No memory is allocated while running.
class BassHarmonics extends AudioWorkletProcessor {
  constructor() {
    super();
    this.env = 0;
    this.att = Math.exp(-1 / (sampleRate * 0.004));
    this.rel = Math.exp(-1 / (sampleRate * 0.12));
  }
  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0]; if (!out) return true;
    const inp = inputs[0], a = inp && inp[0], b = inp && inp[1];
    if (!a) { out.fill(0); this.env *= 0.5; return true; }
    let env = this.env; const att = this.att, rel = this.rel;
    for (let i = 0; i < out.length; i++) {
      const x = b ? (a[i] + b[i]) * 0.5 : a[i], ax = x < 0 ? -x : x;
      env = ax > env ? att * env + (1 - att) * ax : rel * env + (1 - rel) * ax;
      if (env < 1e-7) { if (env < 1e-12) env = 0; out[i] = 0; continue; }
      let n = x / env; n = n > 1 ? 1 : n < -1 ? -1 : n;
      const n2 = n * n;
      const t2 = 2 * n2 - 1, t3 = n * (4 * n2 - 3), t4 = 8 * n2 * n2 - 8 * n2 + 1;
      out[i] = (0.6 * t2 + 0.45 * t3 + 0.25 * t4) * env;
    }
    this.env = env;
    return true;
  }
}
registerProcessor('bass-harmonics', BassHarmonics);

// Audio Fixer "Air" exciter: the same envelope-normalised Chebyshev trick on the highs (above about 3 kHz),
// in stereo, with a fast envelope so it follows the music. Its 2nd and 3rd harmonics land in the audible top
// end (6–18 kHz); the engine keeps only that part. No memory is allocated while running.
class HighExciter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.env = [0, 0];
    this.att = Math.exp(-1 / (sampleRate * 0.0005));
    this.rel = Math.exp(-1 / (sampleRate * 0.02));
  }
  process(inputs, outputs) {
    const out = outputs[0], inp = inputs[0];
    if (!out || !out.length) return true;
    for (let c = 0; c < out.length; c++) {
      const o = out[c], x = inp && (inp[c] || inp[0]);
      if (!x) { o.fill(0); this.env[c] = 0; continue; }
      let env = this.env[c] || 0; const att = this.att, rel = this.rel;
      for (let i = 0; i < o.length; i++) {
        const v = x[i], av = v < 0 ? -v : v;
        env = av > env ? att * env + (1 - att) * av : rel * env + (1 - rel) * av;
        if (env < 1e-7) { if (env < 1e-12) env = 0; o[i] = 0; continue; }
        let n = v / env; n = n > 1 ? 1 : n < -1 ? -1 : n;
        const n2 = n * n;
        o[i] = (0.55 * (2 * n2 - 1) + 0.35 * n * (4 * n2 - 3)) * env;
      }
      this.env[c] = env;
    }
    return true;
  }
}
registerProcessor('high-exciter', HighExciter);
