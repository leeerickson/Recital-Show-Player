// Copies the Lucide icons the app uses into index.html as an inline sprite (works with no internet).
// Usage: node tools/build_icons.js <path to lucide-static/icons>
// Lucide: https://lucide.dev, ISC licence (app/LICENSE-lucide.txt).
const fs = require('fs'), path = require('path');
const ICONS = ['play', 'pause', 'square', 'skip-forward', 'volume-x', 'rotate-ccw', 'file-plus', 'folder-open', 'save',
  'clipboard-check', 'audio-lines', 'monitor', 'settings', 'radio', 'smartphone', 'printer', 'plus', 'list-restart', 'check',
  'coffee', 'triangle-alert', 'film', 'chevron-down', 'presentation', 'hand', 'x', 'music', 'clock', 'arrow-right',
  'arrow-right-left', 'circle-dot', 'hourglass', 'sticky-note', 'package', 'shrink', 'flag', 'circle-help'];
const dir = process.argv[2];
if (!dir) { console.error('usage: node tools/build_icons.js <lucide-static/icons>'); process.exit(1); }
const symbols = ICONS.map(n => {
  const svg = fs.readFileSync(path.join(dir, n + '.svg'), 'utf8');
  const inner = svg.replace(/<!--[\s\S]*?-->/g, '').replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>[\s\S]*$/, '').replace(/\s*\n\s*/g, '');
  return `<symbol id="i-${n}" viewBox="0 0 24 24">${inner}</symbol>`;
});
const sprite = `<!-- icons:start (made by tools/build_icons.js from Lucide, ISC licence) -->\n<svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n${symbols.join('\n')}\n</svg>\n<!-- icons:end -->`;
const html = path.join(__dirname, '..', 'app', 'index.html');
let s = fs.readFileSync(html, 'utf8');
s = /<!-- icons:start[\s\S]*?<!-- icons:end -->/.test(s) ? s.replace(/<!-- icons:start[\s\S]*?<!-- icons:end -->/, sprite) : s.replace('<body>\n', '<body>\n' + sprite + '\n');
fs.writeFileSync(html, s);
fs.copyFileSync(path.join(dir, '..', 'LICENSE'), path.join(__dirname, '..', 'app', 'LICENSE-lucide.txt'));
console.log(`${ICONS.length} icons, ${sprite.length} bytes`);
