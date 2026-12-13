// Runs on the audio thread: hands the show mic and the two speaker feeds, sample for sample, to the show mic's
// analysis worker (showmic-worker.js) in blocks of 4096 frames, straight through a message port, so neither the
// page nor the audio thread does any of the work. Off, it does nothing at all.
//   input 0: the microphone (first channel)   input 1: what goes to the speakers (left, right)
class ShowMicTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.out = null; this.size = 4096; this.n = 0; this.fresh();
    this.port.onmessage = e => {
      const d = e.data || {};
      if (d.port) this.out = d.port;
      if (d.on != null) { this.on = !!d.on && !!this.out; this.n = 0; }
    };
  }
  fresh() { this.m = new Float32Array(this.size); this.l = new Float32Array(this.size); this.r = new Float32Array(this.size); }
  process(inputs) {
    if (!this.on) return true;
    const mic = inputs[0] && inputs[0][0], spk = inputs[1] || [], L = spk[0], R = spk[1] || spk[0];
    const frames = (mic || L || { length: 128 }).length;
    for (let i = 0; i < frames; i++) {
      this.m[this.n] = mic ? mic[i] : 0; this.l[this.n] = L ? L[i] : 0; this.r[this.n] = R ? R[i] : 0;
      if (++this.n === this.size) {
        this.out.postMessage({ m: this.m, l: this.l, r: this.r }, [this.m.buffer, this.l.buffer, this.r.buffer]);
        this.fresh(); this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('show-mic-tap', ShowMicTap);
