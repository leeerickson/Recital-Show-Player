// Recital Show Player: Electron main process.
// Owns the window, the media protocol, show files, autosave, crash recovery,
// the WordPress status sender and the system-utilization numbers.
// Built to keep a live show running: nothing here waits on the network, and a
// crashed page is reloaded and picks up where it was.
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, protocol, powerSaveBlocker, powerMonitor, screen, net } = require('electron');
const path = require('path');
const SIDance = require('./si-dance-folder');   // the SI Dance Files folder every studio app shares (.dance files)
const fs = require('fs');
const os = require('os');
const { Readable } = require('stream');
const { spawn } = require('child_process');
const nodeNet = require('net');

const SHOW_EXT = 'recital';
const FORMAT = 1;
const APP_DIR = path.join(__dirname, 'app');
const MEDIA_EXT = /\.(mp3|wav|wave|aif|aiff|flac|ogg|oga|opus|m4a|aac|mp4|m4v|mov|webm|mkv)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|svg|gif)$/i; // studio logo for the stream picture
const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css', woff2: 'font/woff2', png: 'image/png', svg: 'image/svg+xml', json: 'application/json',
  mp3: 'audio/mpeg', wav: 'audio/wav', wave: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  m4a: 'audio/mp4', aac: 'audio/aac', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska'
};

// Keep audio and timers running at full speed even when the window is covered or minimised.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// On Windows, a window it thinks is covered (e.g. by full-screen video on a duplicated screen) stops updating. Not for a show controller.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// Lets the page read how many times the sound card ran dry (AudioContext.playoutStats), where Chromium supports it.
app.commandLine.appendSwitch('enable-blink-features', 'AudioContextPlayoutStats');

// "Software drawing" (Settings): turns off the graphics card for drawing, for computers whose graphics
// driver flickers, goes black or freezes. Read from a small file before start-up, because it can't change later.
const STARTUP_FILE = path.join(process.env.SHOW_PLAYER_DATA || app.getPath('userData'), 'startup.json');
const startupPrefs = (() => { try { return JSON.parse(fs.readFileSync(STARTUP_FILE, 'utf8')); } catch (_) { return {}; } })();
if (startupPrefs.softwareDrawing) app.disableHardwareAcceleration();

protocol.registerSchemesAsPrivileged([{ scheme: 'show', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

let win = null;
let userDir = null;
let pendingOpen = null;
let liveSnapshot = null;   // latest playback state from the page, kept here so it survives a page crash
let crashedAt = 0;
let crashTimes = [];      // recent page crashes, to stop a crash loop from auto-resuming forever
let isPlaying = false;
let blockerId = null;
let outputDisplayId = null;
let videoWin = null;      // the video output window, while it's open

/* ---------- logging ---------- */
let logStream = null;
let logBytes = 0;
const LOG_CAP = 50 * 1024 * 1024; // a day's log never grows past this, whatever repeats
// The version, and the build it came from (the build machine writes app/build-info.json).
let buildInfo = null;
function versionText() {
  if (buildInfo === null) { try { buildInfo = JSON.parse(fs.readFileSync(path.join(__dirname, 'app', 'build-info.json'), 'utf8')); } catch (_) { buildInfo = {}; } }
  return app.getVersion() + (buildInfo.build ? ` (build ${buildInfo.build})` : '');
}
function log(...parts) {
  if (logBytes > LOG_CAP) return;
  const line = `${new Date().toISOString()} ${parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}\n`;
  logBytes += line.length;
  try { if (logStream) logStream.write(logBytes > LOG_CAP ? `${new Date().toISOString()} log is full for today (50 MB); logging paused\n` : line); } catch (_) { /* never let logging stop the show */ }
}
process.on('uncaughtException', err => log('main uncaughtException', String(err && err.stack || err)));
process.on('unhandledRejection', err => log('main unhandledRejection', String(err && err.stack || err)));

/* ---------- guardian ----------
   If the whole app dies during a show (a crash of the main process, the system killing it, a driver taking it
   down), nothing inside it can bring it back. So a tiny helper runs beside it: this same program started in
   Node mode with a few lines of code, holding a pipe to the app. While a show is running the app "arms" it; if
   the pipe breaks without the app having said goodbye, the helper starts the app again with --resume-after-crash
   and the page carries on the song from where it would have been. A clean quit says goodbye first. */
const RESUME_FLAG = '--resume-after-crash';
const GUARDIAN_CODE = `
const { spawn } = require('child_process'); const fs = require('fs');
let armed = false, bye = false, relaunch = null;
process.on('message', m => { if (!m) return; if (m.arm != null) armed = !!m.arm; if (m.bye) bye = true; if (m.relaunch) relaunch = m.relaunch; });
process.on('disconnect', () => {
  let byeFile = false; try { byeFile = fs.readFileSync(process.env.SP_GUARD_BYE, 'utf8').trim() === process.env.SP_GUARD_PARENT; } catch (_) {}
  if (!armed || bye || byeFile || !relaunch) process.exit(0);
  setTimeout(() => {
    try { spawn(relaunch.exe, relaunch.args, { detached: true, stdio: 'ignore', env: relaunch.env, cwd: relaunch.cwd }).unref(); } catch (_) {}
    process.exit(0);
  }, 1200);
});
setInterval(() => {}, 60000);`;
const guardian = { proc: null, armed: false, started: false, byeFile: '' };
function startGuardian() {
  if (process.env.SHOW_PLAYER_NO_GUARDIAN || guardian.proc) return;
  guardian.started = true;
  try {
    guardian.byeFile = path.join(userDir, 'guardian-bye');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const proc = spawn(process.execPath, ['-e', GUARDIAN_CODE], { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...env, ELECTRON_RUN_AS_NODE: '1', SP_GUARD_BYE: guardian.byeFile, SP_GUARD_PARENT: String(process.pid) } });
    proc.unref(); if (proc.channel && proc.channel.unref) proc.channel.unref();
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) {}
    proc.on('error', err => { log('guardian could not start', friendly(err)); guardian.proc = null; });
    proc.on('exit', () => { if (guardian.proc === proc) guardian.proc = null; });
    guardian.proc = proc;
    const args = process.argv.slice(1).filter(a => a !== RESUME_FLAG && !/^--(inspect|remote-debugging-port)/.test(a)).concat(RESUME_FLAG);
    proc.send({ relaunch: { exe: process.execPath, args, env, cwd: process.cwd() } });
    if (guardian.armed) proc.send({ arm: true });
    log('guardian started');
  } catch (err) { log('guardian could not start', friendly(err)); }
}
function armGuardian(on) {
  on = !!on;
  if (on === guardian.armed) return;
  guardian.armed = on;
  if (on && !guardian.proc) startGuardian();
  try { if (guardian.proc && guardian.proc.connected) guardian.proc.send({ arm: on }); } catch (_) {}
  log(on ? 'guardian armed: the app restarts by itself if it closes during the show' : 'guardian off');
}
// Any deliberate exit (Quit, the installer, app.exit) says goodbye, so the helper doesn't start the app again.
process.on('exit', () => {
  try { if (guardian.byeFile) fs.writeFileSync(guardian.byeFile, String(process.pid)); } catch (_) {}
  try { if (guardian.proc && guardian.proc.connected) guardian.proc.send({ bye: true }); } catch (_) {}
});

/* ---------- files ---------- */
let atomicN = 0;
async function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${++atomicN}.tmp`; // a unique temp file, so two slow writes can't mix
  try { await fs.promises.writeFile(tmp, text, 'utf8'); await fs.promises.rename(tmp, file); }
  catch (err) { fs.promises.unlink(tmp).catch(() => {}); throw err; }
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }
const friendly = err => (err && err.message) ? err.message : String(err);
const extOf = p => (path.extname(p).slice(1) || '').toLowerCase();

/* ---------- single instance ---------- */
const findShowArg = argv => argv.find(a => typeof a === 'string' && a.toLowerCase().endsWith('.' + SHOW_EXT) && fs.existsSync(a));
app.on('open-file', (e, p) => { e.preventDefault(); if (win && !win.webContents.isLoading()) win.webContents.send('show:incoming', p); else pendingOpen = p; });

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const f = findShowArg(argv);
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); if (f) win.webContents.send('show:incoming', f); }
  });
  app.whenReady().then(start);
  app.on('window-all-closed', () => app.quit());
}

function start() {
  userDir = process.env.SHOW_PLAYER_DATA || app.getPath('userData');
  fs.mkdirSync(path.join(userDir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(userDir, 'backups'), { recursive: true });
  logStream = fs.createWriteStream(path.join(userDir, 'logs', `show-${new Date().toISOString().slice(0, 10)}.log`), { flags: 'a' });
  logStream.on('error', () => { logStream = null; }); // e.g. the disk is full: carry on without the log rather than fail
  try { logBytes = fs.statSync(logStream.path).size; } catch (_) { logBytes = 0; }
  log('start', versionText(), process.platform, os.release());
  const prev = readJson(path.join(userDir, 'live.json'));
  if (prev && prev.state === 'playing') log('previous run ended while playing', prev);
  liveSnapshot = prev ? { ...prev, fromLastRun: true } : null;
  // Started again by the guardian (or by Restart the app): carry on as after a page crash, if it was recent.
  if (process.argv.includes(RESUME_FLAG) && prev && Date.now() - (prev.t || 0) < 3 * 60 * 1000) {
    liveSnapshot = { ...prev, restarted: true };
    crashedAt = Date.now();
    crashTimes = (readJson(path.join(userDir, 'crashes.json')) || []).filter(t => Date.now() - t < 3 * 60 * 1000).concat(Date.now());
    log('restarted after the app closed during the show; resuming', prev);
  }
  try { fs.writeFileSync(path.join(userDir, 'crashes.json'), JSON.stringify(crashTimes)); } catch (_) {}
  try { fs.unlinkSync(path.join(userDir, 'guardian-bye')); } catch (_) {}
  pendingOpen = pendingOpen || findShowArg(process.argv);

  cleanOldLogs();
  app.on('child-process-gone', (_e, d) => {
    log('helper process stopped', d);
    if (d.type === 'GPU' && win && !win.isDestroyed()) win.webContents.send('gpu:gone');
  });
  protocol.handle('show', handleShowProtocol);
  createWindow();
  startStats();
  // Tell the page when a projector or screen is plugged in or out.
  const changed = () => { if (win && !win.isDestroyed()) win.webContents.send('displays:changed'); };
  screen.on('display-added', (_e, d) => { log('screen connected', d.label || d.id); changed(); });
  screen.on('display-removed', (_e, d) => { log('screen disconnected', d.label || d.id); changed(); });
}

// Logs older than 30 days are deleted, so the log folder can't fill the disk.
function cleanOldLogs() {
  const dir = path.join(userDir, 'logs');
  fs.promises.readdir(dir).then(files => files.forEach(f => {
    const full = path.join(dir, f);
    fs.promises.stat(full).then(st => { if (Date.now() - st.mtimeMs > 30 * 86400000) fs.promises.unlink(full).catch(() => {}); }).catch(() => {});
  })).catch(() => {});
}

/* ---------- show:// protocol ----------
   show://app/...            the page and its files
   show://media/<b64url>     a media file on disk, with byte ranges so audio and video can seek */
async function handleShowProtocol(req) {
  try {
    const u = new URL(req.url);
    if (u.host === 'app') {
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
      const file = path.normalize(path.join(APP_DIR, rel));
      if (!file.startsWith(APP_DIR)) return new Response('Not found', { status: 404 });
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { 'Content-Type': MIME[extOf(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
    }
    if (u.host === 'media') {
      const file = Buffer.from(u.pathname.slice(1), 'base64url').toString('utf8');
      if (!MEDIA_EXT.test(file) && !IMAGE_EXT.test(file)) return new Response('Not a media file', { status: 403 });
      return await serveMedia(file, req);
    }
  } catch (err) {
    log('protocol error', req.url.slice(0, 200), friendly(err));
    return new Response('Not found', { status: 404 });
  }
  return new Response('Not found', { status: 404 });
}

async function serveMedia(file, req) {
  const st = await fs.promises.stat(file);
  const size = st.size;
  const type = MIME[extOf(file)] || 'application/octet-stream';
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  const range = req.headers.get('range');
  let start = 0, end = size - 1, status = 200;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      if (m[1] === '' && m[2] !== '') { start = Math.max(0, size - Number(m[2])); }
      else { start = Number(m[1] || 0); if (m[2] !== '') end = Math.min(size - 1, Number(m[2])); }
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...head, 'Content-Range': `bytes */${size}` } });
      status = 206;
      head['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
  }
  head['Content-Length'] = String(end - start + 1);
  if (size === 0) return new Response(null, { status: 200, headers: head });
  const stream = fs.createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
  stream.on('error', e => log('media read error', file, friendly(e)));
  return new Response(Readable.toWeb(stream), { status, headers: head });
}

/* ---------- window ---------- */
// Startup splash: a small window that says the app is opening and which part it's on, until the main window is ready.
let splash = null, mainShown = false;
function createSplash() {
  if (process.env.SHOW_PLAYER_NO_SPLASH === '1') return;
  splash = new BrowserWindow({ width: 560, height: 330, frame: false, resizable: false, maximizable: false, fullscreenable: false, center: true, show: false,
    backgroundColor: '#0E1119', title: 'Recital Show Player', skipTaskbar: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  splash.once('ready-to-show', () => { if (splash && !mainShown) splash.show(); });
  splash.webContents.once('did-finish-load', () => {
    if (!splash || splash.isDestroyed()) return;
    splash.webContents.executeJavaScript(`window.version(${JSON.stringify(versionText())})`).catch(() => {});
    if (splashAt) splashStep(splashAt.id, splashAt.detail, true);
  });
  splash.on('closed', () => { splash = null; });
  splash.loadURL('show://app/splash.html').catch(() => {});
}
let splashAt = null; const splashSeen = [];
function splashStep(id, detail, again) {
  if (!again) { splashAt = { id, detail }; if (splashSeen[splashSeen.length - 1] !== id) splashSeen.push(id); }
  if (!splash || splash.isDestroyed() || splash.webContents.isLoading()) return;
  splash.webContents.executeJavaScript(`window.step(${JSON.stringify(String(id))}, ${JSON.stringify(detail ? String(detail).slice(0, 80) : '')})`).catch(() => {});
}
function showMain() {
  if (mainShown || !win || win.isDestroyed()) return;
  mainShown = true;
  log('start: window shown', `${Math.round(process.uptime() * 1000)} ms`, splash ? 'splash: ' + splashSeen.join(' > ') : 'no splash');
  win.show(); if (process.env.SHOW_PLAYER_MAXIMIZE !== '0') win.maximize();
  const s = splash; splash = null;
  if (s && !s.isDestroyed()) setTimeout(() => { if (!s.isDestroyed()) s.close(); }, 350); // a moment so it doesn't flicker
}
ipcMain.on('boot:step', (e, id, detail) => { if (win && e.sender === win.webContents) splashStep(id, detail); });
let pageReady = false;
ipcMain.on('boot:done', e => {
  if (!win || e.sender !== win.webContents) return;
  pageReady = true; splashStep('ready'); setTimeout(showMain, 250);
  // The guardian is started a little after the page is up, not with the app: starting a second copy of the
  // program costs a slow laptop a few seconds of processor, which shouldn't compete with opening the show.
  if (!guardian.proc && !guardian.started) setTimeout(startGuardian, 8000);
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 700,
    title: 'Recital Show Player',
    backgroundColor: '#0E1119',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: true
    }
  });
  // Stream Deck plugged straight in (WebHID): the page may open Elgato's Stream Decks, and nothing else over USB.
  const ses = win.webContents.session;
  // (Elgato's vendor id, and Corsair's for the Galleon K100 SD keyboard's Stream Deck keys.)
  const isDeck = d => !!d && (d.vendorId === 0x0fd9 || (d.vendorId === 0x1b1c && d.productId === 0x2b18));
  ses.setDevicePermissionHandler(d => d.deviceType === 'hid' && isDeck(d.device));
  ses.setPermissionCheckHandler((_wc, permission, _origin, details) => permission === 'hid' ? !details || !details.deviceType || details.deviceType === 'hid' : true);
  ses.on('select-hid-device', (e, details, cb) => { e.preventDefault(); const d = (details.deviceList || []).find(isDeck); cb(d ? d.deviceId : ''); });
  // The main window stays hidden behind the splash screen until the page says it has finished opening
  // (or 25 seconds at most, so a problem can never leave the app invisible).
  createSplash();
  const fallback = setTimeout(() => { log('start: the page took too long to say it was ready; showing the window'); showMain(); }, 25000);
  win.once('closed', () => clearTimeout(fallback));
  win.once('closed', () => { if (helpWin && !helpWin.isDestroyed()) helpWin.close(); });
  win.webContents.once('did-start-loading', () => splashStep('ui'));
  win.webContents.on('render-process-gone', () => showMain());
  win.loadURL('show://app/index.html');
  // Start-up watchdog: a page that never finishes opening (seen now and then on a heavily loaded computer) is
  // loaded again, twice at most, rather than leaving a blank window.
  let bootTries = 0;
  const bootWatch = setInterval(() => {
    if (!win || win.isDestroyed() || pageReady || ++bootTries > 2) { clearInterval(bootWatch); return; }
    log('start: the page has not finished opening after 45 s; loading it again');
    win.webContents.reloadIgnoringCache();
  }, 45000);

  // The video output window is opened by the page (so it can share the video picture directly).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('show://app/output.html')) {
      return { action: 'allow', overrideBrowserWindowOptions: { ...outputPlacement(outputDisplayId), autoHideMenuBar: true, backgroundColor: '#000000', title: 'Video output',
        webPreferences: { backgroundThrottling: false } } };
    }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child, details) => {
    child.setMenu(null);
    if (String(details.url).startsWith('show://app/output.html')) { videoWin = child; child.on('closed', () => { if (videoWin === child) videoWin = null; }); }
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('show://')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });

  // A crashed page is reloaded straight away; the page asks for the snapshot and resumes.
  let reloading = 0;
  const recover = why => {
    if (!win || win.isDestroyed() || Date.now() - reloading < 5000) return;
    reloading = Date.now();
    crashedAt = Date.now();
    crashTimes = crashTimes.filter(t => Date.now() - t < 3 * 60 * 1000).concat(Date.now());
    writeAtomic(path.join(userDir, 'crashes.json'), JSON.stringify(crashTimes)).catch(() => {});
    pageReady = false;
    setTimeout(() => { if (win && !win.isDestroyed()) win.loadURL('show://app/index.html'); }, 300);
    log('page reloading after a crash', why);
  };
  win.webContents.on('render-process-gone', (_e, details) => {
    log('page crashed', details);
    if (details.reason !== 'clean-exit') recover('crash reported');
  });
  // A safety net: the crash notice above doesn't always arrive (seen on Windows), so check every 2 s as well.
  const crashWatch = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(crashWatch); return; }
    if (win.webContents.isCrashed()) recover('found crashed by the watchdog');
  }, 2000);
  let hangTimer = null;
  win.on('unresponsive', () => {
    log('page unresponsive');
    clearTimeout(hangTimer);
    hangTimer = setTimeout(async () => {
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Keep waiting', 'Reload and resume'], defaultId: 0, title: 'Not responding',
        message: 'Recital Show Player has stopped responding.', detail: 'Reloading picks up the show where it was.' });
      if (r.response === 1) { crashedAt = Date.now(); win.webContents.forcefullyCrashRenderer(); }
    }, 8000);
  });
  win.on('responsive', () => { log('page responsive again'); clearTimeout(hangTimer); });

  win.on('close', e => {
    if (isPlaying && !app.forceQuit) {
      const r = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Keep playing', 'Quit'], defaultId: 0, cancelId: 0, title: 'Show is playing',
        message: 'Music is playing. Quit anyway?' });
      if (r === 0) e.preventDefault();
    }
  });
  buildMenu();
}

/* ---------- menu ---------- */
function buildMenu() {
  const cmd = name => () => win && win.webContents.send('menu', name);
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [
      { label: 'New show', accelerator: 'CmdOrCtrl+N', click: cmd('new') },
      { label: 'Open show…', accelerator: 'CmdOrCtrl+O', click: cmd('open') },
      { label: 'Show from the website…', click: cmd('website') },
      { label: 'Save show', accelerator: 'CmdOrCtrl+S', click: cmd('save') },
      { label: 'Save show as…', accelerator: 'CmdOrCtrl+Shift+S', click: cmd('saveas') },
      { type: 'separator' },
      { label: 'Add music or video…', accelerator: 'CmdOrCtrl+I', click: cmd('add') },
      { label: 'Copy all files into the show folder…', click: cmd('collect') },
      { label: 'Print run sheet (PDF)…', accelerator: 'CmdOrCtrl+P', click: cmd('runsheet') },
      { type: 'separator' },
      { label: 'Show log folder', click: () => shell.openPath(path.join(userDir, 'logs')) },
      ...(mac ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Exit' }])
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'Show', submenu: [
      { label: 'Preflight check…', accelerator: 'CmdOrCtrl+K', click: cmd('preflight') },
      { label: 'Take over from the main laptop', accelerator: 'CmdOrCtrl+Shift+T', click: cmd('takeover') },
      { label: 'Test and calibrate…', accelerator: 'CmdOrCtrl+T', click: cmd('test') },
      { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: cmd('settings') },
      { label: 'Video output window', accelerator: 'CmdOrCtrl+Shift+O', click: cmd('video') }
    ] },
    { label: 'View', submenu: [
      { label: 'Show mode (hide editing)', accelerator: 'CmdOrCtrl+Shift+M', click: cmd('showmode') }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }])
    ] },
    { label: 'Help', submenu: [
      { label: 'Help guide', accelerator: 'F1', click: cmd('help') },
      { label: 'Show setup tutorial', click: () => openHelp('tutorial') },
      { label: 'Troubleshooting', click: () => openHelp('troubleshooting') },
      { type: 'separator' },
      { label: 'Keyboard shortcuts', click: cmd('keys') },
      { label: 'About Recital Show Player', click: () => dialog.showMessageBox(win, { type: 'info', title: 'About', message: `Recital Show Player ${versionText()}`,
        detail: 'Runs a recital\'s music and video, with cues, props, hot sounds and live status for phones.' }) }
    ] }
  ]));
}

/* ---------- help guide ----------
   app/help/index.html in a window of its own, so it can stay open beside the show (or on another screen)
   without covering anything. A plain page: no preload, so it can't reach the computer. */
let helpWin = null;
function openHelp(section) {
  const sec = /^[a-z0-9-]{1,40}$/.test(String(section || '')) ? section : '';
  const url = `show://app/help/index.html?v=${encodeURIComponent(versionText())}${sec ? '#' + sec : ''}`;
  if (helpWin && !helpWin.isDestroyed()) {
    helpWin.loadURL(url); // the same page with a new #part only scrolls; it doesn't reload
    if (helpWin.isMinimized()) helpWin.restore();
    helpWin.show(); helpWin.focus();
    return;
  }
  const near = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()).workArea : screen.getPrimaryDisplay().workArea;
  const w = Math.min(1180, near.width - 40), h = Math.min(860, near.height - 40);
  helpWin = new BrowserWindow({
    width: w, height: h, x: Math.round(near.x + (near.width - w) / 2), y: Math.round(near.y + (near.height - h) / 2), minWidth: 640, minHeight: 480,
    title: 'Recital Show Player Help', backgroundColor: '#0E1119', autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  helpWin.setMenu(null);
  helpWin.once('ready-to-show', () => helpWin && helpWin.show());
  helpWin.on('closed', () => { helpWin = null; });
  helpWin.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) shell.openExternal(u); return { action: 'deny' }; });
  helpWin.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('show://app/help/')) { e.preventDefault(); if (/^https?:/.test(u)) shell.openExternal(u); } });
  helpWin.loadURL(url);
  log('help opened', sec || 'start');
}
ipcMain.on('help:open', (e, section) => { if (win && e.sender === win.webContents) openHelp(section); });

/* ---------- IPC: show files ---------- */
const SIProcessed = require('./app/js/si-processed.js');
// Songs saved by the SI Music Editor with its Audio Fixer / Mid Verb already in the sound carry a note in the
// file (DANCE-FORMAT.md, "Sound already processed"); read it from the first part of the file.
const processedOf = async p => {
  if (!/\.(mp3|wav|wave)$/i.test(p)) return null;
  let fh = null;
  try { fh = await fs.promises.open(p, 'r'); const b = Buffer.alloc(SIProcessed.HEAD); const { bytesRead } = await fh.read(b, 0, b.length, 0); return SIProcessed.fromBytes(new Uint8Array(b.buffer, b.byteOffset, bytesRead)); }
  catch (_) { return null; } finally { if (fh) fh.close().catch(() => {}); }
};
const mediaInfo = async p => {
  try { const st = await fs.promises.stat(p); await fs.promises.access(p, fs.constants.R_OK); return { path: p, name: path.basename(p), exists: true, size: st.size, mtime: Math.round(st.mtimeMs), processed: await processedOf(p) }; }
  catch (_) { return { path: p, name: path.basename(p), exists: false }; }
};

ipcMain.handle('media:choose', async (_e, { title, dance } = {}) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Add music or video', properties: ['openFile', 'multiSelections'], ...(dance ? { defaultPath: SIDance.dir(app) } : {}),
    filters: [...(dance ? [{ name: '.dance files', extensions: ['dance'] }] : []), { name: 'Music, video and .dance files', extensions: ['dance', 'mp3', 'wav', 'aif', 'aiff', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'mp4', 'm4v', 'mov', 'webm', 'mkv'] }, { name: 'All files', extensions: ['*'] }] });
  if (r.canceled) return [];
  return Promise.all(r.filePaths.filter(p => MEDIA_EXT.test(p) || /\.dance$/i.test(p)).map(mediaInfo));
});
// The SI Dance Files folder: listed first when adding a .dance, with "Look elsewhere…" for the usual file picker.
ipcMain.handle('dance:list', () => { const dir = SIDance.dir(app); return { dir, files: SIDance.list(dir) }; });
ipcMain.handle('dance:info', (_e, file) => SIDance.inside(SIDance.dir(app), file) ? mediaInfo(file) : null);
ipcMain.handle('dance:reveal', () => shell.openPath(SIDance.dir(app)));
ipcMain.handle('media:stat', (_e, paths) => Promise.all((paths || []).map(mediaInfo)));
// A .dance file from the Choreography Workbook: a zip with project.json and (when shared with "Everything")
// the song. The song is copied into this app's own folder; sections and formations become cues at their times.
ipcMain.handle('dance:import', async (_e, { filePath, withCues }) => {
  try {
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(filePath);
    const entry = zip.getEntry('project.json');
    if (!entry) return { error: "This isn't a Choreography Workbook file." };
    const data = JSON.parse(entry.getData().toString('utf8'));
    const p = data && data.project;
    if (!p || data.app !== 'choreo-workbook') return { error: "This isn't a Choreography Workbook file." };
    const title = String(p.title || path.basename(filePath, path.extname(filePath))).slice(0, 120);
    const audio = zip.getEntries().find(e => /^media\/audio\.[a-z0-9]+$/i.test(e.entryName));
    if (!audio) return { error: 'no-music', title };
    const ext = path.extname(audio.entryName).slice(1).toLowerCase();
    if (!MEDIA_EXT.test('x.' + ext)) return { error: `The music inside is a .${ext} file, which this app can't play.`, title };
    const buf = audio.getData();
    const dir = path.join(userDir, 'dance-imports');
    await fs.promises.mkdir(dir, { recursive: true });
    const hash = require('crypto').createHash('sha1').update(buf).digest('hex').slice(0, 8);
    const safe = title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Dance';
    const dest = path.join(dir, `${safe} ${hash}.${ext}`);
    if (!fs.existsSync(dest)) await fs.promises.writeFile(dest, buf);
    // The dance's counts (see DANCE-FORMAT.md): exact beats when the file has them (from the SI Music Editor, so
    // songs that change tempo keep their counts), otherwise the tempo and where count 1 is.
    const offset = Number(p.offset) || 0, phrase = Number(p.phrase) || 8, bpm = Number(p.bpm) || 120;
    let beats = Array.isArray(p.beats) ? p.beats.map(Number) : data.si && Array.isArray(data.si.beats) ? data.si.beats.map(Number).filter(x => isFinite(x) && x >= offset - 0.002) : null;
    if (beats && (beats.length < 8 || beats.some((x, i) => !isFinite(x) || (i && !(x > beats[i - 1]))))) beats = null;
    const timeOfBeat = b => {
      if (!beats) return offset + b * 60 / bpm;
      const n = beats.length; if (b <= 0) return beats[0] + b * (beats[1] - beats[0]); if (b >= n - 1) return beats[n - 1] + (b - n + 1) * (beats[n - 1] - beats[n - 2]);
      const i = Math.floor(b); return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
    };
    const sections = (Array.isArray(p.sections) ? p.sections : []).filter(x => x && x.name).map(x => ({ name: String(x.name).slice(0, 80), start: Math.max(1, Math.round(Number(x.start) || 1)) }));
    const counts = { uid: String(p.uid || ''), updated: Number(p.updated) || 0, bpm, offset, phrase, beats: beats ? beats.map(x => Math.round(x * 10000) / 10000) : null, sections };
    const cues = [];
    if (withCues) {
      for (const s of Array.isArray(p.sections) ? p.sections : []) {
        const t = timeOfBeat((Math.max(1, Number(s.start) || 1) - 1) * phrase);
        if (s && s.name && isFinite(t)) cues.push({ t: Math.round(Math.max(0, t) * 10) / 10, type: 'note', text: String(s.name).slice(0, 80), fromDance: true });
      }
      for (const f of Array.isArray(p.formations) ? p.formations : []) {
        const t = timeOfBeat(Number(f.at) || 0);
        if (f && f.name && isFinite(t)) cues.push({ t: Math.round(Math.max(0, t) * 10) / 10, type: 'stage', text: ('Formation: ' + String(f.name)).slice(0, 80), fromDance: true });
      }
      cues.sort((a, b) => a.t - b.t);
    }
    const props = (Array.isArray(p.props) ? p.props : []).map(x => x && x.name ? String(x.name).slice(0, 60) : '').filter(Boolean);
    log('imported .dance', title, { cues: cues.length, props: props.length });
    const info = await mediaInfo(dest);
    const processed = SIProcessed.normalize(p.audio && p.audio.processed) || info.processed || null;
    return { info, meta: { processed, dance: title, cls: String(p.style || '').slice(0, 60), cues, props, counts, title: p.audio && p.audio.name ? String(p.audio.name).replace(/\.[^.]+$/, '').slice(0, 120) : title } };
  } catch (err) { log('.dance import failed', filePath, friendly(err)); return { error: "The file couldn't be read. It may be damaged." }; }
});
ipcMain.handle('image:choose', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the studio logo', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'] }] });
  return r.canceled ? null : r.filePaths[0];
});

// Looks for missing files by name in a folder (searches subfolders too).
async function findByName(root, names) {
  const want = new Map((names || []).map(n => [String(n).toLowerCase(), null]));
  let seen = 0;
  const walk = async (dir, depth) => {
    if (depth > 6 || seen > 50000) return;
    let entries = [];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const ent of entries) {
      seen++;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory() && !ent.name.startsWith('.')) await walk(full, depth + 1);
      else if (ent.isFile() && want.has(ent.name.toLowerCase()) && !want.get(ent.name.toLowerCase())) want.set(ent.name.toLowerCase(), full);
    }
  };
  await walk(root, 0);
  const out = {};
  for (const [k, v] of want) if (v) out[k] = v;
  return out;
}
// ... in a folder the user picks
ipcMain.handle('media:find', async (_e, names) => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the folder with the music', properties: ['openDirectory'] });
  if (r.canceled) return null;
  return findByName(r.filePaths[0], names);
});
// ... in a folder chosen earlier (the backup laptop's music folder)
ipcMain.handle('media:findIn', (_e, dir, names) => dir ? findByName(String(dir), names) : {});
ipcMain.handle('folder:choose', async (_e, title) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Choose a folder', properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('show:open', async (_e, filePath) => {
  if (!filePath) {
    const r = await dialog.showOpenDialog(win, { title: 'Open show', properties: ['openFile'], filters: [{ name: 'Recital show', extensions: [SHOW_EXT] }] });
    if (r.canceled) return null;
    filePath = r.filePaths[0];
  }
  const data = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
  if (data.app !== 'recital-show-player' || !data.show) throw new Error("This file wasn't made by Recital Show Player.");
  if ((data.format || 1) > FORMAT) throw new Error('This show was saved by a newer version of Recital Show Player. Update the app to open it.');
  // Files are stored with full paths and paths relative to the show file, so a show folder can be moved to another computer.
  const dir = path.dirname(filePath);
  const fix = t => { if (t && t.path && !fs.existsSync(t.path) && t.rel) { const alt = path.resolve(dir, t.rel); if (fs.existsSync(alt)) t.path = alt; } };
  (data.show.tracks || []).forEach(fix); (data.show.filler || []).forEach(fix); (data.show.hotCues || []).forEach(fix);
  return { path: filePath, show: data.show };
});

ipcMain.handle('show:save', async (_e, { filePath, show, saveAs }) => {
  if (!filePath || saveAs) {
    const r = await dialog.showSaveDialog(win, { title: 'Save show', defaultPath: (show.name || 'Recital').replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.' + SHOW_EXT,
      filters: [{ name: 'Recital show', extensions: [SHOW_EXT] }] });
    if (r.canceled) return null;
    filePath = r.filePath;
  }
  const dir = path.dirname(filePath);
  const rel = t => t && t.path ? { ...t, rel: path.relative(dir, t.path).split(path.sep).join('/') } : t;
  const out = { ...show, tracks: (show.tracks || []).map(rel), filler: (show.filler || []).map(rel), hotCues: (show.hotCues || []).map(rel) };
  if (fs.existsSync(filePath)) { try { await fs.promises.copyFile(filePath, filePath + '.bak'); } catch (_) {} }
  await writeAtomic(filePath, JSON.stringify({ app: 'recital-show-player', format: FORMAT, saved: new Date().toISOString(), show: out }, null, 1));
  log('saved show', filePath);
  return { path: filePath };
});
ipcMain.handle('show:pending', () => { const p = pendingOpen; pendingOpen = null; return p; });

/* ---------- IPC: autosave, settings, recovery ---------- */
let backupTimer = 0;
ipcMain.handle('autosave:write', async (_e, data) => {
  await writeAtomic(path.join(userDir, 'autosave.json'), JSON.stringify(data));
  // A rolling backup every 5 minutes, keeping the last 12.
  if (Date.now() - backupTimer > 5 * 60 * 1000) {
    backupTimer = Date.now();
    const dir = path.join(userDir, 'backups');
    await writeAtomic(path.join(dir, `autosave-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(data));
    const old = (await fs.promises.readdir(dir)).filter(f => f.startsWith('autosave-')).sort().slice(0, -12);
    for (const f of old) fs.promises.unlink(path.join(dir, f)).catch(() => {});
  }
  return true;
});
ipcMain.handle('autosave:read', () => readJson(path.join(userDir, 'autosave.json')));
ipcMain.handle('settings:read', () => readJson(path.join(userDir, 'settings.json')));
ipcMain.handle('settings:write', (_e, s) => writeAtomic(path.join(userDir, 'settings.json'), JSON.stringify(s, null, 1)));

let liveWrite = 0;
ipcMain.on('live:snapshot', (_e, snap) => {
  const before = liveSnapshot;
  liveSnapshot = snap;
  isPlaying = snap && snap.state === 'playing';
  armGuardian(snap && snap.autoResume && (snap.state === 'playing' || snap.state === 'paused' || snap.inShow));
  const changed = !before || !snap || before.state !== snap.state || before.currentId !== snap.currentId;
  if (changed || Date.now() - liveWrite > 2000) { liveWrite = Date.now(); writeAtomic(path.join(userDir, 'live.json'), JSON.stringify(snap)).catch(() => {}); }
});
ipcMain.handle('live:recovery', () => {
  const snap = liveSnapshot;
  const crashed = crashedAt && Date.now() - crashedAt < 60000;
  // Three crashes in three minutes: stand by instead of carrying on, so a bad file can't crash it over and over.
  const loop = crashTimes.filter(t => Date.now() - t < 3 * 60 * 1000).length >= 3;
  crashedAt = 0;
  if (snap && !snap.fromLastRun) liveSnapshot = { ...snap }; // keep for another crash
  return snap ? { ...snap, crashed: !!crashed, crashLoop: loop, now: Date.now() } : null;
});
ipcMain.on('log', (_e, parts) => log('page', ...(Array.isArray(parts) ? parts : [parts])));

/* ---------- IPC: power, displays, system ---------- */
ipcMain.handle('power:block', (_e, on) => {
  if (on && (blockerId === null || !powerSaveBlocker.isStarted(blockerId))) blockerId = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && blockerId !== null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
  return blockerId !== null && powerSaveBlocker.isStarted(blockerId);
});
ipcMain.handle('displays:list', () => {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({ id: d.id, label: d.label || `Display ${i + 1}`, width: d.size.width, height: d.size.height, primary: d.id === primary }));
});
ipcMain.handle('displays:choose', (_e, id) => { outputDisplayId = id; return true; });

/* ---------- video output screen ----------
   On a separate screen the video fills it (full screen, no frame). On the main screen it opens
   as a normal window so it doesn't cover the controls. */
function outputDisplay(id) {
  const all = screen.getAllDisplays(), primary = screen.getPrimaryDisplay();
  return all.find(x => x.id === id) || all.find(x => x.id !== primary.id) || primary;
}
function outputPlacement(id) {
  const d = outputDisplay(id), separate = d.id !== screen.getPrimaryDisplay().id;
  return { x: d.bounds.x + (separate ? 0 : 60), y: d.bounds.y + (separate ? 0 : 60), width: separate ? d.bounds.width : 960, height: separate ? d.bounds.height : 540,
    fullscreen: separate, frame: !separate, displayId: d.id };
}
const outputWindow = () => (videoWin && !videoWin.isDestroyed() ? videoWin : null);
// Moves the open video window to another screen without closing it, so the picture keeps going.
ipcMain.handle('video:move', async (_e, id) => {
  outputDisplayId = id;
  const w = outputWindow(); if (!w) return false;
  const p = outputPlacement(id);
  if (w.isFullScreen()) { w.setFullScreen(false); await new Promise(r => setTimeout(r, 400)); }
  w.setBounds({ x: p.x, y: p.y, width: p.width, height: p.height });
  if (p.fullscreen) { await new Promise(r => setTimeout(r, 150)); w.setFullScreen(true); }
  log('video output moved', screen.getAllDisplays().find(d => d.id === p.displayId)?.label || p.displayId);
  return true;
});
ipcMain.handle('video:screen', () => { const w = outputWindow(); return w ? screen.getDisplayMatching(w.getBounds()).id : null; });
// Shows a big number on every screen for a few seconds so you can tell which is which.
ipcMain.handle('displays:identify', () => {
  const primary = screen.getPrimaryDisplay().id;
  screen.getAllDisplays().forEach((d, i) => {
    const w = new BrowserWindow({ x: d.bounds.x + Math.round(d.bounds.width / 2 - 260), y: d.bounds.y + Math.round(d.bounds.height / 2 - 170), width: 520, height: 340,
      frame: false, transparent: false, alwaysOnTop: true, focusable: false, skipTaskbar: true, resizable: false, backgroundColor: '#161A25', show: false });
    const q = new URLSearchParams({ n: String(i + 1), label: d.label || `Display ${i + 1}`, size: `${d.size.width}×${d.size.height}`, main: d.id === primary ? '1' : '' });
    w.loadURL(`show://app/identify.html?${q}`);
    w.once('ready-to-show', () => w.showInactive());
    setTimeout(() => { if (!w.isDestroyed()) w.close(); }, 3500);
  });
  return true;
});
ipcMain.handle('system:info', async () => {
  let disk = null;
  try { const s = await fs.promises.statfs(userDir); disk = s.bavail * s.bsize; } catch (_) {}
  return { platform: process.platform, version: app.getVersion(), versionText: versionText(), build: (versionText(), buildInfo.build || 0), cpus: os.cpus().length, totalMem: os.totalmem(), freeMem: os.freemem(), disk, userDir,
    powerBlocked: blockerId !== null && powerSaveBlocker.isStarted(blockerId), onBattery: (() => { try { return require('electron').powerMonitor.isOnBatteryPower(); } catch (_) { return null; } })() };
});
ipcMain.handle('log:folder', () => shell.openPath(path.join(userDir, 'logs')));
/* ---------- backup laptop (hot standby) ----------
   The main laptop listens on the local network; a backup laptop connects with the main's address and its 6-digit
   code. The main sends the show whenever it changes and where it is twice a second; the backup follows and can
   take over at once. Messages are lines of JSON. */
const SB_PORT = 47811;
const sb = { role: 'off', server: null, peers: new Set(), code: '', sock: null, host: '', retry: 0, connected: false, lastShow: '' };
function sbStatus(extra = {}) {
  if (!win || win.isDestroyed()) return;
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  win.webContents.send('standby:status', { role: sb.role, peers: sb.peers.size, connected: sb.connected, ips, port: SB_PORT, host: sb.host, ...extra });
}
function sbLines(sock, onMsg) {
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', d => {
    buf += d; if (buf.length > 20e6) { sock.destroy(); return; } // a show is well under this; anything bigger isn't ours
    let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line) { try { onMsg(JSON.parse(line)); } catch (_) { /* not ours */ } } }
  });
}
const sbSend = (sock, msg) => { try { if (!sock.destroyed) sock.write(JSON.stringify(msg) + '\n'); } catch (_) {} };
function sbStop() {
  if (sb.server) { try { sb.server.close(); } catch (_) {} sb.server = null; }
  sb.peers.forEach(p => { try { p.destroy(); } catch (_) {} }); sb.peers.clear();
  if (sb.sock) { const s = sb.sock; sb.sock = null; try { s.end(); setTimeout(() => { try { s.destroy(); } catch (_) {} }, 1000); } catch (_) {} } // end, not destroy: a last message ("took over") still goes
  clearTimeout(sb.retry); sb.connected = false; sb.role = 'off';
}
ipcMain.handle('standby:config', (_e, cfg) => {
  sbStop();
  if (cfg.role === 'main') {
    sb.role = 'main'; sb.code = String(cfg.code || '');
    sb.server = nodeNet.createServer(sock => {
      sock.setNoDelay(true); sock.setKeepAlive(true, 2000);
      let ok = false;
      const t = setTimeout(() => { if (!ok) sock.destroy(); }, 5000);
      sbLines(sock, m => {
        if (!ok) {
          if (m.t === 'hello' && String(m.code) === sb.code) { ok = true; clearTimeout(t); sb.peers.add(sock); sbSend(sock, { t: 'welcome', name: os.hostname() }); log('backup laptop connected', sock.remoteAddress); if (sb.lastShow) sock.write(sb.lastShow); sbStatus(); }
          else { sbSend(sock, { t: 'denied' }); sock.end(); log('backup laptop refused (wrong code)', sock.remoteAddress); }
          return;
        }
        if (m.t === 'tookover') { log('the backup laptop took over'); if (win && !win.isDestroyed()) win.webContents.send('standby:msg', m); }
      });
      const gone = () => { clearTimeout(t); if (sb.peers.delete(sock)) { log('backup laptop disconnected'); sbStatus(); } };
      sock.on('close', gone); sock.on('error', gone);
    });
    sb.server.on('error', err => { log('backup listener failed', friendly(err)); sbStatus({ error: /EADDRINUSE/.test(String(err)) ? `Port ${SB_PORT} is in use by another program.` : friendly(err) }); });
    sb.server.listen(cfg.port || SB_PORT, '0.0.0.0', () => { log('waiting for a backup laptop on port', cfg.port || SB_PORT); sbStatus(); });
  } else if (cfg.role === 'backup') {
    sb.role = 'backup'; sb.host = String(cfg.host || '').trim(); sb.code = String(cfg.code || '');
    const connect = () => {
      if (sb.role !== 'backup') return;
      const sock = nodeNet.connect({ host: sb.host, port: cfg.port || SB_PORT });
      sb.sock = sock; sock.setNoDelay(true); sock.setKeepAlive(true, 2000);
      sock.on('connect', () => sbSend(sock, { t: 'hello', code: sb.code, name: os.hostname() }));
      sbLines(sock, m => {
        if (m.t === 'welcome') { sb.connected = true; log('following the main laptop', sb.host, m.name); sbStatus({ mainName: m.name }); }
        else if (m.t === 'denied') { sb.connected = false; sbStatus({ error: 'The main laptop refused the code.' }); sb.role = 'denied'; }
        if (win && !win.isDestroyed()) win.webContents.send('standby:msg', m);
      });
      const gone = () => {
        if (sb.sock !== sock) return;
        const was = sb.connected; sb.connected = false; sb.sock = null;
        if (was) log('lost the main laptop');
        sbStatus({ lost: was });
        if (sb.role === 'backup') sb.retry = setTimeout(connect, 2000); // keep trying: it may be a cable or Wi-Fi blip
      };
      sock.on('close', gone); sock.on('error', () => {});
    };
    connect();
  }
  return { ok: true, port: SB_PORT };
});
// The main laptop's page sends the show and where it is; they go to every connected backup.
ipcMain.on('standby:send', (_e, msg) => {
  if (sb.role !== 'main') return;
  const line = JSON.stringify(msg) + '\n';
  if (msg.t === 'show') sb.lastShow = line;
  sb.peers.forEach(p => { try { p.write(line); } catch (_) {} });
});
ipcMain.on('standby:tellmain', (_e, msg) => { if (sb.sock) sbSend(sb.sock, msg); });

/* ---------- updates ----------
   Looks at the GitHub releases for a newer build (show-v<version>-build<n>), downloads the installer for this
   computer when asked, and opens it when asked. The page only offers this when no show is running. */
const UPD = (() => { try { return require('./package.json').updates || {}; } catch (_) { return {}; } })();
const verNum = v => String(v || '').split('.').map(n => +n || 0).reduce((a, n) => a * 1000 + n, 0);
const update = { found: null, file: '', downloading: false };
ipcMain.handle('update:check', async () => {
  if (!UPD.github) return { ok: false, error: 'No update address is set.' };
  versionText(); // reads build-info.json
  const mine = { v: verNum(app.getVersion()), b: +(buildInfo.build || 0) };
  try {
    const res = await net.fetch(process.env.SHOW_PLAYER_UPDATE_URL /* the test's stand-in */ || `https://api.github.com/repos/${UPD.github}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Recital-Show-Player' } });
    if (res.status === 404 || res.status === 401 || res.status === 403) return { ok: false, error: res.status === 403 ? 'GitHub is limiting checks right now; it tries again later.' : 'The releases page is private, so this computer can\'t see new versions.' };
    if (!res.ok) return { ok: false, error: `GitHub answered ${res.status}.` };
    const list = await res.json();
    const pick = process.platform === 'darwin' ? /\.dmg$/i : process.platform === 'win32' ? /Setup.*\.exe$/i : /\.AppImage$/i;
    let best = null;
    for (const r of Array.isArray(list) ? list : []) {
      const m = new RegExp(`^${(UPD.tagPrefix || 'show-v').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([\\d.]+)-build(\\d+)$`).exec(r.tag_name || '');
      if (!m || r.draft) continue;
      const cand = { v: verNum(m[1]), b: +m[2], version: m[1], build: +m[2], page: r.html_url, asset: pick && (r.assets || []).find(a => pick.test(a.name)) };
      if (!best || cand.v > best.v || (cand.v === best.v && cand.b > best.b)) best = cand;
    }
    if (!best) return { ok: true, available: false };
    const newer = best.v > mine.v || (best.v === mine.v && mine.b && best.b > mine.b);
    update.found = newer ? best : null;
    return { ok: true, available: newer, version: best.version, build: best.build, page: best.page, canDownload: !!(newer && best.asset), current: versionText() };
  } catch (err) { return { ok: false, error: `Couldn't reach GitHub (${friendly(err)}).` }; }
});
ipcMain.handle('update:download', async () => {
  const f = update.found; if (!f || !f.asset) return { ok: false, error: 'There is nothing to download.' };
  if (update.downloading) return { ok: false, error: 'Already downloading.' };
  update.downloading = true;
  const file = path.join(app.getPath('downloads'), f.asset.name.replace(/[\\/:*?"<>|]+/g, '_'));
  try {
    const res = await net.fetch(f.asset.browser_download_url, { headers: { 'User-Agent': 'Recital-Show-Player' } });
    if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
    const total = +res.headers.get('content-length') || f.asset.size || 0;
    const tmp = file + '.part', out = fs.createWriteStream(tmp);
    let got = 0, last = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      got += value.length; if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
      if (Date.now() - last > 300 && win && !win.isDestroyed()) { last = Date.now(); win.webContents.send('update:progress', total ? got / total : 0); }
    }
    await new Promise((r, j) => { out.on('error', j); out.end(r); });
    if (total && got !== total) throw new Error('the download was cut short');
    await fs.promises.rename(tmp, file);
    update.file = file; log('update downloaded', file);
    return { ok: true, file };
  } catch (err) { log('update download failed', friendly(err)); return { ok: false, error: friendly(err) }; }
  finally { update.downloading = false; }
});
ipcMain.handle('update:install', async () => {
  if (!update.file) return { ok: false, error: 'Download it first.' };
  if (isPlaying) return { ok: false, error: 'Not while music is playing.' };
  log('update install', update.file);
  const err = await shell.openPath(update.file);
  if (err) return { ok: false, error: err };
  if (process.platform === 'win32') setTimeout(() => { app.forceQuit = true; app.quit(); }, 1500); // the installer replaces the app
  return { ok: true };
});
ipcMain.handle('update:page', () => update.found && shell.openExternal(update.found.page));

/* ---------- effects (StreamingIdiot app modules) ----------
   The Audio Fixer and Mid Verb are the StreamingIdiot plugins' own processing, as WebAssembly modules built by
   SI-VST-Plugins (wasm/README.md there). One copy of each ships in app/modules. Newer ones live in the Effects
   folder (in the app's data folder): downloaded from SI-VST-Plugins' latest release, or dropped in by hand.
   For each effect the newest valid module wins; one that doesn't load, or speaks an interface version this app
   doesn't know, is skipped. */
const FXM = (() => { try { return require('./package.json').effects || {}; } catch (_) { return {}; } })();
const FX_ABI = 1;
const fxBuiltinDir = path.join(__dirname, 'app', 'modules');
const fxUserDir = () => path.join(userDir, 'Effects');
const fxVer = v => String(v || '').split('.').map(n => +n || 0).concat([0, 0, 0]).slice(0, 3).reduce((a, n) => a * 10000 + n, 0);
const fxWasi = { wasi_snapshot_preview1: { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0, proc_exit: () => 0 } };
// Reads a module's id, name, version and interface version. Throws if it isn't a usable module.
function fxInspect(bytes) {
  const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), fxWasi), e = inst.exports;
  if (typeof e.si_abi !== 'function') throw new Error('not a StreamingIdiot effect');
  if (e._initialize) e._initialize();
  const str = p => { const b = new Uint8Array(e.memory.buffer); let s = ''; for (let i = p; b[i] && s.length < 200; i++) s += String.fromCharCode(b[i]); return s; };
  const abi = e.si_abi();
  if (abi !== FX_ABI) throw new Error(`made for a different app version (interface ${abi})`);
  const id = str(e.si_id());
  // Room EQ's module is a measurement tool (analysis and fit, no audio); the others are effects
  const need = id === 'si.roomeq' ? ['rq_buf', 'rq_grid_freq', 'rq_spec', 'rq_spec_part', 'rq_sweep', 'rq_analyse', 'rq_layout', 'rq_fit', 'rq_curve']
    : ['si_init', 'si_set', 'si_get', 'si_process', 'si_in', 'si_out', 'si_bypass', 'si_param_count', 'si_param_symbol'];
  for (const k of need) if (typeof e[k] !== 'function') throw new Error(`missing ${k}`);
  return { id, name: str(e.si_name()), version: str(e.si_version()) };
}
async function fxScan() {
  const best = {}, problems = [];
  for (const [dir, source] of [[fxBuiltinDir, 'built-in'], [fxUserDir(), 'added']]) {
    let names = []; try { names = (await fs.promises.readdir(dir)).filter(n => /\.wasm$/i.test(n)); } catch (_) {}
    for (const n of names) {
      const file = path.join(dir, n);
      try {
        const bytes = await fs.promises.readFile(file), info = fxInspect(bytes);
        const cur = best[info.id];
        if (!cur || fxVer(info.version) > fxVer(cur.version)) best[info.id] = { ...info, source, file, bytes };
      } catch (err) { problems.push(`${n}: ${friendly(err)}`); }
    }
  }
  if (problems.length) log('effects skipped', problems.join('; '));
  return { list: Object.values(best), problems };
}
ipcMain.handle('fx:modules', async () => {
  const { list, problems } = await fxScan();
  log('effects', list.map(m => `${m.id} ${m.version} (${m.source})`).join(', '));
  return { modules: list.map(m => ({ id: m.id, name: m.name, version: m.version, source: m.source, bytes: m.bytes.buffer.slice(m.bytes.byteOffset, m.bytes.byteOffset + m.bytes.byteLength) })), problems };
});
ipcMain.handle('fx:folder', async () => { await fs.promises.mkdir(fxUserDir(), { recursive: true }); return shell.openPath(fxUserDir()); });
const fxUpd = { found: null, busy: false };
// Is there a newer release of the effects than the ones in use? Only full releases count, never test builds.
ipcMain.handle('fx:check', async () => {
  if (!FXM.github) return { ok: false, error: 'No effects address is set.' };
  try {
    const res = await net.fetch(process.env.SHOW_PLAYER_EFFECTS_URL /* the test's stand-in */ || `https://api.github.com/repos/${FXM.github}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Recital-Show-Player' } });
    if (res.status === 404) return { ok: true, available: false };
    if (!res.ok) return { ok: false, error: res.status === 403 ? 'GitHub is limiting checks right now; it tries again later.' : `GitHub answered ${res.status}.` };
    const r = await res.json();
    if (!r || r.draft || r.prerelease) return { ok: true, available: false };
    const version = String(r.tag_name || '').replace(/^v/i, '');
    const { list } = await fxScan(), have = Object.fromEntries(list.map(m => [m.id, m]));
    const wanted = (FXM.assets || []).map(a => ({ ...a, asset: (r.assets || []).find(x => x.name === a.file) })).filter(a => a.asset);
    const newer = wanted.filter(a => !have[a.id] || fxVer(version) > fxVer(have[a.id].version));
    fxUpd.found = newer.length ? { version, page: r.html_url, items: newer } : null;
    return { ok: true, available: !!newer.length, version, names: newer.map(a => a.name), page: r.html_url };
  } catch (err) { return { ok: false, error: `Couldn't reach GitHub (${friendly(err)}).` }; }
});
// Downloads the newer modules, checks each one loads and is what it should be, then puts it in the Effects folder.
ipcMain.handle('fx:download', async () => {
  const f = fxUpd.found; if (!f) return { ok: false, error: 'There is nothing to download.' };
  if (fxUpd.busy) return { ok: false, error: 'Already downloading.' };
  fxUpd.busy = true;
  try {
    const dir = fxUserDir(); await fs.promises.mkdir(dir, { recursive: true });
    const got = [];
    for (const a of f.items) {
      const res = await net.fetch(a.asset.browser_download_url, { headers: { 'User-Agent': 'Recital-Show-Player' } });
      if (!res.ok) throw new Error(`${a.name}: download failed (${res.status})`);
      const bytes = Buffer.from(await res.arrayBuffer());
      let info; try { info = fxInspect(bytes); } catch (err) { throw new Error(`${a.name}: ${friendly(err)}`); }
      if (info.id !== a.id) throw new Error(`${a.name}: the download is a different effect (${info.id})`);
      got.push({ a, info, bytes });
    }
    for (const { a, info, bytes } of got) {
      const file = path.join(dir, `${a.file.replace(/\.wasm$/i, '')}-${info.version.replace(/[^\d.]/g, '')}.wasm`);
      await fs.promises.writeFile(file + '.part', bytes); await fs.promises.rename(file + '.part', file);
      // older downloads of the same effect aren't needed any more (hand-added files are left alone)
      for (const n of await fs.promises.readdir(dir)) {
        const m = new RegExp(`^${a.file.replace(/\.wasm$/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-([\\d.]+)\\.wasm$`, 'i').exec(n);
        if (m && fxVer(m[1]) < fxVer(info.version)) await fs.promises.unlink(path.join(dir, n)).catch(() => {});
      }
      log('effect updated', info.id, info.version);
    }
    fxUpd.found = null;
    return { ok: true, version: f.version, names: got.map(g => g.a.name) };
  } catch (err) { log('effects download failed', friendly(err)); return { ok: false, error: friendly(err) }; }
  finally { fxUpd.busy = false; }
});
ipcMain.handle('fx:page', () => fxUpd.found && shell.openExternal(fxUpd.found.page));

// Run sheet: the page builds the sheet as HTML; it's printed to a PDF here (in a hidden window with scripts off),
// saved where the user chooses and opened.
ipcMain.handle('runsheet:pdf', async (_e, html, name) => {
  const safeName = String(name || 'Run sheet').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Run sheet';
  const r = await dialog.showSaveDialog(win, { title: 'Save the run sheet', defaultPath: path.join(app.getPath('documents'), `${safeName}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  const pw = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { javascript: false, sandbox: true, offscreen: false } });
  try {
    await pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(String(html)));
    const letter = ['US', 'CA', 'MX', 'PH', 'CL', 'CO'].includes((app.getLocaleCountryCode && app.getLocaleCountryCode()) || 'US');
    const pdf = await pw.webContents.printToPDF({ pageSize: letter ? 'Letter' : 'A4', printBackground: true, margins: { top: 0.45, bottom: 0.55, left: 0.45, right: 0.45 },
      displayHeaderFooter: true, headerTemplate: '<span></span>',
      footerTemplate: `<div style="font:8px Arial,sans-serif;color:#666;width:100%;padding:0 0.45in;display:flex;justify-content:space-between"><span>${safeName.replace(/[<>&]/g, '')}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>` });
    // written whole under a temporary name, then renamed, so a half-written PDF never sits under the real name
    const tmpPdf = r.filePath + '.part';
    await fs.promises.writeFile(tmpPdf, pdf);
    await fs.promises.rename(tmpPdf, r.filePath);
    log('run sheet saved', r.filePath);
    shell.openPath(r.filePath);
    return { ok: true, path: r.filePath };
  } catch (err) { log('run sheet failed', String(err)); return { ok: false, error: friendly(err) }; }
  finally { if (!pw.isDestroyed()) pw.destroy(); }
});
// Playlist right-click → Show file in folder.
ipcMain.handle('media:reveal', async (_e, p) => { try { await fs.promises.access(p); shell.showItemInFolder(p); return true; } catch (_) { return false; } });
ipcMain.handle('startup:get', () => startupPrefs);
ipcMain.handle('startup:set', async (_e, prefs) => { Object.assign(startupPrefs, prefs || {}); await writeAtomic(STARTUP_FILE, JSON.stringify(startupPrefs)); return startupPrefs; });
// Restarts the whole app (used when the sound card stops answering). The page carries on the song, as after a crash.
ipcMain.handle('app:relaunch', async () => {
  log('relaunch requested');
  if (liveSnapshot) await writeAtomic(path.join(userDir, 'live.json'), JSON.stringify(liveSnapshot)).catch(() => {});
  app.forceQuit = true;
  app.relaunch({ args: process.argv.slice(1).filter(a => a !== RESUME_FLAG).concat(RESUME_FLAG) });
  app.exit(0);
});
ipcMain.handle('open:external', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
// System settings pages that preflight's fix buttons open (power mode, Windows Update, notifications).
const SETTINGS_PAGES = { power: { win32: 'ms-settings:powersleep', darwin: 'x-apple.systempreferences:com.apple.preference.battery' }, update: { win32: 'ms-settings:windowsupdate' }, notifications: { win32: 'ms-settings:notifications', darwin: 'x-apple.systempreferences:com.apple.preference.notifications' } };
ipcMain.handle('open:settings', (_e, page) => { const u = SETTINGS_PAGES[page] && SETTINGS_PAGES[page][process.platform]; if (u) shell.openExternal(u).catch(() => {}); return !!u; });

// Copies every music, video and sound file into a folder next to the show file, so the show no longer
// depends on a USB stick, a network drive or someone's Downloads folder. Returns { oldPath: newPath }.
ipcMain.handle('media:collect', async (_e, { showPath, paths }) => {
  if (!showPath) throw new Error('Save the show first.');
  const dir = path.join(path.dirname(showPath), path.basename(showPath, path.extname(showPath)) + ' files');
  await fs.promises.mkdir(dir, { recursive: true });
  const out = {}, used = new Set();
  let copied = 0, skipped = 0;
  for (const src of [...new Set(paths)]) {
    try {
      if (path.dirname(src) === dir) { out[src] = src; skipped++; continue; }
      const st = await fs.promises.stat(src);
      let name = path.basename(src), dest = path.join(dir, name), n = 1;
      // a different file with the same name gets a number added
      while (used.has(dest.toLowerCase()) || (fs.existsSync(dest) && fs.statSync(dest).size !== st.size)) { dest = path.join(dir, `${path.basename(name, path.extname(name))} (${++n})${path.extname(name)}`); }
      used.add(dest.toLowerCase());
      if (!fs.existsSync(dest)) { await fs.promises.copyFile(src, dest); await fs.promises.utimes(dest, st.atime, st.mtime).catch(() => {}); copied++; } else skipped++;
      out[src] = dest;
    } catch (err) { log('collect failed', src, friendly(err)); }
    if (win && !win.isDestroyed()) win.webContents.send('media:collect-progress', { done: Object.keys(out).length, total: paths.length });
  }
  log('collected media', dir, { copied, skipped });
  return { dir, map: out, copied, skipped };
});

/* ---------- live system numbers ----------
   Once a second: CPU for the whole computer and for each core, this app's CPU and memory split by
   process (main, screen, graphics, helpers), memory, graphics-card load where the system reports it,
   how late the main process's own timer fired, free disk space and power. */
let lastCores = null;
function cpuSample() {
  const now = os.cpus().map(c => { const total = Object.values(c.times).reduce((x, y) => x + y, 0); return { total, idle: c.times.idle }; });
  const prev = lastCores; lastCores = now;
  if (!prev || prev.length !== now.length) return { all: 0, cores: now.map(() => 0) };
  const cores = now.map((c, i) => { const dt = c.total - prev[i].total; return dt > 0 ? Math.max(0, Math.min(100, 100 * (1 - (c.idle - prev[i].idle) / dt))) : 0; });
  const dTotal = now.reduce((a, c, i) => a + c.total - prev[i].total, 0), dIdle = now.reduce((a, c, i) => a + c.idle - prev[i].idle, 0);
  return { all: dTotal > 0 ? Math.max(0, Math.min(100, 100 * (1 - dIdle / dTotal))) : 0, cores };
}
// Graphics-card load. Windows reports it per engine and per program through performance counters; one small
// helper (typeperf, part of Windows) prints them every 2 s. Other systems don't offer this, so the page shows
// the graphics process's CPU and memory instead. Never essential: any failure just means "not available".
const gpu = { util: null, source: '', proc: null, cols: null, buf: '', timer: null };
function parseGpuHeader(line) { // column -> engine type, from names like \\PC\GPU Engine(pid_1_luid_..._engtype_3D)\Utilization Percentage
  return line.split('","').map(h => { const m = /engtype_([A-Za-z0-9 ]+)\)/.exec(h); return m ? m[1] : null; });
}
function parseGpuRow(line, cols) { // busiest engine type = what Task Manager shows
  const cells = line.replace(/^"|"$/g, '').split('","'), sums = {};
  for (let i = 1; i < cells.length; i++) { const k = cols[i]; const v = parseFloat(cells[i]); if (k && isFinite(v)) sums[k] = (sums[k] || 0) + v; }
  const vals = Object.values(sums);
  return vals.length ? Math.max(0, Math.min(100, Math.max(...vals))) : null;
}
function startGpuSampler() {
  if (process.platform !== 'win32' || process.env.SHOW_PLAYER_NO_GPU_SAMPLER) return;
  const launch = () => {
    try {
      const proc = spawn('typeperf', ['\\GPU Engine(*)\\Utilization Percentage', '-si', '2'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_LOW); } catch (_) {}
      gpu.proc = proc; gpu.cols = null; gpu.buf = '';
      proc.stdout.on('data', d => {
        gpu.buf += d.toString();
        let i;
        while ((i = gpu.buf.indexOf('\n')) >= 0) {
          const line = gpu.buf.slice(0, i).trim(); gpu.buf = gpu.buf.slice(i + 1);
          if (!line.startsWith('"')) continue;
          if (!gpu.cols) { if (/GPU Engine/i.test(line)) gpu.cols = parseGpuHeader(line); continue; }
          const v = parseGpuRow(line, gpu.cols);
          if (v != null) { gpu.util = v; gpu.source = 'windows'; gpu.at = Date.now(); }
        }
        if (gpu.buf.length > 1e6) gpu.buf = '';
      });
      proc.on('error', () => { gpu.proc = null; });
      proc.on('exit', () => { if (gpu.proc === proc) gpu.proc = null; });
    } catch (_) { gpu.proc = null; }
  };
  launch();
  // The list of programs using the graphics card is fixed when the helper starts, so start it afresh every 2 minutes.
  gpu.timer = setInterval(() => { try { if (gpu.proc) gpu.proc.kill(); } catch (_) {} launch(); }, 120000);
  app.on('before-quit', () => { clearInterval(gpu.timer); try { if (gpu.proc) gpu.proc.kill(); } catch (_) {} });
}
// How fast the processor is running compared with its normal speed (Windows: "% Processor Performance"; over 100
// means turbo). Under load, a low number means it's slowed down by heat or a power-saving setting.
const cpuPerf = { v: null, at: 0, proc: null, fails: 0 };
function startCpuPerfSampler() {
  if (process.platform !== 'win32' || process.env.SHOW_PLAYER_NO_GPU_SAMPLER) return;
  const launch = () => {
    try {
      const proc = spawn('typeperf', ['\\Processor Information(_Total)\\% Processor Performance', '-si', '2'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_LOW); } catch (_) {}
      cpuPerf.proc = proc; let buf = '';
      proc.stdout.on('data', d => {
        buf += d.toString(); let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          const m = /^"[^"]*","([\d.]+)"$/.exec(line);
          if (m) { cpuPerf.v = Math.round(parseFloat(m[1])); cpuPerf.at = Date.now(); }
        }
        if (buf.length > 1e5) buf = '';
      });
      proc.on('error', () => { cpuPerf.proc = null; });
      proc.on('exit', () => { if (cpuPerf.proc === proc) { cpuPerf.proc = null; if (++cpuPerf.fails <= 5) setTimeout(launch, 30000); } });
    } catch (_) { cpuPerf.proc = null; }
  };
  launch();
  app.on('before-quit', () => { try { const p = cpuPerf.proc; cpuPerf.proc = null; if (p) p.kill(); } catch (_) {} });
}
const power = { onBattery: null, thermal: '', lastResume: 0 };
function startPowerWatch() {
  const tell = what => { log('power', what); if (win && !win.isDestroyed()) win.webContents.send('power', { what, onBattery: power.onBattery, thermal: power.thermal }); };
  try { power.onBattery = powerMonitor.isOnBatteryPower(); } catch (_) {}
  powerMonitor.on('on-battery', () => { power.onBattery = true; tell('on-battery'); });
  powerMonitor.on('on-ac', () => { power.onBattery = false; tell('on-ac'); });
  powerMonitor.on('suspend', () => tell('suspend'));
  powerMonitor.on('resume', () => { power.lastResume = Date.now(); tell('resume'); });
  powerMonitor.on('thermal-state-change', e => { power.thermal = e && e.state || ''; tell('thermal ' + power.thermal); });
  powerMonitor.on('speed-limit-change', e => { if (e && e.limit < 100) { power.thermal = `slowed to ${e.limit}%`; tell('cpu ' + power.thermal); } else power.thermal = ''; });
}
let mainLag = 0, lagMark = Date.now(), diskFree = null, diskAt = 0;
setInterval(() => { const n = Date.now(); const late = n - lagMark - 250; lagMark = n; if (late > mainLag) mainLag = late; }, 250);
const PROC_NAMES = { Browser: 'Main', Tab: 'Screen', GPU: 'Graphics', Utility: 'Helpers' };
function startStats() {
  const cores = os.cpus().length || 1;
  startGpuSampler(); startPowerWatch(); startCpuPerfSampler();
  setInterval(() => {
    try {
      if (!win || win.isDestroyed()) return;
      const metrics = app.getAppMetrics();
      const procs = {};
      for (const m of metrics) {
        const k = PROC_NAMES[m.type] || 'Helpers';
        const pr = procs[k] || (procs[k] = { cpu: 0, mem: 0, n: 0 });
        pr.cpu += m.cpu ? m.cpu.percentCPUUsage : 0; pr.mem += (m.memory ? m.memory.workingSetSize : 0) * 1024; pr.n++;
      }
      const appCpuCores = Object.values(procs).reduce((a, x) => a + x.cpu, 0); // percent of ONE core
      const appMem = Object.values(procs).reduce((a, x) => a + x.mem, 0);
      const c = cpuSample();
      if (Date.now() - diskAt > 30000) { diskAt = Date.now(); fs.promises.statfs(userDir).then(st => { diskFree = st.bavail * st.bsize; }).catch(() => {}); }
      const gpuFresh = gpu.util != null && Date.now() - (gpu.at || 0) < 10000;
      win.webContents.send('stats', { t: Date.now(), cpu: c.all, cores: c.cores, coreCount: cores, appCpu: Math.min(100, appCpuCores / cores), appCpuCores, appMem, procs,
        freeMem: os.freemem(), totalMem: os.totalmem(), gpu: gpuFresh ? gpu.util : null, gpuSource: gpuFresh ? gpu.source : '', mainLag, disk: diskFree,
        cpuPerf: cpuPerf.v != null && Date.now() - cpuPerf.at < 10000 ? cpuPerf.v : null,
        onBattery: power.onBattery, thermal: power.thermal, uptime: Math.round(process.uptime()), platform: process.platform });
      mainLag = 0;
    } catch (err) { log('stats error', friendly(err)); }
  }, 1000);
}
if (process.env.SHOW_PLAYER_SELFTEST_GPU) { // used by the test: parse a sample of the Windows counter output
  const head = '"(PDH-CSV 4.0)","\\\\PC\\GPU Engine(pid_10_luid_0x0_0x1_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_22_luid_0x0_0x1_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_22_luid_0x0_0x1_phys_0_eng_3_engtype_VideoDecode)\\Utilization Percentage"';
  ipcMain.handle('selftest:gpu', () => parseGpuRow('"11/22/2026 12:00:00.000","12.500000","30.250000","8.000000"', parseGpuHeader(head)));
}

/* ---------- WordPress status sender ----------
   Keeps only the newest program and status, sends them one at a time with a short timeout,
   and backs off when the site can't be reached. The page never waits for any of this. */
const wp = { chatAfter: 0, cfg: null, program: null, status: null, busy: false, fails: 0, nextTry: 0, lastOk: 0, lastError: '', latency: 0 };
function wpReport() { if (win && !win.isDestroyed()) win.webContents.send('wp:state', { configured: !!(wp.cfg && wp.cfg.url), lastOk: wp.lastOk, fails: wp.fails, error: wp.lastError, latency: wp.latency }); }
async function wpRequest(method, route, body, timeout = 5000) {
  const base = wp.cfg.url.replace(/\/+$/, '');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const t0 = Date.now();
  try {
    const res = await net.fetch(`${base}/wp-json/recital-live/v1${route}`, { method, signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'X-Recital-Key': wp.cfg.key || '' }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    if (!res.ok) throw new Error(res.status === 403 ? 'The site refused the desktop key. Paste the connection code again.' : res.status === 404 ? 'The site has no show with that name, or Recital Live isn\'t installed.' : `The site answered ${res.status}.`);
    wp.latency = Date.now() - t0;
    return json;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The site took too long to answer.');
    throw err;
  } finally { clearTimeout(timer); }
}
async function wpPump() {
  if (wp.busy || !wp.cfg || !wp.cfg.url || !wp.cfg.show || Date.now() < wp.nextTry) return;
  const kind = wp.program ? 'program' : wp.status ? 'status' : null;
  if (!kind) return;
  const body = wp[kind]; wp[kind] = null; wp.busy = true;
  try {
    // Crew chat rides on the status reply: tell the site the newest message we have, get back anything newer.
    const reply = await wpRequest('POST', `/shows/${encodeURIComponent(wp.cfg.show)}/${kind}`, kind === 'status' ? { ...body, chat_after: wp.chatAfter } : body);
    wp.fails = 0; wp.lastOk = Date.now(); wp.lastError = '';
    if (kind === 'status' && reply) wpChatIn(reply.chat, reply.chat_on);
    // The website's playlist version rides on the same reply: the page offers new changes when it moves on.
    if (reply && typeof reply.playlist_rev === 'number' && win && !win.isDestroyed()) win.webContents.send('pl:rev', { url: wp.cfg.url, show: wp.cfg.show, rev: reply.playlist_rev });
  } catch (err) {
    if (!wp[kind]) wp[kind] = body; // retry the same data unless newer data arrived
    wp.fails++; wp.lastError = friendly(err);
    wp.nextTry = Date.now() + Math.min(15000, 1000 * 2 ** Math.min(4, wp.fails));
    if (wp.fails === 1 || wp.fails % 10 === 0) log('wordpress send failed', wp.lastError);
  } finally { wp.busy = false; wpReport(); }
}
setInterval(wpPump, 250);
function wpChatIn(list, on) {
  const fresh = (Array.isArray(list) ? list : []).filter(m => m && typeof m.id === 'number' && m.id > wp.chatAfter);
  if (fresh.length) wp.chatAfter = Math.max(...fresh.map(m => m.id));
  if (win && !win.isDestroyed()) win.webContents.send('wp:chat', { on: !!on, messages: fresh });
}
ipcMain.handle('wp:chat-send', async (_e, payload) => {
  if (!wp.cfg || !wp.cfg.url) return { ok: false, error: 'Phones are off. Turn them on in Settings → Phones.' };
  try {
    const r = await wpRequest('POST', `/shows/${encodeURIComponent(wp.cfg.show)}/chat`, payload);
    if (payload.clear) { wp.chatAfter = Date.now(); return { ok: true }; }
    if (r && r.message) wpChatIn([r.message], true);
    return { ok: true };
  } catch (err) { return { ok: false, error: /refused the desktop key/.test(friendly(err)) ? 'Chat needs a crew code on the show (set one in WordPress under Recital Live).' : friendly(err) }; }
});
ipcMain.handle('wp:configure', (_e, cfg) => { const same = wp.cfg && cfg && wp.cfg.url === cfg.url && wp.cfg.show === cfg.show; if (!same) wp.chatAfter = 0; wp.cfg = cfg && cfg.url ? cfg : null; wp.fails = 0; wp.nextTry = 0; wp.lastError = ''; wpReport(); return true; });
ipcMain.on('wp:program', (_e, p) => { wp.program = p; });
ipcMain.on('wp:status', (_e, s) => { wp.status = s; });
ipcMain.handle('wp:test', async (_e, cfg) => {
  const saved = wp.cfg; wp.cfg = cfg;
  try {
    const ping = await wpRequest('GET', '/ping');
    if (!ping || ping.plugin !== 'recital-live') throw new Error('The site answered, but Recital Live isn\'t installed or active.');
    await wpRequest('POST', `/shows/${encodeURIComponent(cfg.show)}/status`, { state: 'idle', sent_at: Date.now(), message: 'Connected from the desk' });
    return { ok: true, version: ping.version, latency: wp.latency };
  } catch (err) { return { ok: false, error: friendly(err) }; }
  finally { wp.cfg = saved; }
});

/* ---------- Show from the website (Recital Live playlist) ----------
   The studio builds the show in WordPress and publishes it. The desk reads the published playlist with the
   show's desktop key and downloads the music from the site's Media Library into the show folder, resuming
   broken downloads and checking each file's SHA-256. Files already in the folder with the same fingerprint are
   reused. Nothing here changes the show; the page decides what to apply. */
const plDl = { cancel: false, busy: false };
async function plRequest(cfg, method, route, body, timeout = 15000) {
  const base = String(cfg.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error("That doesn't look like a connection code.");
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await net.fetch(`${base}/wp-json/recital-live/v1/shows/${encodeURIComponent(cfg.show)}${route}`, { method, signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'X-Recital-Key': cfg.key || '' }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, json };
  } catch (err) { throw new Error(err.name === 'AbortError' ? 'The website took too long to answer.' : `Couldn't reach the website (${friendly(err)}).`); }
  finally { clearTimeout(timer); }
}
const plWhy = (r, what) => r.status === 403 ? 'The website refused the desktop key. Copy the connection code from the show in WordPress again.'
  : r.status === 404 ? (r.json && r.json.code === 'recital_no_playlist' ? 'This show has no playlist on the website yet. In WordPress, add songs to the show and click "Publish to the show player".' : 'The website has no show with that name, or Recital Live isn\'t installed or is too old (version 0.4 or newer is needed).')
  : (r.json && r.json.message) || `The website answered ${r.status} ${what}.`;
ipcMain.handle('pl:get', async (_e, { cfg, have }) => {
  try {
    const r = await plRequest(cfg, 'GET', '/playlist' + (have ? `?have=${+have}` : ''));
    if (r.status !== 200 || !r.json || r.json.v !== 1) return { ok: false, error: r.status === 200 ? 'The website sent a playlist this version of the app doesn\'t understand. Update the app.' : plWhy(r, 'to the playlist') };
    return { ok: true, doc: r.json };
  } catch (err) { return { ok: false, error: friendly(err) }; }
});
ipcMain.handle('pl:cues', async (_e, { cfg, rev, items }) => {
  try {
    const r = await plRequest(cfg, 'POST', '/playlist/cues', { rev, items });
    if (r.status === 409) return { ok: false, stale: true, rev: r.json && r.json.rev, error: 'The website has newer changes. Review them first, then send the cues.' };
    if (r.status !== 200) return { ok: false, error: plWhy(r, 'to the cues') };
    return { ok: true, ...r.json };
  } catch (err) { return { ok: false, error: friendly(err) }; }
});
const plSafe = s => String(s || 'Recital').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Recital';
// Where a new show from the website goes: Documents/Recital Shows/<show name>, or a folder the user picks.
ipcMain.handle('pl:folder', async (_e, { name, pick }) => {
  let folder = path.join(app.getPath('documents'), 'Recital Shows', plSafe(name));
  if (process.env.SHOW_PLAYER_PL_DIR) folder = path.join(process.env.SHOW_PLAYER_PL_DIR, plSafe(name));
  if (pick) {
    const r = await dialog.showOpenDialog(win, { title: 'Choose where to keep the show and its music', defaultPath: path.dirname(folder), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return null;
    folder = path.join(r.filePaths[0], plSafe(name));
  }
  let showPath = path.join(folder, plSafe(name) + '.' + SHOW_EXT);
  return { folder, showPath, exists: fs.existsSync(showPath) };
});
// A copy of the show before website changes are applied, next to the show file.
ipcMain.handle('show:backup', async (_e, { filePath, show, label }) => {
  const dir = filePath ? path.dirname(filePath) : path.join(app.getPath('documents'), 'Recital Shows');
  await fs.promises.mkdir(dir, { recursive: true });
  const base = filePath ? path.basename(filePath, '.' + SHOW_EXT) : plSafe(show.name);
  const file = path.join(dir, `${base} (${plSafe(label)}).${SHOW_EXT}`);
  const rel = t => t && t.path ? { ...t, rel: path.relative(dir, t.path).split(path.sep).join('/') } : t;
  const out = { ...show, tracks: (show.tracks || []).map(rel), filler: (show.filler || []).map(rel), hotCues: (show.hotCues || []).map(rel) };
  await writeAtomic(file, JSON.stringify({ app: 'recital-show-player', format: FORMAT, saved: new Date().toISOString(), show: out }, null, 1));
  log('show backup', file);
  return { path: file };
});
const sha256File = file => new Promise((resolve, reject) => {
  const h = require('crypto').createHash('sha256');
  fs.createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
});
async function plFetchFile(f, part, onBytes) {
  let have = 0; try { have = (await fs.promises.stat(part)).size; } catch (_) {}
  if (have > f.size) { await fs.promises.rm(part, { force: true }); have = 0; }
  if (have === f.size && f.size > 0) return;
  const ctl = new AbortController(); let idle = setTimeout(() => ctl.abort(), 30000);
  const poke = () => { clearTimeout(idle); idle = setTimeout(() => ctl.abort(), 30000); };
  try {
    const res = await net.fetch(f.url, { signal: ctl.signal, headers: have ? { Range: `bytes=${have}-` } : {}, cache: 'no-store' });
    if (res.status === 416) { await fs.promises.rm(part, { force: true }); throw new Error('the file on the website changed size'); }
    if (res.status !== 200 && res.status !== 206) throw new Error(`the website answered ${res.status}`);
    if (res.status === 200 && have) { have = 0; } // the server ignored the range: start again
    onBytes(have, true);
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    const done = new Promise((ok, bad) => { out.on('finish', ok); out.on('error', bad); });
    const reader = res.body.getReader();
    try {
      for (;;) {
        if (plDl.cancel) { ctl.abort(); throw new Error('cancelled'); }
        const { done: end, value } = await reader.read();
        if (end) break;
        poke();
        if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
        onBytes(value.length, false);
      }
    } finally { out.end(); await done; }
  } catch (err) {
    if (err.name === 'AbortError' && !plDl.cancel) throw new Error('the download stalled');
    throw err;
  } finally { clearTimeout(idle); }
}
ipcMain.handle('pl:cancel', () => { plDl.cancel = true; return true; });
ipcMain.handle('pl:download', async (_e, { folder, files }) => {
  if (plDl.busy) return { ok: false, error: 'A download is already running.' };
  plDl.busy = true; plDl.cancel = false;
  const media = path.join(folder, 'Music');
  const out = {}, errors = [];
  const list = (files || []).filter(f => f && /^https?:\/\//i.test(f.url) && /^[0-9a-f]{64}$/.test(f.sha256));
  const totalBytes = list.reduce((a, f) => a + (+f.size || 0), 0);
  let doneBytes = 0, doneFiles = 0, lastSent = 0, current = '';
  const progress = force => {
    if (!force && Date.now() - lastSent < 150) return; lastSent = Date.now();
    if (win && !win.isDestroyed()) win.webContents.send('pl:progress', { done: doneFiles, total: list.length, bytes: doneBytes, totalBytes, name: current });
  };
  try {
    await fs.promises.mkdir(media, { recursive: true });
    const idxFile = path.join(media, '.fingerprints.json');
    let index = {}; try { index = JSON.parse(await fs.promises.readFile(idxFile, 'utf8')) || {}; } catch (_) {}
    const taken = new Set(Object.values(index));
    for (const f of list) {
      if (plDl.cancel) break;
      current = f.name; progress(true);
      // Already here (same fingerprint)? Reuse it.
      const known = index[f.sha256] && path.join(media, index[f.sha256]);
      if (known) {
        try { const st = await fs.promises.stat(known); if (st.size === f.size) { out[f.id] = known; doneBytes += f.size; doneFiles++; continue; } } catch (_) {}
      }
      let name = plSafe(f.name).replace(/^\.+/, '') || `file-${f.id}`;
      const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
      for (let i = 1; ; i++) {
        const p = path.join(media, name);
        if (!fs.existsSync(p) && !taken.has(name)) break;
        // Same name, same file (copied in by hand earlier)? Reuse it.
        if (fs.existsSync(p)) { try { if ((await fs.promises.stat(p)).size === f.size && await sha256File(p) === f.sha256) break; } catch (_) {} }
        name = `${stem}-${i}${ext}`;
      }
      const target = path.join(media, name), part = target + '.part';
      if (fs.existsSync(target)) { index[f.sha256] = name; taken.add(name); out[f.id] = target; doneBytes += f.size; doneFiles++; continue; }
      const startBytes = doneBytes;
      let got = 0, ok = false, lastErr = '';
      for (let attempt = 0; attempt < 4 && !ok && !plDl.cancel; attempt++) {
        try {
          await plFetchFile(f, part, (n, reset) => { if (reset) got = n; else got += n; doneBytes = startBytes + got; progress(false); });
          const st = await fs.promises.stat(part);
          if (st.size !== f.size) { lastErr = 'it arrived incomplete'; continue; }
          if (await sha256File(part) !== f.sha256) { lastErr = "its fingerprint didn't match (it may have been damaged on the way)"; await fs.promises.rm(part, { force: true }); continue; }
          await fs.promises.rename(part, target);
          ok = true;
        } catch (err) {
          lastErr = friendly(err);
          if (plDl.cancel) break;
          await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
        }
      }
      if (ok) { index[f.sha256] = name; taken.add(name); out[f.id] = target; doneFiles++; doneBytes = startBytes + f.size; }
      else if (!plDl.cancel) { errors.push({ id: f.id, name: f.name, error: lastErr }); doneBytes = startBytes; log('website download failed', f.name, lastErr); }
      progress(true);
    }
    await writeAtomic(idxFile, JSON.stringify(index, null, 1));
    log('website download', { files: doneFiles, of: list.length, errors: errors.length, cancelled: plDl.cancel });
    return { ok: !errors.length && !plDl.cancel, cancelled: plDl.cancel, files: out, errors };
  } catch (err) {
    return { ok: false, error: friendly(err), files: out, errors };
  } finally { plDl.busy = false; }
});

/* ---------- live streaming ----------
   The page records the show's sound and a picture (the video, or a title card) and sends the recording
   here in small pieces. ffmpeg turns it into a live stream (H.264 + AAC over RTMP) for StreamingIdiot or
   any service that takes an RTMP address. ffmpeg runs at low priority, so streaming can never starve the
   show, and if the connection drops the page starts it again. */
function ffmpegPath() {
  try {
    let p = require('ffmpeg-static');
    if (p && app.isPackaged) p = p.replace('app.asar', 'app.asar.unpacked');
    if (p && fs.existsSync(p)) return p;
  } catch (_) { /* not bundled */ }
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}
const stream = { proc: null, gen: 0, startedAt: 0, bytes: 0, lastStats: '', queued: 0, wanted: false, error: '', audio: null, encoder: 'libx264', health: null, quality: '720' };
// Video encoders. The graphics chip's own encoder (Intel Quick Sync, NVIDIA NVENC, AMD AMF, Apple VideoToolbox)
// takes the heavy work of compressing the stream off the processor. Each is tried with a one-second test
// encode before it is offered; the processor (x264) always works and is the fallback.
const ENCODERS = { direct: 'Direct H.264 (compressed once, in the app)', h264_nvenc: 'NVIDIA graphics (NVENC)', h264_qsv: 'Intel Quick Sync', h264_amf: 'AMD graphics (AMF)', h264_videotoolbox: 'Apple VideoToolbox', libx264: 'Processor (x264)' };
const QUALITY = { 1080: { size: '1920:1080', kbps: 4500 }, 720: { size: '1280:720', kbps: 2500 }, 480: { size: '854:480', kbps: 1200 } };
function encoderArgs(enc, kbps) {
  if (enc === 'direct') return ['-c:v', 'copy']; // the page already sends H.264 at the right size: pass it straight through
  const rate = ['-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`, '-g', '60'];
  switch (enc) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll', '-rc', 'cbr', '-bf', '0', '-pix_fmt', 'yuv420p', ...rate];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-look_ahead', '0', '-pix_fmt', 'nv12', ...rate];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-usage', 'lowlatency', '-rc', 'cbr', '-pix_fmt', 'nv12', ...rate];
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-realtime', '1', '-allow_sw', '0', '-pix_fmt', 'nv12', ...rate];
    default: return ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-keyint_min', '60', '-sc_threshold', '0', ...rate];
  }
}
const CANDIDATES = { win32: ['h264_nvenc', 'h264_qsv', 'h264_amf'], darwin: ['h264_videotoolbox'], linux: ['h264_nvenc', 'h264_qsv'] };
let encoderProbe = null;
function probeEncoder(enc) {
  return new Promise(resolve => {
    let p, err = '';
    const args = ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-frames:v', '30', ...encoderArgs(enc, 2500), '-f', 'null', '-'];
    try { p = spawn(ffmpegPath(), args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (_) { return resolve(false); }
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) {}
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} }, 15000);
    p.stderr.on('data', d => { if (err.length < 4000) err += d; });
    p.on('error', () => { clearTimeout(timer); resolve(false); });
    p.on('close', code => { clearTimeout(timer); if (code !== 0) log('encoder not available', enc, err.trim().split('\n').pop()); resolve(code === 0); });
  });
}
function probeEncoders(force) {
  if (encoderProbe && !force) return encoderProbe;
  return (encoderProbe = (async () => {
    const found = [];
    for (const enc of CANDIDATES[process.platform] || []) if (await probeEncoder(enc)) found.push(enc);
    found.push('libx264');
    log('stream encoders', found.join(', '));
    return { list: found.map(id => ({ id, name: ENCODERS[id] })), best: found[0], names: ENCODERS };
  })());
}
ipcMain.handle('stream:encoders', (_e, force) => probeEncoders(!!force));
// Reads ffmpeg's progress line: frames per second, bitrate, dropped frames and speed (1.00x = keeping up).
function parseStreamStats(txt) {
  const num = re => { const m = re.exec(txt); return m ? parseFloat(m[1]) : null; };
  const speed = num(/speed=\s*([\d.]+)x/), frame = num(/frame=\s*(\d+)/);
  if (speed == null && frame == null) return null;
  const tm = /time=\s*(\d+):(\d+):([\d.]+)/.exec(txt), t = tm ? +tm[1] * 3600 + +tm[2] * 60 + +tm[3] : null;
  // Passing the picture straight through (direct), ffmpeg reports no frames; the page counts them instead.
  return { frame, fps: num(/fps=\s*([\d.]+)/), kbps: num(/bitrate=\s*([\d.]+)kbits/), drop: num(/drop=\s*(\d+)/) || 0, dup: num(/dup=\s*(\d+)/) || 0, speed, t };
}
// Sound goes to ffmpeg over its own local connection as raw samples, separate from the picture (which comes on stdin),
// so a busy moment drawing or compressing the picture can never drop or click the sound.
function audioPipe() {
  const a = { server: null, sock: null, pending: [], pendingBytes: 0, port: 0 };
  a.server = nodeNet.createServer(sock => {
    if (a.sock) { sock.destroy(); return; }
    a.sock = sock; sock.setNoDelay(true);
    sock.on('error', err => log('stream audio connection error', friendly(err)));
    for (const b of a.pending) sock.write(b);
    a.pending = []; a.pendingBytes = 0;
  });
  a.server.on('error', err => log('stream audio server error', friendly(err)));
  return new Promise(res => a.server.listen(0, '127.0.0.1', () => { a.port = a.server.address().port; res(a); }));
}
function closeAudioPipe(a) { if (!a) return; try { a.sock && a.sock.end(); } catch (_) {} try { a.server.close(); } catch (_) {} }
function streamReport(extra = {}) {
  if (win && !win.isDestroyed()) win.webContents.send('stream:state', { gen: stream.gen, live: !!stream.proc, startedAt: stream.startedAt, bytes: stream.bytes, stats: stream.lastStats, error: stream.error, queued: stream.queued, encoder: stream.encoder, encoderName: ENCODERS[stream.encoder] || stream.encoder, health: stream.health, quality: stream.quality, dry: !!stream.dry, ...extra });
}
// What kind of video is in a file (h264, hevc, vp9, av1 …), read from the file's header with the bundled ffmpeg.
function videoCodecOf(file) {
  return new Promise(resolve => {
    let err = '';
    let p;
    try { p = spawn(ffmpegPath(), ['-hide_banner', '-i', file], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (_) { return resolve(null); }
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} }, 8000);
    p.stderr.on('data', d => { if (err.length < 200000) err += d; });
    p.on('error', () => { clearTimeout(timer); resolve(null); });
    p.on('close', () => {
      clearTimeout(timer);
      const line = err.split('\n').find(l => /Stream #.*Video:/.test(l) && !/attached pic/.test(l)); // cover art isn't video
      const m = line && /Video:\s*([a-z0-9_]+)/i.exec(line);
      resolve(m ? m[1].toLowerCase() : (/Stream #/.test(err) ? 'none' : null));
    });
  });
}
ipcMain.handle('video:codec', async (_e, files) => { const out = {}; for (const f of files || []) out[f] = await videoCodecOf(f); return out; });
// Makes an H.264 copy of a video this computer can't play, next to the original. Low priority; one at a time.
let converting = null;
ipcMain.handle('video:convert', (_e, { src, duration }) => new Promise(resolve => {
  if (converting) return resolve({ ok: false, error: 'Another video is being converted.' });
  const dest = path.join(path.dirname(src), path.basename(src, path.extname(src)) + ' (H.264).mp4');
  const args = ['-hide_banner', '-loglevel', 'error', '-stats', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', dest];
  let last = '';
  try {
    const p = converting = spawn(ffmpegPath(), args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) {}
    p.stderr.on('data', d => {
      const txt = d.toString(); const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(txt);
      if (m && win && !win.isDestroyed()) win.webContents.send('video:convert-progress', { src, done: +m[1] * 3600 + +m[2] * 60 + +m[3], duration });
      else if (txt.trim() && !m) last = txt.trim().split('\n').pop().slice(0, 200);
    });
    p.on('error', err => { converting = null; resolve({ ok: false, error: /ENOENT/.test(String(err)) ? 'ffmpeg, which converting needs, could not be found.' : friendly(err) }); });
    p.on('close', async code => {
      converting = null;
      if (code === 0 && fs.existsSync(dest)) { log('converted to H.264', dest); resolve({ ok: true, info: await mediaInfo(dest) }); }
      else { fs.promises.unlink(dest).catch(() => {}); log('convert failed', src, last); resolve({ ok: false, error: last || 'The video could not be converted.' }); }
    });
  } catch (err) { converting = null; resolve({ ok: false, error: friendly(err) }); }
}));
app.on('before-quit', () => { try { if (converting) converting.kill('SIGKILL'); } catch (_) {} });
let ffmpegCheck = null;
ipcMain.handle('stream:check', () => {
  if (ffmpegCheck && ffmpegCheck.ok) return ffmpegCheck;
  return new Promise(resolve => {
    try {
      require('child_process').execFile(ffmpegPath(), ['-hide_banner', '-version'], { timeout: 8000, windowsHide: true }, (err, out) => {
        ffmpegCheck = err ? { ok: false, error: 'ffmpeg, which streaming needs, could not be found.' } : { ok: true, version: (String(out).split('\n')[0] || '').slice(0, 80) };
        resolve(ffmpegCheck);
      });
    } catch (_) { resolve({ ok: false, error: 'ffmpeg, which streaming needs, could not be found.' }); }
  });
});
ipcMain.handle('stream:start', async (_e, cfg) => {
  if (stream.proc) return { ok: true, gen: stream.gen };
  // A dry run (the dress rehearsal test) does all the work of streaming but sends the result nowhere.
  const dry = !!cfg.dry;
  const target = dry ? '' : process.env.SHOW_PLAYER_STREAM_OUT || (String(cfg.url || '').replace(/\/+$/, '') + (cfg.key ? '/' + cfg.key : ''));
  if (!dry && !process.env.SHOW_PLAYER_STREAM_OUT && !/^rtmps?:\/\//i.test(target)) return { ok: false, error: 'The stream address must start with rtmp:// or rtmps://' };
  const quality = QUALITY[cfg.quality] ? String(cfg.quality) : '720';
  const { kbps, size } = QUALITY[quality];
  const encoder = ENCODERS[cfg.encoder] ? cfg.encoder : 'libx264';
  const rate = Math.round(+cfg.audioRate || 48000);
  const audio = await audioPipe();
  const args = ['-hide_banner', '-loglevel', 'error', '-stats', '-y',
    '-thread_queue_size', '512', '-fflags', '+genpts', '-i', 'pipe:0',
    '-thread_queue_size', '4096', '-f', 's16le', '-ar', String(rate), '-ac', '2', '-i', `tcp://127.0.0.1:${audio.port}`,
    '-map', '0:v:0', '-map', '1:a:0', '-af', 'aresample=async=1000:first_pts=0',
    ...(encoder === 'direct' ? [] : ['-vf', `scale=${size}:force_original_aspect_ratio=decrease,pad=${size}:(ow-iw)/2:(oh-ih)/2,fps=30`]),
    ...encoderArgs(encoder, kbps),
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', ...(dry ? ['-f', 'null', '-'] : ['-f', 'flv', target])];
  try {
    const proc = spawn(ffmpegPath(), args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) {}
    const gen = ++stream.gen;
    closeAudioPipe(stream.audio); stream.audio = audio;
    stream.proc = proc; stream.startedAt = Date.now(); stream.bytes = 0; stream.queued = 0; stream.error = ''; stream.wanted = true;
    stream.encoder = encoder; stream.quality = quality; stream.dry = dry; stream.health = null; stream.lastStats = '';
    proc.stdin.on('error', err => log('stream input error', friendly(err)));
    proc.stderr.on('data', d => {
      if (gen !== stream.gen) return; // an ffmpeg that's been stopped: its last words don't describe the new one
      const txt = d.toString();
      // Progress lines ("frame=… bitrate=… speed=…"; with the picture passed straight through there's no frame=) are
      // statistics, not errors: only other lines are kept as the stream's error and written to the log.
      const m = /bitrate=\s*([\d.]+\S*|N\/A).*?speed=\s*([\d.]+x)/.exec(txt);
      const hs = parseStreamStats(txt);
      if (hs) stream.health = hs;
      if (m) stream.lastStats = `${m[1]} · ${m[2]}`;
      const other = txt.split(/[\r\n]+/).map(l => l.trim()).filter(l => l && !/^(frame|size)=|speed=\s*[\d.]+x/.test(l));
      if (other.length) { stream.error = other[other.length - 1].slice(0, 200); log('stream', stream.error); }
    });
    proc.on('error', err => {
      stream.error = /ENOENT/.test(String(err)) ? 'ffmpeg, which streaming needs, could not be found.' : friendly(err); log('stream failed to start', stream.error);
      if (stream.proc === proc) { stream.proc = null; closeAudioPipe(stream.audio); stream.audio = null; if (gen === stream.gen) streamReport({ ended: true, code: -1, gen }); }
    });
    proc.on('exit', (code, signal) => {
      log('stream ended', { code, signal });
      if (stream.proc === proc) { stream.proc = null; closeAudioPipe(stream.audio); stream.audio = null; }
      // A graphics-chip encoder that fails in its first seconds is reported, so the page can fall back to the processor.
      const early = Date.now() - stream.startedAt < 8000 && !(stream.health && (stream.health.frame > 30 || stream.health.t > 1));
      if (gen === stream.gen) streamReport({ ended: true, code, gen, encoderFailed: early && encoder !== 'libx264' && code !== 0 ? encoder : '' });
    });
    log('stream started', dry ? 'dry run' : process.env.SHOW_PLAYER_STREAM_OUT ? 'test file' : target.replace(/\/[^/]*$/, '/•••'), `${quality}p`, encoder);
    streamReport();
    return { ok: true, gen };
  } catch (err) { closeAudioPipe(audio); return { ok: false, error: friendly(err) }; }
});
ipcMain.on('stream:data', (_e, buf) => {
  const p = stream.proc; if (!p || !p.stdin.writable) return;
  const b = Buffer.from(buf);
  stream.bytes += b.length;
  stream.queued = p.stdin.writableLength;
  // If ffmpeg (or the internet connection) can't keep up, stop rather than let memory grow. The page restarts it.
  if (p.stdin.writableLength > 64 * 1024 * 1024) { log('stream backed up; restarting'); stream.error = 'The connection is too slow for this quality.'; p.kill('SIGKILL'); return; }
  p.stdin.write(b);
});
ipcMain.on('stream:pcm', (_e, buf) => {
  const a = stream.audio; if (!a || !stream.proc) return;
  const b = Buffer.from(buf);
  if (a.sock && a.sock.writable) {
    if (a.sock.writableLength > 8 * 1024 * 1024) { log('stream audio backed up; restarting'); stream.error = 'The connection is too slow for this quality.'; stream.proc.kill('SIGKILL'); return; }
    a.sock.write(b);
  } else if (a.pendingBytes < 4 * 1024 * 1024) { a.pending.push(b); a.pendingBytes += b.length; } // until ffmpeg connects (about a second)
});
ipcMain.handle('stream:stop', () => {
  stream.wanted = false;
  const p = stream.proc; if (!p) return true;
  stream.proc = null; stream.gen++; // anything this ffmpeg says from now on is ignored
  const a = stream.audio; stream.audio = null;
  try { p.stdin.end(); } catch (_) {}
  closeAudioPipe(a);
  setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} }, 4000);
  streamReport();
  return true;
});
setInterval(() => { if (stream.proc) streamReport(); }, 1000);
app.on('before-quit', () => { if (stream.proc) { try { stream.proc.kill('SIGKILL'); } catch (_) {} } });

/* ---------- internet check for streaming ----------
   Upload speed: a few seconds of random data posted to a speed-test server (nothing about the show or the
   computer is sent). Reach: how long it takes to open a connection to the stream service's own server. */
const SPEEDTEST_URL = process.env.SHOW_PLAYER_SPEEDTEST_URL || 'https://speed.cloudflare.com/__up';
function reachHost(url) {
  return new Promise(resolve => {
    let host, port;
    try { const u = new URL(url); host = u.hostname; port = +u.port || (/^rtmps:/i.test(url) ? 443 : 1935); } catch (_) { return resolve({ ok: false, error: 'The stream address is not valid.' }); }
    const t0 = Date.now();
    const sock = nodeNet.connect({ host, port });
    const done = r => { try { sock.destroy(); } catch (_) {} resolve(r); };
    sock.setTimeout(5000, () => done({ ok: false, host, error: `No answer from ${host}.` }));
    sock.on('connect', () => done({ ok: true, host, ms: Date.now() - t0 }));
    sock.on('error', err => done({ ok: false, host, error: /ENOTFOUND|EAI_AGAIN/.test(err.code) ? `${host} can't be found (is the internet connected?).` : `Can't connect to ${host} (${err.code || friendly(err)}).` }));
  });
}
ipcMain.handle('net:speedtest', async (_e, { url } = {}) => {
  const out = { reach: url ? await reachHost(url) : null, upMbps: null, error: '' };
  try {
    const chunk = require('crypto').randomBytes(2 * 1024 * 1024);
    const post = async b => { const r = await net.fetch(SPEEDTEST_URL, { method: 'POST', body: b, headers: { 'Content-Type': 'application/octet-stream' } }); await r.arrayBuffer().catch(() => {}); if (!r.ok) throw new Error(`HTTP ${r.status}`); };
    await post(chunk.subarray(0, 256 * 1024)); // opens the connection
    let bytes = 0; const t0 = Date.now();
    while (Date.now() - t0 < 6000 && bytes < 40 * 1024 * 1024) { await post(chunk); bytes += chunk.length; }
    const sec = (Date.now() - t0) / 1000;
    out.upMbps = Math.round(bytes * 8 / sec / 1e5) / 10;
  } catch (err) { out.error = `The speed test server couldn't be reached (${friendly(err)}).`; }
  log('speed test', { up: out.upMbps, reach: out.reach && (out.reach.ok ? out.reach.ms + ' ms' : out.reach.error), error: out.error });
  return out;
});

/* ---------- "show mode" computer checks ----------
   Settings that can spoil a show: a power-saving mode, Windows waiting to restart for an update, notifications
   popping up. Read from the system's own settings (quick, nothing is changed). */
const run = (cmd, args, timeout = 6000) => new Promise(resolve => {
  try { require('child_process').execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => resolve(err && !stdout ? { code: err.code || 1, out: '' } : { code: 0, out: String(stdout) })); }
  catch (_) { resolve({ code: 1, out: '' }); }
});
const PLANS = { 'a1841308-3541-4fab-bc81-f71556f20b4a': 'Power saver', '381b4222-f694-41f0-9685-ff5bb260df2e': 'Balanced', '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c': 'High performance', 'e9a42b02-d5df-448d-aa00-03f14749eb61': 'Ultimate performance' };
const MODES = { '961cc777-2547-4f9d-8174-7d86181b8a7a': 'Best power efficiency', '00000000-0000-0000-0000-000000000000': 'Balanced', '3af9b8d9-7c97-431d-ad78-34a8bfea439f': 'Better performance', 'ded574b5-45a0-4f42-8737-46345c09c238': 'Best performance' };
ipcMain.handle('system:showcheck', async () => {
  const r = { platform: process.platform, plan: null, mode: null, updateRestart: null, notifications: null, lowPower: null, speedLimit: null, cpuPerf: cpuPerf.v };
  if (process.platform === 'win32') {
    const reg = (key, value) => run('reg', ['query', key, ...(value ? ['/v', value] : [])]);
    const plan = await run('powercfg', ['/getactivescheme']);
    const pg = /([0-9a-f]{8}-[0-9a-f-]{27})/i.exec(plan.out);
    if (pg) r.plan = PLANS[pg[1].toLowerCase()] || ((/\(([^)]+)\)/.exec(plan.out) || [])[1] || 'Custom');
    const onBat = power.onBattery;
    const mode = await reg('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes', onBat ? 'ActiveOverlayDcPowerScheme' : 'ActiveOverlayAcPowerScheme');
    const mg = /([0-9a-f]{8}-[0-9a-f-]{27})/i.exec(mode.out);
    r.mode = mg ? (MODES[mg[1].toLowerCase()] || null) : (mode.code === 0 ? 'Balanced' : null);
    const k1 = await reg('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired');
    const k2 = await reg('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending');
    r.updateRestart = k1.code === 0 || k2.code === 0;
    const toast = await reg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings', 'NOC_GLOBAL_SETTING_TOASTS_ENABLED');
    const tv = /REG_DWORD\s+0x([0-9a-f]+)/i.exec(toast.out);
    r.notifications = tv ? (parseInt(tv[1], 16) === 0 ? 'off' : 'on') : 'on';
  } else if (process.platform === 'darwin') {
    const pm = await run('pmset', ['-g']);
    const lp = /lowpowermode\s+(\d)/.exec(pm.out); if (lp) r.lowPower = lp[1] === '1';
    const th = await run('pmset', ['-g', 'therm']);
    const sl = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(th.out); if (sl) r.speedLimit = +sl[1];
  }
  return r;
});
// How fast the drive holding the show's files is: writes 32 MB next to the media (forced onto the disk), then
// deletes it. Only run from preflight, never while music plays.
ipcMain.handle('drive:speed', async (_e, folders) => {
  const out = [];
  for (const dir of [...new Set(folders || [])].slice(0, 3)) {
    const file = path.join(dir, `.showplayer-speedtest-${process.pid}.tmp`);
    let fh = null;
    try {
      const block = Buffer.alloc(1024 * 1024, 7), total = 32;
      fh = await fs.promises.open(file, 'w');
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < total; i++) await fh.write(block, 0, block.length);
      await fh.sync();
      const sec = Number(process.hrtime.bigint() - t0) / 1e9;
      out.push({ dir, mbps: Math.round(total / Math.max(sec, 0.001)) });
    } catch (err) { out.push({ dir, error: friendly(err) }); }
    finally { if (fh) await fh.close().catch(() => {}); fs.promises.unlink(file).catch(() => {}); }
  }
  return out;
});

// ---------- Stream Deck: a control server for the Recital Show Player Stream Deck plugin ----------
// Elgato's Stream Deck app runs our plugin (show-player/streamdeck). The plugin reads the show's state here as a
// stream of events and sends key presses back. It's only for this computer: it listens on 127.0.0.1, and anything
// that looks like a web page (browsers always send an Origin header; the plugin never does) is turned away, so a
// website can't press GO.
const http = require('http');
const SD_PORT = +process.env.SHOW_PLAYER_SD_PORT || 39811;
const SD_ACTIONS = new Set(['go', 'fadenext', 'pause', 'restart', 'fadeout', 'stop', 'hot', 'lobby', 'lobbynext', 'master', 'cueprev', 'cuenext', 'cue']);
const sd = { server: null, clients: new Set(), state: null, err: '', ka: null };
function sdTell() { if (win && !win.isDestroyed()) win.webContents.send('sd:status', { on: !!sd.server, clients: sd.clients.size, err: sd.err, port: SD_PORT }); }
function sdBroadcast() { const msg = `data: ${JSON.stringify(sd.state)}\n\n`; for (const res of sd.clients) { try { res.write(msg); } catch (_) {} } }
function sdStart() {
  if (sd.server) return;
  sd.err = '';
  const server = http.createServer((req, res) => {
    if (req.headers.origin || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }
    if (req.method === 'GET' && req.url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(sd.state)}\n\n`);
      sd.clients.add(res); log('stream deck plugin connected', sd.clients.size); sdTell();
      req.on('close', () => { sd.clients.delete(res); log('stream deck plugin left', sd.clients.size); sdTell(); });
      return;
    }
    if (req.method === 'GET' && req.url === '/state') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(sd.state)); }
    if (req.method === 'POST' && req.url === '/action') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        let m = null; try { m = JSON.parse(body); } catch (_) {}
        if (!m || !SD_ACTIONS.has(m.action)) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('{"ok":false}'); }
        const arg = Number.isFinite(+m.arg) ? +m.arg : 0;
        if (win && !win.isDestroyed()) win.webContents.send('sd:action', { action: m.action, arg });
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  server.on('error', err => { sd.err = err.code === 'EADDRINUSE' ? `Port ${SD_PORT} is in use (is another copy of the app running?)` : String(err.message || err); log('stream deck server', sd.err); sd.server = null; sdTell(); });
  server.listen(SD_PORT, '127.0.0.1', () => { log('stream deck server on port', SD_PORT); sdTell(); });
  sd.server = server;
  sd.ka = setInterval(() => { for (const res of sd.clients) { try { res.write(': ka\n\n'); } catch (_) {} } }, 15000);
}
function sdStop() {
  if (!sd.server) return;
  for (const res of sd.clients) { try { res.end(); } catch (_) {} }
  sd.clients.clear(); clearInterval(sd.ka); sd.server.close(); sd.server = null; sdTell();
}
ipcMain.on('sd:enable', (_e, on) => { if (on) sdStart(); else sdStop(); sdTell(); });
ipcMain.on('sd:state', (_e, st) => { sd.state = st; sdBroadcast(); });
// "Install the Stream Deck plugin": zip the plugin folder as a .streamDeckPlugin file and open it, which hands it to
// Elgato's app to install.
ipcMain.handle('sd:install', async () => {
  try {
    const AdmZip = require('adm-zip'), id = 'com.streamingidiot.recitalshow.sdPlugin';
    const zip = new AdmZip(); zip.addLocalFolder(path.join(__dirname, 'streamdeck', id), id); zip.addLocalFile(path.join(__dirname, 'app', 'js', 'sdkeys.js'), id, 'keys.js'); // the key pictures, shared with the app
    const out = path.join(app.getPath('temp'), 'Recital Show Player.streamDeckPlugin');
    zip.writeZip(out);
    if (process.env.SHOW_PLAYER_NO_OPEN) return { ok: true, file: out };
    const err = await shell.openPath(out);
    if (err) { shell.showItemInFolder(out); return { ok: false, file: out, error: err }; }
    return { ok: true, file: out };
  } catch (err) { return { ok: false, error: String(err.message || err) }; }
});
