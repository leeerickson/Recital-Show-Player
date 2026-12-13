// The show mic's analysis (showmic-dsp.js), in its own thread. Audio arrives straight from the audio thread
// (showmic-worklet.js) on a message port; the page gets a short report twice a second, and how much processor
// time the analysis took, so it can ask for less when the computer is busy.
'use strict';
importScripts('showmic-dsp.js');
let an = null, lastReport = 0, lastCostAt = 0;
function onAudio(e) {
  const b = e.data; if (!an || !b || !b.m) return;
  an.push(b.m, b.l, b.r);
  if (an.t - lastReport >= 0.5) {
    lastReport = an.t;
    const now = performance.now(), ms = an.takeCost(), span = lastCostAt ? (now - lastCostAt) / 1000 : 0.5; lastCostAt = now;
    let rep; try { rep = an.report(); } catch (err) { rep = { error: String(err && err.message || err) }; }
    rep.costMsPerSec = +(ms / Math.max(0.1, span)).toFixed(2);
    postMessage({ report: rep });
  }
}
onmessage = e => {
  const d = e.data || {};
  try {
    if (d.op === 'init') { an = new ShowMicDSP.Analyser(d.sr); lastReport = 0; if (d.baseline) an.setBaseline(d.baseline); d.port.onmessage = onAudio; postMessage({ ready: true, N: an.N }); }
    else if (!an) return;
    else if (d.op === 'learn') an.learn(d.sec || 60);
    else if (d.op === 'cancelLearn') an.cancelLearn();
    else if (d.op === 'baseline') postMessage({ baselineOk: an.setBaseline(d.baseline) });
    else if (d.op === 'every') an.setEvery(d.n);
  } catch (err) { postMessage({ error: String(err && err.message || err) }); }
};
