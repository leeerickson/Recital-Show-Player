// Elgato Stream Deck plugged straight into this computer (USB, through WebHID): no Elgato software needed.
// The app draws every key itself (the same pictures as the Stream Deck plugin, js/sdkeys.js) and reads the keys,
// the dials (Stream Deck+, + XL, Studio, Galleon K100) and the Stream Deck Pedal. Each model has a standard layout;
// Settings can change it.
// Talking to the decks is done by the open-source @elgato-stream-deck/webhid library (MIT, by Julian Waller; the same
// one Bitfocus Companion uses), built into vendor/elgato-stream-deck.js by tools/build-vendor.js. It knows every
// model's USB protocol, picture format and key layout, so a model it supports works here without code of our own.
'use strict';
(function () {
  const SD = window.ElgatoStreamDeck;
  // The library's model -> the layout family it shares (saved layouts are kept by family, so a layout saved for one
  // 15-key deck is used on every 15-key deck, and layouts saved before the library came in still apply).
  const FAMILY = {
    original: 'original', originalv2: 'mk2', 'original-mk2': 'mk2', 'original-mk2-scissor': 'mk2', '15-module': 'mk2', '15-module-scissor': 'mk2',
    mini: 'mini', '6-module': 'mini', xl: 'xl', '32-module': 'xl', plus: 'plus', neo: 'neo', pedal: 'pedal',
    studio: 'studio', 'plus-xl': 'plusxl', 'galleon-k100': 'galleon'
  };
  // the standard layouts, by family (left to right, top row first)
  const LAYOUTS = {
    mini: ['go', 'now', 'stop', 'cuenext', 'fadeout', 'hot:1'],
    mk2: ['now', 'go', 'fadenext', 'fadeout', 'stop', 'cueprev', 'cuenext', 'pause', 'restart', 'lobby', 'hot:1', 'hot:2', 'hot:3', 'hot:4', 'hot:5'],
    xl: ['now', 'go', 'fadenext', 'fadeout', 'pause', 'restart', '', 'stop', 'cueprev', 'cuenext', 'lobby', 'lobbynext', 'master:-1', 'master:+1', '', '',
      'hot:1', 'hot:2', 'hot:3', 'hot:4', 'hot:5', 'hot:6', 'hot:7', 'hot:8', 'cue:1', 'cue:2', 'cue:3', 'cue:4', 'cue:5', 'cue:6', 'cue:7', 'cue:8'],
    plus: ['now', 'go', 'fadenext', 'stop', 'cueprev', 'cuenext', 'fadeout', 'hot:1'],
    neo: ['now', 'go', 'fadenext', 'stop', 'cueprev', 'cuenext', 'fadeout', 'hot:1'],
    pedal: ['go', 'fadenext', 'fadeout'],
    // Stream Deck Studio: two rows of 16
    studio: ['now', 'go', 'fadenext', 'fadeout', 'pause', 'restart', '', 'stop', 'cueprev', 'cuenext', 'lobby', 'lobbynext', 'master:-1', 'master:+1', '', '',
      'hot:1', 'hot:2', 'hot:3', 'hot:4', 'hot:5', 'hot:6', 'hot:7', 'hot:8', 'cue:1', 'cue:2', 'cue:3', 'cue:4', 'cue:5', 'cue:6', 'cue:7', 'cue:8'],
    // Stream Deck + XL: four rows of 9
    plusxl: ['now', 'go', 'fadenext', 'fadeout', 'pause', 'restart', '', '', 'stop', 'cueprev', 'cuenext', 'lobby', 'lobbynext', 'master:-1', 'master:+1', '', '', '',
      'hot:1', 'hot:2', 'hot:3', 'hot:4', 'hot:5', 'hot:6', 'hot:7', 'hot:8', '', 'cue:1', 'cue:2', 'cue:3', 'cue:4', 'cue:5', 'cue:6', 'cue:7', 'cue:8', ''],
    // Corsair Galleon K100 SD: the 12 keys beside the keyboard, three across
    galleon: ['now', 'go', 'stop', 'fadenext', 'fadeout', 'pause', 'cueprev', 'cuenext', 'restart', 'hot:1', 'hot:2', 'hot:3']
  };
  LAYOUTS.original = LAYOUTS.mk2;
  // the jobs a key can have, for the layout editor
  const JOBS = [['', '(nothing)'], ['go', 'GO'], ['now', 'Now playing'], ['stop', 'Stop (hold)'], ['fadenext', 'Fade to next'], ['fadeout', 'Fade out'], ['pause', 'Pause'], ['restart', 'Restart'],
    ['cueprev', 'Cue previous'], ['cuenext', 'Cue next'], ['lobby', 'Lobby music'], ['lobbynext', 'Next lobby song'], ['master:+1', 'Master +1 dB'], ['master:-1', 'Master −1 dB'], ['master:+3', 'Master +3 dB'], ['master:-3', 'Master −3 dB'],
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => [`hot:${n}`, `Hot sound ${n}`]), ...Array.from({ length: 40 }, (_, i) => [`cue:${i + 1}`, `Cue number ${i + 1}`])];

  // A model as the app sees it, made from the library's description of it:
  //   keys: the library's button number for each place in the layout (top left first; -1 for a gap),
  //   px: the key pictures' size (null for the Pedal, which has no pictures), lcd: the touch strip or screen,
  //   lights: the Neo's two lights, dials: how many dials.
  function describe(info) {
    if (!info) return null;
    const btns = info.controls.filter(c => c.type === 'button' && c.feedbackType !== 'rgb');
    if (!btns.length) return null; // e.g. the Network Dock: no keys of its own
    const c0 = Math.min(...btns.map(c => c.column)), r0 = Math.min(...btns.map(c => c.row));
    const cols = Math.max(...btns.map(c => c.column)) - c0 + 1, rows = Math.max(...btns.map(c => c.row)) - r0 + 1;
    const keys = new Array(cols * rows).fill(-1);
    for (const c of btns) keys[(c.row - r0) * cols + (c.column - c0)] = c.index;
    const lcd = info.controls.find(c => c.type === 'lcd-segment');
    const first = btns.find(c => c.feedbackType === 'lcd');
    return {
      id: FAMILY[info.id] || info.id, model: info.id, name: info.name.replace('Stream Deck +', 'Stream Deck+'), cols, rows, keys,
      px: first ? { w: first.pixelSize.width, h: first.pixelSize.height } : null,
      lcd: lcd ? { w: lcd.pixelSize.width, h: lcd.pixelSize.height } : null,
      lights: info.controls.filter(c => c.type === 'button' && c.feedbackType === 'rgb').map(c => c.index),
      dials: info.controls.filter(c => c.type === 'encoder').length
    };
  }
  const usbIds = SD ? Object.values(SD.DEVICE_MODEL_INFO).flatMap(i => i.usb.map(u => [u.vendorId, u.productId, i])) : [];
  const modelOf = (vendorId, productId) => { const hit = usbIds.find(([v, p]) => v === vendorId && p === productId); return hit ? describe(hit[2]) : null; };
  // every model this build knows, by USB product id (Corsair's vendor id comes first for the Galleon)
  const MODELS = {};
  for (const [v, p, i] of usbIds) { const m = describe(i); if (m) MODELS[v === SD.VENDOR_ID ? p : `${v.toString(16)}:${p.toString(16)}`] = m; }
  const VENDORS = SD ? [SD.VENDOR_ID, SD.CORSAIR_VENDOR_ID] : [0x0fd9];

  // a key's job -> the picture's action and settings
  function jobOf(j) { const [a, v] = String(j || '').split(':'); return { action: a, st: a === 'hot' ? { slot: +v } : a === 'cue' ? { num: +v } : a === 'master' ? { step: +v } : {} }; }

  // ---- pictures: SVG -> RGBA pixels (the library turns them the right way for each model and encodes them) ----
  function pixels(svg, w, h) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => {
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        const g = cv.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.drawImage(im, 0, 0, w, h);
        resolve(g.getImageData(0, 0, w, h).data);
      };
      im.onerror = () => reject(new Error('key picture failed'));
      im.src = 'data:image/svg+xml;charset=utf8,' + encodeURIComponent(svg);
    });
  }
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const FONT = "'Bai Jamjuree','Segoe UI',Arial,sans-serif";

  // The touch strip (Stream Deck+ and + XL) or screen (Galleon K100): one panel per job. Its size comes from the
  // model, so it's drawn at the strip's own shape: in a row along a wide strip, two by two on a squarer screen.
  function stripSvg(s, w, h, dials) {
    const K = window.SDKeys, cur = s && s.current, mm = t => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    const panels = [
      ['MASTER', s ? K.dbTxt(s.masterDb) : '–', 'turn the dial', '#4f22b0'],
      [cur ? `NO. ${cur.num}` : 'NOW', cur ? mm(cur.left) : '–:––', cur ? K.wrap(cur.title, 22, 1)[0] || '' : (s ? s.state : 'not running'), '#25223f']
    ];
    // A deck with more than four dials gets a panel over each: the extra ones show what's next and the time.
    const extra = [['NEXT', s && s.go ? `${s.go.num}.` : '–', s && s.go ? K.wrap(s.go.title || '', 22, 1)[0] || '' : 'nothing cued', '#1f2a44'],
      ['TIME', (s && s.clock) || new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), s && s.ends ? `ends ~${s.ends}` : '', '#1c1b2b']];
    for (let i = 0; i < Math.max(0, dials - 4) && i < extra.length; i++) panels.push(extra[i]);
    panels.push(['GO', s && s.go ? `${s.go.num}.` : '–', s && s.go ? 'press the dial' : 'nothing cued', s && s.ready ? '#0a8a48' : '#1c1b2b']);
    panels.push(['CUE', '◀  ▶', 'turn to cue', '#2236a8']);
    const rows = h * 4 > w ? 2 : 1, cols = Math.ceil(panels.length / rows);
    const vh = 100 * rows, vw = Math.round(w / h * vh), cw = vw / cols; // drawn on a 100-high grid per row, then scaled to fit
    const seg = ([top, big, small, col], i) => { const x = (i % cols) * cw, y = Math.floor(i / cols) * 100; return `<g transform="translate(${x},${y})"><rect width="${cw}" height="100" fill="${col}" stroke="#0b0a10" stroke-width="2"/><text x="${cw / 2}" y="26" font-size="15" font-weight="700" fill="#fff" opacity=".8" text-anchor="middle">${esc(top)}</text><text x="${cw / 2}" y="62" font-size="30" font-weight="800" fill="#fff" text-anchor="middle">${esc(big)}</text><text x="${cw / 2}" y="88" font-size="15" fill="#fff" text-anchor="middle">${esc(small)}</text></g>`; };
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${vw} ${vh}" font-family="${FONT}"><rect width="${vw}" height="${vh}" fill="#0b0a10"/>${panels.map(seg).join('')}</svg>`;
  }
  // the Neo's info screen: the time of day, and when the show should end (the same estimate as "Ends about" in the app)
  function infoSvg(s) {
    const now = (s && s.clock) || new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const half = (x, w, top, big, col) => `<g transform="translate(${x},0)"><text x="${w / 2}" y="17" font-size="12" font-weight="700" fill="${col}" text-anchor="middle">${esc(top)}</text><text x="${w / 2}" y="47" font-size="25" font-weight="800" fill="#fff" text-anchor="middle">${esc(big)}</text></g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="248" height="58" font-family="${FONT}"><rect width="248" height="58" fill="#0b0a10"/>` +
      (s && s.ends ? half(0, 124, 'TIME', now, '#b9a6ff') + `<rect x="123" y="8" width="2" height="42" fill="#2a2840"/>` + half(124, 124, 'SHOW ENDS ~', s.ends, '#6fe0a4') : half(0, 248, 'TIME', now, '#b9a6ff')) + `</svg>`;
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
  // Which dial does what, whatever the model: the first sets the master, the last cues, and the one before it is GO
  // (pressed). On the Stream Deck+ that's dials 1, 4 and 3, as before.
  const dialRole = (i, n) => i === 0 ? 'master' : i === n - 1 ? 'cue' : '';
  const goDial = n => n >= 3 ? n - 2 : n - 1;

  window.StreamDeckUSB = function (api) {
    const st = { devs: [], status: SD ? 'Looking for a Stream Deck…' : 'The Stream Deck driver didn\'t load.', seen: false, timer: 0, started: false };
    const prepared = new Map(); // model|key|picture -> the reports, ready to send (making a picture is the slow part)

    // ---- what the keys show ----
    const layoutOf = m => { const saved = (api.layouts() || {})[m.id]; const def = LAYOUTS[m.id] || LAYOUTS.mk2; return Array.from({ length: m.cols * m.rows }, (_, i) => saved && saved[i] != null ? saved[i] : (def[i] || '')); };
    async function draw() {
      if (!st.devs.length) return;
      const on = api.enabled(), show = on ? api.snapshot() : null;
      for (const dev of st.devs) {
        if (dev.busy || dev.gone) continue;
        dev.busy = true;
        try {
          if (!on) { if (!dev.blank) { dev.blank = true; dev.last = []; dev.lastLcd = dev.lastLeds = null; await dev.deck.resetToLogo(); } continue; }
          if (dev.blank) { dev.blank = false; dev.bright = null; }
          if (dev.bright !== api.brightness()) { dev.bright = api.brightness(); await dev.deck.setBrightness(dev.bright); }
          if (dev.m.px) {
            const lay = layoutOf(dev.m), { w, h } = dev.m.px;
            for (let k = 0; k < lay.length; k++) {
              const ki = dev.m.keys[k]; if (ki < 0) continue;
              const j = jobOf(lay[k]), hs = dev.hold[k] || {};
              const svg = j.action ? window.SDKeys.render(j.action, show, { ...j.st, holdStart: hs.start, hint: hs.hint }) : window.SDKeys.key({ bg: ['#111018', '#0b0a10'] });
              if (dev.last[k] === svg) continue;
              dev.last[k] = svg;
              const ck = `${dev.m.model}|${ki}|${svg}`; let buf = prepared.get(ck);
              if (!buf) { buf = await dev.deck.prepareFillKeyBuffer(ki, await pixels(svg, w, h), { format: 'rgba' }); prepared.set(ck, buf); if (prepared.size > 600) prepared.delete(prepared.keys().next().value); }
              await dev.deck.sendPreparedBuffer(buf);
            }
          }
          if (dev.m.lcd) await drawLcd(dev, show);
          if (dev.m.lights.length) await drawLeds(dev, show);
        } catch (err) { if (!dev.gone) api.log('stream deck usb draw failed', String(err && err.message || err)); }
        finally { dev.busy = false; }
      }
    }
    async function drawLcd(dev, s) {
      const { w, h } = dev.m.lcd, svg = dev.m.model === 'neo' ? infoSvg(s) : stripSvg(s, w, h, dev.m.dials);
      if (dev.lastLcd === svg) return;
      dev.lastLcd = svg;
      await dev.deck.fillLcd(0, await pixels(svg, w, h), { format: 'rgba' });
    }
    async function drawLeds(dev, s) {
      const cols = ledColours(s);
      dev.lastLeds = dev.lastLeds || [];
      for (let i = 0; i < dev.m.lights.length && i < cols.length; i++) {
        const k = cols[i].join(','); if (dev.lastLeds[i] === k) continue;
        dev.lastLeds[i] = k; await dev.deck.fillKeyColor(dev.m.lights[i], ...cols[i]);
      }
    }

    // ---- reading the keys and dials ----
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
    function dial(dev, i, ticks) {
      if (!api.enabled()) return;
      api.heard(`${dev.m.name}: dial ${i + 1} turned ${ticks}`);
      const role = dialRole(i, dev.m.dials);
      if (role === 'master') api.action('master', Math.max(-6, Math.min(6, ticks * 0.5)));
      else if (role === 'cue') api.action(ticks > 0 ? 'cuenext' : 'cueprev');
    }
    function dialPress(dev, i) { api.heard(`${dev.m.name}: dial ${i + 1} pressed`); if (api.enabled() && i === goDial(dev.m.dials)) api.action('go'); }
    function listen(dev) {
      const slotOf = new Map(dev.m.keys.map((ki, k) => [ki, k]));
      dev.deck.on('down', c => { if (c.type === 'encoder') dialPress(dev, c.index); else if (slotOf.has(c.index)) press(dev, slotOf.get(c.index)); });
      dev.deck.on('up', c => { if (c.type === 'button' && slotOf.has(c.index)) release(dev, slotOf.get(c.index)); });
      dev.deck.on('rotate', (c, amount) => dial(dev, c.index, amount));
      dev.deck.on('error', err => { if (!dev.gone) api.log('stream deck usb error', String(err && err.message || err)); });
    }

    // ---- finding decks ----
    async function open(hid) {
      if (!SD || !VENDORS.includes(hid.vendorId)) return;
      const m = modelOf(hid.vendorId, hid.productId); if (!m) return;
      if (st.devs.some(d => d.hid === hid) || st.opening.has(hid)) return;
      st.opening.add(hid);
      let deck;
      try {
        if (hid.opened) await hid.close().catch(() => {}); // the library opens it itself
        deck = await SD.openDevice(hid);
      } catch (err) {
        st.status = `Couldn't open the ${m.name} (${err.message}). If Elgato's Stream Deck app is open, quit it, then unplug the Stream Deck and plug it back in.`;
        api.log('stream deck usb open failed', err.message); api.changed(); return;
      } finally { st.opening.delete(hid); }
      const dev = { hid, deck, m, last: [], hold: {}, busy: true, bright: null, blank: false, gone: false };
      st.devs.push(dev); st.seen = true;
      listen(dev);
      api.log('stream deck usb', m.name, hid.productName || '');
      try { await deck.resetToLogo(); dev.bright = api.brightness(); await deck.setBrightness(dev.bright); } catch (err) { api.log('stream deck usb setup failed', String(err && err.message || err)); }
      dev.busy = false;
      setStatus(); api.toast(`${m.name} connected: its keys run the show.`, 4000); api.changed(); draw();
    }
    st.opening = new Set();
    function gone(hid, quiet = false) {
      const dev = st.devs.find(d => d.hid === hid); if (!dev) return;
      dev.gone = true; st.devs = st.devs.filter(d => d !== dev); setStatus();
      dev.deck.removeAllListeners && dev.deck.removeAllListeners();
      if (!quiet) { api.toast(`The ${dev.m.name} was unplugged. The show carries on; use the keyboard or mouse.`, 5000); api.log('stream deck usb unplugged'); }
      api.changed();
    }
    function setStatus() { st.status = st.devs.length ? `${st.devs.map(d => d.m.name).join(' and ')} connected over USB: its keys run the show.` : 'No Stream Deck plugged in. Plug one in with its USB cable.'; }
    async function start() {
      if (st.started) return; st.started = true;
      if (!SD) { api.changed(); return; }
      if (!navigator.hid) { st.status = 'USB devices (WebHID) aren\'t available here.'; api.changed(); return; }
      navigator.hid.addEventListener('connect', e => open(e.device));
      navigator.hid.addEventListener('disconnect', e => gone(e.device));
      try { for (const hid of await navigator.hid.getDevices()) await open(hid); } catch (err) { api.log('stream deck usb list failed', err.message); }
      setStatus(); api.changed();
      st.timer = setInterval(draw, 250);
    }
    // "Find my Stream Deck": asks for it (the main process says yes to any Stream Deck)
    async function find() {
      if (!navigator.hid || !SD) return false;
      try { const list = await navigator.hid.requestDevice({ filters: VENDORS.map(vendorId => ({ vendorId })) }); for (const hid of list) await open(hid); } catch (err) { api.log('stream deck usb request failed', err.message); }
      setStatus(); api.changed(); return st.devs.length > 0;
    }
    function stop() { for (const dev of st.devs) { try { dev.deck.resetToLogo().catch(() => {}); } catch (_) {} } }
    window.addEventListener('beforeunload', stop);

    // For the automated test (no real Stream Deck there): a pretend USB device that records the reports it's sent,
    // opened through the library exactly as a real one is. productId: an Elgato product id, or 'vendor:product' in hex.
    function attachTest(productId) {
      const [vendorId, pid] = typeof productId === 'string' ? productId.split(':').map(x => parseInt(x, 16)) : [SD.VENDOR_ID, productId];
      const sent = [], feats = [], listeners = [];
      const hid = { vendorId, productId: pid, productName: 'Test deck', opened: false, collections: [],
        open: async () => { hid.opened = true; }, close: async () => { hid.opened = false; },
        sendReport: async (id, d) => { sent.push({ id, d: Array.from(d) }); }, sendFeatureReport: async (id, d) => { feats.push({ id, d: Array.from(d) }); },
        receiveFeatureReport: async () => new DataView(new ArrayBuffer(32)), addEventListener: (t, fn) => { if (t === 'inputreport') listeners.push(fn); } };
      const opened = open(hid);
      const dev = () => st.devs.find(d => d.hid === hid), m = modelOf(vendorId, pid);
      const input = bytes => { const u = Uint8Array.from(bytes); listeners.forEach(fn => fn({ reportId: 1, data: new DataView(u.buffer) })); };
      const info = Object.values(SD.DEVICE_MODEL_INFO).find(i => i.id === m.model);
      const keys = down => { // down: list of key numbers (0 = top left) held down
        const off = ['original', 'mini', '6-module'].includes(m.model) ? 0 : 3, btns = info.controls.filter(c => c.type === 'button');
        const b = new Array(off + Math.max(...btns.map(c => c.hidIndex)) + 1).fill(0);
        for (const k of down) { const c = btns.find(x => x.index === m.keys[k]); if (c) b[off + c.hidIndex] = 1; }
        input(b);
      };
      return { sent, feats, keys, input, dev, opened, model: m, detach: () => gone(hid, true) };
    }
    return { start, find, draw, attachTest, infoSvg, stripSvg, ledColours, layoutOf, pixels, LAYOUTS, JOBS, MODELS, get status() { return st.status; }, get seen() { return st.seen; }, get devices() { return st.devs.map(d => ({ name: d.m.name, id: d.m.id, model: d.m.model, cols: d.m.cols, rows: d.m.rows })); } };
  };
})();
