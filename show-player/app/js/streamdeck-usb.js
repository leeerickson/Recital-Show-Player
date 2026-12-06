// Elgato Stream Deck plugged straight into this computer (USB, through WebHID): no Elgato software needed.
// The app draws every key itself (the same pictures as the Stream Deck plugin, js/sdkeys.js) and reads the keys,
// the Stream Deck+ dials and the Stream Deck Pedal. Each model has a standard layout; Settings can change it.
// The protocol follows the open-source Stream Deck libraries (python-elgato-streamdeck, @elgato-stream-deck/core).
'use strict';
(function () {
  const VENDOR = 0x0fd9;
  // gen 1: BMP pictures in big reports; gen 2: JPEG in 1 KB reports. tf: how the picture must be turned for the keys.
  const ORIGINAL = { id: 'original', name: 'Stream Deck', cols: 5, rows: 3, px: 72, fmt: 'bmp', tf: 'rot180', gen: 1, report: 8191, mirror: true };
  const MINI = { id: 'mini', name: 'Stream Deck Mini', cols: 3, rows: 2, px: 80, fmt: 'bmp', tf: 'transpose', gen: 1, report: 1024 };
  const MK2 = { id: 'mk2', name: 'Stream Deck', cols: 5, rows: 3, px: 72, fmt: 'jpeg', tf: 'rot180', gen: 2, report: 1024 };
  const XL = { id: 'xl', name: 'Stream Deck XL', cols: 8, rows: 4, px: 96, fmt: 'jpeg', tf: 'rot180', gen: 2, report: 1024 };
  const PLUS = { id: 'plus', name: 'Stream Deck+', cols: 4, rows: 2, px: 120, fmt: 'jpeg', tf: 'none', gen: 2, report: 1024, dials: 4, lcd: { w: 800, h: 100 } };
  const NEO = { id: 'neo', name: 'Stream Deck Neo', cols: 4, rows: 2, px: 96, fmt: 'jpeg', tf: 'rot180', gen: 2, report: 1024, info: { w: 248, h: 58 }, leds: 2 };
  const PEDAL = { id: 'pedal', name: 'Stream Deck Pedal', cols: 3, rows: 1, px: 0, gen: 2, report: 1024 };
  const MODELS = {
    0x0060: ORIGINAL, 0x0063: MINI, 0x0090: MINI, 0x00b3: MINI, 0x00b8: MINI,
    0x006d: MK2, 0x0080: MK2, 0x00a5: MK2, 0x00b9: MK2, 0x006c: XL, 0x008f: XL, 0x00ba: XL,
    0x0084: PLUS, 0x009a: NEO, 0x0086: PEDAL
  };
  // the standard layouts, by model (left to right, top row first)
  const LAYOUTS = {
    mini: ['go', 'now', 'stop', 'cuenext', 'fadeout', 'hot:1'],
    mk2: ['now', 'go', 'fadenext', 'fadeout', 'stop', 'cueprev', 'cuenext', 'pause', 'restart', 'lobby', 'hot:1', 'hot:2', 'hot:3', 'hot:4', 'hot:5'],
    xl: ['now', 'go', 'fadenext', 'fadeout', 'pause', 'restart', '', 'stop', 'cueprev', 'cuenext', 'lobby', 'lobbynext', 'master:-1', 'master:+1', '', '',
      'hot:1', 'hot:2', 'hot:3', 'hot:4', 'hot:5', 'hot:6', 'hot:7', 'hot:8', 'cue:1', 'cue:2', 'cue:3', 'cue:4', 'cue:5', 'cue:6', 'cue:7', 'cue:8'],
    plus: ['now', 'go', 'fadenext', 'stop', 'cueprev', 'cuenext', 'fadeout', 'hot:1'],
    neo: ['now', 'go', 'fadenext', 'stop', 'cueprev', 'cuenext', 'fadeout', 'hot:1'],
    pedal: ['go', 'fadenext', 'fadeout']
  };
  LAYOUTS.original = LAYOUTS.mk2;
  // the jobs a key can have, for the layout editor
  const JOBS = [['', '(nothing)'], ['go', 'GO'], ['now', 'Now playing'], ['stop', 'Stop (hold)'], ['fadenext', 'Fade to next'], ['fadeout', 'Fade out'], ['pause', 'Pause'], ['restart', 'Restart'],
    ['cueprev', 'Cue previous'], ['cuenext', 'Cue next'], ['lobby', 'Lobby music'], ['lobbynext', 'Next lobby song'], ['master:+1', 'Master +1 dB'], ['master:-1', 'Master −1 dB'], ['master:+3', 'Master +3 dB'], ['master:-3', 'Master −3 dB'],
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => [`hot:${n}`, `Hot sound ${n}`]), ...Array.from({ length: 40 }, (_, i) => [`cue:${i + 1}`, `Cue number ${i + 1}`])];

  // a key's job -> the picture's action and settings
  function jobOf(j) { const [a, v] = String(j || '').split(':'); return { action: a, st: a === 'hot' ? { slot: +v } : a === 'cue' ? { num: +v } : a === 'master' ? { step: +v } : {} }; }

  // ---- pictures: SVG -> the key's format ----
  const imgCache = new Map();
  function svgToCanvas(svg, px, tf, h = px) { // keys are square; the screens are wide (px wide, h high)
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => {
        const cv = document.createElement('canvas'); cv.width = px; cv.height = h;
        const g = cv.getContext('2d');
        if (tf === 'rot180') g.setTransform(-1, 0, 0, -1, px, h);
        else if (tf === 'transpose') g.setTransform(0, 1, 1, 0, 0, 0);
        g.drawImage(im, 0, 0, px, h);
        resolve(cv);
      };
      im.onerror = () => reject(new Error('key picture failed'));
      im.src = 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(svg);
    });
  }
  function bmp(cv) { // 24-bit, bottom-up, BGR, as the first Stream Decks want
    const w = cv.width, h = cv.height, px = cv.getContext('2d').getImageData(0, 0, w, h).data, row = w * 3, size = 54 + row * h;
    const out = new Uint8Array(size), dv = new DataView(out.buffer);
    out[0] = 0x42; out[1] = 0x4d; dv.setUint32(2, size, true); dv.setUint32(10, 54, true); dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true); dv.setInt32(22, h, true); dv.setUint16(26, 1, true); dv.setUint16(28, 24, true); dv.setUint32(34, row * h, true); dv.setInt32(38, 2835, true); dv.setInt32(42, 2835, true);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = ((h - 1 - y) * w + x) * 4, d = 54 + y * row + x * 3; out[d] = px[s + 2]; out[d + 1] = px[s + 1]; out[d + 2] = px[s]; }
    return out;
  }
  async function encode(svg, m, px = m.px, tf = m.tf, fmt = m.fmt, h = px) {
    const cv = await svgToCanvas(svg, px, tf, h);
    if (fmt === 'bmp') return bmp(cv);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9));
    return new Uint8Array(await blob.arrayBuffer());
  }

  window.StreamDeckUSB = function (api) {
    const st = { devs: [], status: 'Looking for a Stream Deck…', seen: false, timer: 0, started: false };

    // ---- talking to one deck ----
    function queue(dev, fn) { dev.q = dev.q.then(fn).catch(err => { if (!dev.gone) api.log('stream deck usb send failed', String(err && err.message || err)); }); return dev.q; }
    const pad = (arr, n) => { const out = new Uint8Array(n); out.set(arr.slice(0, n)); return out; };
    function brightness(dev, pct) {
      pct = Math.max(0, Math.min(100, Math.round(pct)));
      return queue(dev, () => dev.m.gen === 1 ? dev.hid.sendFeatureReport(0x05, pad([0x55, 0xaa, 0xd1, 0x01, pct], 16)) : dev.hid.sendFeatureReport(0x03, pad([0x08, pct], 31)));
    }
    function reset(dev) { return queue(dev, () => dev.m.gen === 1 ? dev.hid.sendFeatureReport(0x0b, pad([0x63], 16)) : dev.hid.sendFeatureReport(0x03, pad([0x02], 31))); }
    function sendKeyImage(dev, k, img) {
      const m = dev.m;
      return queue(dev, async () => {
        if (m.gen === 2) {
          const room = m.report - 8;
          for (let page = 0, sent = 0; sent < img.length || page === 0; page++) {
            const n = Math.min(room, img.length - sent), last = sent + n >= img.length;
            const d = new Uint8Array(m.report - 1); d.set([0x07, k, last ? 1 : 0, n & 255, n >> 8, page & 255, page >> 8]); d.set(img.subarray(sent, sent + n), 7);
            await dev.hid.sendReport(0x02, d); sent += n; if (last) break;
          }
        } else {
          const key = m.mirror ? k - (k % m.cols) + (m.cols - 1 - (k % m.cols)) : k;
          const room = m.id === 'original' ? Math.ceil(img.length / 2) : m.report - 16;
          for (let page = 0, sent = 0; sent < img.length; page++) {
            const n = Math.min(room, img.length - sent), last = sent + n >= img.length;
            const d = new Uint8Array(m.report - 1); d.set([0x01, m.id === 'original' ? page + 1 : page, 0, last ? 1 : 0, key + 1]); d.set(img.subarray(sent, sent + n), 15);
            await dev.hid.sendReport(0x02, d); sent += n;
          }
        }
      });
    }
    function sendInfo(dev, img) { // Stream Deck Neo info screen (bottom centre, between the two touch points), 248 x 58
      return queue(dev, async () => {
        const room = dev.m.report - 8;
        for (let page = 0, sent = 0; sent < img.length; page++) {
          const n = Math.min(room, img.length - sent), last = sent + n >= img.length;
          const d = new Uint8Array(dev.m.report - 1); d.set([0x0b, 0, last ? 1 : 0, n & 255, n >> 8, page & 255, page >> 8]); d.set(img.subarray(sent, sent + n), 7);
          await dev.hid.sendReport(0x02, d); sent += n;
        }
      });
    }
    function sendLcd(dev, img) { // Stream Deck+ touch strip, 800 x 100
      const m = dev.m;
      return queue(dev, async () => {
        const room = m.report - 16;
        for (let page = 0, sent = 0; sent < img.length; page++) {
          const n = Math.min(room, img.length - sent), last = sent + n >= img.length;
          const d = new Uint8Array(m.report - 1); d.set([0x0c, 0, 0, 0, 0, m.lcd.w & 255, m.lcd.w >> 8, m.lcd.h, 0, last ? 1 : 0, page & 255, page >> 8, n & 255, n >> 8, 0]); d.set(img.subarray(sent, sent + n), 15);
          await dev.hid.sendReport(0x02, d); sent += n;
        }
      });
    }

    // ---- what the keys show ----
    const layoutOf = m => { const saved = (api.layouts() || {})[m.id]; const def = LAYOUTS[m.id] || []; return Array.from({ length: m.cols * m.rows }, (_, i) => saved && saved[i] != null ? saved[i] : (def[i] || '')); };
    async function draw() {
      if (!st.devs.length) return;
      const on = api.enabled(), show = on ? api.snapshot() : null;
      for (const dev of st.devs) {
        if (dev.busy || !dev.m.px) continue;
        dev.busy = true;
        try {
          if (!on) { if (!dev.blank) { dev.blank = true; dev.last = []; dev.lastLcd = dev.lastInfo = dev.lastLeds = null; await reset(dev); } continue; }
          if (dev.blank) { dev.blank = false; await brightness(dev, api.brightness()); }
          if (dev.bright !== api.brightness()) { dev.bright = api.brightness(); brightness(dev, dev.bright); }
          const lay = layoutOf(dev.m);
          for (let k = 0; k < lay.length; k++) {
            const j = jobOf(lay[k]), hs = dev.hold[k] || {};
            const svg = j.action ? window.SDKeys.render(j.action, show, { ...j.st, holdStart: hs.start, hint: hs.hint }) : window.SDKeys.key({ bg: ['#111018', '#0b0a10'] });
            if (dev.last[k] === svg) continue;
            dev.last[k] = svg;
            const ck = dev.m.id + '|' + svg; let img = imgCache.get(ck);
            if (!img) { img = await encode(svg, dev.m); imgCache.set(ck, img); if (imgCache.size > 300) imgCache.delete(imgCache.keys().next().value); }
            await sendKeyImage(dev, k, img);
          }
          if (dev.m.lcd) await drawLcd(dev, show);
          if (dev.m.info) await drawInfo(dev, show);
          if (dev.m.leds) await drawLeds(dev, show);
        } catch (err) { api.log('stream deck usb draw failed', String(err && err.message || err)); }
        finally { dev.busy = false; }
      }
    }
    async function drawLcd(dev, s) {
      const K = window.SDKeys, esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      const seg = (x, top, big, small, col) => `<g transform="translate(${x},0)"><rect width="200" height="100" fill="${col}"/><text x="100" y="26" font-size="15" font-weight="700" fill="#fff" opacity=".8" text-anchor="middle">${esc(top)}</text><text x="100" y="62" font-size="30" font-weight="800" fill="#fff" text-anchor="middle">${esc(big)}</text><text x="100" y="88" font-size="15" fill="#fff" text-anchor="middle">${esc(small)}</text></g>`;
      const cur = s && s.current, mm = t => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="100" font-family="'Bai Jamjuree','Segoe UI',Arial,sans-serif">` +
        seg(0, 'MASTER', s ? K.dbTxt(s.masterDb) : '–', 'turn the dial', '#4f22b0') +
        seg(200, cur ? `NO. ${cur.num}` : 'NOW', cur ? mm(cur.left) : '–:––', cur ? K.wrap(cur.title, 22, 1)[0] || '' : (s ? s.state : 'not running'), '#25223f') +
        seg(400, 'GO', s && s.go ? `${s.go.num}.` : '–', s && s.go ? 'press the dial' : 'nothing cued', s && s.ready ? '#0a8a48' : '#1c1b2b') +
        seg(600, 'CUE', '◀  ▶', 'turn to cue', '#2236a8') + `</svg>`;
      if (dev.lastLcd === svg) return;
      dev.lastLcd = svg;
      await sendLcd(dev, await encode(svg, dev.m, 800, 'none', 'jpeg', 100).catch(() => new Uint8Array(0)));
    }
    // the Neo's info screen: the time of day, and when the show should end (the same estimate as "Ends about" in the app)
    function infoSvg(s) {
      const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      const now = (s && s.clock) || new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const half = (x, w, top, big, col) => `<g transform="translate(${x},0)"><text x="${w / 2}" y="17" font-size="12" font-weight="700" fill="${col}" text-anchor="middle">${esc(top)}</text><text x="${w / 2}" y="47" font-size="25" font-weight="800" fill="#fff" text-anchor="middle">${esc(big)}</text></g>`;
      return `<svg xmlns="http://www.w3.org/2000/svg" width="248" height="58" font-family="'Bai Jamjuree','Segoe UI',Arial,sans-serif"><rect width="248" height="58" fill="#0b0a10"/>` +
        (s && s.ends ? half(0, 124, 'TIME', now, '#b9a6ff') + `<rect x="123" y="8" width="2" height="42" fill="#2a2840"/>` + half(124, 124, 'SHOW ENDS ~', s.ends, '#6fe0a4') : half(0, 248, 'TIME', now, '#b9a6ff')) + `</svg>`;
    }
    async function drawInfo(dev, s) {
      const svg = infoSvg(s);
      if (dev.lastInfo === svg) return;
      dev.lastInfo = svg;
      await sendInfo(dev, await encode(svg, dev.m, 248, dev.m.tf, 'jpeg', 58).catch(() => new Uint8Array(0)));
    }

    // The Neo's two lights, either side of the info screen (Elgato calls them touch points; here they're lights only,
    // so brushing them does nothing). Left: what the show is doing. Right: flashes yellow just before a cue.
    function ledColours(s, t = Date.now()) {
      const left = !s ? [0, 0, 0]
        : s.intermission ? [0, 90, 255]                                   // intermission: blue
        : s.state === 'playing' ? [0, 200, 70]                           // a song is playing: green
        : s.state === 'paused' || s.ready ? [255, 140, 0]                // paused, or a song waits for GO: amber
        : [220, 0, 0];                                                    // nothing to play: red
      const right = s && s.cueSoon && Math.floor(t / 500) % 2 === 0 ? [255, 200, 0] : [0, 0, 0];
      return [left, right];
    }
    function setLed(dev, i, [r, g, b]) { return queue(dev, () => dev.hid.sendFeatureReport(0x03, pad([0x06, 8 + i, r, g, b], 31))); }
    async function drawLeds(dev, s) {
      const cols = ledColours(s);
      dev.lastLeds = dev.lastLeds || [];
      for (let i = 0; i < cols.length; i++) {
        const k = cols[i].join(','); if (dev.lastLeds[i] === k) continue;
        dev.lastLeds[i] = k; await setLed(dev, i, cols[i]);
      }
    }

    // ---- reading the keys ----
    function onInput(dev, e) {
      const m = dev.m, d = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
      if (m.id === 'plus' && d[0] === 0x03) { // dials
        for (let i = 0; i < m.dials; i++) {
          const v = d[4 + i]; if (!v) continue;
          if (d[3] === 0x01) dial(dev, i, v < 0x80 ? v : v - 256); else if (d[3] === 0x00) dialPress(dev, i);
        }
        return;
      }
      if (m.id === 'plus' && d[0] !== 0x00) return; // the touch strip: not used
      const off = m.gen === 2 ? 3 : 0, n = m.cols * m.rows;
      for (let i = 0; i < n; i++) {
        const raw = m.mirror ? i - (i % m.cols) + (m.cols - 1 - (i % m.cols)) : i;
        const down = !!d[off + raw];
        if (down !== !!dev.down[i]) { dev.down[i] = down; if (down) press(dev, i); else release(dev, i); }
      }
    }
    function press(dev, k) {
      if (!api.enabled()) return;
      const j = jobOf(layoutOf(dev.m)[k]); if (!j.action || j.action === 'now') return;
      api.heard(`${dev.m.name}: key ${k + 1} (${j.action})`);
      if (j.action === 'stop') { // half a second's hold, so a brush of the hand can't stop a dance
        const h = dev.hold[k] = { start: Date.now(), hint: 0 };
        h.t = setTimeout(() => { if (dev.hold[k] === h) { dev.hold[k] = {}; api.action('stop'); draw(); } }, 500);
        return draw();
      }
      if (j.action === 'hot') return api.action('hot', j.st.slot - 1);
      if (j.action === 'cue') return api.action('cue', j.st.num);
      if (j.action === 'master') return api.action('master', j.st.step);
      api.action(j.action);
    }
    function release(dev, k) { const h = dev.hold[k]; if (h && h.t && h.start) { clearTimeout(h.t); dev.hold[k] = { hint: Date.now() + 1200 }; draw(); setTimeout(draw, 1300); } }
    function dial(dev, i, ticks) { if (!api.enabled()) return; api.heard(`${dev.m.name}: dial ${i + 1} turned ${ticks}`); if (i === 0) api.action('master', Math.max(-6, Math.min(6, ticks * 0.5))); else if (i === 3) api.action(ticks > 0 ? 'cuenext' : 'cueprev'); }
    function dialPress(dev, i) { api.heard(`${dev.m.name}: dial ${i + 1} pressed`); if (api.enabled() && i === 2) api.action('go'); }

    // ---- finding decks ----
    function attach(hid) {
      const m = MODELS[hid.productId]; if (!m || hid.vendorId !== VENDOR) return null;
      if (st.devs.some(d => d.hid === hid)) return null;
      const dev = { hid, m, q: Promise.resolve(), last: [], down: [], hold: {}, busy: false, bright: null, blank: false, gone: false };
      hid.addEventListener('inputreport', e => onInput(dev, e));
      st.devs.push(dev); st.seen = true;
      return dev;
    }
    async function open(hid) {
      const dev = attach(hid); if (!dev) return;
      try { if (!hid.opened) await hid.open(); }
      catch (err) { st.devs = st.devs.filter(d => d !== dev); st.status = `Couldn't open the ${dev.m.name} (${err.message}). If Elgato's Stream Deck app is open, quit it, then unplug the Stream Deck and plug it back in.`; api.log('stream deck usb open failed', err.message); api.changed(); return; }
      api.log('stream deck usb', dev.m.name, hid.productName || '');
      await reset(dev); dev.bright = api.brightness(); await brightness(dev, dev.bright);
      setStatus(); api.toast(`${dev.m.name} connected: its keys run the show.`, 4000); api.changed(); draw();
    }
    function setStatus() { st.status = st.devs.length ? `${st.devs.map(d => d.m.name).join(' and ')} connected over USB: its keys run the show.` : 'No Stream Deck plugged in. Plug one in with its USB cable.'; }
    async function start() {
      if (st.started) return; st.started = true;
      if (!navigator.hid) { st.status = 'USB devices (WebHID) aren\'t available here.'; api.changed(); return; }
      navigator.hid.addEventListener('connect', e => open(e.device));
      navigator.hid.addEventListener('disconnect', e => {
        const dev = st.devs.find(d => d.hid === e.device); if (!dev) return;
        dev.gone = true; st.devs = st.devs.filter(d => d !== dev); setStatus();
        api.toast(`The ${dev.m.name} was unplugged. The show carries on; use the keyboard or mouse.`, 5000); api.log('stream deck usb unplugged'); api.changed();
      });
      try { for (const hid of await navigator.hid.getDevices()) await open(hid); } catch (err) { api.log('stream deck usb list failed', err.message); }
      setStatus(); api.changed();
      st.timer = setInterval(draw, 250);
    }
    // "Find my Stream Deck": asks for it (the main process says yes to any Stream Deck)
    async function find() {
      if (!navigator.hid) return false;
      try { const list = await navigator.hid.requestDevice({ filters: [{ vendorId: VENDOR }] }); for (const hid of list) await open(hid); } catch (err) { api.log('stream deck usb request failed', err.message); }
      setStatus(); api.changed(); return st.devs.length > 0;
    }
    function stop() { for (const dev of st.devs) { try { reset(dev); } catch (_) {} } }
    window.addEventListener('beforeunload', stop);

    // For the automated test (no real Stream Deck there): a pretend deck that records the reports it's sent.
    function attachTest(productId) {
      const sent = [], feats = [], listeners = [];
      const hid = { vendorId: VENDOR, productId, productName: 'Test deck', opened: true, sendReport: async (id, d) => { sent.push({ id, d: Array.from(d) }); }, sendFeatureReport: async (id, d) => { feats.push({ id, d: Array.from(d) }); }, addEventListener: (t, fn) => listeners.push(fn), open: async () => {} };
      open(hid);
      const dev = () => st.devs.find(d => d.hid === hid), m = MODELS[productId];
      const input = bytes => { const u = Uint8Array.from(bytes); listeners.forEach(fn => fn({ data: new DataView(u.buffer) })); };
      const keys = down => { // down: list of key numbers (0 = top left) held down
        const n = m.cols * m.rows, off = m.gen === 2 ? 3 : 0, b = new Array(off + n + (m.id === 'plus' ? 2 : 0)).fill(0);
        for (const k of down) b[off + (m.mirror ? k - (k % m.cols) + (m.cols - 1 - (k % m.cols)) : k)] = 1;
        input(b);
      };
      return { sent, feats, keys, input, dev, detach: () => { const d = dev(); if (d) { d.gone = true; st.devs = st.devs.filter(x => x !== d); setStatus(); api.changed(); } } };
    }
    return { start, find, draw, attachTest, infoSvg, ledColours, layoutOf, LAYOUTS, JOBS, MODELS, encode, get status() { return st.status; }, get seen() { return st.seen; }, get devices() { return st.devs.map(d => ({ name: d.m.name, id: d.m.id, cols: d.m.cols, rows: d.m.rows })); } };
  };
})();
