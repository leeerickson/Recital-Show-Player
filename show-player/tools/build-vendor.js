// Builds the open-source libraries the page uses into app/vendor, with their licence notices.
// The page has no bundler (plain <script> tags), so each library becomes one file that sets a global:
//   app/vendor/elgato-stream-deck.js   window.ElgatoStreamDeck   @elgato-stream-deck/webhid (MIT)
//   app/vendor/wavesurfer/*.min.js     window.WaveSurfer (+ .Regions, .Timeline, .Zoom, .Hover)   wavesurfer.js (BSD-3-Clause)
// and app/vendor/THIRD-PARTY-NOTICES.txt holds every bundled package's licence text.
// The built files are committed, so building the app doesn't need this. Run it after changing a version:
//   npm run vendor
'use strict';
const fs = require('fs'), path = require('path');
const esbuild = require('esbuild');
const root = path.join(__dirname, '..'), nm = path.join(root, 'node_modules'), out = path.join(root, 'app', 'vendor');
fs.mkdirSync(path.join(out, 'wavesurfer'), { recursive: true });

const pkgOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
const licenceText = dir => { const f = fs.readdirSync(dir).find(n => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(n)); return f ? fs.readFileSync(path.join(dir, f), 'utf8').trim() : null; };

(async () => {
  // Stream Deck: only the WebHID part and the model list, as one plain script.
  const sd = await esbuild.build({
    stdin: { contents: "export { openDevice, findModelByUsb, getModelInfo, DEVICE_MODEL_INFO, VENDOR_ID, CORSAIR_VENDOR_ID } from '@elgato-stream-deck/webhid';", resolveDir: root, loader: 'js' },
    bundle: true, format: 'iife', globalName: 'ElgatoStreamDeck', platform: 'browser', target: ['chrome130'], minify: true, legalComments: 'none',
    metafile: true, write: false
  });
  const used = new Set();
  const dirs = new Map(); // each bundled package's folder -> its name (two versions of one package are two folders)
  for (const f of Object.keys(sd.metafile.inputs)) { const p = f.replace(/\\/g, '/'), i = p.lastIndexOf('node_modules/'); if (i < 0) continue; const m = /^((?:@[^/]+\/)?[^/]+)\//.exec(p.slice(i + 13)); if (m) { const dir = path.join(root, p.slice(0, i + 13 + m[1].length)); used.add(m[1]); dirs.set(dir, m[1]); } }
  const sdPkg = pkgOf(path.join(nm, '@elgato-stream-deck', 'webhid'));
  const head = `/*! @elgato-stream-deck/webhid ${sdPkg.version} (MIT, https://github.com/Julusian/node-elgato-stream-deck), bundled with ${[...used].filter(p => p !== '@elgato-stream-deck/webhid').join(', ')}. Licences: THIRD-PARTY-NOTICES.txt */\n`;
  fs.writeFileSync(path.join(out, 'elgato-stream-deck.js'), head + sd.outputFiles[0].text);

  // wavesurfer.js already ships plain scripts (UMD): copy the player and the plugins the song editor uses.
  const ws = path.join(nm, 'wavesurfer.js'), wsPkg = pkgOf(ws);
  const files = [['wavesurfer.min.js', 'dist/wavesurfer.min.js'], ...['regions', 'timeline', 'zoom', 'hover'].map(p => [`${p}.min.js`, `dist/plugins/${p}.min.js`])];
  for (const [to, from] of files) fs.writeFileSync(path.join(out, 'wavesurfer', to), `/*! wavesurfer.js ${wsPkg.version} (BSD-3-Clause, https://github.com/katspaugh/wavesurfer.js). Licence: ../THIRD-PARTY-NOTICES.txt */\n` + fs.readFileSync(path.join(ws, from), 'utf8'));
  used.add('wavesurfer.js'); dirs.set(ws, 'wavesurfer.js');

  // One notices file with every bundled package's licence, as the MIT and BSD licences ask.
  const parts = [...dirs].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0])).map(([dir, name]) => {
    const p = pkgOf(dir), text = licenceText(dir);
    if (!text) throw new Error(`no licence file found for ${name}`);
    return `${'='.repeat(78)}\n${name} ${p.version}  (${p.license})\n${typeof p.repository === 'string' ? p.repository : (p.repository && p.repository.url) || p.homepage || ''}\n${'='.repeat(78)}\n\n${text}\n`;
  });
  fs.writeFileSync(path.join(out, 'THIRD-PARTY-NOTICES.txt'),
    'Recital Show Player includes the following open-source software. Each is used under its own licence, given in full below.\n\n' + parts.join('\n'));
  console.log('vendor: built', [...used].sort().join(', '));
})().catch(err => { console.error(err); process.exit(1); });
