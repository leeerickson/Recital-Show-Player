=== Recital Live ===
Contributors: choreographyworkbook
Tags: dance, recital, live, show, theatre
Requires at least: 5.8
Tested up to: 6.8
Requires PHP: 7.4
Stable tag: 0.4.8
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Follow a recital live on your phone: what's on now, what's next, timers, and cues and props for the crew.

== Description ==

Recital Live works with the Recital Show Player desktop app. While the show runs, the desktop sends what's playing to your site, and anyone with the link can follow along on their phone:

* the dance on stage now, its music and class, and its number in the running order
* how long it has been going and how long is left, ticking live
* what's up next, and how much of the whole show is left
* messages from the desk, like "Intermission — 15 minutes", with a countdown
* the full running order, with finished numbers dimmed

Crew (techs, teachers, prop people) can type a crew code to also see:

* the current lighting, spot, sound, stage and prop cues, the next cue with a countdown, and the cues coming up
* filters so each department only sees its own cues
* the props for this number and the next one

Studios can also build the whole show here: show details, the running order, the music and video (uploaded in small pieces, so big files get past the host's upload limit), dances, classes, notes, props, cues, intermissions, lobby music and hot sounds. **Publish to the show player** sends it to the desktop app, which downloads the music and asks before applying any later changes.

The phone page is made for a dark theatre: dark, big and easy to read. It can be added to the Home Screen, keeps the screen on if you ask it to, and keeps showing the last update if the signal drops.

== Using it ==

1. Go to **Recital Live → Add show**, give the show a name, and click **Publish**.
2. Optional: set a **crew code** so only crew see cues and props.
3. Copy the **connection code** and paste it into the Recital Show Player desktop app.
4. Share the **link for phones** (it looks like `https://yoursite/recital/spring-2027/`). A QR code on the program or a sign in the lobby works well.

To put the live view on a normal page or post, use the shortcode `[recital_live show="spring-2027"]`. Options: `height="800"`, `width="480"`.

Untick **Listed** to keep a show out of the "Other shows" menu on the phone page.

If the link for phones says "not found", go to **Settings → Permalinks** and click **Save Changes** once.

== Privacy ==

Recital Live doesn't use cookies or track visitors. A crew code typed on a phone is remembered on that phone only.

== Changelog ==

= 0.4.8 =
* Phone page: the battery level in the top-right corner (Android phones, Fire tablets and laptops), amber below 30%, red below 15% with a reminder to plug in. iPhones don't share it, so it doesn't show there.

= 0.4.7 =
* Phone page on a tablet turned sideways: the left side is tighter, so Now, Cues and the whole Up next box fit on the screen. Up next is on one line, the rest of the cues scroll in their own box, and on short screens the cue filters are left out.

= 0.4.6 =
* Phone page: the Cues box sits under Now playing, above Up next.
* Phone page in two columns: the number on now lines up with the top of the Now box, so nobody has to scroll to find it.

= 0.4.5 =
* Phone page in landscape (a phone turned sideways, a tablet or a laptop): what's playing on the left, the running order on the right. The running order follows the show: the number on now opens with its details and stays in view, then closes when the next one starts.
* The phone page is always dark, even on phones set to light mode.

= 0.4.4 =
* Crew can play the songs on their phones: with the crew code typed, each song that has music on the website gets a play button in the running order, with a bar to jump through it. The music is only offered to phones with the crew code.

= 0.4.3 =
* Print rundown: a rundown for the crew, for reading in the dark. A cover with the running order, then one page per number with the cues always in the same place, props, crew notes and what's next. A number never runs onto a second page.

= 0.4.2 =
* Listen to the uploaded music: a play button beside each song, lobby song and hot sound, with a bar to jump through it, so you can check that the right file was uploaded.

= 0.4.1 =
* Fix: uploads of songs bigger than about 4 MB failed with "That piece of the upload is too big".

= 0.4.0 =
* Build the show's playlist on the website: show details, running order, music and video, dances, classes, notes, props, cues, intermissions, lobby music and hot sounds. Uploads go in 2 MB pieces and resume after a dropped connection.
* "Publish to the show player" makes a new version with a list of what changed, and the show screen says whether the desktop app has it.
* The desktop app downloads the published playlist and is told about new versions on the status reply. Cues entered at the desk can be sent back.

= 0.3.2 =
* The show screen now points to the right place in the desktop app for the connection code (Settings → Phones).

= 0.3.1 =
* The running order shows where the intermission is (from intermission markers in Recital Show Player), with its length and message. It's highlighted while the intermission is on, and dimmed once the show carries on.

= 0.3.0 =
* Crew chat: crew with the crew code can message the booth from their phones, and the booth can reply from Recital Show Player. Needs a crew code on the show.

= 0.2.0 =
* Much lighter on the web host with many viewers: each update from the desk is also saved as a small file that phones read directly. Phones check in with WordPress once a minute instead of every two seconds. Crew (with the crew code) are unchanged.

= 0.1.0 =
* First version.
