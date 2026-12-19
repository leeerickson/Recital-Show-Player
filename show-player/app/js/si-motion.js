/* SI Studio motion kit 1.0, shared by every studio app (Streaming Idiot); goes with si-studio.css.
 * The same file is kept in each app; change it in one, copy it to all (master copy: project files studio-tools/unify/kit).
 *
 *   SIMotion.pop(el)            a quick pop on a value that just changed
 *   SIMotion.flash(el)          a glow that fades, for "it landed" (an edit, a cue)
 *   SIMotion.watchPages(sel)    elements matching sel slide in each time they are shown (their hidden attribute goes)
 *   SIMotion.watchValues(sel)   elements matching sel pop when their text changes (at most every 120 ms each)
 *   SIMotion.fader(input)       fills a range input up to its value (with class si-fader), also when code sets .value
 *   SIMotion.faders(scope)      the same for every horizontal range input in scope, now and added later
 *                               (skips vertical ones and any with class no-fader)
 *   SIMotion.calm(on)           stops the looping glows (show mode)
 *   SIMotion.stepBar(here, opts) the studio step bar: Music, Dance, Practise, Show. here = 'music'|'dance'|'practise'|'show';
 *                               opts[step] = { text, label, run }: a click on a step shows a small card saying what that step
 *                               is from this app, with a button (label) that runs run(). Returns the element to place.
 */
(function (root) {
  'use strict';
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function replay(el, cls) {
    if (!el || reduced()) return;
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
    el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
  }
  const pop = el => replay(el, 'si-pop'), flash = el => replay(el, 'si-flash');

  function watchPages(sel, scope) {
    const mo = new MutationObserver(ms => { for (const m of ms) { const t = m.target; if (t.nodeType === 1 && !t.hidden && t.matches(sel)) replay(t, 'si-in'); } });
    mo.observe(scope || document.body, { attributes: true, attributeFilter: ['hidden'], subtree: true });
    return mo;
  }
  function watchValues(sel, scope) {
    const last = new WeakMap();
    const mo = new MutationObserver(ms => {
      const now = Date.now();
      for (const m of ms) {
        const el = m.target.nodeType === 1 ? m.target.closest(sel) : m.target.parentElement && m.target.parentElement.closest(sel);
        if (!el || now - (last.get(el) || 0) < 120) continue;
        last.set(el, now); pop(el);
      }
    });
    mo.observe(scope || document.body, { characterData: true, childList: true, subtree: true });
    return mo;
  }
  const VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  function fader(input) {
    if (input._siFader) return input._siFader;
    const set = () => { const lo = input.min === '' ? 0 : +input.min, hi = input.max === '' ? 100 : +input.max, v = +VALUE.get.call(input); input.style.setProperty('--fill', Math.max(0, Math.min(100, (v - lo) / ((hi - lo) || 1) * 100)).toFixed(1) + '%'); };
    // code that sets input.value (presets, undo, loading settings) moves the fill too
    Object.defineProperty(input, 'value', { configurable: true, get() { return VALUE.get.call(this); }, set(v) { VALUE.set.call(this, v); set(); } });
    input.classList.add('si-fader'); input.addEventListener('input', set); input.addEventListener('change', set); set();
    input._siFader = set;
    return set;
  }
  function faders(scope) {
    const want = el => el.matches('input[type=range]:not(.no-fader)') && !String(getComputedStyle(el).writingMode).startsWith('vertical');
    const add = n => { if (n.nodeType !== 1) return; if (want(n)) fader(n); n.querySelectorAll && n.querySelectorAll('input[type=range]').forEach(i => want(i) && fader(i)); };
    add(scope || document.body);
    const mo = new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(add)));
    mo.observe(scope || document.body, { childList: true, subtree: true });
    return mo;
  }
  function calm(on) { document.documentElement.classList.toggle('si-calm', !!on); }

  const STEPS = [
    { id: 'music', name: 'Music', app: 'SI Music Editor', c: 'var(--tape-1)' },
    { id: 'dance', name: 'Dance', app: 'Choreography Workbook', c: 'var(--tape-2)' },
    { id: 'practise', name: 'Practise', app: 'SI Class Player', c: 'var(--tape-3)' },
    { id: 'show', name: 'Show', app: 'Recital Show Player', c: 'var(--tape-4)' },
  ];
  /* The step bar. opts (optional) says what each other step means from this app:
       opts[step] = { text: 'what happens there', label: 'button text', run: () => {...} }
     Clicking another step opens a small card with that text and button (nothing at all is opened by itself);
     a function instead of opts is called with the step's id, as before. */
  let card = null;
  function closeCard() { if (card) { card.remove(); card = null; document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true); } }
  function outside(e) { if (card && !card.contains(e.target) && !(e.target.closest && e.target.closest('.si-steps'))) closeCard(); }
  function onKey(e) { if (e.key === 'Escape') { closeCard(); e.stopPropagation(); } }
  function showCard(btn, s, o) {
    const was = card && card.dataset.step === s.id; closeCard(); if (was) return;
    card = document.createElement('div'); card.className = 'si-step-card si-in'; card.dataset.step = s.id; card.setAttribute('role', 'dialog');
    card.style.setProperty('--sc', s.c);
    const h = document.createElement('b'); h.textContent = s.name; const app = document.createElement('span'); app.textContent = s.app;
    const head = document.createElement('div'); head.className = 'si-step-head'; head.append(h, app);
    const p = document.createElement('p'); p.textContent = o.text || '';
    card.append(head, p);
    if (o.label && o.run) { const go = document.createElement('button'); go.type = 'button'; go.className = 'si-step-go'; go.textContent = o.label; go.addEventListener('click', () => { closeCard(); o.run(); }); card.append(go); }
    document.body.append(card);
    const r = btn.getBoundingClientRect(), w = Math.min(300, innerWidth - 16);
    card.style.width = w + 'px'; card.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    const below = r.bottom + 8, ch = card.offsetHeight;
    card.style.top = (below + ch > innerHeight - 8 ? Math.max(8, r.top - ch - 8) : below) + 'px';
    setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true); }, 0);
    const f = card.querySelector('button'); if (f) f.focus({ preventScroll: true });
  }
  function stepBar(here, opts) {
    const nav = document.createElement('nav');
    nav.className = 'si-steps'; nav.setAttribute('aria-label', 'Studio steps: Music, Dance, Practise, Show');
    STEPS.forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.style.setProperty('--sc', s.c); b.dataset.step = s.id;
      b.title = s.id === here ? `Step ${i + 1} of 4: you're in ${s.app}` : `Step ${i + 1} of 4: ${s.app}`;
      b.innerHTML = '<i></i>'; b.append(s.name);
      if (s.id === here) { b.classList.add('here'); b.setAttribute('aria-current', 'step'); }
      b.addEventListener('click', () => {
        if (typeof opts === 'function') { if (s.id !== here) opts(s.id, s); return; }
        const o = (opts && opts[s.id]) || {};
        showCard(b, s, s.id === here && !o.text ? { text: `You're here: step ${i + 1} of 4.` } : o);
      });
      nav.append(b);
    });
    return nav;
  }

  root.SIMotion = { pop, flash, watchPages, watchValues, fader, faders, calm, stepBar, closeStepCard: closeCard, STEPS, reduced };
})(typeof window !== 'undefined' ? window : globalThis);
