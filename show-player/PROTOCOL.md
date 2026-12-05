# Recital Show Player ↔ Recital Live (WordPress) protocol

The desktop app pushes the show's state to the WordPress site. Phones read it from the site.
The desktop never waits on the site: if the site is slow or offline, the show keeps running
and the app retries in the background.

## Connecting

In WordPress (**Recital Live → Shows → Edit**), each show has:

- a **slug** (for example `spring-2027`) → mobile link `https://site/recital/spring-2027/`
- a **desktop key**: a random 32-character secret the desktop app sends to publish
- an optional **crew code**: viewers who enter it see cues and props; without it they see the program and timers
- **Listed**: whether the show appears in the "Other shows" menu on the mobile page

The admin page shows a **connection code** to paste into the desktop app. It's base64 of
`{"url":"https://site","show":"spring-2027","key":"<desktop key>"}`.

## Endpoints (all under `/wp-json/recital-live/v1`)

| Method | Path | Auth | Body / result |
| --- | --- | --- | --- |
| GET  | `/ping` | none | `{ ok:true, plugin:"recital-live", version, server_now }` |
| POST | `/shows/{slug}/program` | header `X-Recital-Key` | Program JSON (below). Stored as-is (max 512 KB). Returns `{ ok:true, server_now }` |
| POST | `/shows/{slug}/status` | header `X-Recital-Key` | Status JSON (below). Stored with `received_at` = server time in ms. Returns `{ ok:true, server_now }` |
| GET  | `/shows/{slug}` | optional header `X-Recital-Code` or `?code=` | `{ show:{slug,title,has_code}, crew:bool, program, status, received_at, server_now }` |
| GET  | `/shows` | none | `{ shows:[{slug,title,url}] }` (listed, published shows only) |
| GET  | `/shows/{slug}/playlist` | header `X-Recital-Key` | The published playlist (below). `?have=N` tells the site which version the desk has. 404 `recital_no_playlist` if nothing is published |
| POST | `/shows/{slug}/playlist/cues` | header `X-Recital-Key` | `{ rev, items:{ "<item id>":[cues] } }`: cues from the desk. 409 `recital_old_rev` unless `rev` is the current version |

- Wrong or missing key → 403 `{ code:"recital_bad_key" }`. Unknown slug → 404.
- Times are milliseconds. `server_now` lets phones correct their clock: the phone works out
  how long ago the status was sent as `server_now - received_at` and adds that to running timers.
- When the viewer is **not crew** (the show has a crew code and it wasn't given, or was wrong),
  the site removes `cues`, `props` and `notes` from every track in the program, and `cue`,
  `next_cue`, `upcoming_cues` and `props` from the status before sending.
- Props are only ever sent for tracks where `show_props` is true (the desktop already leaves the rest out).

## Program JSON (sent when the playlist changes)

```json
{
  "show": "Spring Recital 2027",
  "updated": 1767225600000,
  "tracks": [
    {
      "id": "t1", "n": 1, "title": "Rise Up", "dance": "Senior Jazz", "class": "Jazz 4",
      "duration": 192.4, "type": "audio", "transition": "stop",
      "notes": "Teacher: Ms Kim",
      "show_props": true,
      "props": ["2 chairs SL", "Red umbrella"],
      "cues": [ { "t": 12.0, "type": "light", "text": "LX 14 go" } ]
    }
  ]
}
```

`transition` is `stop`, `straight` or `crossfade`. Cue `type` is `light`, `prop`, `spot`, `sound`, `stage` or `note`.

## Status JSON (sent every 2 s while anything is happening, and at once on any change)

```json
{
  "state": "playing",
  "sent_at": 1767225600000,
  "index": 3,
  "track_id": "t4",
  "position": 41.2,
  "duration": 192.4,
  "rate": 1,
  "show_remaining": 2710.5,
  "next_track_id": "t5",
  "cue": { "t": 40.0, "type": "light", "text": "LX 22 go" },
  "next_cue": { "t": 58.5, "type": "spot", "text": "Spot 1 pick up Ava DSL" },
  "upcoming_cues": [ { "t": 58.5, "type": "spot", "text": "…" } ],
  "props": ["2 chairs SL"],
  "filler": { "playing": true, "title": "Intermission mix" },
  "message": "Intermission — 15 minutes",
  "countdown_left": 900
}
```

- `state`: `idle` (show not started), `standby` (waiting for GO on track `index`), `playing`, `paused`,
  `intermission`, `ended`.
- While `playing`, phones count `position` up and `duration - position` down using the clock correction.
- `message` and `countdown_left` (seconds left when the status was sent; phones subtract the age the same
  way) are optional: the desktop's "Message to phones" box and intermission countdown.

## Crew chat

Only for shows with a crew code. Messages are `{ id, t, from, role, text }` (`role` is `crew` or `desk`; `id` grows with time).

| Method | Path | Auth | Body / result |
| --- | --- | --- | --- |
| POST | `/shows/{slug}/chat` | `X-Recital-Code` (crew) or `X-Recital-Key` (desk) | `{ name, text }` → `{ ok, message, chat:[last 30] }`. Text is plain, at most 280 characters. Crew are limited to one message every 1.5 s (429). The desk may send `{ clear:true }`. No crew code on the show → 403 `recital_chat_off`. |

- The desk adds `chat_after` (the newest id it has) to each status POST; the reply carries `chat_on` and `chat` (messages newer than that). `chat_after` is not stored.
- Crew phones get `chat_on:true` and `chat` (last 30) in `GET /shows/{slug}` when they send the crew code. The public file never contains chat.

## Playlist built on the website (plugin 0.4+)

The studio can build the show in WordPress (the show's **Playlist for the show player** box) and publish it.
Each publish increases the playlist version (`rev`). The status reply (and the program reply) carry
`playlist_rev`, so the desk knows about a new version within one status round trip without asking again.

### Published playlist (`GET /shows/{slug}/playlist`)

```json
{
  "v": 1, "rev": 4, "published_at": 1767225600000,
  "show": { "title": "Spring Recital 2027", "slug": "spring-2027", "date": "2027-05-15", "time": "18:00", "doors": "17:30", "venue": "Riverside Theatre", "notes": "" },
  "items": [
    { "id": "wA1b2C3d4E5", "kind": "track", "title": "Rise Up", "dance": "Senior Jazz", "class": "Jazz 4", "notes": "",
      "transition": "stop", "xfade": 3, "enabled": true, "show_props": true, "props": ["2 chairs SL"],
      "cues": [{ "id": "c1", "t": 12, "type": "light", "text": "LX 14 go" }], "file": 1234 },
    { "id": "wB2", "kind": "break", "minutes": 15, "message": "Snacks in the lobby" }
  ],
  "lobby": [{ "id": "l1", "title": "Pre-show mix", "file": 1240 }],
  "hots": [{ "id": "h1", "label": "Fanfare", "color": 2, "file": 1241 }, null, null, null, null, null, null, null],
  "files": { "1234": { "id": 1234, "name": "03_Rise_Up.mp3", "url": "https://site/wp-content/uploads/2027/04/03_Rise_Up.mp3", "size": 5123456, "sha256": "…", "mime": "audio/mpeg", "length": 192 } },
  "history": [{ "rev": 4, "at": 1767225600000, "by": "website", "who": "Studio Owner", "changes": ["Added #5 Finale (Everyone)", "Running order changed"] }]
}
```

- Item `id`s never change, so the desk can match songs across versions (the desk uses them as track ids).
- `transition` is `stop` (wait for GO), `straight` or `crossfade`. Cue `type` is `light`, `spot`, `sound`, `stage`, `prop` or `note`.
  Cue `t` is seconds from the start of the music file (not from a trim point).
- `file` is a Media Library attachment id (0 for "no music yet"). `files` gives each file's public address, size and SHA-256.
  Files are downloaded straight from the Media Library address; the web server's Range support lets the desk resume.
- `history` is the last 10 publishes, newest first. `by` is `website` or `desk`.

### Who owns what

The website owns the content: order, titles, dances, classes, notes, props, music, intermissions, lobby music and hot sounds.
The desk owns the sound: levels, loudness, trims, fades, desk settings and room EQ. Cues are shared.

The desk keeps the version it last applied (the base) and compares three ways: base, website and desk. A field changed
only on the website is offered as a change; one changed in both places is offered as a conflict ("Use the website's" or
"Keep mine"). Cues are compared one by one by id, so cues added at the desk are always kept.

### Cues from the desk (`POST /shows/{slug}/playlist/cues`)

The desk sends the full cue list for each song whose cues changed. The site writes them into the published playlist as
a new version (history `by: "desk"`) and into the studio's draft for songs whose cues the studio hasn't changed since the
last publish. Songs with unpublished studio cue edits are listed in the reply as `kept`. Reply: `{ ok, rev, changed, kept }`.

### Editor endpoints (signed-in WordPress users who can edit the show; cookie + `X-WP-Nonce`, or an application password)

| Method | Path | Body / result |
| --- | --- | --- |
| GET  | `/admin/shows/{id}/playlist` | `{ draft, files, rev, published_at, dirty, history, synced_rev }` |
| POST | `/admin/shows/{id}/playlist` | `{ draft }`: saves the draft (cleaned) and returns the same as GET |
| POST | `/admin/shows/{id}/publish` | optional `{ draft }`. `{ ok, rev, nothing, changes, warnings, state }` |
| POST | `/admin/upload?show={id}` | one piece of a file (body = bytes, at most 2 MB). Headers `X-RL-Upload` (16–40 letters/digits chosen by the browser), `X-RL-Offset`, `X-RL-Total`, `X-RL-Name`. 409 `{ received }` if the offset isn't where the site is, so the browser resumes from there. The last piece answers `{ done:true, file:{ id, name, url, length }, sha256 }` |
