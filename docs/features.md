# What bside does

## Friend Activity, in realtime

- **Transport ladder** (`--transport auto`): Dealer WebSocket push (listening-activity and presence topics), then Mercury presence subscriptions (up to 50 friends), then spclient HTTP polling every `--interval` seconds (default 15, minimum 10). Push transports resync the whole feed every 60 s. While stuck on polling, bside retries push every 5 minutes. Errors back off exponentially, up to 10 minutes for polling and 60 s for reconnects. Pin one transport with `--transport dealer|mercury|poll`, and dump raw frames with `--debug-push`.
- **Full metadata**: batched extended-metadata lookups (`TRACK_V4`, `EPISODE_V4`, album, artist) fill in all artists, album, duration, popularity, explicit flag, release date, label, ISRC and cover art. Podcast episodes are tracked too.
- **Context for every play**: Liked Songs, public and private playlists (with owner when known), albums, artists, radio and DJ.
- **You, too**: a hidden Spotify Connect observer device reports your own playback, so you appear in the feed and in your own stats.

## Your Spotify history & gap-filling

Right after sign-in — and periodically on reconnect and while running — bside syncs your account's internal Spotify play history so both pre-bside listening and plays from other devices while bside was closed are captured without double counting.

- **What it knows**: which song started when, across all your devices. Songs left within 30 seconds are not counted.
- **No double counting**: live-recorded listens are always preserved untouched with their playlist context, exact time listened, and skip verdict. Incremental syncs stop paginating as soon as they reach already-synced history.
- **Extended Streaming History import**: under **Settings → Account**, you can also import your official Spotify Extended Streaming History `.zip` archive or `.json` files locally for full multi-year backfills (idempotent on re-import).

## Listen Along

Follow a friend from the live feed, or enter a username, `spotify:user:` URI or profile link, and bside drives your Spotify to match them:

- Starts their current track at their estimated position: time since they started it plus a latency offset (default +500 ms). It plays inside their playlist or album when that context can be shared.
- Follows track changes in real time and pauses when they pause (optional). It re-seeks automatically when drift exceeds a threshold (default 5 s, adjustable from 1.5 to 60 s, with a 15 s cooldown).
- If you pause, bside leaves your player alone until you press play again.
- If you skip to something else, the session is marked diverged until the host's next track. Enable **Stop on manual skip** to end the session instead.
- Your own Spotify's crossfade doesn't count as skipping. If it is longer than the host's, you hear your next song until the host's starts, so it works best when both have the same crossfade.
- You choose which Spotify Connect device plays. Listen Along waits for the host to press play and recovers when no device is active.
- Start it from a friend's card on Home or in Friends, from their own page, or from the player bar's popover. Sync, drift, latency and device options live under **Settings → Listen along**.

## Jam

Choose [**Spotify Jam** or **bside Jam**](assets/screenshots/spotify-jam.png) in **Settings → Links → Jam mode**. Friends can join a native Spotify Jam from Spotify or bside. Paste either kind of invitation into bside to join a friend.

In a **bside Jam**, everyone listens in their own Spotify through bside. Friends can see who is there and what plays before they join. You do not have to follow each other.

- One queue for everyone. All who listen can pause, skip and sort it, or only you, if you prefer.
- Whoever picks another song in Spotify is let go, and comes back with **Listen again**.
- Without bside, for example on a phone, the link opens a page that shows what plays and takes songs. Music does not play there.

[More about Jams](jam.md)

## Discord Rich Presence

In the desktop app (whether running locally or connected to a remote bside server), open **Settings → Share → Discord** to show what you play on your Discord profile. Sharing starts off. Run the Discord desktop app on the same computer and allow activity sharing in Discord.

Turn on **Show on Discord** to use bside’s shared Discord application. You don’t need a developer account, bot or token. The status follows your Spotify account even when the music plays on another device. Pause, stop, sign out, turn off sharing or quit bside to clear it. If Discord opens later or restarts, bside reconnects automatically.

Choose what friends see right below the switch, with a live [**Discord preview**](assets/screenshots/discord-presence.png) on the right. You can configure these options before turning on sharing. While sharing, the preview shows what bside prepares for Discord, even if Discord is closed. Discord controls the final layout.

- The title and artists appear with optional album artwork, playback progress and **In a Jam** or **Listening along with a friend**.
- **Today’s listening** adds one total for the current local day. Choose plays, minutes or distinct artists. This starts off and uses the signed-in listener’s local history.
- **Listen on Spotify** opens the current track or episode.
- **Open bside** takes friends to the public bside site. On a computer, the browser can ask to open their own desktop app. They can also try the demo or download bside. This opens no invitation and never starts playback.

Both buttons start on for new setups. Upgrading keeps the existing sharing choice and leaves both buttons off.

This works when the desktop app runs bside on this computer. It stays off in the CLI, Docker, the demo and the desktop app connected to a separate server. The local desktop API reads and replaces the preferences with `GET` and `PUT` at `/api/discord/settings`. The fields are `enabled`, `show_cover`, `show_progress`, `show_context`, `daily_stat` (`off`, `plays`, `minutes` or `artists`), `spotify_button` and `bside_button`. `GET /api/discord/preview` returns the current activity or `null` when nothing is shared.

## Lyrics

Press the microphone in the player bar, or **L**, to read along in the window. The fullscreen player (**Shift+F**) shows them next to the cover, or alone on the screen (**T**).

- They come from Spotify, or from [LRCLIB](https://lrclib.net) if Spotify has none that follow the song. Click a line to jump there.
- Some songs only have words without times. They scroll by themselves at an even pace: once the singing has probably reached the middle of the screen, and until the end of the song. That is a guess, so no line lights up. Scroll to the right place yourself and they go on from there. With reduced motion turned on they stay still.
- Where nobody sings, three dots fill up until somebody does again. In the few songs that say when each syllable is sung, the line fills up along with the voice.
- There are two looks. **Lines** shows the whole text moving along with the song. **Record** shows one line at a time on a large record with your picture on its label, or that of the friend you listen along with. Scroll there to see the whole text; it goes back to the song by itself.
- The background is a slowly moving gradient of the cover's colors, one flat color of the cover, or black.
- **Moves with the song** lets the light, the cover and the record follow the song. The bass lights the floor, a snare lights one side and then the other, always the same side for the same place in the bar, and guitars that never let go close in from both. Each harmony of a song has its own corner, so the light changes with the chords, and single notes that stand out, as in a solo, light up from behind the cover, or from below in a calm song: always the same place for the same note. All of it shines in the colors of the cover.
- What is louder and what is new gets more light, so a guitar over quiet drums is seen before the drums, and fast drums do not flicker. Before a drop the light gathers at the sides, goes out for a moment and then opens up. No side ever flashes more than three times a second.
- **Full** is the default. **Calm** keeps the harmonies, the notes and the slow changes, softer, and has no flashes or shaking. **Off** keeps the usual background and record animation. If your device asks for less motion (in Windows: **Animation effects** turned off), this starts at **Off**. Choose **Full** or **Calm** and it moves anyway.
- The effects use Spotify's analysis of each track, so bside does not listen to anything. They follow the same timing adjustment as the lyrics and work in fullscreen even with lyrics hidden. The analysis knows which note is played, but not by which instrument, and it is not always right. Drums are found by what comes back in the bars around, so a quiet or unusual one stays dark rather than flashing at random. A loud chorus can register as a drop, and some songs have no analysis at all.
- **Settings → Lyrics** has all of this, and the size (also **+** and **−**), the alignment, whether the other lines show, and whether the text comes earlier or later. Bluetooth speakers often need it a little later. The **Aa** button next to the lyrics has what you change most. Every device keeps its own settings.
- The screen stays on while they are open and music plays, if the browser allows it.

## Command palette

Press **Cmd+K** on macOS or **Ctrl+K** on Windows and Linux to open the [command palette](assets/screenshots/command-palette.png). Type a page, folder, playlist, friend or player action, or search Spotify for music. Use **↑** and **↓** to choose, **Enter** to open or play, **Shift+Enter** to queue a song and **Esc** to close.

## Library

- [**Podcasts**](assets/screenshots/podcasts-library.png) brings together the shows you follow and **Your episodes**. Find either in Search or the command palette. Open a [show](assets/screenshots/podcast-show.png) to read episode descriptions and use the plus to follow the show or save an episode. Press the check to undo it. Episodes pick up where you left off when Spotify supplies a resume point. The player skips back or ahead 15 seconds, and the episode title opens the show when known.

- **Your Spotify library**: Liked Songs, playlists with folders, saved albums and followed artists. Search, and pages for artists, albums and playlists show which of your friends listen to them, and who does right now.
- **The plus** next to a song saves it to Liked Songs and turns into a check. A song that is already in Liked Songs or in one of your playlists has the check from the start. Pressing the check opens a list of Liked Songs and your playlists where you put the song in or take it out.
- **Blends** show the cover in the center of the record. Press a face on the rim to open a profile. Each song shows who it was picked for. Your taste match is above the songs, and a press on it opens the story cards Spotify's phone app has.
- **Save an album, follow an artist or keep somebody's playlist** with the plus on its page. This also changes your library in Spotify. Another press takes it out again.
- **Find a song in a playlist** with the magnifier above its songs, on the right. It looks through titles, artists and albums, in Liked Songs too, and shows the songs that fit as you type.
- **Tempo and key** stand next to every song of a mixed playlist when there is room, and you can sort by them while Mix is on. The key is written like on a DJ's wheel: songs with the same or neighboring numbers go well together, such as 8A with 7A, 9A or 8B. Point at it to see its name. They come from Spotify, which doesn't know them for every song.
- **Smart Shuffle** is the third state of the shuffle button, after the usual shuffle: Spotify then mixes songs of its own into your playlist. They have a star in the queue. The button only has this state where Spotify offers it, which is in playlists and Liked Songs, but not for albums, artists or the DJ.
- **Shared playlists** show who can add songs and how many people share the playlist. Press a name to open that person’s profile.
- **Mix** lets the songs of a playlist flow into each other instead of stopping and starting. Spotify plans the transitions and its player makes them. The switch is above the songs of any playlist Spotify lets you mix — your own playlists, Blends, Made For You, and playlists of others — and is the same one as in Spotify's apps, so it counts there too. You can press it while the playlist plays: the song goes on, and shuffle goes off, because a mix is made for the songs in their order. While a song from the queue plays, a mix that you turn on starts the next time you play the playlist. Some speakers and TVs don't make transitions.
- **Smart reorder** appears next to **Mix** when mixing is on. It keeps the first playable track in place and pairs the rest by tempo and key. You can hear the new order right away, even if the playlist is already playing. The preview lasts for this window. Press **Undo** to discard it, or **Save order** on playlists you can edit to change the playlist in Spotify. After saving, **Undo reorder** restores the original order while the window is open and the playlist is unchanged.
- **Right-click a cover, a row on the left or the best match of a search** to play it, add all of it to the queue (up to 100 songs at once), save it, pin it, go to the artist or copy the link. On phones, hold a row of the library.
- **Your own playlists**: create, rename and delete them, add and remove songs, and drag songs into another order. These changes are made in your Spotify account, so you see them in Spotify's apps too. New playlists are private.
- **Folders, order and pins** are bside's own. They start out as they are in Spotify. Once you change something, bside keeps its own arrangement and leaves the one in Spotify alone. It is stored on the computer that runs bside, so the desktop app, the browser and your phone show the same. You can pin anyone's playlist to the panel on the left. On phones and with **Big record**, pins come first in the Library.
- Playlists you make in Spotify show up by themselves, and deleted ones disappear. While Spotify doesn't answer, the last known library stays.
- Artists and albums you opened once show up at once the next time, also after a restart, and are brought up to date meanwhile.
- If Spotify refuses a change, bside says so and shows what is really there. It never sends a change twice.
- Only the dashboard's owner can change anything. Party and Jam guests can't, except for [the music itself](party.md) if the host of a party allows it.

## DJ

Open the DJ in the panel on the left or in the Library and tell it what to play, in your own words, like on the phone. It says what it understood and plays songs for it.

- **Everything the DJ says** stands in the talk: its first reaction, how it announces the songs, and what it says after the last one. That is also so when it picks by itself or you let it pick something else.
- **While it talks**, its words light up one after another, and a cover lights up when the DJ names the song or the artist. Spotify doesn't say when each word is spoken, so bside works it out from the length of the clip. With reduced motion turned on the text is simply there.
- **Press a cover** to go to that song. The DJ stays on and goes on from there. A song from an earlier answer comes in between, and then the DJ goes on where it was. When the DJ is off, the song plays alone.
- **Moods** are requests you keep. Each is a record in its own colors, or with a picture of yours, and a press on it starts the DJ with that request. There are a few to begin with. Change them, delete them, or make your own: **Try it** plays what you wrote before you save it.
- **Keep as a mood** and **Save as a playlist** stand below the DJ's last answer. The playlist is a normal one in your Spotify account.
- **Voice** and **Talks** are behind the three dots on the DJ's page, like in Spotify's app on the phone. Pick who the DJ is, with a sample of each voice, and whether it introduces each set or just lets the music play. Both belong to your Spotify account, so they are the same on the phone, and they are heard from the next set.
- Spotify doesn't tell bside which voice you picked on the phone. bside learns it as soon as the DJ speaks. Until then no voice is marked.
- **Clear the talk** is in the same menu.
- The talk and the moods are stored on the computer that runs bside, for each Spotify account. After eight hours without a request the DJ starts with an empty page again.
- Not every player can take a request to the DJ. bside says so when yours can't. The [player in the desktop app](#music-from-bside-itself) can.
- In somebody else's Jam the DJ can't be asked.
- Shuffle is switched off while the DJ plays, because Spotify doesn't shuffle its songs.

## Hidden playlist rebuild and exports

- Each logged play stores its context URI, type, owner and a private flag. Liked Songs appear as `spotify:user:<id>:collection`. A private playlist appears as a URI whose name and tracklist Spotify won't give you.
- `bside contexts --private-only` lists them. `bside rebuild` turns one into a deduplicated tracklist with play counts and first and last seen times.
- Formats: `table`, `urls` (one paste-ready `open.spotify.com` link per line), `m3u8`, `csv` and `json`. **Library: From friends** does the same with copy-links, copy-URI, M3U8 and CSV buttons, and can play the context.

## Sessions, skips and repeats

A per-listener state machine turns raw "now playing" presence into clean plays:

- **One row per real listen.** After a restart or reconnect, in-progress plays are rehydrated from the database instead of being counted twice. Resuming the same track within 12 hours continues the same play, and listened time accumulates across pause/resume segments.
- **Skipped**: a track of 30 s or longer that stopped before its halfway point. **Completed**: at least 80% listened. Skips stay in the history and in rebuilt playlists, but they are not plays: totals, top lists, charts and taste overlap leave them out.
- **Repeats**: a genuine back-to-back replay counts as a second play once it has run for about half the track (at least 30 s), which rules out end-of-track heartbeats. Timer-inferred loops are off by default (`--max-inferred-repeats`).
- **Stuck presence**: a feed stuck on "playing" is closed once, after the track length plus 5 minutes (15 minutes minimum). It never produces extra plays.
- **Sessions**: one continuous listening stretch per person, ended by a pause or by going offline.
- `bside repair` merges duplicate listens, removes DJ voice clips logged as tracks, and corrects skip flags left by older versions.

## Stats, heatmap and taste overlap

- **Stats** in `bside stats`, your Listening page and Friends → Stats include plays, listening time, unique tracks and artists, active days, current and longest streak, sessions and average session length, skip rate, average popularity with the most obscure and most mainstream track, top tracks and artists, most-skipped tracks, listening sources, release decades, weekday and hour charts, and a **7×24 weekday-by-hour heatmap** in local time.
- The **Genre taste map** in `bside genres` and Friends → Taste match uses artist genres fetched in the background and cached. Genre similarity is blended into the match score, so two friends who play different artists from the same scene still match.
- **Versions**: a single and its album version have different Spotify links but the same ISRC, so top tracks, unique tracks and taste overlap count them as one track. History and rebuilt playlists keep the version that was played.
- **Compatibility**: artist and track similarity (`0.75 × artists + 0.25 × tracks`), with genre similarity blended in once enough of both friends' plays are tagged. Each similarity is a **weighted cosine similarity** over play counts, with each count weighted by `ln(1 + plays)`. Heavy rotation counts for more, but a single looped song can't dominate.
- **Taste bridges**: for each pair, in each direction, up to 4 tracks by artists you already share that the other person plays and you haven't heard (at most 2 per artist), plus up to 4 of their core artists you have never played, each with a starter track.
- **Trendsetters**: for every track that two or more people played, bside records who played it first and ranks people by first plays. A song you already had in your Spotify history has no first player, because bside can't know when your friends first heard it.

## Profiles, changelog and social graph

- **Profile snapshots** every 30 minutes (`--profile-interval`), or on demand with `bside profiles --refresh`. Each snapshot records display name, avatar, follower and following counts, public playlists and recently played artists.
- **Changelog** (`bside changes` and the Friends view) records renames, follower count changes, public playlists added and removed, new recently played artists, followers gained and lost, and follows and unfollows.
- **Social graph**: follower and following lists for you and every tracked friend, with first-seen dates, mutuals, who in your circle follows whom, and new and removed connections over time.

## Web dashboard

`bside ui` serves a React dashboard that is compiled into the binary. Every view has its own URL (`/`, `/friends`, `/friends?friend=…`, `/friends/activity`, `/friends/stats`, `/friends/taste-match`, `/library`, `/history`, `/playlists?context=…`, `/you`, `/you/listening`, `/you/taste`, `/you/connections`, `/party`). On desktop click your picture or name to open your profile. The dots beside it open account actions. On phones tap **You**.

| View | What's there |
| --- | --- |
| **Home** | What you played last, to go on with, the friends who are playing right now, and the songs all of them play this week. [**Made for you**](assets/screenshots/home-discovery.png) opens Spotify picks like Daily Mixes, Discover Weekly and Release Radar. **New releases** has albums and singles from artists you follow. Each row appears when Spotify has music for you. **Start a Jam** and **Start a party** are here too. |
| **Friends** | Everyone at once: a record for every friend who is playing, with track, progress and Listen along, then what the others played last, and streaks, repeats, new favorites and shared tracks. Updates arrive over SSE. |
| **Friends: Activity** | What changed on their profiles, and who follows whom among them |
| **Friends → Stats** | Listening totals and charts for the whole group or just the people you choose |
| [**Friends → Taste match**](assets/screenshots/taste-match.png) | Select a match to compare genres and get song suggestions in either direction. Filters can also show every pair. Shared music, the genre map and trendsetters follow below. |
| **A friend's page** | Overview, listening, connections and changes. Open **Taste** to see how closely you match and explore all their tagged genres for the period, including genres only they play. |
| **Library** | Your own playlists, folders, albums and artists, see [Library](#library) |
| **Library: From friends** | Every playlist, album, Liked Songs and private context your friends played from, as a list or cover gallery, with rebuilt tracklists and exports |
| **Library: History** | Infinite-scroll log with search across tracks, artists and albums, a completed/skipped/repeats filter, and CSV export of everything that matches |
| [**Your profile → Overview**](assets/screenshots/profile.png) | Top artists and tracks, recent plays and public playlists |
| **Your profile → Listening** | Listening time, most played track, changes from the previous period, activity charts and heatmap, top tracks and artists, listening sources and decades |
| **Your profile → Taste** | All your tagged genres, the artists behind them and your closest matches. Select a person to open their comparison or choose **All matches** to see the group. |
| **Your profile → Connections** | Followers, following and profile changes |

Two more pages open from what they act on: **Jam** and **Party queue** (both from Home or the player's queue).

**Two looks.** You choose one when you connect bside for the first time, or when you first open a version that has both, and can switch under **Settings → Look** at any time. With **Panels**, the default, your library is on the left and the queue, friends and history are on the right. **Big record** takes both panels away: the sections and the faces of friends who are playing move to the top, and an artist, an album or a playlist gets a record half as wide as the window, with the songs next to it. The queue then opens over the page. Every device keeps its own choice, and phones look the same either way.

Across all views: a Spotify Connect **player bar** (play/pause, previous/next, seek, volume, shuffle and [Smart Shuffle](#library), repeat, sleep timer, queue, device switching), a 7/30/90 days/all time period, a listener filter in Library and Friends → Stats, a track context menu (play, add to queue or remove from it, add to playlist, save, go to artist or album, open in Spotify, copy link, open the listener's page), and sign-in/sign-out.

[**Sleep timer**](assets/screenshots/sleep-timer.jpg). Open **Sleep timer** from the bottom of the Queue panel, the command palette, or the fullscreen player to pause playback automatically after 15, 30, 45 or 60 minutes, a custom number of minutes, or at the end of the current track. The timer runs on the bside server, so the desktop app, browser and phone stay in sync and show a live countdown in the player bar while it is active.

**Pictures and songs on your computer.** Covers and profile pictures are kept next to your archive, so pages with many of them fill faster. The [player inside bside](#music-from-bside-itself) keeps the songs it has played. **Settings → bside** shows how much room both take, limits them (256 MB for pictures and 512 MB for songs unless you choose otherwise) and clears them. Clearing never touches your history, your account or your settings.

## Desktop app

A native window around the same dashboard. The server runs in-process on a random localhost port. Closing the window hides it to the system tray, which keeps logging and offers **Open**, **Launch at Login** and **Quit**. Once you have signed in to Spotify, the app starts together with your computer: as an icon in the tray, without a window, so it does not miss what your friends play. Turn that off in the menu of the icon or under **Settings → bside**; bside does not turn it on again. It leaves this alone if you use `bside service` or connected the app to your server. The app is single-instance, opens external links in your browser, and answers to `bside://` links that open the window or invite to a [Jam](jam.md). It uses the same data directory as the CLI. On Linux it disables WebKitGTK's DMA-BUF renderer by default to avoid blank-window crashes, and runs without a tray icon if no appindicator is available.

If bside already runs on a server, the app can show that one instead of running its own: see [One history for the server and the app](docker.md#one-history-for-the-server-and-the-app).

### Music from bside itself

You can close the Spotify app and listen directly in bside on Macs with Apple silicon, Windows x64 and Linux. You’ll need Spotify Premium. If you already use bside on a supported computer and haven’t added a Soloist key, you’ll see an invitation — choosing **Maybe later** waits four days for one final reminder with **Don’t ask again** (when you aren’t listening on a phone or speaker).

![The playback setup screen with Set up playback and Maybe later](assets/screenshots/playback-setup.png)

1. Choose **Set up playback** when you first sign in, or open **Settings → Player** later. You can also choose **This computer · bside** at the top of Devices.
2. Select **Get my Soloist key**, sign in with the same Spotify Premium account, then generate and copy your personal key. You don’t need to create an app.
3. Back in bside, select **Paste & Play**. This reads the clipboard once and starts setup if it recognizes a Soloist key. If clipboard access is unavailable, paste the key into the field and submit it manually. bside downloads Soloist from Spotify and signs it in. If you started setup by choosing a song with no available device, bside plays that song when the player is ready.

The setup screen and **Settings → Player** show download and sign-in progress, including automatic retries. You can leave setup running in the background. If you chose a song, stay on the setup screen to start it automatically. **Continue without playing** cancels that request.

If another device is already playing, choose **Play here** to move the music. If automatic sign-in stalls, use **Try again** when available. Automatic sign-in also works when the desktop app is connected to a remote bside server. If an older remote server doesn’t support it yet, or if Spotify declines automatic sign-in, open Spotify on your phone or computer and select the device name shown in bside once.

- You choose the quality, up to lossless, whether all songs are about as loud, and the speakers.
- While it plays, bside shares the song, cover and progress with macOS Now Playing, Windows media controls and Linux MPRIS, so media keys and system widgets control it.
- The player has to start again for some settings and for a new version. The song then goes on where it was, with your queue. If the player stops by itself, bside starts it again, three times at most.
- An update waits until nothing is loaded in the player, so a paused song keeps its place.
- The key and the sign-in are in the folder `soloist` next to your archive, and only you can read them. Signing out of Spotify also signs the player out. When another account signs in, the key is removed, because it belongs to a person. `player.log` in that folder says what happened to the player.

#### Equalizer

In **Settings → Player**, turn on **Equalizer** and choose a preset or drag any of the ten points. Use the arrow keys for 0.5 dB steps or hold Shift for 0.1 dB. Double-click a point to return it to zero. **Reset** flattens the whole curve. **Save as preset** keeps a copy on this computer. Switching off the equalizer keeps the curve for next time.

- On Linux, the first switch to the private PipeWire output can briefly restart the player. Changing bands and presets works during playback. It needs PipeWire 0.3.50 or newer. If PipeWire cannot route audio, bside falls back to ordinary playback.
- On Apple Silicon with macOS 14.2 or newer, allow bside to record system audio when prompted. The equalizer processes only its own player and saves no audio. Use an output running at 44.1 kHz or higher.
- **Only bside on these speakers** bypasses the equalizer. Windows and playback on another Spotify Connect device use their own sound settings.

The filters, presets and audio routing are adapted from [Spotifast](https://github.com/crmne/spotifast/tree/2463f0208de7d80ff35203d95e1f795bebedb42a/src) under the [MIT license](../web/public/spotifast-license.txt).

## Limits

- **Spotify Premium is required.** librespot, which bside uses to talk to Spotify, does not work with other plans.
- **Visibility.** Only friends who have enabled *Share my listening activity on Spotify* show up. This is the same data as the Friend Activity panel in Spotify's desktop app.
- **Rebuilds only see what was played.** bside captures only tracks that were actually played while a logger was running (`watch`, `service`, `ui` or the desktop app). It never sees unplayed tracks in a private playlist or Liked Songs. Rebuilt lists are ordered by play count, not by the original playlist order. Without `--friend`, a query like `-c liked_songs` merges everyone's Liked Songs.
- **Unofficial API.** bside relies on librespot and Spotify's internal endpoints (spclient, Dealer, Mercury, connect-state). These are undocumented and may change without notice. Use them responsibly.
- **One logger per account.** Each `watch`, `service`, logging `ui` and desktop app opens its own Spotify session and writes to the database. Run one at a time, and use `bside ui --no-log` to browse while the service logs.
- **Playback control needs an open Spotify client.** The player bar, Listen Along and a Jam send commands to one of your Spotify Connect devices. Liked Songs, private playlists and DJ can't be handed to another account as a context, so Listen Along plays those tracks one by one.
- **Crossfade.** With Crossfade, Automix or the DJ, Spotify starts the next song before the current one is over, and the player's progress bar ends there too. bside asks Spotify for your Crossfade setting. If Spotify doesn't say, or a device does something else, bside learns it from two songs in a row that end equally early. For friends, bside only knows the full length of a song, so their bars can stop short of the end.
- **Polling floor.** HTTP polling is clamped to a 10-second minimum.
- **Genres.** Spotify no longer ships genres in its `Artist` metadata protobuf, so bside resolves artist genres in the background via Spotify's internal `spclient` extended-metadata service (`TRACK_DESCRIPTOR` with `ARTIST_V4` top-track fallback, avoiding public Web API rate limits) and caches them. Many smaller artists have no descriptors; their plays are left out of the genre map. The Web API stopped giving out audio features such as energy in November 2024, so they aren't used. The tempo and key in playlists come from somewhere else.
