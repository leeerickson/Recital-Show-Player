// Runs one StreamingIdiot effect module (the plugin's own processing, built as WebAssembly by SI-VST-Plugins;
// see main.js "effects") on the audio thread. Stereo in, stereo out, 128 samples at a time.
// The page sends { set: [[index, value], …] }, { bypass: true|false } and { reset: true }; this sends back the
// meters (every parameter flagged as a meter) about 30 times a second as { meters: [[index, value], …] }.
// Until the module is running, and if it ever fails, the sound passes straight through.
'use strict';
const WASI = { wasi_snapshot_preview1: { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0, proc_exit: () => 0 } };

class SiModule extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    const o = opts.processorOptions || {};
    this.e = null; this.pending = []; this.meterIdx = []; this.sinceMeters = 0; this.failed = false;
    try {
      const inst = new WebAssembly.Instance(o.module, WASI), e = inst.exports;
      if (e._initialize) e._initialize();
      e.si_init(sampleRate);
      for (let i = 0, n = e.si_param_count(); i < n; i++) if (e.si_param_flags(i) & 4) this.meterIdx.push(i);
      if (o.bypass) e.si_bypass(1);
      for (const [i, v] of o.params || []) e.si_set(i, v);
      e.si_init(sampleRate); // start from the given values, without gliding from the defaults
      this.e = e;
      this.bufs();
    } catch (err) { this.failed = true; this.port.postMessage({ error: String(err && err.message || err) }); }
    this.port.onmessage = ev => {
      const m = ev.data || {}, e = this.e; if (!e) return;
      try {
        if (m.set) for (const [i, v] of m.set) e.si_set(i, v);
        if (m.bypass != null) e.si_bypass(m.bypass ? 1 : 0);
        if (m.reset) e.si_reset();
      } catch (err) { this.fail(err); }
    };
  }
  // views of the module's buffers (made again if its memory grows)
  bufs() {
    const e = this.e, mem = e.memory.buffer;
    this.mem = mem;
    this.inL = new Float32Array(mem, e.si_in(0), 128); this.inR = new Float32Array(mem, e.si_in(1), 128);
    this.outL = new Float32Array(mem, e.si_out(0), 128); this.outR = new Float32Array(mem, e.si_out(1), 128);
  }
  fail(err) { this.e = null; this.failed = true; this.port.postMessage({ error: String(err && err.message || err) }); }
  process(inputs, outputs) {
    const inp = inputs[0] || [], out = outputs[0], n = out[0].length;
    const L = inp[0], R = inp[1] || inp[0];
    if (!this.e) { // straight through
      for (let c = 0; c < out.length; c++) { const src = c ? R : L; if (src) out[c].set(src); else out[c].fill(0); }
      return true;
    }
    try {
      if (this.mem !== this.e.memory.buffer) this.bufs();
      if (L) { this.inL.set(L.subarray(0, n)); this.inR.set(R.subarray(0, n)); } else { this.inL.fill(0); this.inR.fill(0); }
      this.e.si_process(n);
      out[0].set(this.outL.subarray(0, n)); if (out[1]) out[1].set(this.outR.subarray(0, n));
      if ((this.sinceMeters += n) >= 1536 && this.meterIdx.length) {
        this.sinceMeters = 0;
        this.port.postMessage({ meters: this.meterIdx.map(i => [i, this.e.si_get(i)]) });
      }
    } catch (err) { this.fail(err); for (let c = 0; c < out.length; c++) { const src = c ? R : L; if (src) out[c].set(src); else out[c].fill(0); } }
    return true;
  }
}
registerProcessor('si-module', SiModule);
