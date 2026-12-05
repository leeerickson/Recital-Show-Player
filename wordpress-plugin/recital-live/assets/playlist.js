/* Recital Live: the playlist editor on the Edit show screen.
 * Builds the show (details, running order, music, intermissions, cues, lobby music, hot sounds), saves the draft as
 * you type, uploads music in small pieces (so big videos get past the host's upload limit, and a dropped
 * connection picks up where it stopped), and publishes to the show player. No libraries. */
(function () {
	'use strict';
	var cfg = window.recitalLivePl || {};
	// Settings arrive as text from wp_localize_script(): "1" for yes, "" for no.
	var yes = function (v) { return v === true || v === 1 || v === '1'; };
	var canUpload = cfg.upload === undefined || yes(cfg.upload), canLibrary = yes(cfg.library);
	var box = document.getElementById('rl-pl');
	var stateEl = document.getElementById('rl-pl-state');
	var hidden = document.getElementById('rl_pl_json');
	if (!box || !stateEl) return;

	var CUE_TYPES = [['light', 'Light'], ['spot', 'Spot'], ['sound', 'Sound'], ['stage', 'Stage'], ['prop', 'Prop'], ['note', 'Note']];
	var TRANS = [['stop', 'Wait for GO'], ['straight', 'Play straight on'], ['crossfade', 'Crossfade']];
	var COLOURS = [[1, 'Yellow', '#F2C200'], [2, 'Pink', '#E8508A'], [3, 'Teal', '#19A7BC'], [4, 'Green', '#45A852'], [5, 'Orange', '#F07B24'], [6, 'Purple', '#9A6BF7']];

	var st = JSON.parse(stateEl.textContent || '{}');
	var pl = st.draft || { show: {}, items: [], lobby: [], hots: [] };
	pl.show = pl.show || {}; pl.items = pl.items || []; pl.lobby = pl.lobby || []; pl.hots = pl.hots || [];
	while (pl.hots.length < 8) pl.hots.push(null);
	var files = st.files || {};
	var open = {};            // item id -> details shown
	var uploads = {};         // target key -> { pct, error }

	/* ---------- listening to the music ---------- */
	// One player for the whole editor, so the teacher can check that each song is the right one. Starting another
	// song stops the first. The chip shows a bar with the position; click the bar to jump.
	var player = new Audio(), playKey = null;
	player.preload = 'none';
	function playBits(key) { return box ? box.querySelectorAll('[data-pl-key="' + key + '"]') : []; }
	function showPlay() {
		if (!playKey) return;
		var d = player.duration || 0, t = player.currentTime || 0;
		[].forEach.call(playBits(playKey), function (n) {
			var bar = n.querySelector('.rl-pv-fill'), txt = n.querySelector('.rl-pv-time');
			if (bar) bar.style.width = (d ? Math.min(100, t / d * 100) : 0) + '%';
			if (txt) txt.textContent = fmt(t) + (d ? ' / ' + fmt(d) : '');
		});
	}
	function stopPlay() {
		var was = playKey; playKey = null;
		try { player.pause(); } catch (e) { /* nothing playing */ }
		player.removeAttribute('src'); try { player.load(); } catch (e) { /* ignore */ }
		if (was) render();
	}
	function togglePlay(key, url) {
		if (playKey === key) { stopPlay(); return; }
		if (playKey) { try { player.pause(); } catch (e) { /* ignore */ } }
		delete uploads[key]; playKey = key; player.src = url;
		var p = player.play();
		if (p && p.catch) p.catch(function (err) { if (playKey === key && err && err.name !== 'AbortError') { playKey = null; uploads[key] = { error: "this file can't be played in the browser", name: 'Listen' }; render(); } });
		render(); showPlay();
	}
	player.addEventListener('timeupdate', showPlay);
	player.addEventListener('loadedmetadata', showPlay);
	player.addEventListener('ended', stopPlay);
	player.addEventListener('error', function () { if (playKey) { var k = playKey; playKey = null; uploads[k] = { error: "this file can't be played in the browser", name: 'Listen' }; render(); } });
	var saving = { timer: 0, busy: false, again: false, error: '' };

	/* ---------- little helpers ---------- */
	function el(tag, attrs, kids) {
		var e = document.createElement(tag);
		for (var k in (attrs || {})) {
			var v = attrs[k];
			if (v == null || v === false) continue;
			if (k === 'text') e.textContent = v;
			else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
			else if (k === 'value') e.value = v;
			else if (k === 'checked') e.checked = !!v;
			else e.setAttribute(k, v === true ? '' : v);
		}
		(kids || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
		return e;
	}
	function uid() {
		var s = 'w', c = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
		var r = new Uint8Array(10); (window.crypto || window.msCrypto).getRandomValues(r);
		for (var i = 0; i < r.length; i++) s += c[r[i] % c.length];
		return s;
	}
	function fmt(sec) {
		if (sec == null || isNaN(sec)) return '';
		sec = Math.max(0, Math.round(sec));
		var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
		return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
	}
	function cueTime(sec) {
		var m = Math.floor(sec / 60), s = sec - m * 60;
		var ss = (Math.round(s * 10) / 10).toFixed(s % 1 ? 1 : 0);
		return m + ':' + (s < 10 ? '0' : '') + ss;
	}
	function parseTime(v) {
		v = String(v || '').trim();
		if (!v) return 0;
		var parts = v.split(':').map(function (x) { return parseFloat(x) || 0; });
		var t = 0; parts.forEach(function (p) { t = t * 60 + p; });
		return Math.max(0, Math.round(t * 10) / 10);
	}
	// Same as the show player: "03_Rise_Up.mp3" -> "Rise Up".
	function titleFrom(name) {
		var base = name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/^\d{1,3}[\s.\-]+/, '').trim();
		return base || name;
	}
	function songs() { return pl.items.filter(function (i) { return i.kind === 'track'; }); }
	function numberOf(item) {
		var n = 0;
		for (var i = 0; i < pl.items.length; i++) {
			var it = pl.items[i];
			if (it.kind === 'track' && it.enabled !== false) n++;
			if (it === item) return it.enabled !== false ? n : 0;
		}
		return 0;
	}
	function newTrack(title) {
		return { id: uid(), kind: 'track', title: title || '', dance: '', 'class': '', notes: '', transition: 'stop', xfade: 3, enabled: true, show_props: true, props: [], cues: [], file: 0 };
	}

	/* ---------- saving the draft ---------- */
	function draftJson() { return JSON.stringify(pl); }
	function api(path, opts) {
		opts = opts || {};
		var headers = opts.headers || {};
		headers['X-WP-Nonce'] = cfg.nonce || '';
		return fetch((cfg.root || '/wp-json/recital-live/v1/') + path, { method: opts.method || 'GET', headers: headers, body: opts.body, credentials: 'same-origin' })
			.then(function (r) {
				return r.text().then(function (t) {
					var j = null; try { j = JSON.parse(t); } catch (e) { /* not JSON */ }
					if (!r.ok && r.status !== 409) { var err = new Error((j && j.message) || ('The site answered ' + r.status)); err.status = r.status; err.body = j; throw err; }
					return { status: r.status, json: j };
				});
			});
	}
	function changed() {
		if (hidden) hidden.value = draftJson();
		st.dirty = true;
		clearTimeout(saving.timer);
		saving.timer = setTimeout(save, 700);
		renderStatus();
	}
	function save() {
		clearTimeout(saving.timer); saving.timer = 0;
		if (saving.busy) { saving.again = true; return saving.busy; }
		saving.busy = api('admin/shows/' + cfg.show + '/playlist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft: pl }) })
			.then(function (r) { saving.error = ''; adopt(r.json, false); }, function (e) { saving.error = e.message; })
			.then(function () {
				saving.busy = false; renderStatus();
				if (saving.again) { saving.again = false; return save(); }
			});
		renderStatus();
		return saving.busy;
	}
	// Take the server's view of everything except the draft itself (the person may be typing).
	function adopt(s, withDraft) {
		if (!s) return;
		if (s.files) for (var k in s.files) files[k] = s.files[k];
		st.rev = s.rev; st.published_at = s.published_at; st.dirty = s.dirty; st.history = s.history || []; st.synced_rev = s.synced_rev;
		if (withDraft && s.draft) { pl = s.draft; while (pl.hots.length < 8) pl.hots.push(null); }
	}

	/* ---------- uploading in pieces ---------- */
	var upQueue = [], upBusy = false;
	function upload(file, key, done) {
		uploads[key] = { pct: 0, name: file.name };
		upQueue.push({ file: file, key: key, done: done });
		paintUpload(key);
		renderStatus();
		pump();
	}
	function pump() {
		if (upBusy || !upQueue.length) return;
		var job = upQueue.shift(); upBusy = true;
		sendFile(job).then(function (info) {
			delete uploads[job.key];
			files[info.id] = info;
			job.done(info);
		}, function (e) {
			uploads[job.key] = { pct: 0, error: e.message, name: job.file.name };
			paintUpload(job.key);
		}).then(function () { upBusy = false; renderStatus(); pump(); });
	}
	function sendFile(job) {
		// wp_localize_script() hands every setting over as text, so turn the piece size back into a number.
		var f = job.file, chunk = Math.max(65536, parseInt(cfg.chunk, 10) || 2097152), id = uid().slice(1) + uid().slice(1), tries = 0;
		function piece(offset) {
			offset = +offset;
			var body = f.slice(offset, Math.min(f.size, offset + chunk));
			return api('admin/upload?show=' + cfg.show, {
				method: 'POST', body: body,
				headers: { 'Content-Type': 'application/octet-stream', 'X-RL-Upload': id, 'X-RL-Offset': String(offset), 'X-RL-Total': String(f.size), 'X-RL-Name': encodeURIComponent(f.name) }
			}).then(function (r) {
				tries = 0;
				if (r.status === 409) return piece(r.json.received); // the site has a different amount: carry on from there
				if (r.json.done) return r.json.file;
				uploads[job.key].pct = Math.floor(100 * r.json.received / f.size);
				paintUpload(job.key);
				return piece(r.json.received);
			}, function (e) {
				// A dropped connection: wait and try the same piece again (the site says where to resume).
				if (e.status && e.status !== 502 && e.status !== 503 && e.status !== 504) throw e;
				if (++tries > 5) throw new Error('The connection keeps dropping. Try again.');
				return new Promise(function (res) { setTimeout(res, 1000 * tries); }).then(function () { return piece(offset); });
			});
		}
		if (!f.size) return Promise.reject(new Error('That file is empty.'));
		return piece(0);
	}
	function paintUpload(key) {
		var chip = box.querySelector('[data-up="' + key + '"]');
		if (chip) chip.replaceWith(fileChip(key, chip.__get, chip.__set));
	}
	function pickFiles(multiple, cb) {
		var inp = el('input', { type: 'file', accept: 'audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.mp4,.mov,.m4v,.webm', multiple: multiple || null, style: 'display:none' });
		inp.addEventListener('change', function () { cb(Array.prototype.slice.call(inp.files || [])); inp.remove(); });
		document.body.appendChild(inp); inp.click();
	}
	function pickLibrary(multiple, cb) {
		if (!(window.wp && wp.media)) return;
		var frame = wp.media({ title: multiple ? 'Choose music' : 'Choose the music', library: { type: ['audio', 'video'] }, multiple: multiple ? 'add' : false, button: { text: 'Use' } });
		frame.on('select', function () {
			var list = frame.state().get('selection').toJSON().map(function (a) {
				var len = null;
				if (a.fileLength) { len = parseTime(a.fileLength); }
				var info = { id: a.id, name: a.filename || a.title, url: a.url, length: len, missing: false };
				files[a.id] = info;
				return info;
			});
			cb(list);
		});
		frame.open();
	}

	/* ---------- drawing ---------- */
	// A music chip: name and length, Upload / Library / remove, or an upload in progress.
	function fileChip(key, get, set) {
		var up = uploads[key], id = get(), info = id ? files[id] : null, kids = [];
		if (up && !up.error) {
			kids.push(el('span', { 'class': 'rl-up' }, [el('span', { 'class': 'rl-up-bar', style: 'width:' + up.pct + '%' }), el('span', { 'class': 'rl-up-txt', text: 'Uploading ' + up.pct + '%' })]));
		} else {
			if (up && up.error) kids.push(el('span', { 'class': 'rl-err', role: 'alert', text: up.name + ': ' + up.error }));
			if (info && info.url && !info.missing) {
				var on = playKey === key;
				kids.push(el('button', { type: 'button', 'class': 'button-link rl-play' + (on ? ' rl-on' : ''), 'data-a': 'play', 'aria-pressed': on ? 'true' : 'false', 'aria-label': (on ? 'Stop ' : 'Play ') + info.name, title: on ? 'Stop' : 'Listen to make sure it is the right music',
					onclick: function () { togglePlay(key, info.url); } }, [el('span', { 'class': 'dashicons ' + (on ? 'dashicons-controls-pause' : 'dashicons-controls-play'), 'aria-hidden': 'true' })]));
			} else if (playKey === key) { playKey = null; try { player.pause(); } catch (e) { /* the music was removed */ } }
			if (info) {
				kids.push(el('span', { 'class': 'rl-file' + (info.missing ? ' rl-missing' : ''), title: info.missing ? 'This file is missing from the Media Library' : info.name },
					[el('span', { 'class': 'dashicons dashicons-format-audio', 'aria-hidden': 'true' }), el('span', { 'class': 'rl-fname', text: info.name }), info.length ? el('span', { 'class': 'rl-flen', text: fmt(info.length) }) : null]));
			} else if (id) {
				kids.push(el('span', { 'class': 'rl-file', text: 'File #' + id }));
			} else if (!up) {
				kids.push(el('span', { 'class': 'rl-nofile', text: 'No music yet' }));
			}
			if (canUpload) kids.push(el('button', { type: 'button', 'class': 'button button-small', 'data-a': 'upload', onclick: function () { pickFiles(false, function (l) { if (l[0]) upload(l[0], key, function (inf) { set(inf.id); changed(); render(); }); }); } }, [id ? 'Replace' : 'Upload']));
			if (canLibrary && window.wp && wp.media) kids.push(el('button', { type: 'button', 'class': 'button button-small', onclick: function () { pickLibrary(false, function (l) { if (l[0]) { set(l[0].id); changed(); render(); } }); } }, ['Library']));
			if (id) kids.push(el('button', { type: 'button', 'class': 'button-link rl-x', 'aria-label': 'Remove the music', title: 'Remove the music', onclick: function () { set(0); changed(); render(); } }, ['×']));
		}
		if (info && playKey === key) {
			var bar = el('span', { 'class': 'rl-pv-bar', title: 'Click to jump to this point' }, [el('span', { 'class': 'rl-pv-fill' })]);
			bar.addEventListener('click', function (e) { var r = bar.getBoundingClientRect(); if (player.duration) { player.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * player.duration; showPlay(); } });
			kids.push(el('span', { 'class': 'rl-pv', 'data-pl-key': key }, [bar, el('span', { 'class': 'rl-pv-time', text: '0:00' })]));
		}
		var chip = el('span', { 'class': 'rl-chip' + (playKey === key ? ' rl-playing' : ''), 'data-up': key }, kids);
		chip.__get = get; chip.__set = set;
		// Drop a file on the chip to replace the music.
		chip.addEventListener('dragover', function (e) { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); chip.classList.add('rl-over'); } });
		chip.addEventListener('dragleave', function () { chip.classList.remove('rl-over'); });
		chip.addEventListener('drop', function (e) {
			if (!hasFiles(e)) return;
			e.preventDefault(); e.stopPropagation(); chip.classList.remove('rl-over');
			var f = e.dataTransfer.files[0]; if (f) upload(f, key, function (inf) { set(inf.id); changed(); render(); });
		});
		return chip;
	}
	function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
	function input(obj, k, attrs) {
		attrs = attrs || {};
		var e = el(attrs.tag || 'input', Object.assign({ type: attrs.tag ? null : 'text', value: obj[k] == null ? '' : obj[k] }, attrs.a || {}));
		e.addEventListener('input', function () { obj[k] = attrs.num ? +e.value : e.value; changed(); if (attrs.after) attrs.after(); });
		return e;
	}
	function check(obj, k, after) {
		var c = el('input', { type: 'checkbox', 'class': 'rl-chk-' + k, checked: obj[k] !== false });
		c.addEventListener('change', function () { obj[k] = c.checked; changed(); if (after) after(); });
		return c;
	}
	function select(obj, k, opts, after) {
		var s = el('select', {}, opts.map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
		s.value = String(obj[k]);
		s.addEventListener('change', function () { obj[k] = typeof obj[k] === 'number' ? +s.value : s.value; changed(); if (after) after(); });
		return s;
	}
	function move(list, i, by) {
		var j = i + by; if (j < 0 || j >= list.length) return;
		var x = list.splice(i, 1)[0]; list.splice(j, 0, x); changed(); render();
		var row = box.querySelector('[data-id="' + x.id + '"] [data-a="' + (by < 0 ? 'up' : 'down') + '"]');
		if (row) row.focus();
	}

	function trackRow(it, i) {
		var n = numberOf(it), isOpen = !!open[it.id];
		var head = el('div', { 'class': 'rl-head' }, [
			el('span', { 'class': 'rl-grip', title: 'Drag to move', 'aria-hidden': 'true', text: '⋮⋮' }),
			el('span', { 'class': 'rl-num', text: n ? String(n) : '–', title: n ? 'Number in the show' : 'Not in the show' }),
			input(it, 'title', { a: { 'class': 'rl-title', placeholder: 'Song title', 'aria-label': 'Song title' } }),
			input(it, 'dance', { a: { 'class': 'rl-dance', placeholder: 'Dance name', 'aria-label': 'Dance name' } }),
			input(it, 'class', { a: { 'class': 'rl-class', placeholder: 'Class or teacher', 'aria-label': 'Class or teacher' } }),
			fileChip('i' + it.id, function () { return it.file; }, function (v) { it.file = v; }),
			el('label', { 'class': 'rl-trans' }, [el('span', { 'class': 'screen-reader-text', text: 'After this song' }), select(it, 'transition', TRANS, render)]),
			el('span', { 'class': 'rl-btns' }, [
				el('button', { type: 'button', 'class': 'button button-small rl-more', 'aria-expanded': String(isOpen), onclick: function () { open[it.id] = !open[it.id]; render(); } },
					[isOpen ? 'Less' : 'More' + (it.cues.length ? ' · ' + it.cues.length + ' cue' + (it.cues.length > 1 ? 's' : '') : '')]),
				el('button', { type: 'button', 'class': 'button-link', 'data-a': 'up', 'aria-label': 'Move up', title: 'Move up', onclick: function () { move(pl.items, i, -1); } }, ['↑']),
				el('button', { type: 'button', 'class': 'button-link', 'data-a': 'down', 'aria-label': 'Move down', title: 'Move down', onclick: function () { move(pl.items, i, 1); } }, ['↓']),
				el('button', { type: 'button', 'class': 'button-link rl-del', 'aria-label': 'Remove from the show', title: 'Remove', onclick: function () {
					if (!window.confirm('Remove "' + (it.title || 'this song') + '" from the playlist? The music stays in the Media Library.')) return;
					pl.items.splice(i, 1); changed(); render();
				} }, ['×'])
			])
		]);
		var row = el('li', { 'class': 'rl-row rl-track' + (it.enabled === false ? ' rl-off' : ''), 'data-id': it.id }, [head]);
		if (isOpen) row.appendChild(details(it));
		return row;
	}
	function details(it) {
		var cueList = el('div', { 'class': 'rl-cues' });
		function drawCues() {
			cueList.replaceChildren();
			it.cues.forEach(function (c, ci) {
				var t = el('input', { type: 'text', 'class': 'rl-cue-t', value: cueTime(c.t), 'aria-label': 'Cue time (minutes:seconds into the music)', inputmode: 'decimal' });
				t.addEventListener('change', function () { c.t = parseTime(t.value); t.value = cueTime(c.t); it.cues.sort(function (a, b) { return a.t - b.t; }); changed(); drawCues(); });
				cueList.appendChild(el('div', { 'class': 'rl-cue rl-cue-' + c.type }, [
					t, select(c, 'type', CUE_TYPES, drawCues),
					input(c, 'text', { a: { 'class': 'rl-cue-text', placeholder: 'What happens, e.g. LX 14 go', 'aria-label': 'Cue' } }),
					el('button', { type: 'button', 'class': 'button-link rl-del', 'aria-label': 'Delete cue', onclick: function () { it.cues.splice(ci, 1); changed(); drawCues(); } }, ['×'])
				]));
			});
		}
		drawCues();
		var props = el('textarea', { rows: 3, 'class': 'rl-props', 'aria-label': 'Props, one per line' });
		props.value = it.props.join('\n');
		props.addEventListener('input', function () { it.props = props.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean); changed(); });
		return el('div', { 'class': 'rl-details' }, [
			el('div', { 'class': 'rl-grid' }, [
				el('label', {}, ['Notes for the crew', input(it, 'notes', { tag: 'textarea', a: { rows: 3 } })]),
				el('label', {}, ['Props (one per line)', props]),
				el('div', { 'class': 'rl-checks' }, [
					el('label', {}, [check(it, 'enabled', render), ' In the show']),
					el('label', {}, [check(it, 'show_props'), ' Show props on crew phones']),
					it.transition === 'crossfade' ? el('label', {}, ['Crossfade ', input(it, 'xfade', { num: true, a: { type: 'number', min: '0.5', max: '30', step: '0.5', 'class': 'small-text' } }), ' s']) : null
				])
			]),
			el('h4', { text: 'Cues' }),
			el('p', { 'class': 'description', text: 'Times are minutes:seconds from the start of the music file. Cues can also be added at the desk in the show player; both are kept.' }),
			cueList,
			el('button', { type: 'button', 'class': 'button button-small', onclick: function () {
				var last = it.cues.length ? it.cues[it.cues.length - 1].t : 0;
				it.cues.push({ id: uid(), t: last, type: 'light', text: '' }); changed(); drawCues();
				var all = cueList.querySelectorAll('.rl-cue-text'); if (all.length) all[all.length - 1].focus();
			} }, ['Add cue'])
		]);
	}
	function breakRow(it, i) {
		return el('li', { 'class': 'rl-row rl-break', 'data-id': it.id }, [el('div', { 'class': 'rl-head' }, [
			el('span', { 'class': 'rl-grip', 'aria-hidden': 'true', text: '⋮⋮' }),
			el('span', { 'class': 'rl-break-name', text: 'Intermission' }),
			el('label', {}, [input(it, 'minutes', { num: true, a: { type: 'number', min: '1', max: '90', 'class': 'small-text', 'aria-label': 'Minutes' } }), ' min']),
			input(it, 'message', { a: { 'class': 'rl-msg', placeholder: 'Message for phones, e.g. Snacks in the lobby', 'aria-label': 'Message for phones' } }),
			el('span', { 'class': 'rl-btns' }, [
				el('button', { type: 'button', 'class': 'button-link', 'data-a': 'up', 'aria-label': 'Move up', onclick: function () { move(pl.items, i, -1); } }, ['↑']),
				el('button', { type: 'button', 'class': 'button-link', 'data-a': 'down', 'aria-label': 'Move down', onclick: function () { move(pl.items, i, 1); } }, ['↓']),
				el('button', { type: 'button', 'class': 'button-link rl-del', 'aria-label': 'Remove intermission', onclick: function () { pl.items.splice(i, 1); changed(); render(); } }, ['×'])
			])
		])]);
	}
	// Drag rows by the grip to reorder.
	function dragList(list, arr) {
		var from = null;
		list.querySelectorAll('.rl-row').forEach(function (row, i) {
			var grip = row.querySelector('.rl-grip');
			if (!grip) return;
			grip.addEventListener('mousedown', function () { row.draggable = true; });
			row.addEventListener('dragstart', function (e) { if (!row.draggable) return; from = i; row.classList.add('rl-dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); });
			row.addEventListener('dragend', function () { row.draggable = false; row.classList.remove('rl-dragging'); from = null; });
			row.addEventListener('dragover', function (e) { if (from === null) return; e.preventDefault(); row.classList.add('rl-target'); });
			row.addEventListener('dragleave', function () { row.classList.remove('rl-target'); });
			row.addEventListener('drop', function (e) {
				if (from === null) return;
				e.preventDefault(); row.classList.remove('rl-target');
				var x = arr.splice(from, 1)[0]; arr.splice(i, 0, x); from = null; changed(); render();
			});
		});
	}
	function addSongs(list) {
		list.forEach(function (f) {
			var it = newTrack(titleFrom(f.name));
			pl.items.push(it);
			upload(f, 'i' + it.id, function (inf) { it.file = inf.id; changed(); render(); });
		});
		changed(); render();
	}
	function totals() {
		var t = 0, n = 0, unknown = 0;
		pl.items.forEach(function (it) {
			if (it.kind === 'break') { t += it.minutes * 60; return; }
			if (it.enabled === false) return;
			n++;
			var f = files[it.file];
			if (f && f.length) t += f.length; else unknown++;
		});
		return n + ' song' + (n === 1 ? '' : 's') + (t ? ' · about ' + fmt(t) + (unknown ? ' (+' + unknown + ' without a length)' : '') : '');
	}

	function section(title, kids, cls) { return el('div', { 'class': 'rl-sec ' + (cls || '') }, [el('h3', { text: title })].concat(kids)); }

	var statusEl = el('div', { 'class': 'rl-status', 'aria-live': 'polite' });
	var resultEl = el('div', { 'class': 'rl-result', role: 'status' });
	function renderStatus() {
		var bits = [];
		if (st.rev) {
			var when = st.published_at ? new Date(st.published_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
			bits.push(el('span', { 'class': 'rl-pub', text: 'Published: version ' + st.rev + (when ? ', ' + when : '') }));
			if (st.synced_rev) bits.push(el('span', { 'class': st.synced_rev >= st.rev ? 'rl-ok' : 'rl-warn', text: st.synced_rev >= st.rev ? 'The show player has it' : 'The show player has version ' + st.synced_rev }));
		} else bits.push(el('span', { 'class': 'rl-pub', text: 'Not published yet' }));
		if (st.dirty) bits.push(el('span', { 'class': 'rl-warn rl-dirty', text: 'Changes not published yet' }));
		var up = Object.keys(uploads).filter(function (k) { return !uploads[k].error; }).length;
		bits.push(el('span', { 'class': 'rl-save' + (saving.error ? ' rl-bad' : ''), text: saving.error ? 'Couldn\'t save: ' + saving.error : up ? 'Uploading ' + up + ' file' + (up > 1 ? 's' : '') + '…' : (saving.busy || saving.timer) ? 'Saving…' : 'Draft saved' }));
		var pub = el('button', { type: 'button', 'class': 'button button-primary rl-publish', disabled: up ? true : null, onclick: publish }, ['Publish to the show player']);
		var prn = cfg.rundown ? el('button', { type: 'button', 'class': 'button rl-print', onclick: printRundown, title: 'Opens a page to print for the crew: one page per number, big type for a dark room' }, ['Print rundown']) : null;
		statusEl.replaceChildren(el('div', { 'class': 'rl-status-line' }, bits), el('div', { 'class': 'rl-acts' }, prn ? [prn, pub] : [pub]));
	}
	// The rundown is printed from the saved draft, so anything still waiting to save goes first.
	function printRundown() {
		var w = window.open('', '_blank');
		if (w) try { w.document.title = 'Rundown'; w.document.body.textContent = 'Getting the rundown ready…'; } catch (e) {}
		var go = function () { if (w) w.location.href = cfg.rundown; else window.location.href = cfg.rundown; };
		if (saving.timer || saving.busy) Promise.resolve(save()).then(go, go); else go();
	}
	function publish() {
		resultEl.replaceChildren(el('p', { text: 'Publishing…' }));
		clearTimeout(saving.timer); saving.timer = 0;
		Promise.resolve(saving.busy).then(function () {
			return api('admin/shows/' + cfg.show + '/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft: pl }) });
		}).then(function (r) {
			var j = r.json; adopt(j.state, false); renderStatus(); renderHistory();
			var kids = [el('p', { 'class': 'rl-big', text: j.nothing ? 'Nothing has changed since version ' + j.rev + '.' : 'Published version ' + j.rev + '. The show player will offer the changes.' })];
			if (j.changes && j.changes.length) kids.push(el('ul', { 'class': 'rl-list' }, j.changes.map(function (c) { return el('li', { text: c }); })));
			if (j.warnings && j.warnings.length) kids.push(el('div', { 'class': 'notice notice-warning inline' }, j.warnings.map(function (w) { return el('p', { text: w }); })));
			resultEl.replaceChildren.apply(resultEl, kids);
		}, function (e) {
			resultEl.replaceChildren(el('div', { 'class': 'notice notice-error inline' }, [el('p', { text: 'Couldn\'t publish: ' + e.message })]));
		});
	}
	var historyEl = el('div', { 'class': 'rl-history' });
	function renderHistory() {
		var h = st.history || [];
		if (!h.length) { historyEl.replaceChildren(); return; }
		historyEl.replaceChildren(el('details', {}, [el('summary', { text: 'Publish history' })].concat(h.map(function (x) {
			var when = new Date(x.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
			return el('div', { 'class': 'rl-hist' }, [el('b', { text: 'Version ' + x.rev }), ' · ' + when + ' · ' + (x.by === 'desk' ? 'from the desk' : (x.who || 'website')),
				el('ul', {}, (x.changes || []).map(function (c) { return el('li', { text: c }); }))]);
		}))));
	}

	var body = el('div', { 'class': 'rl-body' });
	function render() {
		var focus = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
		var fr = focus && focus.closest('[data-id]'), fid = fr && fr.getAttribute('data-id'), fcls = focus && focus.className, fpos = null;
		try { fpos = focus && focus.selectionStart; } catch (e) { /* not a text box */ }

		var info = section('Show details', [el('div', { 'class': 'rl-info' }, [
			el('label', {}, ['Date', input(pl.show, 'date', { a: { type: 'date' } })]),
			el('label', {}, ['Starts', input(pl.show, 'time', { a: { type: 'time' } })]),
			el('label', {}, ['Doors open', input(pl.show, 'doors', { a: { type: 'time' } })]),
			el('label', { 'class': 'rl-wide' }, ['Venue', input(pl.show, 'venue', { a: { placeholder: 'e.g. Riverside Theatre' } })]),
			el('label', { 'class': 'rl-wide' }, ['Notes for the booth', input(pl.show, 'notes', { tag: 'textarea', a: { rows: 2 } })])
		])]);

		var list = el('ol', { 'class': 'rl-list-items', 'aria-label': 'Running order' }, pl.items.map(function (it, i) { return it.kind === 'break' ? breakRow(it, i) : trackRow(it, i); }));
		var drop = el('div', { 'class': 'rl-drop' }, [pl.items.length ? 'Drop more music or video files here to add songs' : 'Drop music or video files here, or click Add songs. Each file becomes a song you can then name and move.']);
		var order = section('Running order', [
			el('p', { 'class': 'rl-totals', text: totals() }),
			el('div', { 'class': 'rl-tools' }, [
				canUpload ? el('button', { type: 'button', 'class': 'button', 'data-a': 'add-songs', onclick: function () { pickFiles(true, addSongs); } }, ['Add songs…']) : null,
				canLibrary && window.wp && wp.media ? el('button', { type: 'button', 'class': 'button', onclick: function () {
					pickLibrary(true, function (l) { l.forEach(function (f) { var it = newTrack(titleFrom(f.name)); it.file = f.id; pl.items.push(it); }); changed(); render(); });
				} }, ['Add from Media Library']) : null,
				el('button', { type: 'button', 'class': 'button', 'data-a': 'add-song', onclick: function () { var it = newTrack(''); pl.items.push(it); changed(); render(); var r = box.querySelector('[data-id="' + it.id + '"] .rl-title'); if (r) r.focus(); } }, ['Add a song without music']),
				el('button', { type: 'button', 'class': 'button', 'data-a': 'add-break', onclick: function () { pl.items.push({ id: uid(), kind: 'break', minutes: 15, message: '' }); changed(); render(); } }, ['Add intermission'])
			]),
			list, drop
		]);
		[order, drop].forEach(function (z) {
			z.addEventListener('dragover', function (e) { if (hasFiles(e)) { e.preventDefault(); drop.classList.add('rl-over'); } });
			z.addEventListener('dragleave', function (e) { if (!z.contains(e.relatedTarget)) drop.classList.remove('rl-over'); });
			z.addEventListener('drop', function (e) { if (!hasFiles(e)) return; e.preventDefault(); drop.classList.remove('rl-over'); addSongs(Array.prototype.slice.call(e.dataTransfer.files)); });
		});

		var lobbyList = el('ul', { 'class': 'rl-lobby' }, pl.lobby.map(function (it, i) {
			return el('li', { 'class': 'rl-row', 'data-id': it.id }, [el('div', { 'class': 'rl-head' }, [
				el('span', { 'class': 'rl-grip', 'aria-hidden': 'true', text: '⋮⋮' }),
				input(it, 'title', { a: { 'class': 'rl-title', placeholder: 'Title', 'aria-label': 'Title' } }),
				fileChip('l' + it.id, function () { return it.file; }, function (v) { it.file = v; }),
				el('span', { 'class': 'rl-btns' }, [
					el('button', { type: 'button', 'class': 'button-link', 'data-a': 'up', 'aria-label': 'Move up', onclick: function () { move(pl.lobby, i, -1); } }, ['↑']),
					el('button', { type: 'button', 'class': 'button-link', 'data-a': 'down', 'aria-label': 'Move down', onclick: function () { move(pl.lobby, i, 1); } }, ['↓']),
					el('button', { type: 'button', 'class': 'button-link rl-del', 'aria-label': 'Remove', onclick: function () { pl.lobby.splice(i, 1); changed(); render(); } }, ['×'])
				])
			])]);
		}));
		var lobby = section('Lobby and intermission music', [
			el('p', { 'class': 'description', text: 'Plays before the show and during intermissions.' }),
			lobbyList,
			el('div', { 'class': 'rl-tools' }, [
				canUpload ? el('button', { type: 'button', 'class': 'button', 'data-a': 'add-lobby', onclick: function () {
					pickFiles(true, function (l) { l.forEach(function (f) { var it = { id: uid(), title: titleFrom(f.name), file: 0 }; pl.lobby.push(it); upload(f, 'l' + it.id, function (inf) { it.file = inf.id; changed(); render(); }); }); render(); });
				} }, ['Add lobby music…']) : null,
				canLibrary && window.wp && wp.media ? el('button', { type: 'button', 'class': 'button', onclick: function () {
					pickLibrary(true, function (l) { l.forEach(function (f) { pl.lobby.push({ id: uid(), title: titleFrom(f.name), file: f.id }); }); changed(); render(); });
				} }, ['From Media Library']) : null
			])
		]);

		var hots = section('Hot sounds', [
			el('p', { 'class': 'description', text: 'Eight buttons at the desk for sounds played on the spot (a fanfare, applause, a phone ringing).' }),
			el('div', { 'class': 'rl-hots' }, pl.hots.map(function (hc, i) {
				var slot = hc || { id: uid(), label: '', color: (i % 6) + 1, file: 0 };
				var set = function (v) {
					if (!v) { pl.hots[i] = null; return; }
					slot.file = v; if (!slot.label && files[v]) slot.label = titleFrom(files[v].name).slice(0, 24); pl.hots[i] = slot;
				};
				var col = COLOURS.filter(function (c) { return c[0] === slot.color; })[0] || COLOURS[0];
				return el('div', { 'class': 'rl-hot', style: '--hc:' + col[2], 'data-slot': String(i + 1) }, [
					el('span', { 'class': 'rl-hot-n', text: String(i + 1) }),
					input(slot, 'label', { a: { maxlength: '24', placeholder: 'Button name', 'aria-label': 'Hot sound ' + (i + 1) + ' name' }, after: function () { if (slot.file) pl.hots[i] = slot; } }),
					select(slot, 'color', COLOURS.map(function (c) { return [c[0], c[1]]; }), function () { if (slot.file) pl.hots[i] = slot; render(); }),
					fileChip('h' + i, function () { return hc ? hc.file : 0; }, set)
				]);
			}))
		]);

		body.replaceChildren(info, order, lobby, hots);
		dragList(list, pl.items);
		dragList(lobbyList, pl.lobby);
		renderStatus();

		// Put the cursor back where it was.
		if (fid && fcls) {
			var again = box.querySelector('[data-id="' + fid + '"] .' + String(fcls).split(' ')[0]);
			if (again) { again.focus(); try { if (fpos != null) again.setSelectionRange(fpos, fpos); } catch (e) { /* not a text box */ } }
		}
	}

	box.replaceChildren(statusEl, resultEl, body, historyEl);
	if (hidden) hidden.value = draftJson();
	render(); renderHistory();

	window.addEventListener('beforeunload', function (e) {
		var up = Object.keys(uploads).some(function (k) { return !uploads[k].error; });
		if (up || saving.timer || saving.busy) { e.preventDefault(); e.returnValue = ''; }
	});
	// For tests.
	window.recitalLivePlEditor = { get: function () { return pl; }, save: save, files: files, uploads: uploads, state: st, render: render };
})();
