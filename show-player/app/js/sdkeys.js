'use strict';
// The Stream Deck keys' pictures, shared by the Stream Deck plugin (plugin.js, which gets a copy as keys.js) and by
// the app's own USB driver for a Stream Deck plugged straight in (app/js/streamdeck-usb.js). Plain SVG strings.
(function (root) {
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

// One key as an SVG: `action` is the key's job, `s` the show (null while the app isn't there), `st` its settings
// ({ slot, num, step }) and, for Stop, how the hold is going ({ holdStart, hint }).
function render(action, s, st = {}) {
  const now = Date.now(), c = { action, holdStart: st.holdStart || 0, hint: st.hint || 0 };
  const live = s && (s.state === 'playing' || s.state === 'paused');
  switch (action) {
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

  const api = { render, key, wrap, dbTxt, COL, TAPE };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.SDKeys = api;
})(typeof window !== 'undefined' ? window : globalThis);
