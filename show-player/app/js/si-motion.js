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
 *   SIMotion.stepBar(here, open) the studio step bar: Music, Dance, Practise, Show. here = 'music'|'dance'|'practise'|'show';
 *                               open(step) is called when another step is clicked. Returns the element to put in a header.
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
  function stepBar(here, open) {
    const nav = document.createElement('nav');
    nav.className = 'si-steps'; nav.setAttribute('aria-label', 'Studio steps');
    for (const s of STEPS) {
      const b = document.createElement('button');
      b.type = 'button'; b.style.setProperty('--sc', s.c); b.dataset.step = s.id;
      b.title = s.id === here ? `You're in ${s.app}` : `Open ${s.app}`;
      b.innerHTML = '<i></i>'; b.append(s.name);
      if (s.id === here) { b.classList.add('here'); b.setAttribute('aria-current', 'step'); }
      else b.addEventListener('click', () => open && open(s.id, s));
      nav.append(b);
    }
    return nav;
  }

  root.SIMotion = { pop, flash, watchPages, watchValues, fader, faders, calm, stepBar, STEPS, reduced };
})(typeof window !== 'undefined' ? window : globalThis);
