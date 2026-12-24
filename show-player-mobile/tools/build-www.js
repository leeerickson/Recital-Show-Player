#!/usr/bin/env node
// Builds www/ for the phone app from the desktop app's page (../show-player/app), so both run the same show code.
// What changes for the phone:
//   - phone/desk-phone.js stands in for the desktop bridge (preload.js) and is loaded first;
//   - phone/phone-ui.js and phone/phone.css lay the three desktop columns out as phone screens;
//   - music plays from blob: addresses (the phone's storage) instead of the desktop's show://media/ addresses.
// Each change checks that the desktop code still looks as expected, and stops the build if not, so a change in the
// desktop app can't quietly break the phone app.
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const src = path.resolve(root, '../show-player/app');
const out = path.join(root, 'www');
const pkg = require(path.join(root, 'package.json'));
const build = String(process.env.PHONE_BUILD || process.env.GITHUB_RUN_NUMBER || '0');

const fail = msg => { console.error('build-www: ' + msg); process.exit(1); };
const replaceOnce = (text, find, repl, what) => {
  const n = text.split(find).length - 1;
  if (n !== 1) fail(`${what}: expected the desktop code to contain this exactly once, found ${n}:\n  ${find}`);
  return text.replace(find, repl);
};

fs.rmSync(out, { recursive: true, force: true });
// Not needed on a phone: the desktop-only splash and projector "identify" pages.
const skip = new Set(['splash.html', 'identify.html', path.join('js', 'identify.js')]);
fs.cpSync(src, out, { recursive: true, filter: s => !skip.has(path.relative(src, s)) });
fs.cpSync(path.join(root, 'phone'), path.join(out, 'phone'), { recursive: true });
// Capacitor's runtime (no bundler: its ready-made browser build). Gives Capacitor.registerPlugin for the native
// plugins (keep awake, back button, files, browser).
const capJs = path.join(root, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js');
if (!fs.existsSync(capJs)) fail('run npm ci first (no node_modules/@capacitor/core)');
fs.copyFileSync(capJs, path.join(out, 'phone', 'capacitor.js'));

// app.js: play files from the phone's storage.
const appJs = path.join(out, 'js', 'app.js');
let app = fs.readFileSync(appJs, 'utf8');
app = replaceOnce(app, "const mediaUrl = p => 'show://media/' +", "const mediaUrl = p => desk.mediaUrl ? desk.mediaUrl(p) : 'show://media/' +", 'media addresses');
fs.writeFileSync(appJs, app);

// engine.js: a bigger sound buffer on Android. Chrome's 'playback' setting is only about 20 ms there, so any hiccup
// on the phone is a gap in the music (found in the SI Class Player); desk.latencyHint picks the size.
const engJs = path.join(out, 'js', 'engine.js');
fs.writeFileSync(engJs, replaceOnce(fs.readFileSync(engJs, 'utf8'), "new AudioContext({ latencyHint: 'playback' })", "new AudioContext({ latencyHint: (window.desk && desk.latencyHint) || 'playback' })", 'sound buffer'));

// index.html: the phone files, the safe areas around a notch, and blob:/capacitor: in the page's security policy.
const idx = path.join(out, 'index.html');
let html = fs.readFileSync(idx, 'utf8');
html = replaceOnce(html, '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">\n<meta name="theme-color" content="#0E1119">', 'viewport');
const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
if (!csp) fail('no Content-Security-Policy in index.html');
// script-src gets 'unsafe-inline' because Capacitor on Android puts its bridge into the page as an inline script;
// without it no native plugin works. The page only ever loads the app's own files.
const policy = csp[1]
  .replace("default-src 'self'", "default-src 'self' capacitor: https://localhost")
  .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  .replace("connect-src 'self'", "connect-src 'self' capacitor: https://localhost")
  + (/frame-src/.test(csp[1]) ? '' : "; frame-src 'self' blob:");
html = html.replace(csp[0], `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
html = replaceOnce(html, '<link rel="stylesheet" href="si-fx.css">', '<link rel="stylesheet" href="si-fx.css">\n<link rel="stylesheet" href="phone/phone.css">', 'stylesheets');
html = replaceOnce(html, '<script src="js/si-motion.js"></script>', '<script src="phone/capacitor.js"></script>\n<script src="phone/desk-phone.js"></script>\n<script src="js/si-motion.js"></script>', 'first script');
html = replaceOnce(html, '<script src="js/app.js"></script>', '<script src="js/app.js"></script>\n<script src="phone/phone-ui.js"></script>', 'app script');
html = replaceOnce(html, '<body>', '<body class="phone">', 'body');
fs.writeFileSync(idx, html);

const dp = path.join(out, 'phone', 'desk-phone.js');
fs.writeFileSync(dp, fs.readFileSync(dp, 'utf8').replace('__PHONE_VERSION__', pkg.version).replace('__PHONE_BUILD__', build));
console.log(`build-www: www/ ready (Recital Show Player phone ${pkg.version}, build ${build})`);
