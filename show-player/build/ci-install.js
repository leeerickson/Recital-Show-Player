// Runs the two download steps the app needs after `npm ci --ignore-scripts`, with retries: Electron, and the
// ffmpeg program. ffmpeg's installer also fetches a README and LICENSE and gives up if either fails, even
// when the program itself arrived; here that only counts as a failure if ffmpeg itself is missing.
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
const nm = path.join(__dirname, '..', 'node_modules');
const sleep = s => execFileSync(process.execPath, ['-e', `setTimeout(() => {}, ${s * 1000})`]);
function run(name, script, ok) {
  for (let i = 1; i <= 3; i++) {
    try { execFileSync(process.execPath, [script], { cwd: path.dirname(script), stdio: 'inherit' }); return; }
    catch (_) {
      if (ok && ok()) { console.warn(`${name}: an extra file failed to download, but the program itself is in place.`); return; }
      console.warn(`${name}: download failed (try ${i} of 3)`); if (i < 3) sleep(20 * i);
    }
  }
  console.error(`${name} could not be downloaded.`); process.exit(1);
}
run('Electron', path.join(nm, 'electron', 'install.js'));
run('ffmpeg', path.join(nm, 'ffmpeg-static', 'install.js'), () => {
  try { const p = require(path.join(nm, 'ffmpeg-static')); return !!p && fs.statSync(p).size > 1e6; } catch (_) { return false; }
});
