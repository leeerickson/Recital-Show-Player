#!/usr/bin/env node
// Makes the phone app's icon and splash pictures (assets/*.png) from the Show Player's desktop icon
// (../show-player/build/icon.svg, the studio icon family). @capacitor/assets turns them into every Android and
// iPhone size in CI. Run again after the desktop icon changes: node tools/make-icons.js
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const svg = fs.readFileSync(path.resolve(root, '../show-player/build/icon.svg'), 'utf8');
const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const marks = inner.replace(/<rect x="16" y="16" width="480" height="480" rx="100" fill="#1A1F33"\/>/, '');
if (marks === inner) { console.error('make-icons: the desktop icon changed shape; update this script'); process.exit(1); }
const BG = '#1A1F33', PAGE = '#0E1119';
// [file, size, svg]: the phone draws its own rounded corners, so the tile fills the square.
const jobs = [
  ['icon-only.png', 1024, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="16 16 480 480"><rect x="0" y="0" width="512" height="512" fill="${BG}"/>${marks}</svg>`],
  // Android adaptive icon: the marks inside the middle two thirds, on a plain background layer
  ['icon-foreground.png', 1024, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-104 -104 720 720">${marks}</svg>`],
  ['icon-background.png', 1024, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${BG}"/></svg>`],
  ['splash.png', 2732, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2732 2732"><rect width="2732" height="2732" fill="${PAGE}"/><g transform="translate(1110 1110) scale(1)">${svg.replace(/^<svg[^>]*>/, '<svg width="512" height="512" viewBox="0 0 512 512">')}</g></svg>`],
  ['splash-dark.png', 2732, null]
];
(async () => {
  const out = path.join(root, 'assets'); fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  for (const [file, size, s] of jobs) {
    if (!s) { fs.copyFileSync(path.join(out, 'splash.png'), path.join(out, file)); continue; }
    const p = await b.newPage({ viewport: { width: size, height: size } });
    await p.setContent(`<html><body style="margin:0;background:transparent">${s.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
    await p.screenshot({ path: path.join(out, file), omitBackground: true });
    await p.close();
    console.log('made assets/' + file);
  }
  await b.close();
})();
