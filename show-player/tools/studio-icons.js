// Studio tools icon family (Streaming Idiot). One navy tile with three spike-tape strips; each app has
//  - its own white mark top right,
//  - its own tape colour on the top strip, with a soft glow of that colour behind the mark,
//  - and, for the four teacher-workflow apps, four small dots along the bottom with its own step lit
//    (1 SI Music Editor, 2 Choreography Workbook, 3 SI Class Player, 4 Recital Show Player).
// Small sizes (32 px and under) drop the glow and dots so the icon stays crisp.
// The same file is kept in every studio repo; only the app name passed in differs.
//
//   node studio-icons.js <app> <outdir>        app: editor | workbook | class | show | storage | screensaver
// Glow from 48 px, step dots from 64 px.
//   writes icon.svg, icon-maskable.svg, icon-foreground.svg, icon-<size>.png, icon-maskable-<size>.png,
//          icon-foreground-<size>.png, icon.ico (16-256) and, with --splash WxH[,WxH...], splash-WxH.png
// Needs Playwright (uses its Chromium, or CHROME=/path/to/chrome).
const fs = require('fs'), path = require('path');

const TILE = '#1A1F33', W = '#F2F3F8', DIM = '#3A4160';
const TAPE = { yellow: '#F4C200', pink: '#E8528A', teal: '#1BA8BC', green: '#45A852', orange: '#F07B24', violet: '#9A6BF7' };
const APPS = {
  editor:      { name: 'SI Music Editor',       lead: 'yellow', strips: ['yellow', 'pink', 'teal'], step: 1, glow: [404, 118],
    mark: `<g fill="none" stroke="${W}" stroke-linecap="round"><circle cx="382" cy="168" r="17" stroke-width="10"/><circle cx="428" cy="168" r="17" stroke-width="10"/><path d="M392 153 L436 74 M418 153 L374 74" stroke-width="12"/></g>` },
  workbook:    { name: 'Choreography Workbook', lead: 'pink',   strips: ['pink', 'teal', 'yellow'], step: 2, glow: [404, 124],
    mark: [[404, 82], [362, 124], [446, 124], [404, 166]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="19" fill="${W}"/>`).join('') },
  class:       { name: 'SI Class Player',       lead: 'teal',   strips: ['teal', 'yellow', 'pink'], step: 3, glow: [404, 116],
    mark: `<ellipse cx="384" cy="160" rx="27" ry="21" transform="rotate(-20 384 160)" fill="${W}"/><rect x="399" y="70" width="12" height="92" rx="5" fill="${W}"/><path d="M405 72 c18 8 38 20 36 48 c-8-16-22-20-36-22z" fill="${W}"/>` },
  show:        { name: 'Recital Show Player',   lead: 'green',  strips: ['green', 'yellow', 'pink'], step: 4, glow: [392, 138],
    mark: `<circle cx="392" cy="138" r="34" fill="${W}"/>` },
  storage:     { name: 'SI Storage',            lead: 'orange', strips: ['orange', 'yellow', 'teal'], glow: [392, 138],
    mark: `<rect x="352" y="98" width="80" height="80" rx="14" fill="${W}"/><rect x="368" y="114" width="48" height="48" rx="6" fill="${TILE}"/><rect x="379" y="125" width="26" height="26" rx="4" fill="${W}"/>` },
  screensaver: { name: 'SI Screensaver',        lead: 'violet', strips: ['violet', 'pink', 'teal'], glow: [392, 138],
    mark: `<mask id="moon"><rect width="512" height="512" fill="#fff"/><circle cx="414" cy="118" r="34" fill="#000"/></mask><circle cx="392" cy="138" r="40" fill="${W}" mask="url(#moon)"/>` },
};
// The installer badge (SI Screensaver Setup): a pink download circle bottom right.
const SETUP = `<circle cx="404" cy="404" r="62" fill="${TAPE.pink}" stroke="${TILE}" stroke-width="10"/><path d="M404 368v58M380 404l24 24 24-24" fill="none" stroke="#fff" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/><path d="M378 444h52" stroke="#fff" stroke-width="13" stroke-linecap="round"/>`;

/** The art (no tile): strips, glow, mark, step dots. small = 32 px and under. */
function art(key, { small = false, setup = false, nodots = false } = {}) {
  const a = APPS[key]; if (!a) throw new Error('unknown app ' + key);
  const [s1, s2, s3] = a.strips.map(c => TAPE[c]);
  const glow = small ? '' : `<radialGradient id="glow-${key}"><stop offset="0" stop-color="${TAPE[a.lead]}" stop-opacity=".55"/><stop offset="1" stop-color="${TAPE[a.lead]}" stop-opacity="0"/></radialGradient><circle cx="${a.glow[0]}" cy="${a.glow[1]}" r="92" fill="url(#glow-${key})"/>`;
  const dots = small || nodots || !a.step || setup ? '' : [0, 1, 2, 3].map(i => `<circle cx="${200 + i * 37}" cy="440" r="9" fill="${i + 1 === a.step ? W : DIM}"/>`).join('');
  return `${glow}<g transform="rotate(-5 256 256)"><rect x="92" y="142" width="248" height="58" rx="9" fill="${s1}"/><rect x="158" y="232" width="262" height="58" rx="9" fill="${s2}"/><rect x="110" y="322" width="246" height="58" rx="9" fill="${s3}"/></g>${a.mark}${dots}${setup ? SETUP : ''}`;
}
const svgOf = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${body}</svg>`;
/** The rounded tile (desktop, web, iOS-style previews). */
const tile = (key, o = {}) => svgOf(`<rect x="${o.small ? 4 : 16}" y="${o.small ? 4 : 16}" width="${o.small ? 504 : 480}" height="${o.small ? 504 : 480}" rx="${o.small ? 80 : 100}" fill="${TILE}"/>${art(key, o)}`);
/** Full bleed square (Android/PWA maskable, iOS), art scaled about the centre. */
const maskable = (key, scale = 0.8, o = {}) => svgOf(`<rect width="512" height="512" fill="${TILE}"/><g transform="translate(${(1 - scale) * 256} ${(1 - scale) * 256}) scale(${scale})">${art(key, o)}</g>`);
/** Android adaptive icon foreground: transparent, art inside the 66/108 safe zone. */
const foreground = (key, scale = 0.62) => svgOf(`<g transform="translate(${(1 - scale) * 256} ${(1 - scale) * 256}) scale(${scale})">${art(key)}</g>`);

function ico(pngs) { // ICO with PNG entries: [{size, buf}]
  const head = Buffer.alloc(6 + 16 * pngs.length); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let off = head.length;
  pngs.forEach(({ size, buf }, i) => { const e = 6 + 16 * i; head[e] = size >= 256 ? 0 : size; head[e + 1] = size >= 256 ? 0 : size; head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(buf.length, e + 8); head.writeUInt32LE(off, e + 12); off += buf.length; });
  return Buffer.concat([head, ...pngs.map(p => p.buf)]);
}

async function render(page, svg, w, h = w, bg = 'transparent') {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0;background:${bg};width:${w}px;height:${h}px;display:grid;place-items:center">${svg}</body></html>`);
  return page.screenshot({ omitBackground: bg === 'transparent', clip: { x: 0, y: 0, width: w, height: h } });
}
const sized = (svg, s) => svg.replace('width="512" height="512"', `width="${s}" height="${s}"`);

async function build(key, out, { splash = [], setup = false } = {}) {
  const { chromium } = require('playwright');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const page = await browser.newPage();
  const pre = setup ? 'setup-' : '';
  const files = { [`${pre}icon.svg`]: tile(key, { setup }), [`${pre}icon-small.svg`]: tile(key, { small: true, setup }) };
  if (!setup) Object.assign(files, { 'icon-maskable.svg': maskable(key), 'icon-foreground.svg': foreground(key) });
  for (const [f, s] of Object.entries(files)) fs.writeFileSync(path.join(out, f), s);
  const icoParts = [];
  for (const s of [16, 20, 24, 32, 40, 48, 64, 96, 128, 180, 192, 256, 512, 1024]) {
    const buf = await render(page, sized(s <= 32 ? tile(key, { small: true, setup }) : tile(key, { setup, nodots: s < 64 }), s), s);
    fs.writeFileSync(path.join(out, `${pre}icon-${s}.png`), buf);
    if ([16, 20, 24, 32, 40, 48, 64, 96, 128, 256].includes(s)) icoParts.push({ size: s, buf });
  }
  fs.writeFileSync(path.join(out, `${pre}icon.ico`), ico(icoParts));
  if (!setup) {
    for (const s of [48, 72, 96, 144, 192, 512, 1024]) fs.writeFileSync(path.join(out, `icon-maskable-${s}.png`), await render(page, sized(maskable(key, 0.8, { nodots: s < 96 }), s), s));
    for (const s of [108, 162, 216, 324, 432]) fs.writeFileSync(path.join(out, `icon-foreground-${s}.png`), await render(page, sized(foreground(key), s), s));
    for (const wh of splash) { // navy, the art (no tile) centred, about a third of the short side
      const [w, h] = wh.split('x').map(Number), s = Math.round(Math.min(w, h) * 0.42);
      fs.writeFileSync(path.join(out, `splash-${w}x${h}.png`), await render(page, sized(svgOf(art(key)), s), w, h, TILE));
    }
  }
  await browser.close();
}

module.exports = { APPS, TAPE, art, tile, maskable, foreground, ico, build };
if (require.main === module) {
  const [key, out, ...rest] = process.argv.slice(2);
  if (!APPS[key] || !out) { console.error('usage: node studio-icons.js <' + Object.keys(APPS).join('|') + '> <outdir> [--splash WxH,WxH] [--setup]'); process.exit(1); }
  const i = rest.indexOf('--splash');
  build(key, out, { splash: i >= 0 ? rest[i + 1].split(',') : [], setup: rest.includes('--setup') }).then(() => console.log('wrote', APPS[key].name, 'icons to', out));
}
