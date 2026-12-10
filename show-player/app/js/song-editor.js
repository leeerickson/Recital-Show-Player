// Song editor: a big, zoomable waveform of one song, for setting where it starts and ends, how long it fades in and
// out, and where its cues fall, by dragging them. Opened from the song details ("Edit on waveform").
// The waveform is drawn by wavesurfer.js (BSD-3-Clause, https://github.com/katspaugh/wavesurfer.js), with its
// Regions, Timeline, Zoom and Hover plugins, built into vendor/wavesurfer by tools/build-vendor.js.
//
// What it changes on the song: startAt, endAt (0 = the end of the file), fadeIn and fadeOut (seconds) and the cues'
// times. Everything else stays with the rest of the app; api is how it reaches them:
//   api.mediaUrl(t), api.peaks(t) -> Int8Array of min,max pairs or null, api.changed(t), api.addCue(t, at),
//   api.canPreview() -> '' or why not, api.sinkId(), api.volume(t) (0..1), api.fmt(sec, tenths), api.log(...)
'use strict';
(function () {
  const WS = window.WaveSurfer;
  const round1 = v => Math.round(v * 10) / 10;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const CT = { light: 'Lighting', prop: 'Props', spot: 'Spots', sound: 'Sound', stage: 'Stage', note: 'Note' };

  window.SongEditor = function (api) {
    const st = { t: null, ws: null, regions: null, audio: null, guard: 0, syncing: false, detail: false };
    const $ = id => document.getElementById(id);

    function durOf(t) { return t.duration || (t.an && t.an.duration) || 0; }
    function playRange(t) { const d = durOf(t); const s = clamp(+t.startAt || 0, 0, Math.max(0, d - 0.5)); return { s, e: t.endAt > 0 && t.endAt < d ? t.endAt : d, d }; }
    // the stored outline (2000 min/max pairs for the whole song) as wavesurfer's two channels: tops and bottoms
    function peaksFor(t) {
      const pk = api.peaks(t); if (!pk || !pk.length) return null;
      const n = pk.length / 2, top = new Float32Array(n), bot = new Float32Array(n);
      for (let i = 0; i < n; i++) { bot[i] = pk[i * 2] / 127; top[i] = pk[i * 2 + 1] / 127; }
      return [top, bot];
    }

    // ---- the regions: the part that plays, the two fades, the crossfade into the next song, and the cues ----
    // (wavesurfer draws inside its own shadow DOM, so the page's stylesheet can't reach these: they're styled here)
    function label(text, col, indent = 0) {
      const el = document.createElement('span'); el.textContent = text;
      Object.assign(el.style, { display: 'inline-block', padding: '1px 6px', borderRadius: '4px', font: '600 11px Inter, sans-serif', color: '#111', background: col || 'rgba(245,184,61,.95)', whiteSpace: 'nowrap', marginTop: '2px', marginLeft: indent + 'px' });
      return el;
    }
    // A region that lets clicks through to the waveform (to move the playhead) except on its handles, which are made
    // wide enough to grab. sides: which handles can be pulled.
    function handles(r, col, sides = ['left', 'right']) {
      if (!r || !r.element) return r;
      r.element.style.pointerEvents = 'none';
      r.element.querySelectorAll('[part*="region-handle"]').forEach(h => {
        const side = /handle-left/.test(h.getAttribute('part')) ? 'left' : 'right';
        if (!sides.includes(side)) { h.style.display = 'none'; return; }
        Object.assign(h.style, { pointerEvents: 'auto', width: '10px', background: col, border: 'none', opacity: '.9' });
      });
      return r;
    }
    const still = r => { if (r && r.element) r.element.style.pointerEvents = 'none'; return r; };
    function buildRegions() {
      const t = st.t, R = st.regions; if (!t || !R) return;
      st.syncing = true;
      R.clearRegions();
      const { s, e, d } = playRange(t);
      const accent = cssVar('--accent') || '#8b5cf6', amber = 'rgba(245,184,61,.95)';
      // the parts that don't play, dimmed
      if (s > 0) still(R.addRegion({ id: 'cut-start', start: 0, end: s, drag: false, resize: false, color: 'rgba(0,0,0,.55)' }));
      if (e < d) still(R.addRegion({ id: 'cut-end', start: e, end: d, drag: false, resize: false, color: 'rgba(0,0,0,.55)' }));
      const fi = clamp(+t.fadeIn || 0, 0, e - s), fo = clamp(+t.fadeOut || 0, 0, e - s);
      // A fade of 0 still has a sliver of a handle, so it can be pulled out.
      handles(R.addRegion({ id: 'fadein', start: s, end: s + Math.max(0.15, fi), drag: false, resizeStart: false, color: 'rgba(245,184,61,.22)', content: label(fi ? `Fade in ${round1(fi)} s` : 'Fade in', null, 12), avoidOverlapping: false }), amber, ['right']);
      handles(R.addRegion({ id: 'fadeout', start: e - Math.max(0.15, fo), end: e, drag: false, resizeEnd: false, color: 'rgba(245,184,61,.22)', content: label(fo ? `Fade out ${round1(fo)} s` : 'Fade out', null, 12), avoidOverlapping: false }), amber, ['left']);
      if (t.transition === 'crossfade' && +t.xfade > 0) still(R.addRegion({ id: 'xfade', start: Math.max(s, e - +t.xfade), end: e, drag: false, resize: false, color: 'rgba(245,184,61,.1)' }));
      // the part that plays: its two edges are the start and end points
      handles(R.addRegion({ id: 'play', start: s, end: e, drag: false, resize: true, color: 'rgba(255,255,255,.04)', minLength: 1 }), accent);
      for (const c of t.cues || []) {
        const col = cssVar(`--c-${c.type}`) || accent;
        R.addRegion({ id: 'cue:' + c.id, start: clamp(c.t, 0, d), drag: true, color: col, content: label(c.text || CT[c.type] || 'Cue', col) });
      }
      st.syncing = false;
      fields();
    }
    function onRegion(r) {
      const t = st.t; if (!t || st.syncing) return;
      const { s, e, d } = playRange(t);
      if (r.id === 'play') {
        const ns = round1(r.start), ne = round1(r.end);
        t.startAt = ns < 0.05 ? 0 : clamp(ns, 0, Math.max(0, d - 1));
        t.endAt = ne >= d - 0.05 ? 0 : clamp(ne, t.startAt + 1, d);
        // the fades stay inside the part that plays
        const len = playRange(t).e - playRange(t).s;
        if (+t.fadeIn > len) t.fadeIn = round1(len); if (+t.fadeOut > len) t.fadeOut = round1(len);
      } else if (r.id === 'fadein') {
        const v = round1(r.end - s); t.fadeIn = v < 0.2 ? 0 : clamp(v, 0, e - s);
      } else if (r.id === 'fadeout') {
        const v = round1(e - r.start); t.fadeOut = v < 0.2 ? 0 : clamp(v, 0, e - s);
      } else if (r.id.startsWith('cue:')) {
        const c = (t.cues || []).find(x => 'cue:' + x.id === r.id); if (!c) return;
        c.t = round1(clamp(r.start, 0, d)); t.cues.sort((a, b) => a.t - b.t);
      } else return;
      api.changed(t);
      buildRegions();
    }

    // ---- the numbers under the waveform (the same values, typed) ----
    function fields() {
      const t = st.t; if (!t) return;
      const { s, e } = playRange(t);
      const set = (id, v) => { const el = $(id); if (el && document.activeElement !== el) el.value = v; };
      set('weStart', api.fmt(s, true)); set('weEnd', api.fmt(e, true)); set('weFadeIn', +t.fadeIn || 0); set('weFadeOut', +t.fadeOut || 0);
      $('weLen').textContent = `Plays for ${api.fmt(e - s)}${t.cues && t.cues.length ? ` · ${t.cues.length} cue${t.cues.length === 1 ? '' : 's'}` : ''}`;
    }
    function typed(id) {
      const t = st.t; if (!t) return;
      const { s, e, d } = playRange(t), el = $(id);
      if (id === 'weStart') { const v = api.parseTime(el.value); if (!isNaN(v)) t.startAt = v < 0.05 ? 0 : clamp(round1(v), 0, Math.max(0, e - 1)); }
      if (id === 'weEnd') { const v = el.value.trim() ? api.parseTime(el.value) : d; if (!isNaN(v)) t.endAt = v >= d - 0.05 ? 0 : clamp(round1(v), s + 1, d); }
      if (id === 'weFadeIn') t.fadeIn = clamp(round1(+el.value || 0), 0, e - s);
      if (id === 'weFadeOut') t.fadeOut = clamp(round1(+el.value || 0), 0, e - s);
      api.changed(t); buildRegions();
    }

    // ---- listening (only while the show isn't playing, through the show's output, at the song's evened-out level) ----
    function previewState() {
      const why = api.canPreview(), btn = $('wePlay');
      if (why && st.ws && st.ws.isPlaying()) st.ws.pause();
      btn.disabled = !!why; $('wePlayNote').textContent = why;
      btn.textContent = st.ws && st.ws.isPlaying() ? 'Pause' : 'Listen';
      $('weTime').textContent = st.ws ? api.fmt(st.ws.getCurrentTime(), true) : '';
    }

    function open(t) {
      if (!WS) { api.log('song editor: wavesurfer missing'); return false; }
      close(true);
      st.t = t;
      const dlg = $('dlgWave'); $('weTitle').textContent = t.dance || t.title || t.name || 'Song';
      dlg.showModal();
      const audio = st.audio = new Audio(); audio.preload = 'auto'; audio.volume = api.volume(t);
      const sink = api.sinkId(); if (sink && audio.setSinkId) audio.setSinkId(sink).catch(err => api.log('song editor: output', err.message));
      const regions = st.regions = WS.Regions.create();
      const ink = cssVar('--ink') || '#fff', muted = cssVar('--muted') || '#888', accent = cssVar('--accent') || '#8b5cf6';
      const ws = st.ws = WS.create({
        container: $('weWave'), height: 170, waveColor: muted, progressColor: accent, cursorColor: ink, cursorWidth: 2, normalize: true,
        media: audio, dragToSeek: true, autoScroll: true, minPxPerSec: 0, fillParent: true,
        plugins: [regions, WS.Timeline.create({ height: 18, style: { color: muted, fontSize: '11px' } }), WS.Zoom.create({ scale: 0.4, maxZoom: 600 }),
          WS.Hover.create({ lineColor: ink, lineWidth: 1, labelBackground: '#111', labelColor: '#fff', labelSize: '11px', formatTimeCallback: sec => api.fmt(sec, true) })]
      });
      const url = api.mediaUrl(t), pk = peaksFor(t), d = durOf(t);
      // Away from the show the file is read again for the full detail (the stored outline is 2000 points for the whole
      // song, a bit coarse zoomed right in). During the show the stored outline is used, so nothing big is decoded.
      st.detail = !api.canPreview();
      const fallback = () => { if (pk && d) ws.load(url, pk, d).catch(() => {}); };
      (st.detail || !pk || !d ? ws.load(url) : ws.load(url, pk, d)).catch(err => { api.log('song editor: load', err && err.message); if (st.detail) { st.detail = false; fallback(); } });
      ws.on('ready', () => { buildRegions(); $('weZoom').value = 0; ws.seekTo(d ? playRange(t).s / (ws.getDuration() || d) : 0); previewState(); });
      ws.on('timeupdate', () => { $('weTime').textContent = api.fmt(ws.getCurrentTime(), true); const { e } = playRange(t); if (ws.isPlaying() && ws.getCurrentTime() >= e) ws.pause(); });
      ws.on('play', previewState); ws.on('pause', previewState);
      ws.on('dblclick', rel => { const at = rel * (ws.getDuration() || d); api.addCue(t, at); buildRegions(); });
      ws.on('zoom', px => { const el = $('weZoom'); if (document.activeElement !== el) el.value = Math.round(px); });
      regions.on('region-updated', onRegion);
      // a click on a cue's flag just moves the playhead there
      regions.on('region-clicked', (r, e) => { e.stopPropagation(); ws.setTime(r.start); });
      st.guard = setInterval(previewState, 500);
      return true;
    }
    function close(quiet) {
      clearInterval(st.guard);
      if (st.ws) { try { st.ws.destroy(); } catch (_) {} }
      if (st.audio) { try { st.audio.pause(); st.audio.removeAttribute('src'); st.audio.load(); } catch (_) {} }
      st.ws = st.regions = st.audio = null;
      const t = st.t; st.t = null;
      if (!quiet && $('dlgWave').open) $('dlgWave').close();
      return t;
    }

    // ---- buttons ----
    const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, e => { try { fn(e); } catch (err) { api.log('song editor', String(err)); } }); };
    on('wePlay', 'click', () => { const ws = st.ws; if (!ws || api.canPreview()) return; if (ws.isPlaying()) ws.pause(); else { const { s, e } = playRange(st.t), now = ws.getCurrentTime(); if (now < s || now >= e - 0.1) ws.setTime(s); ws.play().catch(err => api.log('song editor: play', err.message)); } });
    on('weFromStart', 'click', () => { if (st.ws && st.t) st.ws.setTime(playRange(st.t).s); });
    on('weEndPreview', 'click', () => { if (st.ws && st.t) st.ws.setTime(Math.max(playRange(st.t).s, playRange(st.t).e - 8)); });
    on('weSetStart', 'click', () => { const t = st.t; if (!t || !st.ws) return; const { e } = playRange(t), at = st.ws.getCurrentTime(); t.startAt = at < 0.05 ? 0 : clamp(round1(at), 0, Math.max(0, e - 1)); api.changed(t); buildRegions(); });
    on('weSetEnd', 'click', () => { const t = st.t; if (!t || !st.ws) return; const { s, d } = playRange(t), at = st.ws.getCurrentTime(); t.endAt = at >= d - 0.05 ? 0 : clamp(round1(at), s + 1, d); api.changed(t); buildRegions(); });
    on('weCue', 'click', () => { const t = st.t; if (!t || !st.ws) return; api.addCue(t, st.ws.getCurrentTime()); buildRegions(); });
    on('weZoom', 'input', e => { if (st.ws) st.ws.zoom(+e.target.value); });
    for (const id of ['weStart', 'weEnd', 'weFadeIn', 'weFadeOut']) on(id, 'change', () => typed(id));
    on('dlgWave', 'close', () => close(true));

    return { open, close, get track() { return st.t; }, get ws() { return st.ws; }, get detail() { return st.detail; }, rebuild: buildRegions, onRegion };
  };
})();
