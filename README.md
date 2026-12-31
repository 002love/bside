<p align="center">
  <img src="favicon.svg" width="72" height="72" alt="" />
</p>

<h1 align="center">bside</h1>

<p align="center">
  A fast, open-source Spotify player — no Electron, built around your library and your friends.<br />
  Lossless playback, 10-band EQ, desktop AI DJ, BPM/key Mix, reactive lyrics, podcasts, Jams, Discord Rich Presence, and local SQLite history.<br />
  Desktop app (macOS, Windows, Linux), Docker server, and phone PWA.
</p>

<p align="center">
  <a href="https://bside.dentry.rocks"><b>Live demo</b></a> ·
  <a href="#install"><b>Install</b></a> ·
  <a href="#guides"><b>Guides</b></a> ·
  <a href="https://github.com/002love/bside/discussions"><b>Discussions</b></a>
</p>

https://github.com/user-attachments/assets/5cf2d92c-1dfc-4c8f-a84b-3a9d02138f18

<p align="center">
  <img src="docs/assets/screenshots/album.png" alt="An album in bside. Four friends who listen to it sit on the rim of its record, and maya, who is playing it right now, has a ring around her picture." />
</p>

bside replaces the official Spotify desktop app with a single Rust binary and adds what Spotify leaves out or keeps on mobile:

- **Full player, no Electron** — plays music directly up to lossless via Spotify Soloist (or controls any Spotify Connect device), with a 10-band equalizer, synced lyrics that react to the music, `Cmd/Ctrl+K` command palette, sleep timer, podcasts & episodes, Discord Rich Presence, and two layouts.
- **Desktop features Spotify doesn't ship** — talk to Spotify's AI DJ with saved moods, browse Made For You mixes and new releases on Home, view Blend story cards, and turn on **Mix** with **Smart reorder** by tempo and Camelot key.
- **Built around your friends** — real-time Friend Activity on every album, artist and playlist, one-click **Listen along**, native Spotify **Jams** and bside Jam rooms, and **Party queues** where guests add songs by QR code with no Spotify account.
- **Your listening archive, local-first** — every play, skip, heatmap, taste match, and rebuilt friend playlist stays in one SQLite file on your computer or home server. Zero telemetry.

Try the [live demo](https://bside.dentry.rocks) in your browser with sample friends before installing anything.

## Listen along

See what everyone is playing. Press the button under a friend, and you hear the same song at the same second. When they skip or pause, so do you.

<img src="docs/assets/screenshots/friends.png" alt="Five friends playing music right now. Each one is a record with a Listen along button." />

## Hear it together

Start a Jam, send a friend the link, and you both hear the same song at the same time, each with your own Spotify. Everyone can skip and add songs to one queue. [How a Jam works](docs/jam.md)

<img src="docs/assets/screenshots/jam.png" alt="A Jam with three people in sync: the cover of the song, the people who listen, and the songs they added" />

## Your whole library

Liked Songs, playlists with folders, albums, artists and search. Save songs and make your own playlists, and you find them in Spotify's apps too. There are two looks: with your library on the left, like here, or with a big record, like at the top.

<img src="docs/assets/screenshots/library.png" alt="The library with Liked Songs, the DJ, playlists, folders and albums" />

Turn on **Mix** in any mixable playlist, then press **Smart reorder** to hear songs in an order that pairs similar tempos and compatible keys. **Save order** writes the new order to Spotify on playlists you can edit. **Undo** takes you back to the original.

<img src="docs/assets/screenshots/smart-reorder.png" alt="A mixed playlist with the tempo and key next to each song. Save order and Undo sit beside Mix." />

A Blend shows whose song each one is, how well your tastes match, and the stories Spotify tells about it on the phone.

<img src="docs/assets/screenshots/blend.png" alt="A Blend of two people. Both are on the rim of the record and next to their songs, and their taste match is 76 percent." />

## Tell the DJ what to play

Write what you feel like hearing, in your own words, and Spotify's DJ plays it. Keep the requests you like as moods: each one is a record, and one press starts it. [More about the DJ](docs/features.md#dj)

<img src="docs/assets/screenshots/dj.png" alt="A talk with the DJ. Somebody asked for something warm for a slow evening, and the DJ answers with a row of songs. Below are the moods, each a record in its own colors." />

## Lyrics that move with the song

The light behind the words follows the drums, the chords and the drops, in the colors of the cover. Too much? There is a calm version, and you can turn it off.

<img src="docs/assets/screenshots/lyrics.jpg" alt="The fullscreen player with the cover on the left and the lyrics on the right. The line that is being sung fills up with white." />

## Mini player

In the desktop app, press **Shift+M** or choose **Open mini player** in the command palette. Hover over the window to pin it, change its size or switch between Sleeve, Vinyl, Compact, Cover and Lyrics. Drag the artwork to move the window, scroll to change the volume, or drag around the edge of Vinyl to seek. Press **Shift+M** again to return.

**Settings → Look** lets you choose a preset and keep the main window open. The mini player remembers the last preset and each preset’s size and position. On Wayland, use your window manager to keep the player above other windows and control placement.

<img src="docs/assets/screenshots/mini-player.png" alt="The Sleeve mini player with a vinyl record, track details and playback controls." />

## Play without the Spotify app

The desktop app can play music by itself, up to lossless. It uses Soloist, Spotify's own player for Macs with an Apple chip, Windows and Linux. bside gets it from Spotify and shows you where to find the key it needs. Without it, bside controls the Spotify you have open. [More about it](docs/features.md#music-from-bside-itself)

## Every play, kept

Spotify shows you the one song a friend is on. bside remembers all of them, and builds a playlist out of what they played, even from their private playlists and Liked Songs. Export it as Spotify links, M3U8, CSV or JSON.

<img src="docs/assets/screenshots/playlists-rebuild.png" alt="A friend's private playlist called do not disturb, put together from 229 plays" />

It keeps your own plays too: top songs and artists, streaks, skips, and the hours when you really listen. And it tells you how well your taste matches that of every friend.

<img src="docs/assets/screenshots/heatmap.png" alt="Listening statistics for the last seven days with a heatmap by day and hour" />

## Let guests pick the music

Start a party and show the QR code. Guests add songs to your queue from their phones, without an app or a Spotify account. [More about parties](docs/party.md)

## Put it on your GitHub profile

A card that shows what you are playing, or a scarf that is knitted while the song runs. [How to add one](docs/cards.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/embeds/scarf-dark.svg">
  <img alt="The song that is playing, as a knitted scarf with its cover and title" src="docs/assets/embeds/scarf-light.svg">
</picture>

## Install

You need Spotify Premium.

**Desktop app — macOS and Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/002love/bside/main/scripts/install-app.sh | sh
```

On macOS this installs `bside.app` into `/Applications` without the Gatekeeper quarantine warning. On Linux it picks `.deb`, `.rpm`, Arch, or `.AppImage` automatically.

**Desktop app — Windows**

```powershell
winget install bside
```

Or, without winget, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/002love/bside/main/scripts/install-app.ps1 | iex
```

Or download an installer file directly from the [latest release](https://github.com/002love/bside/releases/latest). If bside runs on your server already, the app can [show that one](docs/docker.md#one-history-for-the-server-and-the-app).

**CLI and background service** (macOS and Linux):

```bash
curl -fsSL https://raw.githubusercontent.com/002love/bside/main/scripts/install.sh | sh
bside ui
```

On Windows PowerShell, install the CLI with `irm https://raw.githubusercontent.com/002love/bside/main/scripts/install.ps1 | iex`, then run `bside ui`. The dashboard opens at <http://127.0.0.1:8787>. To collect songs all the time, also when the dashboard is closed, run `bside service install` once and open the dashboard with `bside ui --no-log`.

**Docker and home servers**: `ghcr.io/002love/bside`, for amd64 and arm64. The [Docker guide](docs/docker.md) has a compose file to copy.

## Good to know

- You see friends who share their listening activity on Spotify, the same people as in Spotify's own Friend Activity.
- bside only knows the songs that were played while it was running.
- Your history stays in one file on your computer. There is no telemetry. A few features do talk to other servers, and [this page](docs/privacy.md) lists every one of them.
- You sign in on Spotify's own page. No cookies to copy, no developer app to register.
- bside uses Spotify's internal interfaces through [librespot](https://github.com/librespot-org/librespot). They are not official and can change at any time.
- bside is an independent project. It is not made, supported or approved by Spotify.

## Guides

| Guide | What is in it |
| --- | --- |
| [Installing and updating](docs/install.md) | Every system, building from source, servers without a screen, uninstalling |
| [Docker](docs/docker.md) | Compose files, home server, signing in, backups |
| [What bside does](docs/features.md) | Every feature in detail, and its limits |
| [Commands](docs/commands.md) | The whole command line, with examples |
| [Access from other devices](docs/access.md) | Password, Tailscale, bside as an app on your phone, reverse proxies |
| [Jam](docs/jam.md) | Listening together, who can do what, phones |
| [Party queue](docs/party.md) | Rooms, rules for guests, the relay |
| [README cards and OBS](docs/cards.md) | Cards for GitHub, overlay for streams |
| [Running your own relay](docs/relay.md) | For cards, parties and Jams without our server |
| [Data and privacy](docs/privacy.md) | What is stored, what is sent and to whom |
| [Code signing policy](docs/code-signing.md) | Why Windows warns, who approves releases, how to check a file |
| [How it works](docs/how-it-works.md) | Architecture and the HTTP API |
| [Raycast extension](extensions/raycast/README.md) | Control playback, search, devices and Listen Along from Raycast on macOS |

## Contributing

Ideas and questions go to [Discussions](https://github.com/002love/bside/discussions), bugs to [Issues](https://github.com/002love/bside/issues/new/choose). If you want to change the code, start with [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).

[MIT license](LICENSE)
