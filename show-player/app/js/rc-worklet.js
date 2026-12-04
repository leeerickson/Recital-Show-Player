// Room calibration recorder: records the microphone (input 0) and the plain test signal that was sent (input 1)
// sample for sample, on the audio thread, so the two line up exactly. Buffers are made once, at the start; when
// they are full (or on 'stop') both are handed to the page. Progress is posted about ten times a second.
class RcRecorder extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const n = Math.max(128, (o.processorOptions && o.processorOptions.length) | 0);
    this.n = n; this.i = 0; this.done = false; this.peak = 0; this.next = 0; this.step = Math.round(sampleRate / 10);
    this.mic = new Float32Array(n); this.ref = new Float32Array(n);
    this.port.onmessage = e => { if (e.data === 'stop' && !this.done) this.finish(); };
  }
  process(inputs) {
    if (this.done) return false;
    const m = inputs[0] && inputs[0][0], r0 = inputs[1] && inputs[1][0], r1 = inputs[1] && inputs[1][1];
    const len = (m || r0 || { length: 128 }).length, mic = this.mic, ref = this.ref, n = this.n;
    let i = this.i, peak = this.peak;
    for (let k = 0; k < len && i < n; k++, i++) {
      const v = m ? m[k] : 0; mic[i] = v; const a = v < 0 ? -v : v; if (a > peak) peak = a;
      ref[i] = r0 ? (r1 ? (r0[k] + r1[k]) * 0.5 : r0[k]) : 0;
    }
    this.i = i; this.peak = peak;
    if (i >= n) { this.finish(); return false; }
    if (i >= this.next) { this.next = i + this.step; this.port.postMessage({ progress: i / n }); }
    return true;
  }
  finish() {
    this.done = true;
    this.port.postMessage({ mic: this.mic, ref: this.ref, peak: this.peak, n: this.i }, [this.mic.buffer, this.ref.buffer]);
  }
}
registerProcessor('rc-recorder', RcRecorder);
