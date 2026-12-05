'use strict';
// Recital Show Player for Stream Deck.
// Elgato's Stream Deck app starts this with Node (see manifest.json) and talks to it over a WebSocket. The plugin
// follows the show from Recital Show Player's control server on this computer (127.0.0.1, a stream of
// server-sent events) and sends key presses back to it. It draws every key itself, so the keys show the live show:
// the song standing by on GO, the time left, the hot sounds' names and colours.
// No dependencies: the small WebSocket client below is all it needs.
const http = require('http');
const crypto = require('crypto');

const U = 'com.streamingidiot.recitalshow';
const APP_PORT = +process.env.SHOW_PLAYER_SD_PORT || 39811;
const args = {};
for (let i = 2; i < process.argv.length - 1; i++) if (/^-/.test(process.argv[i])) args[process.argv[i].replace(/^-+/, '')] = process.argv[i + 1];

// ---------- a minimal WebSocket client (text frames, ping/pong, close) ----------
function wsConnect(url, { onOpen, onMessage, onClose }) {
  const u = new URL(url), key = crypto.randomBytes(16).toString('base64');
  let closed = false; const done = () => { if (!closed) { closed = true; onClose(); } };
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname || '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' } });
  req.on('upgrade', (_res, sock, head) => {
    let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0), parts = [];
    const frame = (op, data) => {
      const n = data.length, mask = crypto.randomBytes(4);
      let hdr;
      if (n < 126) hdr = Buffer.from([0x80 | op, 0x80 | n]);
      else if (n < 65536) { hdr = Buffer.alloc(4); hdr[0] = 0x80 | op; hdr[1] = 0x80 | 126; hdr.writeUInt16BE(n, 2); }
      else { hdr = Buffer.alloc(10); hdr[0] = 0x80 | op; hdr[1] = 0x80 | 127; hdr.writeBigUInt64BE(BigInt(n), 2); }
      const out = Buffer.alloc(n); for (let i = 0; i < n; i++) out[i] = data[i] ^ mask[i & 3];
      try { sock.write(Buffer.concat([hdr, mask, out])); } catch (_) {}
    };
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) break;
        const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
        let n = buf[1] & 0x7f, off = 2;
        if (n === 126) { if (buf.length < 4) break; n = buf.readUInt16BE(2); off = 4; }
        else if (n === 127) { if (buf.length < 10) break; n = Number(buf.readBigUInt64BE(2)); off = 10; }
        const mk = masked ? buf.subarray(off, off + 4) : null; if (masked) off += 4;
        if (buf.length < off + n) break;
        let p = Buffer.from(buf.subarray(off, off + n)); if (mk) for (let i = 0; i < n; i++) p[i] ^= mk[i & 3];
        buf = buf.subarray(off + n);
        if (op === 8) { frame(8, Buffer.alloc(0)); sock.end(); break; }
        if (op === 9) { frame(10, p); continue; }
        if (op === 10) continue;
        parts.push(p);
        if (fin) { const m = Buffer.concat(parts).toString('utf8'); parts = []; try { onMessage(m); } catch (err) { console.error(err); } }
      }
    });
    sock.on('close', done); sock.on('error', done);
    onOpen(text => frame(1, Buffer.from(text, 'utf8')));
  });
  req.on('response', done); req.on('error', done);
  req.end();
}

// ---------- the show, from Recital Show Player ----------
let show = null;         // the latest state, or null while the app isn't there
let appReq = null;
function followApp() {
  let buf = '';
  appReq = http.get({ host: '127.0.0.1', port: APP_PORT, path: '/events', headers: { Accept: 'text/event-stream' } }, res => {
    if (res.statusCode !== 200) { res.resume(); return lost(); }
    res.setEncoding('utf8');
    res.on('data', chunk => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
        if (!data) continue;
        try { show = JSON.parse(data); } catch (_) { continue; }
        drawAll();
      }
    });
    res.on('end', lost); res.on('error', lost);
  });
  appReq.on('error', lost);
  appReq.setTimeout(40000, () => appReq.destroy()); // the app says something every 15 s
}
let retry = null;
function lost() { if (retry) return; show = null; drawAll(); retry = setTimeout(() => { retry = null; followApp(); }, 2000); }

function post(action, arg) {
  return new Promise(resolve => {
    const body = JSON.stringify({ action, arg });
    const req = http.request({ host: '127.0.0.1', port: APP_PORT, path: '/action', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false)); req.setTimeout(3000, () => { req.destroy(); resolve(false); });
    req.end(body);
  });
}

// ---------- drawing the keys (shared with the app: keys.js in the installed plugin) ----------
const K = (() => { try { return require('./keys.js'); } catch (_) { return require('../../app/js/sdkeys.js'); } })();
const { key, wrap, dbTxt } = K;
function draw(ctx) { const c = contexts.get(ctx); return c ? K.render(c.action, show, { ...(c.settings || {}), holdStart: c.holdStart, hint: c.hint }) : null; }

// ---------- Stream Deck ----------
const contexts = new Map(); // context -> { action, settings, controller, last, holdStart, holdT, hint }
let sdSend = null;
const send = o => { if (sdSend) sdSend(JSON.stringify(o)); };
function drawOne(ctx) {
  const c = contexts.get(ctx); if (!c) return;
  if (c.controller === 'Encoder') {
    const db = show ? show.masterDb : null;
    const fb = JSON.stringify({ title: 'Master', value: show ? dbTxt(db) : 'not running', indicator: { value: show ? Math.round((db + 30) / 42 * 100) : 0 } });
    if (fb !== c.last) { c.last = fb; send({ event: 'setFeedback', context: ctx, payload: JSON.parse(fb) }); }
    return;
  }
  const svg = draw(ctx); if (!svg) return;
  const image = 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(svg);
  if (image === c.last) return;
  c.last = image;
  send({ event: 'setImage', context: ctx, payload: { image, target: 0 } });
}
function drawAll() { for (const ctx of contexts.keys()) drawOne(ctx); }
setInterval(() => { for (const [ctx, c] of contexts) if (c.holdStart || (c.hint && c.hint > Date.now() - 300)) drawOne(ctx); }, 50).unref();

async function press(ctx, c) {
  if (!show) return send({ event: 'showAlert', context: ctx });
  const st = c.settings || {};
  let ok;
  switch (c.action) {
    case 'now': return;
    case 'stop':
      // Stop needs a half-second hold, so a brush of the hand can't stop a dance
      c.holdStart = Date.now(); drawOne(ctx);
      c.holdT = setTimeout(async () => { c.holdT = null; c.holdStart = 0; const r = await post('stop'); send({ event: r ? 'showOk' : 'showAlert', context: ctx }); drawOne(ctx); }, 500);
      return;
    case 'hot': ok = await post('hot', Math.min(8, Math.max(1, Math.round(+st.slot || 1))) - 1); break;
    case 'cue': ok = await post('cue', Math.max(1, Math.round(+st.num || 1))); break;
    case 'master': ok = await post('master', +st.step || 1); break;
    default: ok = await post(c.action);
  }
  if (!ok) send({ event: 'showAlert', context: ctx });
}
function release(ctx, c) {
  if (c.action === 'stop' && c.holdT) { clearTimeout(c.holdT); c.holdT = null; c.holdStart = 0; c.hint = Date.now() + 1200; drawOne(ctx); }
}

function onSd(msg) {
  const m = JSON.parse(msg), ctx = m.context, p = m.payload || {};
  const action = m.action && m.action.startsWith(U + '.') ? m.action.slice(U.length + 1) : null;
  switch (m.event) {
    case 'willAppear': contexts.set(ctx, { action, settings: p.settings || {}, controller: p.controller || 'Keypad', last: '' }); drawOne(ctx); break;
    case 'willDisappear': { const c = contexts.get(ctx); if (c && c.holdT) clearTimeout(c.holdT); contexts.delete(ctx); break; }
    case 'didReceiveSettings': { const c = contexts.get(ctx); if (c) { c.settings = p.settings || {}; c.last = ''; drawOne(ctx); } break; }
    case 'keyDown': { const c = contexts.get(ctx); if (c) press(ctx, c); break; }
    case 'keyUp': { const c = contexts.get(ctx); if (c) release(ctx, c); break; }
    case 'dialRotate': { const c = contexts.get(ctx); if (c && c.action === 'master' && show) post('master', Math.max(-6, Math.min(6, (p.ticks || 0) * 0.5))); break; }
    case 'dialDown': case 'touchTap': { const c = contexts.get(ctx); if (c) { c.last = ''; drawOne(ctx); } break; }
    case 'systemDidWakeUp': for (const c of contexts.values()) c.last = ''; drawAll(); break;
  }
}

if (args.port && args.pluginUUID) {
  wsConnect(`ws://127.0.0.1:${args.port}`, {
    onOpen: s => { sdSend = s; send({ event: args.registerEvent || 'registerPlugin', uuid: args.pluginUUID }); followApp(); },
    onMessage: onSd,
    onClose: () => process.exit(0) // the Stream Deck app has gone (it starts us again when it comes back)
  });
}

module.exports = { draw, key, wrap, contexts, wsConnect, setShow: s => { show = s; } };
