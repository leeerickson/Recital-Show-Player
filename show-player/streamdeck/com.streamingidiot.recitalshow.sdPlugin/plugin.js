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

// ---------- drawing the keys ----------
const F = "'Bai Jamjuree','Segoe UI','Helvetica Neue',Arial,sans-serif";
const COL = {
  green: ['#2fd47c', '#0d7a43'], ready: ['#33e08a', '#0a8a48'], dim: ['#2b2a40', '#1c1b2b'], red: ['#ff4d6a', '#a3122c'], orange: ['#ff8a3d', '#b8450f'],
  amber: ['#ffc23d', '#b77d06'], yellow: ['#ffd84d', '#a88a10'], blue: ['#4d7cff', '#2236a8'], purple: ['#9b5cff', '#4f22b0'], cyan: ['#22d3b0', '#0b7d68'],
  pink: ['#e848c8', '#8c1a77'], plate: ['#3a3570', '#25223f']
};
const TAPE = [null, 'amber', 'pink', 'cyan', 'green', 'orange', 'purple'];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const mmss = s => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function wrap(text, max, lines) {
  const words = String(text || '').split(/\s+/).filter(Boolean), out = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w; else if ((cur + ' ' + w).length <= max) cur += ' ' + w; else { out.push(cur); cur = w; }
    if (out.length === lines) break;
  }
  if (cur && out.length < lines) out.push(cur);
  const used = out.join(' ').length;
  if (used < String(text || '').trim().length && out.length) { let l = out[out.length - 1]; if (l.length >= max) l = /\s/.test(l) ? l.replace(/\s+\S*$/, '') : l.slice(0, max - 1); out[out.length - 1] = l + '…'; }
  return out.map(l => l.length > max ? l.slice(0, max - 1) + '…' : l);
}
// one key: a gradient, a small line at the top, a big label, up to two lines under it, and an optional bar
function key({ bg = COL.plate, top = '', label = '', size = 40, sub = [], bar = null, ink = '#ffffff', fade = 1, ring = null }) {
  const [a, b] = bg, ly = sub.length ? 74 : 86;
  const gid = 'g' + (a + b).replace(/[^0-9a-f]/gi, '');
  const subY = sub.length === 1 ? [106] : [102, 122];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">` +
    `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>` +
    `<rect width="144" height="144" fill="url(#${gid})"/>` +
    (ring ? `<rect x="4" y="4" width="136" height="136" rx="14" fill="none" stroke="${ring}" stroke-width="6"/>` : '') +
    `<g opacity="${fade}" font-family="${F}" text-anchor="middle" fill="${ink}">` +
    (top ? `<text x="72" y="28" font-size="16" font-weight="700" letter-spacing="1" opacity="0.85">${esc(top)}</text>` : '') +
    (label ? `<text x="72" y="${ly}" font-size="${size}" font-weight="800">${esc(label)}</text>` : '') +
    sub.map((s, i) => `<text x="72" y="${subY[i]}" font-size="17" font-weight="600">${esc(s)}</text>`).join('') +
    `</g>` +
    (bar != null ? `<rect x="12" y="130" width="120" height="7" rx="3.5" fill="#000" opacity="0.35"/><rect x="12" y="130" width="${Math.max(0, Math.min(1, bar)) * 120}" height="7" rx="3.5" fill="${ink}"/>` : '') +
    `</svg>`;
}
const songLines = (s, lines = 2) => s ? wrap(`${s.num}. ${s.title}`, 14, lines) : [];
const offline = name => key({ bg: COL.dim, top: name.toUpperCase(), label: '…', size: 34, sub: ['Show Player', 'not running'], fade: 0.7 });

function draw(ctx) {
  const c = contexts.get(ctx); if (!c) return null;
  const s = show, st = c.settings || {}, now = Date.now();
  const live = s && (s.state === 'playing' || s.state === 'paused');
  switch (c.action) {
    case 'go':
      if (!s) return offline('GO');
      if (s.following) return key({ bg: COL.dim, top: 'BACKUP', label: 'GO', size: 46, sub: ['following', 'the main'], fade: 0.6 });
      if (s.ready) return key({ bg: COL.ready, top: s.resume ? 'RESUME' : 'STANDING BY', label: 'GO', size: 46, sub: songLines(s.go) });
      return key({ bg: COL.dim, top: live ? 'PLAYING' : 'NOTHING CUED', label: 'GO', size: 46, sub: live && s.next ? ['next:', ...wrap(`${s.next.num}. ${s.next.title}`, 14, 1)] : [], fade: 0.55 });
    case 'now':
      if (!s) return offline('Now');
      if (!s.current) return key({ bg: COL.dim, top: (s.state || '').toUpperCase(), label: '–:––', size: 36, sub: s.go ? ['up next:', ...wrap(`${s.go.num}. ${s.go.title}`, 14, 1)] : [], fade: 0.7 });
      return key({ bg: s.state === 'paused' ? COL.yellow : s.current.left <= 10 ? COL.red : COL.plate, top: s.state === 'paused' ? 'PAUSED' : `NO. ${s.current.num}`, label: mmss(s.current.left), size: 40, sub: wrap(s.current.title, 14, 2), bar: s.current.len ? s.current.pos / s.current.len : 0, ink: s.state === 'paused' ? '#1a1a1a' : '#ffffff' });
    case 'stop': {
      if (!s) return offline('Stop');
      if (c.holdStart) return key({ bg: COL.red, top: 'HOLD…', label: 'STOP', size: 34, bar: Math.min(1, (now - c.holdStart) / 500), ring: '#ffffff' });
      if (c.hint > now) return key({ bg: COL.red, top: 'HOLD IT', label: 'STOP', size: 34, sub: ['half a second'] });
      return key({ bg: live ? COL.red : COL.dim, top: 'HOLD', label: 'STOP', size: 34, fade: live ? 1 : 0.55 });
    }
    case 'fadenext': return s ? key({ bg: live && s.next ? COL.amber : COL.dim, ink: live && s.next ? '#1a1a1a' : '#fff', top: 'FADE TO', label: 'NEXT', size: 34, sub: live && s.next ? wrap(`${s.next.num}. ${s.next.title}`, 14, 1) : [], fade: live && s.next ? 1 : 0.55 }) : offline('Fade');
    case 'fadeout': return s ? key({ bg: live ? COL.orange : COL.dim, top: 'FADE', label: 'OUT', size: 38, fade: live ? 1 : 0.55 }) : offline('Fade');
    case 'pause': return s ? key({ bg: s.state === 'paused' ? COL.yellow : live ? COL.plate : COL.dim, ink: s.state === 'paused' ? '#1a1a1a' : '#fff', top: s.state === 'paused' ? 'PAUSED' : '', label: s.state === 'paused' ? 'RESUME' : 'PAUSE', size: 30, fade: live ? 1 : 0.55 }) : offline('Pause');
    case 'restart': return s ? key({ bg: live ? COL.blue : COL.dim, top: 'FROM THE', label: 'TOP', size: 38, fade: live ? 1 : 0.55 }) : offline('Restart');
    case 'cueprev': case 'cuenext': {
      if (!s) return offline('Cue');
      const t = live ? (s.next) : s.go;
      return key({ bg: COL.plate, top: c.action === 'cueprev' ? '◀ CUE' : 'CUE ▶', label: c.action === 'cueprev' ? 'PREV' : 'NEXT', size: 32, sub: t ? ['now:', ...wrap(`${t.num}. ${t.title}`, 14, 1)] : [] });
    }
    case 'cue': {
      if (!s) return offline('Cue');
      const n = Math.max(1, Math.round(+st.num || 1));
      return key({ bg: n <= (s.count || 0) ? COL.blue : COL.dim, top: 'CUE NO.', label: String(n), size: 44, sub: n > (s.count || 0) ? ['not in the show'] : [] });
    }
    case 'hot': {
      const i = Math.min(8, Math.max(1, Math.round(+st.slot || 1)));
      if (!s) return offline(`Hot ${i}`);
      const h = (s.hots || [])[i - 1];
      if (!h) return key({ bg: COL.dim, top: `HOT ${i}`, label: '–', size: 34, sub: ['empty'], fade: 0.55 });
      const col = COL[TAPE[h.color] || 'amber'] || COL.amber;
      return key({ bg: h.bad ? COL.dim : h.playing ? COL.green : col, top: h.playing ? `▶ HOT ${i}` : `HOT ${i}`, label: '♪', size: 34, sub: wrap(h.name, 12, 2).length ? wrap(h.name, 12, 2) : ['sound'], ring: h.playing ? '#ffffff' : null, ink: h.playing || ['amber', 'cyan'].includes(TAPE[h.color]) ? '#1a1a1a' : '#ffffff' });
    }
    case 'lobby': return s ? key({ bg: !s.lobby.has ? COL.dim : s.lobby.playing ? COL.cyan : COL.plate, top: 'LOBBY', label: s.lobby.playing ? 'FADE' : 'PLAY', size: 34, sub: [s.lobby.has ? (s.lobby.playing ? 'playing' : 'off') : 'no music'], fade: s.lobby.has ? 1 : 0.55 }) : offline('Lobby');
    case 'lobbynext': return s ? key({ bg: s.lobby.has ? COL.plate : COL.dim, top: 'LOBBY', label: 'NEXT ▶', size: 28, fade: s.lobby.has ? 1 : 0.55 }) : offline('Lobby');
    case 'master': {
      if (!s) return offline('Master');
      const step = +st.step || 1;
      return key({ bg: COL.purple, top: 'MASTER', label: `${step > 0 ? '+' : '−'}${Math.abs(step)}`, size: 40, sub: [`now ${dbTxt(s.masterDb)}`] });
    }
  }
  return null;
}
const dbTxt = d => `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(+d || 0).toFixed(1)} dB`;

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
