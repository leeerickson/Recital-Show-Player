# Recital Show Player

Run a dance recital's music and video from one laptop, and let teachers, parents and crew follow the show live on their phones.

- **Recital Show Player** (`show-player/`): the desktop app for Windows and Mac. Playlist with GO, transitions, cues, props, hot sounds, pre-show and intermission music, sound processing and room calibration, video output with a backstage camera overlay, live streaming, preflight and a dress rehearsal test.
- **Recital Live** (`wordpress-plugin/recital-live/`): the WordPress plugin that gives each show a live page for phones, fed by the desktop app.

Downloads are on the [Releases](../../releases) page.

## Recital Show Player (`show-player/`)

A separate desktop app (Windows and Mac) that runs the music and video for a recital.

- **Playlist.** Add music and video files with the button or by dragging them in. Drag rows to change the order at any time, even during the show. Saved as a `.recital` file. Files are stored with full paths and paths relative to the show file, so a show folder can move to another computer. The show is also autosaved, with rolling backups.
- **Opens `.dance` files.** Add a `.dance` file from the Choreography Workbook the same way as music (it must have been saved with "Everything, including music and video"). The song is copied out, with the dance name, style and prop names. If you choose, sections come in as Note cues and formations as Stage cues, at their times in the song.
- **GO and transitions.** Each song chooses what happens when it ends: **Wait for GO** (stops and waits for GO or Space), **Straight on** (the next song starts with no gap), or **Crossfade** (blends into the next song over the seconds you set). **Fade to next** (F) crossfades into the next song straight away. **Fade out** (Esc) fades out and waits. **Stop** (Shift+Esc) stops at once and stands by on the same song. A double press of GO can't skip a song, and GO does nothing while a song is playing. When nothing is playing, **drag on the waveform** to choose where GO starts the song (the GO button shows "From 1:23"; R goes back to the top). **Restart** (R) plays the song again from the top; after a song has ended, R stands it by so GO plays it again. A played song is dimmed, and its **Play this again** button stands it by. **Reset show** marks every song as not played and stands by on the first, for a second performance.
- **Even volume.** Every file's loudness is measured (EBU R128 / LUFS) and played at the same target level (−16 LUFS by default). A safety limiter stops anything from getting too loud. There's also a 5-band EQ, a rumble filter, a 3-band compressor, master level, balance and left/right trims.
- **Right-click menu in the playlist.** Right-click a song (or press the menu key / Shift+F10 on the selected one) for: **Play now** (while a song plays it asks, then fades into the chosen one), **Play next**, **After this song** (Wait for GO, Straight on or Crossfade, ticked), **Send to top**, **Send to bottom**, **Leave out of the show / Put back**, **Show file in folder**, **Replace file…** (keeps the song's cues, props and settings) and **Delete from playlist** (asks first). Options that don't apply are greyed out, and the song that's playing can't be deleted or replaced. Pre-show music has a shorter menu: Play now, Send to top or bottom, Show file in folder and Remove.
- **Intermission markers.** Right-click a song → **Add intermission after this song** puts a ☕ Intermission marker under it (it moves with the song and is saved with the show). When that song ends (even if it's set to straight on or crossfade), the intermission starts by itself: pre-show music plays, the intermission timer starts with a message for phones, and the next number stands by. Press **GO** and the music fades, the timer stops and the show carries on. The marker counts down in the playlist, and clock times and "left in show" allow for it. Right-click the marker to change its length (10 to 30 minutes), start or end it now, give it its own message, or remove it.
- **Intermission countdown on the video screen.** While the intermission timer runs (from a marker or the Start intermission timer button), the video output shows a large countdown card with the message and the next number, in the stream picture's colour or the LCARS look. Untick **Show the countdown on the video screen** under Message to phones to keep it off the screen.
- **Live frequency response.** The Output panel, under the level meters, shows what is going to the speakers as 32 bars from 20 Hz to 20 kHz (the same bands as the room EQ), with peak marks; loud bands turn orange. Click it to hide or show it.
- **32-band room EQ and room calibration.** Settings → Tone & width has a 32-band graphic EQ, 20 Hz to 20 kHz (a band every third of an octave, ±12 dB), with a curve of what it does. **Room calibration** (Test & calibrate) sets it automatically: put a microphone where the audience sits and click **Measure this seat**. The app plays pink noise at show level for about 10 seconds and compares what the mic hears with what is sent to the speakers, band by band, so only the speakers and the room are measured. Measure two or three seats for a better average, then click **Flatten the EQ**. It cuts peaks by up to 12 dB, boosts dips by no more than 6 dB, doesn't try to boost below the speakers' lowest bass or above their highest treble, ignores bands drowned out by background noise, and smooths over narrow dips. It then plays the noise through the new EQ to check the result, shows before and after curves, and marks the EQ **FLAT** with the date and how even the room now is (for example "within ±2.3 dB"). Changing a band by hand takes the FLAT mark off; Reset puts every band back to 0 dB. The 5-band EQ stays for taste, on top. A measurement microphone gives the best result.
- **Main screen built for the show.** The cue boxes sit right under the timers, with a big next-cue countdown that glows amber shortly before each cue. The current-song panel's edge is green while playing, amber standing by and purple paused. Master volume, meters, pre-show music and the phone message are in the Desk at the top right. On laptop screens (1366×768) everything that matters fits without scrolling; on big screens the important text gets bigger.
- **LCARS mode** (an Easter egg, at the bottom of the Settings sections): a starship-console look with black panels, curved coloured frames, pill buttons and an ENGAGE button. Everything works the same; press it again to switch back.
- **Settings in sections:** Output & level, Volume, Tone & width, Playback, Phones, Streaming and Reliability.
- **Recommended settings.** Every sound setting has a ▲ mark at the recommended value and says when it's set there. **Use recommended sound** resets them all except master, balance and trims, which suit your room. The **master volume** is also on the main screen (double-click it for 0 dB).
- **Skip silence.** New songs start where the music starts and end where it ends, skipping silence at either end. **Skip silence** and **Whole song** in the song details do it by hand.
- **Spatial enhancer.** Widens the stereo picture (Settings → Spatial enhancer). Width runs from 0% (mono, for a PA with one speaker or speakers far apart) through 100% (unchanged) to 200%. **Keep bass centred** stops the low end from being widened, so it keeps its punch. The speaker tests aren't affected by it.
- **Estimated start times.** Next to each upcoming song's length, the playlist shows the clock time it should start if the show carries on from now without waiting. It updates as the show runs and when you reorder.
- **Timers and waveform.** Played, left in the song (amber under 30 s, red under 10 s), left in the show, and the clock time the show should end. The waveform shows the playhead, cue markers, trimmed parts and the crossfade zone.
- **Cues.** Add lighting, prop, spot, sound, stage or note cues at any time. Press C during the song (a **New cue** box opens with the time already set: type what to call, Tab changes the type, Enter saves, Esc cancels), double-click the waveform, or type a time. When the music is paused or stopped, drag a cue's marker or label along the waveform to move it; letting go saves it. **Cue now** flashes when a cue arrives, and **Next cue** counts down to the next one, turning amber shortly before it.
- **Up next** shows the next dance and how it will start. **Props** shows this number's and the next number's props. Props can be hidden per song.
- **Pre-show and intermission music.** A second playlist with loop and shuffle and its own volume. B plays or fades it, and GO fades it out when the show starts.
- **Hot sounds.** Eight buttons (keys 1–8) for sound effects and voice-overs. They play over the music, and the music ducks while they play.
- **Preflight check** (Ctrl+K). Checks the sound output, that every file is there and plays, files that changed since they were measured, cues outside the song, video screens, battery, sleep prevention, disk space, memory and computer load, the phone connection, and unsaved changes. "Find missing files…" searches a folder for them.
- **Video display test** (Test & calibrate). Plays a short H.264 (AVC) clip and a short HEVC (H.265) clip to see which kinds of video this computer can show. It also runs by itself at start-up. If the computer plays HEVC, every video is allowed. If it plays H.264 only, HEVC videos get a "CAN'T PLAY" mark in the playlist, preflight lists them as problems, and **Convert HEVC videos to H.264** makes a playable copy next to each original.
- **Test and calibrate** (Ctrl+T). Pink noise, tones and a sweep on the left, right or both speakers, a polarity check, and a loudness check that plays the loudest 20 seconds of a song. To level the PA, a microphone listens to pink noise played at show loudness. Type a sound-meter reading once to calibrate it in dB, then use **Auto-level** to set the master level to your target (85 dB by default).
- **Sound output** is chosen in Settings. If that device disconnects mid-show, sound moves to the system default and moves back when the device returns.
- **Backstage camera with a show overlay.** Video output → **Camera**: show a live USB camera or capture device on the video output, for teachers and crew backstage. Choose the camera, and whether a number's own video replaces it or the camera stays on. Over it goes an overlay you build in the same window, with a live preview: **layout** (one corner, teachers left and crew right, bottom bar, or a side list that makes the picture smaller instead of covering it), **size** (extra small to large), **corner**, **see-through**, and which items show. For teachers: on stage now, next number, the one after, a "to the wings now" prompt a chosen number of minutes before each number, the running order. For crew: song countdown (red in the last 15 seconds), progress bar, clock, next number's start time, show end, next cue. Presets: Teachers, Crew, Minimal, Everything. It uses the stream picture's colour and the LCARS look, and replaces the times strip while the camera is on. If the camera is unplugged, the output and a banner say so and it reconnects by itself; it never switches to a different camera on its own. Preflight and the health checks watch it.
- **Times on the video screen.** A strip along the bottom of the video output shows the clock, when the next number is expected (if the show runs straight on from now; "On GO" when one is standing by) with its name, and how long until the playlist ends with the clock time it should finish. In the Video output window, choose **Always**, **Only between numbers** (hidden while a video plays) or **Off**. The strip has its own band at the bottom: the video or title graphics fit in the space above it, so nothing is covered. It uses the stream picture's colour (Settings → Streaming → Stream picture → Colour) on the same stage-blue background, and the LCARS look in LCARS mode.
- **Take graphics live.** A button by the video preview puts the stream's title graphics (show title, dance now on, up next, logo) on the video output instead of black whenever no video is playing. While streaming it is the stream's own picture.
- **Video** plays in a preview and on the screen you choose with **Video output**: a list of the connected screens, with **Identify screens** to flash a big number on each one. On a projector or second screen the video fills it; on the main screen it opens as a window. The app remembers the screen, can move the video to another screen without stopping it, and offers to move it back if a projector is unplugged and plugged in again.
- **Live streaming (Streaming by StreamingIdiot).** Settings → Streaming sends the show live to your StreamingIdiot account, to **YouTube** (choose YouTube and paste only the stream key, with step-by-step instructions and a button to open YouTube Studio), or to any service that gives an RTMP address: the sound the audience hears (taken as exact samples from the sound engine, so it can't click or drop out when the computer is busy), with the video when a number has one (with "Now performing" over the start) and an animated title card the rest of the time: stage lights, your studio logo, the show title, the dance now on, up next, a progress line and the intermission countdown. Settings → Streaming → Stream picture chooses the logo, title and colour, with a live preview. It runs at low priority so the show comes first, and reconnects by itself if the internet drops. The top bar shows LIVE and the time. Uses the bundled ffmpeg.
- **Stream performance.** The stream's video is compressed by the computer's graphics chip when it has one (Intel Quick Sync, NVIDIA NVENC, AMD AMF or Apple VideoToolbox), which leaves the processor free for the show. Each is checked with a short test encode when the app starts; if one fails mid-start, the stream switches to the next (in the end, the processor) by itself. Quality is 1080p, 720p or 480p. **Test internet speed** (Settings → Streaming) measures upload speed and how quickly the stream service's server answers, and recommends a quality. While live, Settings → Streaming shows whether the stream is keeping up (speed, frames per second, bitrate, dropped frames, encoder). If it falls behind for 20 seconds, or the connection can't carry it, it steps down a quality level by itself (until the stream is stopped), and it reconnects as soon as the internet comes back.
- **Crew chat.** Crew who have entered the crew code can message the booth from the phone page, and the booth replies from the Crew chat box in the Desk. It's a group chat: all crew see every message. Alerts on the desk are silent (a badge, a highlight and an on-screen note), and nothing plays through the sound system. It needs a crew code on the show, so the audience can't write to the booth.
- **Phones.** Paste the connection code from the Recital Live WordPress plugin, and the app sends the running order, timers, cues and props. It never waits for the website: if the site is slow or offline, the show carries on and the app retries.
- **Live system checks.** The top bar shows CPU, RAM, graphics-card load (on Windows) and "All systems OK" or how many things need checking. Click it for the System window: two-minute graphs of CPU (with every core), memory and graphics, this app's CPU and memory by part, sound engine, disk, power and connection details. Checks run every second: sound engine and sound card, a missing file for the current or next song (checked every 5 s), sustained high CPU or graphics load, low memory, low disk space, battery power, overheating, a closed video window before a video number, phones and stream. New serious problems raise a banner and everything is logged.
- **Sound dropout counter.** Counts every time the sound card runs dry (a click or gap in the room), with the song and time, measured four times a second from the sound clock (or reported directly by the sound system where it can). A dropout shows in the health checks and the System window, and preflight and the dress rehearsal test report them. The processor's speed is watched too (Windows): if it slows down under load (heat or a power-saving setting), the health checks say so.
- **Backup sound output** (Settings → Output & level). Choose where sound goes if the main output (say a USB audio box) is unplugged or stops responding: it switches at once and the music keeps playing, with a banner. When the main output comes back it switches back by itself between songs; mid-song it offers a "Switch back now" button instead.
- **Show-mode checks in preflight.** Warns when Windows is set to save power (Power saver or Best power efficiency; button to open power settings), when Windows Update is waiting to restart, and when notifications are on (they could pop up on the projector). On a Mac it checks Low Power Mode and heat. It also measures how fast the drive with the show files is (a 32 MB test file, not while music plays) and warns if it's too slow for the biggest file.
- **Dress rehearsal test** (Preflight → Dress rehearsal test…). Runs the show as a stress test on the show computer: the first and last few seconds of every song, every straight-on and crossfade transition, the video output and a practice stream at your stream quality that is encoded but sent nowhere. It measures processor load and speed, memory, graphics, screen pauses, sound dropouts, dropped video frames and whether the stream kept up, then says "Ready for the show", "Ready, with things to look at" or "Not ready", with a report you can copy. Phones aren't told, and the show goes back exactly to where it was. Preflight remembers the last result.
- **Built not to stop.** If the page crashes or hangs, it reloads and carries on playing from where it was. If the whole app closes mid-show, the next start stands by on that song. A stuck file is restarted. Audio keeps running when the window is minimised or covered. The computer is kept awake, quitting while music plays asks first, and everything is logged (File → Show log folder). A small graph in the top bar shows CPU, the app's own load, memory and any delays. Also: if the page crashes three times in three minutes it stands by instead of carrying on, so a bad file can't crash it in a loop. A sound card that stops responding is woken up, with a one-click restart if that fails. A warning shows when another window has the keyboard (so Space wouldn't work). **Copy all files into the show folder** (File menu, or Settings → Reliability) removes any dependence on USB sticks or network drives, and preflight warns about files on them. **Software drawing** helps on computers whose graphics driver misbehaves. Old logs are cleared after 30 days. The video window is watched too: if it stops showing frames while a video plays, the picture is reconnected within about three seconds.
- **Long-run checked.** A 30-minute soak test with everything on at once (show looping through every transition, a video number and an intermission, video output with the camera and overlay, practice stream, graphics, spectrum, phones, dialogs opened and closed) held memory, processes and processor load flat, with no errors. A second run killed the stream's ffmpeg every minute to prove reconnecting doesn't pile up. Safeguards from that review: every picture capture is stopped when it's replaced (video output reconnects, stream reconnects, quality changes); the camera preview only runs while its window is open; measuring a song during the show is limited to files that decode to a modest size (bigger ones wait for the end); the stream check never blocks the process that serves the show's media; a stream that fails to start can always be started again; the log is capped at 50 MB a day and copes with a full disk; repeated warnings are rate-limited; the stream picture's fonts and glowing headline are drawn once instead of 30 times a second; the chat list and meters only redraw when something changed.

Run it, test it, and build it from the `show-player/` folder (the test needs ffmpeg, and on Linux, `xvfb-run` in front):

```bash
npm install
```

```bash
npm start
```

```bash
npm test
```

```bash
npm run dist
```

The **Recital Show Player build** workflow tests the app on Windows and Mac, builds the installer and the `.dmg`, and publishes a release. The protocol between the app and WordPress is described in `show-player/PROTOCOL.md`.

### Windows code signing (Microsoft Artifact Signing)

The build signs the Windows app with [Microsoft Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/) (formerly Trusted Signing) once it's set up: every program file in the app (the app itself, Electron's DLLs and the bundled ffmpeg), then the installer, its uninstaller and the portable app. A last step checks every signature and fails the build if one is missing. Until it's set up, builds are made unsigned as before.

1. In the Azure portal, in your Artifact Signing account (after identity validation), create a **certificate profile** of type **Public Trust** that uses the validated identity. Note the account's **endpoint** (for example `https://eus.codesigning.azure.net/`, matching its region), the **account name** and the **certificate profile name**.
2. In **Microsoft Entra ID → App registrations**, create an app registration (for example "SI Dance Workbook signing") and, under **Certificates & secrets**, a client secret.
3. In the signing account's **Access control (IAM)**, give that app registration the **Artifact Signing Certificate Profile Signer** role (it may still be called Trusted Signing Certificate Profile Signer).
4. In GitHub, **Settings → Secrets and variables → Actions**:
   - **Secrets:** `AZURE_TENANT_ID` (the directory/tenant ID), `AZURE_CLIENT_ID` (the app registration's application/client ID), `AZURE_CLIENT_SECRET` (the secret's value).
   - **Variables:** `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERT_PROFILE`.
5. Run the **Recital Show Player build** workflow again. The "Check every signature" step lists each file with its signer.

Signed builds run under Smart App Control. SmartScreen can still warn about a brand-new release until it has been downloaded enough to build reputation.

### Mac signing and notarization (Apple Developer ID)

Once it's set up, the Mac build is signed with a **Developer ID Application** certificate under the hardened runtime (bundled ffmpeg included), notarized by Apple and stapled, so it opens without the "Open Anyway" step. A last step checks the signature, Gatekeeper's verdict and the notarization ticket. Until it's set up, the app is ad-hoc signed as before.

1. Join the [Apple Developer Program](https://developer.apple.com/programs/) (US$99 a year).
2. On a Mac, in **Xcode → Settings → Accounts → Manage Certificates**, add a **Developer ID Application** certificate. In **Keychain Access**, right-click it → **Export** as a `.p12` with a password, then `base64 -i cert.p12 | pbcopy`.
3. At [account.apple.com](https://account.apple.com), **Sign-In and Security → App-Specific Passwords**, create one for the build.
4. In this repository's **Settings → Secrets and variables → Actions**, add:
   - **Secrets:** `MAC_CERT_P12` (the base64 text), `MAC_CERT_PASSWORD`, `APPLE_ID` (your Apple Account email), `APPLE_APP_SPECIFIC_PASSWORD`.
   - **Variable:** `APPLE_TEAM_ID` (10 characters, on the [Membership details](https://developer.apple.com/account#MembershipDetailsCard) page).
5. Run the **Recital Show Player build** workflow again.

## Recital Live WordPress plugin (`wordpress-plugin/recital-live/`)

A plugin that gives each show its own page for phones at `https://your-site/recital/<show>/`. Teachers, parents, techs and prop people use it to follow the show: what's on now, with count-up and countdown timers, what's next, the show time left, messages and the intermission countdown, and the full running order. With the show's **crew code**, it also shows cues (with filters for Lighting, Props, Spots, Sound, Stage and Notes) and props. The page can be added to the home screen as an app and keeps showing the last update if the signal drops. An **Other shows** menu switches between shows. The shortcode `[recital_live show="<show>"]` puts it on any page.

Built for a full audience: each update from the desk is also saved as a small public file (never containing cues, props or keys when a crew code is set) that phones read straight from the web server, so hundreds of viewers don't each start WordPress every two seconds. Phones check in with WordPress once a minute; crew with the code use the full route.

In WordPress, go to **Recital Live → Shows → Add New**. Set the link name and an optional crew code, publish, and copy the **connection code** into the desktop app's Settings.

```bash
node wordpress-plugin/build-recital-live.js
```

```bash
node wordpress-plugin/test/recital-live-test.js
```

To test the real desktop app sending to the plugin, with a phone-sized browser reading it back (needs php, ffmpeg and, on Linux, `xvfb-run` in front):

```bash
node wordpress-plugin/test/recital-live-desk-test.js
```

The **Recital Live plugin** workflow builds the zip, tests it, tests it again on a real WordPress site in Docker, and publishes a release.

## Code signing setup for this repository

The Windows build signs everything with Microsoft Artifact Signing once these are set in **Settings → Secrets and variables → Actions** (the same values as in SI-Dance-Workbook): secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`; variables `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERT_PROFILE`. Until then, builds are made unsigned. The Mac build is signed and notarized once `APPLE_TEAM_ID` and the four Apple secrets are set (see *Mac signing and notarization* above).

## History

Moved out of [SI-Dance-Workbook](https://github.com/leeerickson/SI-Dance-Workbook) with its full history; the Choreography Workbook (rehearsal app) stays there and its `.dance` files open in the Show Player.
