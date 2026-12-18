// Makes the Recital Show Player app icon (build/icon.png 512 px, build/icon.ico 16-256 px) from the studio icon family
// in tools/studio-icons.js (green lead strip, spotlight dot, step 4 of 4).   npm run app-icon
const fs = require('fs'), os = require('os'), path = require('path');
const { build } = require('./studio-icons.js');
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-icon-')), dest = path.join(__dirname, '..', 'build');
  await build('show', tmp);
  fs.copyFileSync(path.join(tmp, 'icon-512.png'), path.join(dest, 'icon.png'));
  fs.copyFileSync(path.join(tmp, 'icon.ico'), path.join(dest, 'icon.ico'));
  fs.copyFileSync(path.join(tmp, 'icon.svg'), path.join(dest, 'icon.svg'));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('wrote build/icon.png, build/icon.ico and build/icon.svg');
})();
