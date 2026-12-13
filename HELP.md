# Recital Show Player — Help Guide

Everything you need to run a dance recital's music, video and phone updates from one laptop: building the show, setting up the sound at the venue, running it on the night, a backup laptop, and live updates on phones with the Recital Live WordPress plugin.

> **In the app:** this guide's fuller, searchable version, with a tickable show setup tutorial, opens from **Help → Help guide** (or **F1**, or the **?** button in the top bar).

> **How to use this guide.** Part 1 gets you started. Part 2 builds a show step by step. Part 3 sets up the venue. Part 4 is show night. Parts 5 to 7 cover the backup laptop, phones and live streaming. Part 8 explains every Settings screen, and Part 9 is for when something goes wrong.

---

# Part 1 — Getting started

## What you need

- A Windows 10/11 (64-bit) laptop or a Mac with macOS 11 or later. Plug it into the mains for the show.
  - **At least:** 2 processor cores (an Intel Celeron N4020, Core i3 6th generation or similar, from about 2019 on) and 4 GB of memory. That runs the music, cues, hot sounds and videos.
  - **Better, for the backstage camera and live streaming:** 4 cores (Core i5 8th generation, Ryzen 5 or an Apple M1 and newer) and 8 GB of memory.
  - On a computer that is too slow, the live stream is the first thing to struggle and the screen gets sluggish; the music keeps playing. Preflight compares your computer with these, and the **Dress rehearsal test** measures it with your show.
- The music (and any videos) for each number. Music: MP3, WAV, AIFF, FLAC, M4A/AAC, OGG and Opus. Video: MP4, M4V, MOV, WebM and MKV.
- A cable from the laptop to the sound desk. A USB audio box is best; the headphone socket works too.
- Optional: a projector or second screen for videos, a measurement microphone (for example the Dayton Audio UMM-6) for tuning the speakers, a second laptop as a backup, a WordPress website for phone updates, and a USB camera for backstage.

## Install the app

1. Go to the **Releases** page of the Recital Show Player project on GitHub.
2. Download the newest **Recital Show Player** release:
   - **Windows:** `Recital-Show-Player-Setup-<version>.exe` installs the app. `Recital-Show-Player-Portable-<version>.exe` runs without installing (handy on a borrowed computer).
   - **Mac:** `Recital-Show-Player-<version>-mac.dmg`. Open it and drag the app into Applications.
3. Open the app. On Windows, if a firewall message asks about network access, choose **Allow** (the backup laptop needs it).

> **Tip.** The app tells you when a new version is out (Settings → Reliability → Updates). It never checks or installs during a show.

## The main screen at a glance

![The main screen during a show](docs/help/img/main-playing.png)

- **Top bar:** the show name, **New / Open / Save**, then icon buttons for **Preflight**, **Test & calibrate**, **Video output**, **Settings** and **Show mode** (hover over one to see its name). **Stream** and **Phones** light up green when they're live. The small graph shows how hard the computer is working, with "All systems OK" or a warning. The clock is on the right.
- **Left: the playlist.** The **Show** tab is the running order. **Pre-show & intermission** holds the lobby music.
- **Centre: the show.** What's playing now, with big timers (**Played**, **Left in song**, **Left in show**, **Ends about**), **Cue now** and **Next cue**, the waveform, the big **GO** button and the transport buttons, **Up next** and **This number**.
- **Right: the Desk and Song details.** **Output** meters (bright = the average level, dim = the peaks, the mark holds the highest peak, and the light on the right turns red if the sound clips), the live frequency display (click it to hide it) and the **Master** volume, **Pre-show / intermission** controls, **Message to phones**, **Crew chat**, **Hot sounds** (two rows of four), and below them the details of the song you clicked. Each box folds away to its heading.

The colours tell you the state: green means playing, amber means standing by (ready for GO), purple means paused.

When the app starts, a small window shows it opening: each step gets a tick as it finishes (the sound engine, your settings, the sound output, the last show with its name and number of songs, controllers, and picking up where you left off), with a progress bar. The main window appears when everything is ready (after 25 seconds at most, whatever happens).

---

# Part 2 — Build a show, step by step

## Step 1: Start a new show

1. Click **New** (Ctrl+N).
2. Click the show name at the top left and type a name, for example *Spring Recital 2027*.
3. Click **Save** (Ctrl+S) and choose a folder. Keep the show file in the same folder as the music if you can, so the whole folder can move to another computer.

The app also saves your work by itself every few moments, with backups, so nothing is lost if the computer restarts.

> **Did the studio build the show on its website?** If the studio uses the Recital Live plugin's playlist (see [Part 6](#build-the-show-on-the-website)), click **Website** in the top bar instead, paste the show's connection code and click **Download and open**. The app downloads all the music, builds the show and saves it in its own folder. You can skip to Step 9 and then set the sound up at the venue.

## Step 2: Add the music and videos

1. Click **Add music or video**, or drag the files from a folder onto the playlist.
2. Each file is measured for loudness as it comes in, so every song plays at the same volume on the night.
3. Silence at the start and end of each song is skipped automatically.

> **Choreography Workbook files.** You can add `.dance` files the same way (saved with "Everything, including music and video"). The app copies out the song with the dance name, style and props, and asks whether to bring in the sections and formations as cues.

## Step 3: Put them in order

- Drag a row up or down. You can do this at any time, even during the show.
- Or select a song and press **Alt+↑ / Alt+↓**.
- Right-click a song for **Send to top**, **Send to bottom**, **Play next**, **Leave out of the show** and more.

![The right-click menu](docs/help/img/context-menu.png)

## Step 4: Fill in each song's details

Click a song in the playlist. Its details appear on the right.

![Song details](docs/help/img/song-details.png)

1. **Dance name:** what the audience and crew call it ("Junior Jazz").
2. **Song title** and **Class / teacher:** shown in Up next and on the phones.
3. **Notes:** reminders for the booth ("Start in blackout").
4. **After this song:** what happens when it ends:
   - **Wait for GO:** the music stops and the next song stands by. Use this between most numbers.
   - **Straight on (no gap):** the next song starts the moment this one ends.
   - **Crossfade:** blends into the next song over the **Crossfade seconds** you set.
5. **Start at / End at:** play only part of the file. **Skip silence** sets them automatically; **Whole song** undoes it.
   - **Fade in / Fade out (s):** fade the song up from silence when it starts (on GO, or playing straight on), and away to silence as it reaches its end. Leave them empty for none. The main waveform shows them as yellow slopes. A crossfade, **Fade out** (Esc) or **Fade to next** (F) still takes over when you use them.
   - **Edit on waveform…** opens a big waveform of the song that you can zoom into (mouse wheel or the Zoom slider). Drag the edges of the lit part to set where it starts and ends, pull the yellow handles to set the fades, drag a cue's flag to move it, and double-click (or **+ Cue here**) to add a cue. **Listen** plays it through the show's output at its evened-out level, from the start point; **Last 8 s** jumps to the ending to hear the fade. Listening is turned off while a song is playing or paused, or the pre-show music is on, so nothing extra goes out to the speakers. During the show it uses the outline already measured; between shows it reads the file again for more detail.
6. **Volume trim (dB):** turn one song up or down if it still sounds too loud or quiet.
7. **Include in the show:** untick to leave a song out without deleting it.

## Step 5: Add cues (lighting, spots, props…)

Cues pop up at the right moment so the booth and crew know what to call.

- **Easiest:** play the song and press **C** at the moment of the cue. A **New cue** box opens with the time filled in. Type what to call ("LX 5 go"), press **Tab** to change the type, **Enter** to save.
- Or **double-click the waveform** where the cue should be.
- Or in Song details, choose the type and click **Add cue**, then type the time.
- Types: **Lighting**, **Props**, **Spots**, **Sound**, **Stage** and **Note**. Each has its own colour.
- To move a cue, stop the music and drag its flag along the waveform.

During the show, **Cue now** flashes when a cue arrives and **Next cue** counts down to the next one, glowing amber just before it (Settings → Playback → *Warn before a cue*).

## Step 6: Add props

In Song details under **Props**, type each prop ("2 chairs stage left") and click **Add**. They show in **Up next** and **This number**, and on crew phones. Untick **Show on screen and phones** to hide them for that song.

## Step 7: Add the intermission

1. Right-click the song before the break.
2. Choose **Add intermission after this song**.
3. A ☕ marker appears under it. Right-click the marker to set the length (10–30 minutes) and a message, for example *"Intermission: 15 minutes. Snacks in the lobby!"*

When that song ends, the intermission starts: the lobby music plays, the countdown starts on the video screen and on phones, and the next number stands by. If the song is set to **Wait for GO** (After this song), the app stops when it ends and waits: the GO button says **Start the intermission**, and pressing GO starts it. If it's set to **Straight on** or **Crossfade**, the intermission starts by itself as soon as the song ends. Press **GO** again to end the intermission: the music fades and the show carries on.

## Step 8: Add lobby music (pre-show and intermission)

1. Click the **Pre-show & intermission** tab.
2. Click **+ Add music** or drag files in. Tick **Loop** and **Shuffle** as you like.
3. On the night, press **B** (or **Play** in the Desk) to start it. **GO** fades it out when the first number starts.

## Step 9: Set up the hot sounds

Hot sounds are eight buttons (keys **1** to **8**) for applause, announcements and sound effects. They play over the music, and the music dips (ducks) while they play. They are in the right-hand column, under **Crew chat**.

1. Click an empty **+ Add** button and choose a file (or drop a file on it).
2. Right-click it (or click its pencil ✎) to change the label, colour, level and whether the music ducks.

## Step 10: Save, copy and print

1. **Save** the show (Ctrl+S).
2. If any music is on a USB stick, a network drive or in Downloads, use **File → Copy all files into the show folder**. Then nothing can go missing on the night.
3. Click **Run sheet** (Ctrl+P) for a PDF of the running order with start times, lengths, cues, props and notes, for crew clipboards.

---

# Part 3 — At the venue: setting up

## Connect the sound

1. Plug the laptop into the sound desk.
2. Open **Settings → Output & level** and choose the output under **Play through**.
3. Under **If it disconnects or stops, switch to**, choose a backup (for example the headphone socket). If the main output is unplugged, the music carries on through the backup.

## Test the speakers

Open **Test & calibrate** (Ctrl+T).

![Test & calibrate: the speaker test](docs/help/img/test-calibrate.png)

1. Choose **Pink noise** and click **Left only**, then **Right only**. Walk the room: each should come only from its own side.
2. Click **Both**, then **Polarity check**. The polarity check should sound thinner and more spread out than Both. If it sounds fuller, one speaker is wired the other way round.
3. **60 Hz tone (subs)** checks the subwoofers. **Stop** ends any test.
4. **Song loudness check** plays the loudest 20 seconds of the selected song at show level.

## Set the volume for the room (optional)

Under **Level the PA with a microphone**: put a mic where the audience sits, choose it, set the **Target** (85 dB is a comfortable show level) and click **Start**. If you have a sound level meter, type its reading and click **Calibrate mic** once. **Auto-level** sets the master level to reach the target.

## Tune the speakers to the room (Room EQ)

Room EQ measures each speaker in the hall with a microphone and corrects it with its own precise filters, so the music sounds even across the audience. It is the StreamingIdiot Room EQ plugin's own measurement, built in.

1. Put a **measurement microphone** where the audience sits, in the middle of the room, at head height. (A laptop's own mic isn't accurate enough.) With the mic's **90°** calibration file, point it straight up at the ceiling; otherwise point it at the stage.
2. In **Test & calibrate → Room EQ**, choose the **Microphone**.
3. Using a Dayton UMM-6? Click **Load calibration file…** and load your mic's own file (download it from Dayton Audio with the serial number on the mic).
4. Ask for quiet, then click **Measure my room**. You'll hear a short silence, then a tone sweeping from low to high on the **left** speaker, then the **right**: about 15 seconds. The correction goes on straight away.
5. Move the mic about 30 cm (a foot) left, right, forward or back and click **+ Add a spot**. **5 or more spots** is best (up to 9). The first spot counts double. Remove a spot that went wrong (a door banged) with its **×**.
6. Pick the **Speakers** preset (PA speakers suits most halls; Boomy hall or gym for a booming room; Cuts only never boosts) and a **Target**: **Natural** is a good default, **Flat**, **Warm**, **Bright** or **Speech & vocals**. **Extra bass** and **Strength** fine-tune it. Every change re-works the correction at once, with no new test.
7. Click **Check result**. The app measures again, this time through the correction, and draws what the mic actually hears in gold. **Check another spot** averages more checks.

![Room EQ after measuring and checking](docs/help/img/room-calibration-done.png)

How to read the screen: **orange** is where the room is too loud, **purple** too quiet, the **dashed** line is the target, **blue** is the correction, **green** is the predicted result and **gold** is what the check measured. **Hatched** areas are dips EQ can't fix (moving the speakers or the seats does). The top right says how close it is, for example *Before ±7.1 dB · Predicted ±0.8 dB*. Switch between **Both**, **Left** and **Right**. Underneath, plain notes say what it found: how many filters each speaker got, if one speaker was louder or farther away (it delays the nearer one so both arrive together, with **Align speakers** on), or if a speaker seems wired backwards. If you can't rewire it, click the **Flip** button under that note (or use **Polarity**): the app flips that speaker for you.

The correction only goes to the speakers: the live stream and recordings don't get it.

> **Same venue next year?** In Settings → EQ, type a name under **Saved rooms** and click **Save room**. Next time, pick it from the pulldown: no new test needed.

## Leave the mic in during the show (Show mic)

Leave the Room EQ microphone where the audience sits, plugged in, and the app listens to the room during the show. In **Settings → EQ → Show mic**, tick **Listen during the show** and choose the **Microphone**. At sound check, play a song at show level and click **Learn the room now** (about a minute). Then each part has its own switch:

- **Watch the room**: when the room has stayed different from sound check (a full audience soaks up treble), it works out a gentle touch-up, at most 3 dB. **Touch-ups**: ask me between numbers, apply them between numbers, or only tell me. Touch-ups glide in over seconds; nothing changes mid-number unless you click it. **Take touch-up off** undoes it.
- **Keep the music clear of crowd noise**: raises the music slowly (half a dB every 10 s, up to 3 dB) while the audience is noisy, and brings it back down after.
- **Warn about feedback**: a banner names the pitch of a mixer mic that starts ringing, so you can pull it down on the mixer.
- **Check the speakers**: a banner if a speaker goes quiet, or if the two start cancelling each other (one rewired backwards), with a button to flip it.

It uses about 1 to 2% of one processor core in its own thread, pauses itself if the sound ever drops out, and listens less often on a busy computer. The touch-up and the crowd lift go to the speakers only, not the stream or recordings.

## Connect the projector or second screen

1. Click **Video output** (Ctrl+Shift+O).
2. Pick the screen from the list. **Identify screens** flashes a big number on each one.
3. Choose **Times on the video screen**: Always, Only between numbers, or Off.
4. **Camera:** tick **Show the camera on the video output** to show a backstage USB camera, with show information over it (who's on now, who's next, "to the wings now", the song countdown). Use the presets **Teachers**, **Crew**, **Minimal** or **Everything**, or build your own.

![Video output and the backstage camera](docs/help/img/video-output.png)

## Run the checks

1. Click **Preflight** (Ctrl+K). It checks the sound output, every file, videos, screens, battery, sleep settings, disk space, memory, phones and unsaved changes. Fix anything red or amber. **Find missing files…** searches a folder for files that moved.
2. For a full rehearsal of the computer, in Preflight choose **Dress rehearsal test…**. It plays the start and end of every song and every transition, the video and a practice stream, then says **Ready for the show**, **Ready, with things to look at** or **Not ready**. Run it in the venue with everything connected.

![Preflight](docs/help/img/preflight.png)

---

# Part 4 — Show night

## Before doors open

1. Plug the laptop into the mains. Close other apps.
2. Open the show. Run **Preflight**.
3. Start the lobby music (**B**).
4. Turn on **Phones** and **Stream** if you use them (Parts 6 and 7).
5. Click **Show mode** (Ctrl+Shift+M). It hides the editing buttons so nothing changes by accident, and makes the clock big. Click it again to edit.

![Show mode](docs/help/img/show-mode.png)

## Running the show

![GO and the transport buttons](docs/help/img/transport.png)

| Press | What happens |
|---|---|
| **Space** (GO) | Plays the song standing by. GO says which song it will start. Pressing it twice by accident can't skip a song. |
| **F** | Fade to next: crossfades into the next song now. |
| **Esc** | Fade out, then stand by on the next song. |
| **Shift+Esc** | Stop at once and stand by on the same song. |
| **P** | Pause or resume. |
| **R** | Restart the song from the top. |
| **1–8** | Hot sounds (press again to stop). |
| **B** | Lobby music: play or fade out. |
| **C** | Add a cue now. |

- **Up next** shows the next dance, how it starts and its props. **This number** lists every cue in the song, ticking them off as they pass.
- To start a song part-way, stop the music and drag on the waveform: GO shows "From 1:23". **R** goes back to the top.
- Right-click any song and choose **Play now** to jump to it (it asks first while something is playing).

### Run it from a Launchpad (optional)

Plug a Novation **Launchpad Mini** (MK3, or an older Mini) or a **Launchpad X** into a USB port. The app finds it by itself, its logo lights orange and a message says it's connected. No setup or driver is needed. The keyboard still works alongside it.

| Pads | What they do |
|---|---|
| **Top row of the grid** | The 8 hot sounds, in their tape colours (green while playing; press again to stop). |
| **Next 5 rows** | 40 songs in show order. Press one to stand it by (or, while a song plays, to play it next). It doesn't start it: press GO. Green = playing, flashing amber = standing by or next, blue = still to come, dim = played, red = file missing. |
| **Row 7** | Lobby music play/fade out, lobby music next song, and (on the right) master volume −1 dB and +1 dB. |
| **Bottom row** | **GO** (the two left pads), Fade to next, Pause, Restart, Fade out, and **Stop** on the far right. |
| **▲ ▼ (top buttons)** | Scroll the songs for shows with more than 40. The pads follow the show again when the next song starts. |
| **Top button, far right** | Beat mode on or off (the same as the **Launchpad** button in the top bar). |

- **The Launchpad button.** Once a Launchpad is plugged in, a **Launchpad** button shows in the top bar with a green dot (red and "Launchpad unplugged" if it's pulled out). Click it for **beat mode**: while music plays, the song pads, the side lights and the logo flash and pulse to the beat in changing colours, and the button glows in time. The app listens to the music to find the beat, so it works with any song. The playing song's pad stays green and the next song's pad keeps flashing amber, and every pad still works as normal. When the music stops the pads go back to plain lights. Click the button again to turn beat mode off.
- **Stop** must be **held for half a second**, so a brush of the hand can't stop a dance. GO can't skip a song if it's pressed twice.
- Every press flashes its pad white for a moment, which shows the app got it.
- **Pads light up but pressing does nothing?** Open **Settings → Playback → Launchpad**, press a pad and look at the grey box. It lists the Launchpad's ports and the last thing it sent. If nothing arrives, another program has the Launchpad's input: close Ableton Live, Novation Components or any other music app, then unplug the Launchpad and plug it back in. If it says "couldn't open", that's the same cause.
- Turn it off in **Settings → Playback → Launchpad**. Unplugging it mid-show is fine: the app says so and carries on.

### Run it from a Stream Deck (optional)

There are two ways. Pick one, not both.

**Plugged straight in (simplest).** Plug the Stream Deck into the show laptop with its USB cable. Recital Show Player finds it by itself and fills its keys; no Elgato software is needed. Quit Elgato's Stream Deck app if it's open, or both will try to use the keys. Works with the Stream Deck (all 15-key models, including the MK.2 Scissor), XL, Mini, Neo, Stream Deck+, Stream Deck + XL, Stream Deck Studio, the Stream Deck Modules (6, 15 and 32 keys), the Stream Deck Pedal and the Stream Deck keys on the Corsair Galleon K100 SD keyboard.

- Each model starts with a standard layout. On a 15-key Stream Deck, the top row is Now playing, **GO**, Fade to next, Fade out and **Stop**. The middle row is Cue previous, Cue next, Pause, Restart and Lobby music. The bottom row is hot sounds 1–5.
- To change what a key does, open **Settings → Playback → Stream Deck**: there's a menu for each key, laid out like the keys. **Standard layout** puts it back. Brightness is there too.
- **Stream Deck+:** dial 1 turns the master volume, pressing dial 3 is GO, and turning dial 4 cues the song before or after. The strip above the dials shows the level, the song playing with its time left, and the song standing by. **Stream Deck Neo:** the small screen at the bottom centre shows the time of day and when the show should end (the same estimate as **Ends about** in the app; it updates as the show runs). The two lights either side of that screen are status lights: the **left** one is green while a song plays, amber while a song waits for GO (or is paused), red with nothing left to play and blue during an intermission; the **right** one flashes yellow in the seconds before a cue (the warning time set in Settings → Playback), and is dark otherwise. Touching them does nothing. **Pedal:** GO, Fade to next, Fade out. **Stream Deck + XL:** the same dials as the Stream Deck+ (the first is master, the second from last pressed is GO, the last cues), with two more panels on its strip for the song standing by and the time. **Stream Deck Studio** and **Galleon K100 SD:** the first dial turns the master; the second cues, and pressing it is GO. The Galleon's screen shows the same four panels as the Stream Deck+ strip. A Module uses the same layout as the Stream Deck with the same number of keys.
- If it isn't found, click **Find my Stream Deck**.

**With Elgato's Stream Deck app.** Use this if you already run Elgato's app for other things (OBS, lights) and want the show's keys mixed in with them. You need Elgato's **Stream Deck** app, version 6.4 or later, on the same computer.

1. In Recital Show Player open **Settings → Playback → Stream Deck** and click **Install the Stream Deck plugin**. The Stream Deck app opens it: click **Install**.
2. In the Stream Deck app, find **Recital Show Player** in the list of actions on the right and drag the ones you want onto your keys.
3. The keys come alive as soon as Recital Show Player is running. A **Stream Deck** button shows in the top bar while it's connected.

| Action | What it does |
|---|---|
| **GO** | Starts the song standing by. The key shows the song's number and name and lights green when GO will start it. |
| **Now playing** | The song playing, its number and the time left, with a bar. Turns red in the last 10 seconds. |
| **Stop** | Stops at once. **Hold it for half a second**: a tap does nothing, so a brush of the hand can't stop a dance. |
| **Fade to next**, **Fade out**, **Pause**, **Restart** | The same as F, Esc, P and R. |
| **Cue previous**, **Cue next** | Stand by on the song before or after (they show which song is cued). |
| **Cue a number** | Stand by on a song by its number (choose it in the key's settings). It doesn't start it: press GO. |
| **Hot sound** | Plays or stops a hot sound (choose 1–8). The key shows its name and colour. |
| **Lobby music**, **Next lobby song** | Play or fade out the lobby music, or skip to its next song. |
| **Master volume** | Up or down by 1 or 3 dB a press (choose in its settings). On a Stream Deck+ dial, each click is half a decibel and the screen shows the level. |

- If Recital Show Player isn't open, the keys say "Show Player not running" and do nothing. They come back by themselves when it opens.
- The keys work alongside your other Stream Deck buttons (OBS, lights and so on).
- Only programs on the same computer can use it, and web pages are turned away. To stop the Stream Deck controlling the show, untick the box in **Settings → Playback → Stream Deck**.

## Intermission

When the song before the ☕ marker ends, the intermission starts by itself. Or type minutes in **Message to phones** and click **Start intermission timer**. The countdown shows on the video screen (untick *Show the countdown on the video screen* to hide it) and on phones. Press **GO** to start the second half.

## Messages to phones and crew chat

- Type in **Message to phones** (for example "Starting in 5 minutes"). Everyone following on their phone sees it.
- **Crew chat:** crew with the crew code can message the booth from their phones. Reply in the Crew chat box. Nothing ever plays through the speakers.

## After the show

For a second performance, click **Reset show**: every song is marked not played and the first one stands by.

---

# Part 5 — A backup laptop (syncing two laptops)

A second laptop follows the main one: the same show, the same song, the same moment. If the main laptop fails, the backup carries on with one key press.

## What you need

- Two laptops, both plugged into the sound desk (two inputs on the desk).
- Both on the **same network** (the same Wi-Fi or a network switch).
- The music on both laptops: either in the same folder on each, or anywhere on the backup (you'll point to it).

## Set up the main laptop

1. Open the show on the main laptop.
2. Go to **Settings → Reliability → Backup laptop** and click **This is the main laptop**.
3. It shows its **address** and a **6-digit code**. Write them down.

![The main laptop shows its address and code](docs/help/img/backup-main.png)

## Set up the backup laptop

1. On the second laptop, open **Settings → Reliability → Backup laptop** and click **This is the backup**.
2. Type the main laptop's **address** and **code**.
3. If the music isn't in the same place as on the main laptop, click **Choose folder…** and pick the folder with the music.
4. Optional: tick **Take over by itself if the main laptop stops answering for 5 seconds during a song**.
5. Click **Follow the main laptop**.

![The backup laptop](docs/help/img/backup-backup.png)

The backup loads the show, shows what the main laptop is playing, and keeps its own GO locked so it can't start anything by mistake. Keep its fader down on the sound desk.

## If the main laptop fails

1. On the backup, press **Take over now** (Ctrl+Shift+T, or the button in the banner).
2. It plays the same song from the same moment and becomes the main laptop.
3. Bring its fader up on the desk.

> **Windows tip.** When Windows asks whether to allow Recital Show Player on the network, choose **Allow** on both laptops, or they can't see each other.

---

# Part 6 — Phones: the Recital Live WordPress plugin

Recital Live gives each show a live page for phones. Parents, teachers and crew open a link and see what's on now, how long is left, what's next, the running order and messages. Crew with a code also see cues and props, and can chat with the booth.

## Install the plugin (once)

1. Download **recital-live-<version>.zip** from the project's Releases page.
2. In WordPress, go to **Plugins → Add New → Upload Plugin**, choose the zip and click **Install Now**, then **Activate**.
3. A **Recital Live** menu appears in the WordPress admin.

## Create a show

1. Go to **Recital Live → Add show**.
2. Type the show name, for example *Spring Recital 2027*.
3. **Short name for the link:** lowercase letters, numbers and dashes, for example `spring-2027`. Leave it empty to make one from the title.
4. **Crew code (optional):** a code for techs, teachers and prop crew. With it, only people who type the code see cues and props (and can use crew chat). Without it, everyone sees cues and props.
5. **Listed:** tick to show it in the "Other shows" menu on the phone page.
6. Click **Publish**.
7. Copy the **Connection code**. Keep it private: anyone with it can change what phones see. (**Make a new key** replaces it if it leaks.)
8. The **Link for phones** looks like `https://yoursite/recital/spring-2027/`. Share it: a QR code in the programme or a sign in the lobby works well.

## Connect the desktop app

1. In Recital Show Player, open **Settings → Phones**.
2. Paste the **Connection code**.
3. Click **Test connection**.
4. Tick **Send live status to phones**. The **Phones** pill in the top bar turns green.

![Settings → Phones](docs/help/img/settings-phones.png)

The app never waits for the website. If the internet is slow or drops, the show carries on and the app keeps trying.

## What people see on their phones

- The dance on stage now, with elapsed and remaining time ticking live.
- Up next, and how much of the show is left.
- Messages from the desk and the intermission countdown.
- The full running order, with finished numbers dimmed. The number on now is highlighted and opened with its details, and the list follows the show.
- Turned sideways (or on a tablet or laptop), the page has two columns: what's playing on the left and the running order on the right. The page is always dark, for the theatre.
- **Battery:** on Android phones, Fire tablets and laptops, the battery level shows in the top-right corner next to **Live** (with ⚡ while charging). It turns amber below 30% and red below 15%, and under 15% a banner says to plug the phone in. iPhones and iPads don't let web pages read the battery, so it doesn't show there.
- **Crew** (after typing the crew code): the current and next cues with filters (Lighting, Props, Spots, Sound, Stage, Notes), props for this number and the next, **Crew chat with the booth**, and a **▶** button beside each song in the running order that has music on the website (published playlist). It plays on the phone, with a bar to jump through the song; tap again to stop. If the show is running the phone asks first, so use headphones. The music addresses are only sent to phones with the crew code.

The page is dark and easy to read in a theatre, can be added to the Home Screen like an app, can keep the screen on, and keeps showing the last update if the signal drops.

## Put the live view on any page

Use the shortcode `[recital_live show="spring-2027"]` on a page or post. Options: `height="800"`, `width="480"`.

## Build the show on the website

The studio owner can build the whole show in WordPress and the desk downloads it. The website looks after what's in the show; the desk looks after how it sounds.

**On the website** (Recital Live → the show → **Playlist for the show player**):

1. **Show details:** date, start time, doors, venue and notes for the booth.
2. **Add songs…** (or drop music and video files on the list). Each file becomes a song named from the file, for example *03_Rise_Up.mp3* becomes *Rise Up*. Big files upload in small pieces with a progress bar, so videos work even on hosts with a small upload limit, and a dropped connection picks up where it stopped. **Add from Media Library** uses music already on the site. To check that a song has the right music, click the **▶** button beside its file name: it plays in the browser, the bar shows where you are (click the bar to jump ahead), and **▶** again stops it. It works for lobby music and hot sounds too.
3. Type each song's **dance** and **class or teacher**, and choose what happens after it: **Wait for GO**, **Play straight on** or **Crossfade**. Drag the ⋮⋮ handle (or use ↑ ↓) to change the order.
4. **More** opens the notes for the crew, props (one per line), whether props show on crew phones, **In the show**, and **cues** (time as minutes:seconds from the start of the music file, the kind of cue and what happens).
5. **Add intermission** where it goes, with its length and a message for phones.
6. Add **lobby music** and up to eight **hot sounds**.
7. Click **Publish to the show player**. Each publish is a new version with a list of what changed. Edits are saved as you type but the desk only sees them when you publish, so half-finished work never reaches it. The status line says whether the show player has the latest version.
8. **Print rundown** (next to Publish) opens a rundown to print for the crew, made for reading backstage in the dark: black on white with big, heavy type. The first page has the show details and the running order with each number's cues, length and estimated start time. Then every number gets its own page, laid out the same way each time: the big number, title, dance and class, length and start time at the top; the cues straight under that (time, kind of cue, what happens); props and notes for the crew; and a **NEXT UP** box at the bottom. Kinds of cue are told apart by the shape of their label (LX solid black, SPOT double border, SND round, STG striped, PROP dashed, NOTE grey), so a black-and-white printer is fine. A number never runs onto a second page: one with lots of cues goes into two columns and smaller type. Intermissions get a page too. Songs taken out of the show are left out, a song with no music is marked **NO MUSIC UPLOADED YET**, and if the draft has changes that aren't published the rundown says so. Choose Letter or A4 at the top, then **Print**.

**At the desk:**

1. Click **Website** in the top bar, paste the show's **connection code** and click **Look up the show**. It shows the songs, the number and size of the files and where it will save (Documents/Recital Shows/the show's name; **Choose another folder…** to change it).
2. Click **Download and open**. Every file is checked against the website's fingerprint (SHA-256), so a damaged download is never used. Music already downloaded is reused. The same connection code is filled in for phones.
3. Set the sound up as usual: levels, trims, fades and room EQ are kept at the desk and the website never changes them.

**When the studio publishes changes**, the desk shows a banner (*"The show on the website changed (version 4): …"*) and a dot on the **Website** button. Nothing changes until you click **Review**:

- Each change has a tick box: songs added or removed, new music, changed names, notes, props and cues, the running order, intermissions, lobby music and hot sounds.
- If something was also changed at the desk (for example the song title), it is marked and you choose **Use the website's** or **Keep mine**.
- Cues added at the desk are always kept.
- During the show, changes to the song playing and the one standing by are locked until they're done, and a new running order waits if it would change what plays next.
- **Apply the ticked changes** downloads any new music first, then changes everything at once. A copy of the show from before is saved next to the show file, and the banner offers **Undo**.

**Cues entered at the desk** can go back to the website: open **Website** and click **Send cues to the website**. The studio sees them in the playlist as a version "from the desk". If the studio is in the middle of editing cues for the same song, their unpublished edits are kept.

**Preflight** says whether the show matches the website or the website has newer changes. A backup laptop follows the main laptop as usual and never asks.

> **"Not found"?** In WordPress go to **Settings → Permalinks** and click **Save Changes** once.

---

# Part 7 — Live streaming

Send the show live so family who can't be there can watch: the sound the audience hears, with the video when a number has one and a title card with the dance name the rest of the time.

1. Open **Settings → Streaming**.
2. Choose where to stream:
   - **StreamingIdiot:** paste the stream address and key from your account.
   - **YouTube:** paste just the stream key (the steps are on screen; do this the day before, as YouTube can take up to 24 hours to switch on live streaming the first time).
   - **Other:** any RTMP address (Facebook, Vimeo, Twitch…).
3. At the venue, click **Test internet speed** and use the quality it recommends (720p is usually right).
4. Under **Stream picture**, choose your studio logo, the title and a colour. The preview shows what viewers will see.
5. A few minutes before the show, click **Start streaming** and check it on a phone. The top bar shows **LIVE**.

![Settings → Streaming](docs/help/img/settings-streaming.png)

If the internet drops, the stream reconnects by itself. If it can't keep up, it lowers the quality by itself. The show always comes first.

---

# Part 8 — The Settings screens

Open **Settings** with the gear icon or Ctrl+, (comma). The ▲ mark shows the recommended value for each sound setting. **Use recommended sound** puts them all back, except master, balance and trims (which suit your room). The **Theme** and **Big buttons (touch screen)** options are under the list of sections. **StreamingIdiot** gives the whole app the look of the StreamingIdiot plugins.

## Output & level

![Output & level](docs/help/img/settings-output.png)

- **Play through:** where the sound goes (USB audio box, headphone socket…).
- **If it disconnects or stops, switch to:** the backup output. It switches at once and the music keeps playing; it switches back between songs.
- **Master level**, **Balance**, **Left trim** and **Right trim**: set once for the room.

## Volume

![Volume](docs/help/img/settings-volume.png)

- **Even out song volumes (normalize):** plays every song at the same loudness. Keep it on.
- **Target loudness:** −16 LUFS is recommended.
- **Most a quiet song can be turned up:** a limit, so a very quiet file isn't boosted too far.
- **Safety limiter** and **Limiter ceiling:** stop anything ever getting too loud. Keep it on.

## EQ

![EQ: the Room EQ and the 32-band EQ](docs/help/img/settings-eq-calibrated.png)

- **EQ** (5 bands): for taste, on top of everything else. **Cut rumble below 60 Hz** removes stage thumps and wind noise.
- **Room EQ:** the room correction from Part 3, with the same screen: **On**, the **Speakers** preset, **Target**, **Extra bass**, **Strength**, **Align speakers** and **Polarity** (flips a speaker that's wired backwards). **Measure the room…** opens the measurement; **Clear correction** takes it off.
- **Saved rooms:** type a name and click **Save room** to keep this venue's settings: the Room EQ, the 32-band EQ, master, balance and trims. Pick it from the pulldown next time.
- **Fine-tune by hand: 32-band EQ** (folded away; most shows don't need it): click it to open, then drag a band up or down, on top of the Room EQ. **Reset to flat (0 dB)** clears it. It opens by itself when you've set it.

## Audio Fixer

![Audio Fixer, simple view](docs/help/img/settings-fixer.png)

Makes the music sound fuller and clearer. Tick **On** to use it. Start with a **Preset** (for example *Dance recital (all-round)* or *Small speakers / portable PA*), then adjust by ear.

- **Weight:** deepens and fills out the bass: an octave below (needs speakers or a subwoofer that go low) plus its harmonics.
- **Air:** adds sparkle to the top end.
- **Depth:** makes the bass heard on small speakers.
- **Glue:** evens out loud and quiet parts.
- **Tone:** darker or brighter.
- **Width:** narrower or wider stereo.
- **Volume:** the master level.
- **Live tools:** **Clean** (removes rumble, hum and room noise), **Smooth** (softens harsh S sounds) and **Level** (keeps the loudness on target).

Drag a knob up or down, scroll on it or use the arrow keys. Double-click puts it back. **Detailed** shows every band's settings for experts.

**Mid Verb** (further down) adds a little reverb for a very "dead" room. It has its own **On** switch.

![Mid Verb](docs/help/img/settings-midverb.png)

**Effect versions** (at the bottom of the page): the Audio Fixer and Mid Verb are the StreamingIdiot plugins' own processing, and they get updates of their own. When you check for updates, newer effects are offered in a banner (**Update effects**), never during a show, and swap in straight away with no restart. **Check for effect updates** looks now. **Open the Effects folder** shows where updated effects are kept: you can also drop an effect file (`.wasm`) from a StreamingIdiot Plugins release in there and restart the app.

## Playback

![Playback](docs/help/img/settings-playback.png)

- **New songs: after the song:** the default for new songs (Wait for GO is usual).
- **Default crossfade**, **"Fade to next" takes** and **"Fade out" takes:** times in seconds.
- **Warn before a cue:** how early the next cue turns amber.
- **GO fades out pre-show music**, **Skip silence at the start and end of new songs**, and **If the app has to restart mid-song, carry on playing:** keep these on.
- **Hot sounds:** how much the music ducks, and the hot sound level.
- **Stream Deck:** let the Recital Show Player plugin for Elgato's Stream Deck run the show, and install it (see "Run it from a Stream Deck"). It shows whether one is connected.
- **Launchpad:** use a Novation Launchpad Mini or X to run the show (on by default; see "Run it from a Launchpad"). It shows whether one is connected.

## Phones

Paste the WordPress **Connection code**, **Test connection**, and tick **Send live status to phones** (Part 6).

## Streaming

Where to stream, quality, encoding, the speed test, **Start streaming**, and the **Stream picture**: logo, title, colour, progress line, and what to show when the backstage camera is on (Part 7).

![Stream picture](docs/help/img/settings-stream-picture.png)

## Reliability

![Reliability](docs/help/img/settings-reliability.png)

- **Copy all files into the show folder:** do this if any music is on a USB stick, a network drive or in Downloads.
- **Software drawing:** only if the screen flickers, goes black or freezes (takes effect after a restart).
- **Backup laptop:** Part 5.
- **Updates:** be told about new versions, or **Check now**.

---

# Part 9 — Troubleshooting

| Problem | What to do |
|---|---|
| Space or the other keys do nothing | Another window has the keyboard. Click the bar at the top that says "Keyboard shortcuts are off…", or click anywhere in the app. |
| A file is missing | Run **Preflight** and click **Find missing files…**, then choose the folder where the music is now. |
| No sound | Check **Settings → Output & level → Play through**, the cable and the desk fader. Try **Test & calibrate → Both**. |
| The sound card was unplugged | The app switches to the backup output by itself. Plug it back in; it switches back between songs. |
| A video says CAN'T PLAY | The computer can't show HEVC video. In Preflight, click **Convert HEVC videos to H.264**. |
| The screen flickers or goes black | Tick **Software drawing** in Settings → Reliability and restart the app. |
| Phones aren't updating | Check the **Phones** pill. In Settings → Phones, click **Test connection**. Check the laptop's internet. The show itself is never affected. |
| "The website refused the desktop key" | Copy the connection code from the show in WordPress again (someone may have clicked **Make a new key**). |
| A song from the website has no music | The studio hasn't uploaded it yet, or the download failed. Open **Website** and click **Download missing music**. |
| "Its fingerprint didn't match" | The file was damaged on the way, or changed on the website after it was published. Ask the studio to publish again, then review. |
| The phone link says "not found" | In WordPress, **Settings → Permalinks → Save Changes**. |
| The backup laptop can't connect | Both must be on the same network. Check the address and code. On Windows, allow Recital Show Player on the network. |
| Room EQ says "Too quiet" | Check the right microphone is chosen and the speakers are on, and turn the amplifier up a little. |
| Room EQ says "Too loud: the mic clipped" | Turn the microphone's input gain or the amplifier down a little and measure again. |
| Room EQ says a speaker seems wired backwards | Its + and − are swapped somewhere. Swap them back if you can. If you can't rewire the room, click **Flip the right (or left) speaker** under the note, or set **Polarity** in the Room EQ panel. It flips that speaker in the app instead, for the speakers only (not the stream), and is saved with the room. |
| The app closed during the show | It starts again by itself within a few seconds and carries on the song (with **If the app has to restart mid-song, carry on playing** on). If it doesn't, open it again: it stands by on the song that was playing. If it restarts three times in a few minutes it stands by instead of playing, so check that song's file. On a main laptop with a backup it always stands by, in case the backup took over. |
| Something else | **File → Show log folder** has a record of everything. Send the latest log to whoever supports you. |

---

# Keyboard shortcuts

| Key | Action |
|---|---|
| Space | GO |
| F | Fade to next |
| Esc | Fade out, stand by on the next song |
| Shift+Esc | Stop, stand by on the same song |
| P | Pause or resume |
| R | Restart the song |
| C | Add a cue |
| 1–8 | Hot sounds |
| B | Lobby music play / fade out |
| Alt+↑ / Alt+↓ | Move the selected song |
| Ctrl+N / O / S | New / Open / Save show |
| Ctrl+I | Add music or video |
| Ctrl+P | Run sheet (PDF) |
| Ctrl+K | Preflight |
| Ctrl+T | Test & calibrate |
| Ctrl+, | Settings |
| Ctrl+Shift+O | Video output |
| Ctrl+Shift+M | Show mode |
| Ctrl+Shift+T | Take over from the main laptop (backup) |

On a Mac, use **Cmd** instead of Ctrl.
