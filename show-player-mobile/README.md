# Recital Show Player for phones

The Recital Show Player on Android and iPhone. It runs the desktop app's own show page (`../show-player/app`) inside
a [Capacitor](https://capacitorjs.com) app, so the playlist, GO, fades, cues, props, hot sounds, effects and Show
mode are the same code as on the laptop.

## How it fits together

- `tools/build-www.js` copies `../show-player/app` into `www/` and adds the phone files. It checks that the desktop
  code still looks as expected and stops if not.
- `phone/desk-phone.js` stands in for the desktop bridge (`show-player/preload.js`): music and shows are kept in the
  app's storage (IndexedDB), files come from the phone's file picker, `.dance` files are unzipped on the phone.
- `phone/phone-ui.js` and `phone/phone.css`: under 900 px wide the three desktop columns become four screens
  (Show, Playlist, Desk, Song) with a tab bar, plus touch gestures (hold a row for its menu, hold and drag to move
  it), help and run sheet in full-screen sheets, and the Android back button (it never closes the app mid-show).
- `native/android/SIDanceFolderPlugin.java`: the studio kit's SI Dance Files plugin, added and registered by `tools/android-setup.js` in CI. "Add a .dance" lists that shared folder first (Android: Documents/SI Dance Files, allowed once; iPhone: this app's own Documents/SI Dance Files, as iPhone apps can't share a folder), with "Look elsewhere…"; a .dance from elsewhere gets a copy in the folder.
- `assets/` icon and splash pictures, made from the desktop icon by `tools/make-icons.js`.
- The `android/` and `ios/` projects are made fresh by CI (`npx cap add`), not kept in the repo.

Desktop only: the projector video window, live streaming, the WordPress phones page, Stream Deck and Launchpad,
the backup laptop, Room EQ measuring and effect-module downloads.

## Build and test

```
npm ci
npm test            # builds www/ and tests it in Chromium as a 390 x 844 touch phone (SHOTS=dir for screenshots)
```

CI (`.github/workflows/show-player-phone.yml`) runs the test, builds an Android APK and an unsigned iPhone `.ipa`,
and publishes both as a prerelease tagged `phone-v<version>-build<run>`. The desktop app's update check only looks
at `show-v…` tags, so these are never offered to the desktop app. Raise `version` in `package.json` for a new
version.
