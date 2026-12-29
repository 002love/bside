# Data and privacy

## Where your data is

Everything bside records lives in one directory on your machine:

| OS | Default data directory |
| --- | --- |
| macOS | `~/Library/Application Support/bside/` |
| Linux | `~/.local/share/bside/` (respects `$XDG_DATA_HOME`) |
| Windows | `%LOCALAPPDATA%\bside\` |

| File | Contents |
| --- | --- |
| `cache/credentials.json` | Reusable Spotify credentials from `bside login`. Treat this file like a password. |
| `history.db` (+ `-wal`, `-shm`) | SQLite database: listens (yours from before bside too, see below), sessions, contexts, profiles, changelog, social graph, your last known library with its folders and pins, the pages of artists and albums you opened in the last 30 days, your talk with the DJ and your moods with their pictures |
| `pictures/` | Covers and profile pictures you have seen, 256 MB of them at most. You can change the limit and clear them under **Settings → bside** |
| `soloist/` | Only if you set up the player inside the desktop app: its key, its sign-in, its log and the songs it keeps, 512 MB of them at most. The limit and **Clear** are in the same place |
| `bside.log` | Output of the background service |
| `relay.db` | Only if you run `bside relay`: the latest state of every card on it, and the key it signs party codes with |

- On the computer bside runs on, the desktop app or your browser also keeps the pages you opened last, so that they are there at once the next time: your library, playlists, albums, artists, history and statistics. That is 6 MB at most, and nothing older than 30 days. Searches and your talk with the DJ are not among them, and browsers on other devices keep nothing. Signing out or locking the dashboard deletes all of it, and so does clearing the site data in your browser.
- Override the locations with `--cache-dir <DIR>` and `--db <PATH>`. `bside service install` writes them into the service definition. The desktop app always uses the defaults, so it shares data with the CLI.
- To sign out, use the dashboard's account menu (it deletes `credentials.json`) or delete the file yourself. To erase your history, delete `history.db`.

## What leaves your computer

There is no telemetry and no analytics. bside talks to Spotify (OAuth, the access point, spclient, Dealer and Mercury), and to other servers only for the update check, lyrics, cards through a relay, the party queue and Jams. The dashboard loads its fonts from Google Fonts, and cover art from Spotify's CDN. On the computer bside runs on, it keeps the pictures and shows them from there the next time. Browsers on other devices load them from Spotify's CDN. `bside demo` never contacts the shared relay, and gets its pictures from Deezer. When someone opens **Get bside** in the public demo, their browser asks GitHub for the newest installers.

### Discord Rich Presence

[Discord Rich Presence](features.md#discord-rich-presence) is off by default. Preferences are saved in `history.db` on this computer. When enabled, bside sends its shared public application ID, process ID, song title and artists to the local Discord desktop app over IPC (a Unix socket or Windows named pipe). You can independently hide the Spotify cover URL, playback timestamps and Jam or Listen Along label. No friend names, room links, Spotify credentials or playlist names are sent.

**Today’s listening** is optional. It sends one daily total from your local history, such as “12 plays today”. The individual history entries stay on your computer. The Spotify button includes a public track or episode URL. The Open bside button uses the same public website link for everyone. It includes no account, personal stats card, invitation or local address. Clicking it opens the bside website, which can ask the browser to launch the visitor’s own desktop app. Enabling Discord never turns on card publishing.

Discord can fetch the cover and share the activity according to your Discord privacy settings. bside makes no direct requests to Discord’s servers for this feature. Pausing, stopping, signing out, quitting bside or switching this off clears the activity. The setting stays on across sign-ins until you turn it off.

### Your Spotify history

After you sign in — and periodically while bside runs — bside syncs your account's Spotify play history (the same internal list behind recently played across your devices) to backfill both earlier listening and gaps while bside was closed. It looks up track details over your existing sign-in and stores everything in `history.db`. You can also import your official Spotify Extended Streaming History `.zip` or `.json` export under **Settings → Account**; files are processed directly by your bside instance with no external relays or third-party APIs.

### Your library

When you open the library, search or a page of an artist, album or playlist, bside asks Spotify for it over your existing sign-in. With a playlist it also asks whether it is mixed, and with its songs for their tempo and key. When a playlist or Liked Songs start to play, it asks whether there is a Smart Shuffle for them. For the check next to a song, it also asks Spotify which of the songs on the screen are in your playlists. It changes your account only when you do something that changes it: saving a song, or making, renaming, mixing, deleting or editing a playlist. Folders, their order and pins stay in `history.db` and are not sent anywhere.

### The DJ

What you write to the DJ goes to Spotify over your existing sign-in, like a request from its own app, and so does the request of a mood when you play it. When the DJ puts on new songs, bside also reads from Spotify what it says around them, for the talk. Names, colors and pictures of moods stay in `history.db`.

### Your Crossfade setting

To show where a song really ends, bside asks Spotify for the Crossfade setting of your account, over your existing sign-in. It asks once per connection, and again when a song ends earlier or later than expected. The answer stays in memory, and no other setting is requested.

### Update check

bside asks GitHub for the number of the newest version when it starts and then every 6 hours. While you have bside open it asks more often, at most every 15 minutes, so that it can name the newest one. After an update, or when you open **Everything new** in **Settings → bside**, bside also asks GitHub for the release notes and caches them in `history.db`; any pictures in those notes load from GitHub. If GitHub cannot be reached, it tries again a few minutes later. GitHub sees your IP address and which version of bside you have. Nothing about your listening is sent. Only the dashboard (`bside ui`) and the desktop app do this; `bside demo`, `bside ui --offline` and `bside watch` never ask. Turn it off under **Settings → bside**, or start the dashboard with `--no-update-check` or `BSIDE_NO_UPDATE_CHECK=1`.

### Desktop app connected to your server

If you connect the desktop app to [the bside on your server](docker.md#one-history-for-the-server-and-the-app), it asks that server for everything it shows, and nobody in between. It does not contact Spotify itself then. The author of bside runs no accounts and gets no copy of your history.

### Lyrics

When **Moves with the song** is set to **Full** or **Calm**, opening the fullscreen player or lyrics requests timing, loudness, notes and track descriptions from Spotify for the current song and the next one in the queue. The live preview in Settings can also request these details. The effects use that data without recording any sound. Choose **Off** in **Settings → Lyrics** to stop that.

Lyrics come from Spotify. If you open them, or their page in the settings while music plays, and Spotify has no synced ones for a track, bside asks [LRCLIB](https://lrclib.net) and sends the title, artist, album and length of that track. The dashboard also looks ahead to the next song. When a party guest opens lyrics, the host’s bside looks up only the current song, using the same sources and cache. LRCLIB also sees your IP address and which version of bside you have.

### Cards through a relay

They are off by default, and bside does not contact a relay for them until you turn them on. The server is the shared relay at `bside.dentry.rocks`, run by the author of bside, or the one whose address you enter. While they are on:

- **What is sent**: the track you are playing or played last (title, artists, its Spotify link unless it is a local file, cover address and colours, length, position, whether it is paused), and for the last 7, 30 and 90 days your totals per day or week for plays, minutes and different tracks, with the names and cover colours of the artists your cards show. Never your Spotify name or credentials, single plays from your history, or anything about your friends. Like any server, the relay also sees your IP address; it uses it to limit new registrations and does not save it.
- **When**: when the track changes, is paused or skipped to another position, at most every 15 seconds; at least every 5 minutes while music plays; totals every 15 minutes if they changed. If you turn off the now-playing or the stats card in the settings, that part is not sent.
- **Who sees it**: anyone who has the card address. The relay keeps only the latest state, no history.
- **Your readers**: GitHub loads the cards for them, so the relay does not see who looks at your README. A click on the now-playing card goes through the relay, which then sees the reader's IP address. It does not save it.
- **How to delete it**: choose **Nobody** next to **Served by**. bside asks the relay to delete your slot at once, and the settings tell you if the relay did not answer; bside then tries again until it does. A card can stay in caches for about 20 seconds more. A slot that hears nothing for 30 days is deleted by itself. If you choose the relay again, you get the same address back.

### Party queue

It goes through the same relay by default, so guests can join from any network. bside contacts the relay for it when you start the party, not before, and closes the connection when the party ends. While it runs:

- **What the relay passes on**: the name of the room, which contains your Spotify display name unless you choose another; what is playing and the next songs in your queue; the songs guests added and the names they gave; what guests search for and what is found; and, if you let guests control the music, when they pause, skip or seek. When a guest opens lyrics, the relay also passes on the words of the current song and their line times. Never your credentials, your history or anything about your friends.
- **What it keeps**: nothing. The current state, and the words of the current song once a guest has opened them, are in memory until the party ends, or until you have been offline for 15 minutes. None of it is saved or written to a log.
- **Who sees it**: anyone who has the link. The code in it is random, and guessing codes is limited. The relay itself could read what it passes on, so use your own address or [your own relay](relay.md) if you would rather not trust ours. Both are entered under **Settings → Links**.
- **Your guests**: the relay sees their IP address, like any server, and tells it to your bside, so that blocking someone works. Both only keep it in memory. A cookie with a random id, valid for a day, lets the relay recognise a guest who comes back. Their browser loads covers from Spotify's CDN and fonts from Google Fonts.
- **How to turn it off**: choose **Own address** or **Wi-Fi** under **Guests come in through** before you start. bside keeps to that, also after a restart, until you choose the relay again. The other room settings are back to their defaults after a restart.

### Jam

In a native [Spotify Jam](jam.md#spotify-jam), bside uses your connected Spotify account to look up invitations, start or join a session and follow the shared queue. Spotify handles the session. No bside relay is involved.

A [bside Jam](jam.md#bside-jam) goes through the same relay as the party queue. bside contacts it when you start or join a Jam, and stops when you leave. When you open somebody's link and the Jam goes through the relay your bside uses itself, it also asks that relay who is in there, so you can see it before you join. It never calls another server before you press **Join**. For the host everything under [Party queue](#party-queue) is true here too, except that a bside Jam requires a relay. If you would rather not use ours, enter [your own](relay.md) under **Settings → Links**. On top of that:

- **What the relay passes on**: the names of the people who listen, which are their Spotify display names, and the addresses of their Spotify profile pictures; whether each of them hears the same, is paused or has a problem such as a closed Spotify; and what they do in the room, such as a skip or a new song. Everyone with the link can see who is in the Jam and what plays, also without joining. Their browser loads the pictures from Spotify's CDN.
- **What never leaves your bside**: your Spotify login and tokens. Each bside controls only its own Spotify, and nobody else's can be reached through the relay. No music goes through it either.
- **If you join**: the relay you connect to is the one in the link, so it may belong to somebody else. It sees your IP address, like any server, and tells it to the host's bside. It can tell your bside which song to play, pause or seek to, and nothing else.
- **The address of your bside**: if you enter it on the page behind a link, it stays in your browser and is not sent to the relay.
- **The clock**: while the Jam is on, bside asks the relay for the time now and then to compare clocks.

## Who can open your dashboard

That depends on how you start it and whether it has a password: [Password and access from other devices](access.md).
