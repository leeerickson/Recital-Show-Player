// Builds the Mac app. With a Developer ID certificate (CSC_LINK) it is signed with the hardened runtime and,
// with APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID, notarized by Apple and stapled.
// Without them it is ad-hoc signed as before (Gatekeeper then asks the user to "Open Anyway").
// The workflow passes these empty when signing isn't set up; electron-builder would read an empty CSC_LINK as a path.
for (const k of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) if (!process.env[k]) delete process.env[k];
if (!process.env.CSC_LINK) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
if (process.env.APPLE_TEAM_ID && !process.env.CSC_LINK) {
  const missing = ['MAC_CERT_P12', 'MAC_CERT_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD'];
  console.error(`Apple signing is switched on (APPLE_TEAM_ID is set) but the certificate secret is empty. Check that these repository secrets exist with exactly these names: ${missing.join(', ')}.`);
  process.exit(1);
}
const builder = require('electron-builder');
const pkg = require('../package.json');
const signed = !!process.env.CSC_LINK;
const mac = { ...pkg.build.mac };
if (signed) {
  delete mac.identity; // use the Developer ID certificate from CSC_LINK
  Object.assign(mac, {
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
  });
  if (!process.env.APPLE_ID) mac.notarize = false;
}
console.log(signed ? `Mac build: signed${process.env.APPLE_ID ? ' and notarized' : ' (not notarized: APPLE_ID not set)'}` : 'Mac build: unsigned (ad-hoc)');
builder.build({ targets: builder.Platform.MAC.createTarget(), publish: 'never', config: { ...pkg.build, mac } })
  .catch(err => { console.error(err); process.exit(1); });
