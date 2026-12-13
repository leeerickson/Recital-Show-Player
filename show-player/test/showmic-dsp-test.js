// Show mic analysis (app/js/showmic-dsp.js) against a pretend room, in plain Node (no app, about a minute):
// stereo "music", each speaker with its own distance, level and tone at the mic, and then the things a show
// does to a room: an audience soaking up treble, a speaker dropping out, a speaker rewired backwards, a noisy
// crowd, a microphone on the mixer starting to feed back, and the two sound cards' clocks drifting apart.
// Run: node test/showmic-dsp-test.js
'use strict';
const D = require('../app/js/showmic-dsp.js');
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };
const SR = 48000;

// RBJ biquad, streaming
function biquad(type, f, q, gDb) {
  const A = Math.pow(10, gDb / 40), w0 = 2 * Math.PI * f / SR, c = Math.cos(w0), s = Math.sin(w0), al = s / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'peaking') { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
  else if (type === 'highshelf') { const sq = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) + (A - 1) * c + sq); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - sq); a0 = (A + 1) - (A - 1) * c + sq; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - sq; }
  else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; } // lowpass
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return x => { const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}
// pink-ish noise (Paul Kellet's economy filter)
function pink(seed) {
  let s = seed, b0 = 0, b1 = 0, b2 = 0;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x3fffffff - 1; };
  return () => { const w = rnd(); b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; return (b0 + b1 + b2 + w * 0.1848) * 0.12; };
}
// the room: what each speaker sends, how it reaches the mic, and anything else the mic hears
function makeRoom() {
  const room = {
    // per speaker: delay (ms), level, polarity, and the room's colour (fixed) plus an audience filter (changeable)
    spk: [{ ms: 21, gain: 0.5, pol: 1 }, { ms: 24.5, gain: 0.42, pol: 1 }],
    colour: [[biquad('peaking', 180, 2, 5), biquad('peaking', 2400, 1.5, -3)], [biquad('peaking', 140, 2, 4), biquad('peaking', 5000, 1, 2)]],
    audience: [null, null], crowd: 0, ring: null, music: 1, stereo: 0.55, drift: 0, driftFrom: 0,
    srcA: pink(1), srcB: pink(2), srcC: pink(3), crowdSrc: pink(4), crowdBp: [biquad('peaking', 900, 0.7, 10), biquad('lowpass', 4000, 0.7, 0)], noise: pink(5),
    hist: [new Float64Array(1 << 16), new Float64Array(1 << 16)], n: 0, ringPh: 0, songTone: 0, songPh: 0, voice: 0
  };
  room.block = len => {
    const m = new Float32Array(len), l = new Float32Array(len), r = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const c = room.srcC(), a = room.srcA(), b = room.srcB(), st = room.stereo;
      let L = room.music * (c * (1 - st) + a * st), R = room.music * (c * (1 - st) + b * st);
      if (room.songTone) { room.songPh += 2 * Math.PI * room.songTone / SR; const v = 0.05 * Math.sin(room.songPh); L += v; R += v; } // a tone in the music itself
      l[i] = L; r[i] = R;
      const n = room.n++, mask = (1 << 16) - 1;
      room.hist[0][n & mask] = L; room.hist[1][n & mask] = R;
      let mic = 0;
      for (let ch = 0; ch < 2; ch++) {
        const sp = room.spk[ch], d = sp.ms / 1000 * SR + room.drift * (n - room.driftFrom);
        const di = Math.floor(d), fr = d - di, x = room.hist[ch][(n - di) & mask] * (1 - fr) + room.hist[ch][(n - di - 1) & mask] * fr;
        let y = x * sp.gain * sp.pol;
        for (const f of room.colour[ch]) y = f(y);
        if (room.audience[ch]) y = room.audience[ch](y);
        mic += y;
      }
      if (room.crowd) { let cn = room.crowdSrc(); for (const f of room.crowdBp) cn = f(cn); mic += cn * room.crowd; }
      if (room.ring) { room.ringPh += 2 * Math.PI * room.ring.f / SR; room.ring.amp *= room.ring.grow; mic += room.ring.amp * Math.sin(room.ringPh); }
      if (room.voice) { room.ringPh += 2 * Math.PI * 220 / SR; mic += room.voice * (Math.sin(room.ringPh) + 0.6 * Math.sin(2 * room.ringPh) + 0.4 * Math.sin(3 * room.ringPh)); }
      mic += room.noise() * 0.0005;
      m[i] = mic;
    }
    return { m, l, r };
  };
  return room;
}
const a = new D.Analyser(SR, {});
const room = makeRoom();
let cpuMs = 0, audioSec = 0, last = null;
function run(sec) {
  const blocks = Math.round(sec * SR / 4096);
  for (let i = 0; i < blocks; i++) {
    const b = room.block(4096);
    const t0 = process.hrtime.bigint(); a.push(b.m, b.l, b.r); cpuMs += Number(process.hrtime.bigint() - t0) / 1e6; audioSec += 4096 / SR;
  }
  last = a.report();
  return last;
}
const near = (v, t, tol) => v != null && Math.abs(v - t) <= tol;
const bandIdx = f => D.BANDS.findIndex(b => Math.abs(Math.log2(b / f)) < 0.17);

(async () => {
  // 1. the delay is found by itself
  let r = run(8);
  ok(r.delayMs != null && r.delayMs > 20 && r.delayMs < 26, `finds the sound's delay to the mic (${r.delayMs} ms; the speakers are 21 and 24.5 ms away)`);

  // 2. sound check: learn the room (20 s here; 60 s in the app)
  a.learn(20); r = run(23);
  ok(r.baseline && !r.learning, 'learns the room at sound check');
  const bl = a.baseline;
  ok(bl.coh.filter((c, i) => D.BANDS[i] >= 150 && D.BANDS[i] <= 10000 && c > 0.8).length >= 16, `the music explains the mic well at sound check (coherence ${bl.coh.slice(4, 23).map(c => c.toFixed(2)).join(' ')})`);
  r = run(25);
  ok(r.driftMax != null && r.driftMax < 1, `no change in the room: no drift (largest ${r.driftMax} dB)`);
  ok(!r.touch || r.touch.gains.every(g => Math.abs(g) <= 0.5), `no change: no touch-up (${r.touch && r.touch.gains})`);
  ok(near(r.spk.L, 0, 1) && near(r.spk.R, 0, 1), `both speakers as at sound check (left ${r.spk.L}, right ${r.spk.R} dB)`);
  ok(r.spk.pol > 0.8, `polarity as at sound check (${r.spk.pol})`);
  ok(r.ringing.length === 0, 'no ringing');
  const snr0 = r.crowd.snrDb;
  ok(snr0 > 25, `an empty room: the music is well clear of the room noise (${snr0} dB)`);

  // 3. the audience comes in: treble soaked up (-4 dB above about 5 kHz)
  room.audience = [biquad('highshelf', 5000, 0.707, -4), biquad('highshelf', 5000, 0.707, -4)];
  r = run(45);
  const d8 = r.drift[bandIdx(8000)], d1 = r.drift[bandIdx(1000)];
  ok(near(d8, -4, 1.2), `audience: the treble drop is seen (8 kHz ${d8} dB)`);
  ok(near(d1, 0, 1), `audience: the middle is unchanged (1 kHz ${d1} dB)`);
  ok(r.touch && r.touch.gains[4] >= 2 && r.touch.gains[4] <= 3 && Math.abs(r.touch.gains[2]) < 1, `touch-up: lifts the treble gently, within 3 dB (${r.touch && r.touch.gains})`);
  ok(r.touch.resp[bandIdx(10000)] > 1.5 && r.touch.resp[bandIdx(500)] < 0.8, 'touch-up: its response mirrors the drift');
  // the touch-up gets measured as part of the speaker feed (the app's tap is after it), so applying it doesn't
  // change the room's drift reading: no loop
  room.audience = [null, null];

  // 4. the right speaker drops out
  r = run(3); r = run(9);
  room.spk[1].gain = 0.0005;
  r = run(8);
  ok(r.spk.R != null && r.spk.R < -15, `right speaker dropped out: seen (${r.spk.R} dB)`);
  ok(near(r.spk.L, 0, 2), `left speaker still fine (${r.spk.L} dB)`);
  room.spk[1].gain = 0.42; r = run(10);
  ok(near(r.spk.R, 0, 1.5), `right speaker back (${r.spk.R} dB)`);

  // 5. the right speaker rewired backwards
  room.spk[1].pol = -1; r = run(10);
  ok(r.spk.pol < -0.5, `right speaker flipped: seen (${r.spk.pol})`);
  room.spk[1].pol = 1; r = run(10);
  ok(r.spk.pol > 0.5, `back to normal (${r.spk.pol})`);

  // 6. a noisy crowd during the music
  room.crowd = 0.06; r = run(8);
  ok(r.crowd.snrDb < snr0 - 10, `a noisy crowd: the music's lead over the crowd drops (${snr0} → ${r.crowd.snrDb} dB)`);
  room.crowd = 0; r = run(18);
  ok(r.crowd.snrDb > snr0 - 4, `quiet again (${r.crowd.snrDb} dB)`);

  // 7. ringing: a mic on the mixer starts to feed back at 2.5 kHz, during the music and between songs
  room.ring = { f: 2512, amp: 0.004, grow: 1.0000025 }; r = run(0.6);
  ok(r.ringing.length === 0, 'ringing: not reported in its first half second');
  r = run(1.2);
  ok(r.ringing.length === 1 && Math.abs(r.ringing[0].f - 2512) < 6, `ringing during the music: found (${JSON.stringify(r.ringing)})`);
  room.ring = null; r = run(1);
  ok(r.ringing.length === 0, 'ringing stops: cleared');
  room.music = 0; r = run(2);
  room.ring = { f: 1210, amp: 0.002, grow: 1 }; r = run(1.6);
  ok(r.ringing.length === 1 && Math.abs(r.ringing[0].f - 1210) < 6, `ringing between songs (no music): found (${JSON.stringify(r.ringing)})`);
  room.ring = null; r = run(1);
  room.voice = 0.02; r = run(3);
  ok(r.ringing.length === 0, 'a held sung note (with harmonics) is not called ringing');
  room.voice = 0; room.music = 1;
  room.songTone = 1500; r = run(4);
  ok(r.ringing.length === 0, 'a steady tone in the music itself is not called ringing');
  room.songTone = 0;

  // 8. the two sound cards' clocks drift apart (100 ppm: the delay grows 4.8 samples a second)
  room.drift = 0.0001; room.driftFrom = room.n; r = run(60);
  ok(r.driftMax != null && r.driftMax < 1.5, `clock drift: still lined up, no false drift (largest ${r.driftMax} dB, delay now ${r.delayMs} ms)`);
  ok(r.coh[bandIdx(6300)] > 0.7, `clock drift: the treble is still in step (coherence at 6.3 kHz ${r.coh[bandIdx(6300)]})`);

  // 9. the work: per second of sound, on one core
  const perSec = cpuMs / audioSec;
  console.log(`  cost: ${perSec.toFixed(1)} ms of processor time per second of sound (${(perSec / 10).toFixed(2)}% of one core)`);
  ok(perSec < 40, 'costs under 4% of one core');
  a.setEvery(4); const c0 = cpuMs, s0 = audioSec; run(10);
  const slow = (cpuMs - c0) / (audioSec - s0);
  console.log(`  backed off (every 4th hop): ${slow.toFixed(1)} ms per second`);
  ok(slow < perSec * 0.5, 'backing off cuts the work');
})();
