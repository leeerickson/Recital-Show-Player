// Makes the Stream Deck plugin's PNG icons (show-player/streamdeck/…sdPlugin/imgs) with the built-in Chromium.
//   node tools/streamdeck-icons.js
// Action icons: white line drawings on clear (20 and 40 px). Category: 28/56. Plugin: 256/512.
// Key images (72/144): each key as the plugin draws it for a sample show, shown until the plugin draws it live.
'use strict';
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const DIR = path.join(__dirname, '..', 'streamdeck', 'com.streamingidiot.recitalshow.sdPlugin');
const plugin = require(path.join(DIR, 'plugin.js'));
const G = {
  go: '<polygon points="6 3 20 12 6 21 6 3"/>',
  now: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  stop: '<rect width="14" height="14" x="5" y="5" rx="2"/>',
  fadenext: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
  fadeout: '<path d="M2 6c4 0 8 2 10 6s6 6 10 6"/><path d="M2 18h20"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  restart: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  cueprev: '<path d="m15 18-6-6 6-6"/>',
  cuenext: '<path d="m9 18 6-6-6-6"/>',
  cue: '<path d="M4 9h16"/><path d="M4 15h16"/><path d="M10 3 8 21"/><path d="M16 3l-2 18"/>',
  hot: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  lobby: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  lobbynext: '<path d="M9 18V5l8-1.5"/><circle cx="6" cy="18" r="3"/><path d="m15 12 4 4-4 4"/>',
  master: '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>'
};
const line = (inner, px) => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const grid = '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/><path d="M15 3v18"/>';
const pluginIcon = px => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 256 256"><defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a3570"/><stop offset="1" stop-color="#1a1834"/></linearGradient><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a3d"/><stop offset="1" stop-color="#e23ea0"/></linearGradient></defs><rect width="256" height="256" rx="48" fill="url(#b)"/><polygon points="92 64 196 128 92 192" fill="url(#a)"/><text x="128" y="236" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="30" fill="#f1eeff" letter-spacing="2">SHOW</text></svg>`;
const sample = { v: 1, state: 'standby', ready: true, go: { num: 1, title: 'Opening Number' }, current: null, next: { num: 1, title: 'Opening Number' }, hots: [{ name: 'Applause', color: 1, playing: false }], lobby: { has: true, playing: false }, masterDb: 0, count: 12 };
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage();
  const png = async (svg, px, file) => {
    await page.setViewportSize({ width: px, height: px });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace(/<svg /, `<svg style="display:block;width:${px}px;height:${px}px" `)}</body></html>`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: px, height: px } });
  };
  for (const [k, inner] of Object.entries(G)) {
    await png(line(inner, 20), 20, path.join(DIR, 'imgs/actions', k + '.png'));
    await png(line(inner, 40), 40, path.join(DIR, 'imgs/actions', k + '@2x.png'));
    plugin.setShow(sample); plugin.contexts.set('k', { action: k, settings: { slot: 1, num: 1, step: 1 } });
    const svg = plugin.draw('k');
    await png(svg, 72, path.join(DIR, 'imgs/keys', k + '.png'));
    await png(svg, 144, path.join(DIR, 'imgs/keys', k + '@2x.png'));
  }
  await png(line(grid, 28), 28, path.join(DIR, 'imgs/category.png'));
  await png(line(grid, 56), 56, path.join(DIR, 'imgs/category@2x.png'));
  await png(pluginIcon(256), 256, path.join(DIR, 'imgs/plugin.png'));
  await png(pluginIcon(512), 512, path.join(DIR, 'imgs/plugin@2x.png'));
  await browser.close();
  console.log('icons written');
})();
