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
