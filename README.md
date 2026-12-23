<p align="center">
  <img src="favicon.svg" width="84" height="84" alt="bside logo" />
</p>

<h1 align="center">bside</h1>

<p align="center">
  <a href="https://github.com/002love/bside/actions/workflows/ci.yml"><img src="https://github.com/002love/bside/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/002love/bside/releases/latest"><img src="https://img.shields.io/github/v/release/002love/bside?sort=semver&label=release" alt="Latest release" /></a>
  <a href="https://github.com/002love/bside/pkgs/container/bside"><img src="https://img.shields.io/badge/ghcr.io-002love%2Fbside-2496ED?logo=docker&logoColor=white" alt="Docker image: ghcr.io/002love/bside" /></a>
  <a href="https://github.com/002love/bside/discussions"><img src="https://img.shields.io/github/discussions/002love/bside?label=discussions" alt="GitHub Discussions" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
</p>

<p align="center">
  <strong>The flip side of Spotify: see what your friends play, listen along, and explore your circle's listening history.</strong><br />
  One Rust binary that streams your Spotify Friend Activity in real time and keeps every play in a local database.
</p>

<p align="center">
  <a href="https://bside.dentry.rocks"><strong>Try the live demo</strong></a> in your browser, with made-up friends. bside itself needs Spotify Premium.
</p>

- **Friend Activity**: a realtime feed of what your friends are playing, pushed over Spotify's Dealer WebSocket, with every play, skip and repeat logged.
- **Listen Along**: follow a friend and your Spotify jumps to their track and position, then stays in sync through track changes, pauses and drift.
- **Hidden Playlist Rebuild**: reconstruct friends' Liked Songs and private playlists from observed plays, then export them as Spotify links, M3U8, CSV or JSON.
- **Zero `sp_dc` cookies**: sign in with Spotify's OAuth flow through [`librespot`](https://github.com/librespot-org/librespot). No cookie scraping, no headless browser, no developer app to register.
- **Local-first**: one binary with embedded SQLite and an embedded web UI. Your data stays on your machine, with two exceptions you control: [cards through a relay](#cards-without-a-public-server), which are off by default, and a [party queue](#party-queue) while it runs.

https://github.com/user-attachments/assets/5847103a-a3b8-4106-99fd-20f26e454562

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/on-air.png" width="100%" alt="Friends who are playing right now, with Listen Along controls" />
      <p align="center"><b>Live feed + Listen Along</b><br /><sub>Who is playing right now, one click to sync to them</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/overlap.png" width="100%" alt="Taste overlap view with compatibility scores, taste bridges and trendsetters" />
      <p align="center"><b>Taste overlap</b><br /><sub>Weighted compatibility, taste bridges, trendsetters</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/playlists-rebuild.png" width="100%" alt="Playlists view showing a friend's private playlist rebuilt from observed plays" />
      <p align="center"><b>Hidden playlist rebuild</b><br /><sub>Liked Songs and private playlists, reconstructed from plays</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/heatmap.png" width="100%" alt="Seven-by-twenty-four weekday and hour listening heatmap" />
      <p align="center"><b>Listening heatmap</b><br /><sub>7×24 weekday-by-hour activity in local time</sub></p>
    </td>
  </tr>
</table>

<p align="center">
  <a href="#try-it-in-10-seconds">Demo</a> ·
  <a href="#install">Install</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#docker">Docker</a> ·
  <a href="#features">Features</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#data--privacy">Privacy</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#contributing--community">Contributing</a>
</p>

---

## Try it in 10 seconds

In your browser: <https://bside.dentry.rocks>. Or on your own computer, no Spotify account needed: `bside demo` serves the full dashboard on <http://127.0.0.1:8787> with a made-up friend circle listening to real albums, a simulated live feed, a working player and Listen Along. Cover art and artist photos are downloaded on first run and cached; offline, the demo falls back to generated artwork.

```bash
bside demo
```

Without installing anything:

```bash
docker run --rm -p 8787:8787 ghcr.io/002love/bside demo --host 0.0.0.0 --no-open
```

Then open <http://127.0.0.1:8787>. Pass `--seed <N>` to get a different dataset. The same seed always produces the same data.

## Install

### macOS and Linux

```bash
curl -fsSL https://raw.githubusercontent.com/002love/bside/main/scripts/install.sh | sh
```

Downloads the latest release for your platform (x86_64 or arm64), verifies its SHA-256 checksum, and installs `bside` to `~/.local/bin`. Set `BSIDE_VERSION=v0.7.0` to pin a version or `BSIDE_INSTALL_DIR` to change the destination.

On Linux it needs glibc 2.35 and OpenSSL 3, so Ubuntu 22.04, Debian 12, Raspberry Pi OS 12 or newer. On anything older, or on Alpine, use [Docker](#docker).

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/002love/bside/main/scripts/install.ps1 | iex
```

Installs `bside.exe` to `%LOCALAPPDATA%\bside\bin` and adds it to your user `PATH`. The same environment variables apply.

### Desktop app

Installers are attached to every [GitHub Release](https://github.com/002love/bside/releases): `.dmg` for macOS (Apple Silicon and Intel), `.msi` and `-setup.exe` for Windows, and `.deb`, `.rpm`, `.AppImage` and `-linux-desktop.tar.gz` for Linux x86_64.

- **macOS**: drag `bside.app` into `/Applications`. Releases are ad-hoc signed rather than Apple-notarized, so Gatekeeper quarantines browser-downloaded `.dmg` files and reports *"bside is damaged and can't be opened"*. Clear the quarantine attribute once after copying:
  ```bash
  xattr -cr /Applications/bside.app
  ```
- **Arch Linux**: use the standalone `bside-*-x86_64-linux-desktop.tar.gz` archive (it avoids Ubuntu-built AppImage FUSE2 and Mesa conflicts) and run `./bside-desktop`. It needs `webkit2gtk-4.1`, plus `libayatana-appindicator` for the tray icon:
  ```bash
  sudo pacman -S webkit2gtk-4.1 libayatana-appindicator
  ```
  If you use the `.AppImage` on Arch, install `fuse2` or launch it with `--appimage-extract-and-run`.

### Docker image

`ghcr.io/002love/bside` is published for `linux/amd64` and `linux/arm64`. See [Docker](#docker).

### Build from source

Requires Rust 1.88+ and Node.js 22.

```bash
git clone https://github.com/002love/bside.git
cd bside
(cd web && npm ci && npm run build)   # the dashboard is embedded into the binary at compile time
cargo build --release                  # binary at target/release/bside
```

## Updating

bside looks for a new version once a day and tells you in the dashboard. It installs nothing until you ask for it.

- **Desktop app**: press **Update** in the app. It downloads the new version, replaces itself and starts again. If you installed the `.deb` or `.rpm`, it asks for your password. The plain `-linux-desktop.tar.gz` archive cannot do this, so download the new one and replace the old files. Versions up to 0.19.0 cannot do it either: [install](#desktop-app) the newest release over them once.
- **CLI**: run `bside update`. It downloads the newest release, checks its SHA-256 checksum, replaces the program and restarts the background service if that is running. `bside update --check` only tells you whether there is a new version. Versions up to 0.19.0 do not have this command, so run the [installer](#install) again.
- **Docker**: run `docker compose pull && docker compose up -d`.

A dashboard that is open in another terminal keeps running the old version until you restart it. How to turn the daily check off is under [Data & privacy](#data--privacy).

## Quickstart

You need a Spotify Premium account.

```bash
# 1. Sign in once in your browser (credentials are cached locally)
bside login

# 2. See who is sharing activity right now
bside friends

# 3. Log continuously in the background (starts automatically when you log in)
bside service install

# 4. Open the dashboard at http://127.0.0.1:8787 (the service is already logging)
bside ui --no-log
```

You can also run `bside ui` and click **Continue with Spotify** on the start screen. It runs the same OAuth flow.

**Headless server or VPS**: `bside login --no-browser` prints the authorization URL instead of opening a browser. The OAuth callback goes to `127.0.0.1:8898` on the machine running bside, so open the URL on your own computer while an SSH tunnel is up: `ssh -L 8898:127.0.0.1:8898 you@server`. The same works for the dashboard (`-L 8787:127.0.0.1:8787`). On Linux, run `loginctl enable-linger $USER` so the systemd user service keeps running after you log out.

## Docker

From a checkout of this repository, on the computer you browse with (for a home server, see [below](#on-a-home-server)):

```bash
docker compose up -d
```

The Compose file defines a `bside` service that runs `ghcr.io/002love/bside:latest` with `ui --host 0.0.0.0 --no-open` and publishes port 8787. A named volume is mounted at `/data`, and bside keeps its data in `/data/bside/` (`history.db`, `cache/`). Open <http://127.0.0.1:8787>.

The image's entrypoint is `bside`, so any subcommand works, for example `docker compose run --rm bside stats -d 30`. The full guide (time zones, bind mounts, backups, LAN access) is in [docs/docker.md](docs/docker.md).

Without Compose:

```bash
docker run -d --name bside --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v bside-data:/data \
  ghcr.io/002love/bside:latest ui --host 0.0.0.0 --no-open
```

The demo has its own profile and runs on port 8788, so it never clashes with your real dashboard:

```bash
docker compose --profile demo up bside-demo   # http://127.0.0.1:8788
```

| Tag | Contents |
| --- | --- |
| `latest` | Newest release |
| `X.Y.Z` (for example `0.7.0`) | A specific release |
| `edge` | Latest commit on the `dev` branch; may break |

All tags are multi-arch (`linux/amd64`, `linux/arm64`).

> [!WARNING]
> The dashboard can control your Spotify playback, and has no password until you [set one](#password). The container must bind `0.0.0.0`, so without a password publish the port on localhost only (`127.0.0.1:8787:8787`).

### On a home server

Save this as `compose.yaml` on the server, run `docker compose up -d` and open `http://<server-ip>:8787` from any device at home. You don't need the rest of the repository.

```yaml
services:
  bside:
    image: ghcr.io/002love/bside:latest
    ports:
      - "8787:8787"
    environment:
      TZ: Europe/Berlin                       # your time zone, for stats and the heatmap
      # BSIDE_ALLOWED_HOSTS: homeserver.local # to open bside by name instead of by IP
    volumes:
      - bside-data:/data
    restart: unless-stopped

volumes:
  bside-data:
```

The first time you open it from another device, bside offers to set a [password](#password). Without one, everyone on your network can open the dashboard and control your Spotify. Don't forward the port to the internet: to reach bside from outside, use [Tailscale](#tailscale).

### Signing in to Spotify from a container

Inside a container, the usual OAuth callback listener on `127.0.0.1:8898` is the container's own loopback, unreachable through `-p`. Finish the login by pasting the redirect URL instead:

1. Open the dashboard, click **Continue with Spotify** and approve access.
2. The browser lands on a "can't connect" page at `http://127.0.0.1:8898/login?code=...`. That is expected.
3. Copy the full URL from the address bar, click **Finish it here** in the dashboard and paste it (the code is single-use and expires within minutes).

The same paste flow works from the command line:

```bash
docker compose run --rm bside login --no-browser --redirect-uri http://127.0.0.1/login
docker compose restart bside   # the running dashboard picks up the new credentials
```

Alternatives (host networking on Linux, or reusing `credentials.json` from a native install) are covered in [docs/docker.md](docs/docker.md#spotify-login).

## Features

### Friend Activity, in realtime

- **Transport ladder** (`--transport auto`): Dealer WebSocket push (listening-activity and presence topics), then Mercury presence subscriptions (up to 50 friends), then spclient HTTP polling every `--interval` seconds (default 15, minimum 10). Push transports resync the whole feed every 60 s. While stuck on polling, bside retries push every 5 minutes. Errors back off exponentially, up to 10 minutes for polling and 60 s for reconnects. Pin one transport with `--transport dealer|mercury|poll`, and dump raw frames with `--debug-push`.
- **Full metadata**: batched extended-metadata lookups (`TRACK_V4`, `EPISODE_V4`, album, artist) fill in all artists, album, duration, popularity, explicit flag, release date, label, ISRC and cover art. Podcast episodes are tracked too.
- **Context for every play**: Liked Songs, public and private playlists (with owner when known), albums, artists, radio and DJ.
- **You, too**: a hidden Spotify Connect observer device reports your own playback, so you appear in the feed and in your own stats.

### Listen Along

Follow a friend from the live feed, or enter a username, `spotify:user:` URI or profile link, and bside drives your Spotify to match them:

- Starts their current track at their estimated position: time since they started it plus a latency offset (default +500 ms). It plays inside their playlist or album when that context can be shared.
- Follows track changes in real time and pauses when they pause (optional). It re-seeks automatically when drift exceeds a threshold (default 5 s, adjustable from 1.5 to 60 s, with a 15 s cooldown).
- If you skip to something else, the session is marked diverged until the host's next track. Enable **Stop on manual skip** to end the session instead.
- You choose which Spotify Connect device plays. Listen Along waits for the host to press play and recovers when no device is active.
- Start it from a friend's card on the Now page, from their own page, or from the player bar's quick-follow popover. The Listen along page has the full controls.

### Hidden playlist rebuild and exports

- Each logged play stores its context URI, type, owner and a private flag. Liked Songs appear as `spotify:user:<id>:collection`. A private playlist appears as a URI whose name and tracklist Spotify won't give you.
- `bside contexts --private-only` lists them. `bside rebuild` turns one into a deduplicated tracklist with play counts and first and last seen times.
- Formats: `table`, `urls` (one paste-ready `open.spotify.com` link per line), `m3u8`, `csv` and `json`. The Playlists view does the same with copy-links, copy-URI, M3U8 and CSV buttons, and can play the context.

### Sessions, skips and repeats

A per-listener state machine turns raw "now playing" presence into clean plays:

- **One row per real listen.** After a restart or reconnect, in-progress plays are rehydrated from the database instead of being counted twice. Resuming the same track within 12 hours continues the same play, and listened time accumulates across pause/resume segments.
- **Skipped**: a track of 30 s or longer that stopped before its halfway point. **Completed**: at least 80% listened. Skips stay in the history and in rebuilt playlists, but they are not plays: totals, top lists, charts and taste overlap leave them out.
- **Repeats**: a genuine back-to-back replay counts as a second play once it has run for about half the track (at least 30 s), which rules out end-of-track heartbeats. Timer-inferred loops are off by default (`--max-inferred-repeats`).
- **Stuck presence**: a feed stuck on "playing" is closed once, after the track length plus 5 minutes (15 minutes minimum). It never produces extra plays.
- **Sessions**: one continuous listening stretch per person, ended by a pause or by going offline.
- `bside repair` merges duplicate listens, removes DJ voice clips logged as tracks, and corrects skip flags left by older versions.

### Stats, heatmap and taste overlap

- **Stats** (`bside stats` and the You view): plays, listening time, unique tracks and artists, active days, current and longest streak, sessions and average session length, skip rate, average popularity with the most obscure and most mainstream track, top tracks and artists, most-skipped tracks, listening sources, release decades, weekday and hour charts, and a **7×24 weekday-by-hour heatmap** in local time.
- **Genre taste map** (`bside genres` and Taste match in the You view): artist genres are fetched in the background and cached, giving a friends × genres map. Genre similarity is blended into the match score, so two friends who play different artists from the same scene still match.
- **Versions**: a single and its album version have different Spotify links but the same ISRC, so top tracks, unique tracks and taste overlap count them as one track. History and rebuilt playlists keep the version that was played.
- **Compatibility**: artist and track similarity (`0.75 × artists + 0.25 × tracks`), with genre similarity blended in once enough of both friends' plays are tagged. Each similarity is a **weighted cosine similarity** over play counts, with each count weighted by `ln(1 + plays)`. Heavy rotation counts for more, but a single looped song can't dominate.
- **Taste bridges**: for each pair, in each direction, up to 4 tracks by artists you already share that the other person plays and you haven't heard (at most 2 per artist), plus up to 4 of their core artists you have never played, each with a starter track.
- **Trendsetters**: for every track that two or more people played, bside records who played it first and ranks people by first plays.

### Profiles, changelog and social graph

- **Profile snapshots** every 30 minutes (`--profile-interval`), or on demand with `bside profiles --refresh`. Each snapshot records display name, avatar, follower and following counts, public playlists and recently played artists.
- **Changelog** (`bside changes` and the Friends view) records renames, follower count changes, public playlists added and removed, new recently played artists, followers gained and lost, and follows and unfollows.
- **Social graph**: follower and following lists for you and every tracked friend, with first-seen dates, mutuals, who in your circle follows whom, and new and removed connections over time.

### Web dashboard

`bside ui` serves a React dashboard that is compiled into the binary. Every view has its own URL (`/live`, `/listen-along`, `/party`, `/overview`, `/history`, `/playlists?context=…`, `/overlap`, `/friends?friend=…`).

| View | What's there |
| --- | --- |
| **Now** | A card for every friend playing right now, with track, context (private and Liked Songs included), progress and Listen along. Below: streaks, repeats, new favorites and shared tracks, and what the others played last. Updates arrive over SSE. |
| **Friends** | A page per friend: what they play now, top tracks and artists, usual hours, playlists, your match, changelog, and a followers, following and mutuals explorer |
| **Library: Playlists** | Every discovered playlist, album, Liked Songs and private context, as a list or cover gallery, with rebuilt tracklists and exports |
| **Library: History** | Infinite-scroll log with search across tracks, artists and albums, a completed/skipped/repeats filter, and CSV export |
| **You: Stats** | Your plays compared with the period before, summary tiles, activity charts and heatmap, top tracks and artists, listening sources, release decades. Can show any people you pick, or everyone together. |
| **You: Taste match** | Your matches ranked by score, or every pair, with top shared artists, taste bridges and trendsetters |

Two more pages open from what they act on: **Listen along** (sync status, drift and latency controls, device choice) and **Party queue** (from Now or the player's queue).

Across all views: a Spotify Connect **player bar** (play/pause, previous/next, seek, volume, shuffle, repeat, queue, device switching), a 7/30/90 days/all time period, a friend filter in Library and You, a track context menu (play, add to queue, open in Spotify, copy link, open the listener's page), and sign-in/sign-out.

### Password

The dashboard asks for a password once you set one: on the start screen when you open a new bside from another device, or any time under **Settings → Account**. Every browser enters it once and stays signed in for a year.

- Changing the password needs the old one and signs out every other browser.
- Forgot it? `bside password reset` removes it, also while the dashboard runs. In Docker: `docker compose exec bside bside password reset`.
- Party guests, [README cards](#readme-cards-and-obs-overlay) that you turned on and clients with an API token don't need it. The desktop app and the demo have no password.
- On plain `http` the password crosses the network unencrypted. At home that is usually fine; from anywhere else use Tailscale or a proxy with HTTPS.

### Tailscale

Open your bside from any of your devices, wherever you are, without opening a port. On the computer or server that runs it:

```bash
tailscale serve --bg 8787
```

Then open `https://<machine>.<tailnet>.ts.net`. bside accepts the names of your tailnet by itself, so there is nothing to set up. With `bside ui --host 0.0.0.0` you can also go straight to the port, by name (`http://<machine>:8787`) or by Tailscale IP. Set a [password](#password) if you share your tailnet with others.

**Funnel** opens an address to the whole internet. bside recognises such visitors (Tailscale 1.74 or newer) and only lets them into a running [party](#party-queue). The dashboard stays closed to them unless you both set a password and allow the name with `--allow-host`.

### Party queue

Guests add songs to your Spotify queue from their phones. Open **Party queue**, press **Start the party** and show the QR code. Guests need no Spotify account and no app, and they do not have to be on your Wi-Fi: the link goes through the shared relay at `https://bside.dentry.rocks`, run by the author of bside. Your bside opens the connection to it, so there are no ports to open and no tunnel to set up. This works with `bside ui` and with the desktop app.

- Guests can join, see what plays and what comes next, search, and add songs. Nothing else of your bside can be reached through the relay, neither the dashboard nor the player.
- You decide how many songs a guest can have waiting, how long they wait between requests and whether they have to give a name. You can pause requests, block a guest and make a new link. Blocking also covers the guest's address, unless other guests are at the party from the same one, as on a shared Wi-Fi.
- When you end the party, the link stops working. If only your connection drops, the link and the QR code stay the same, and guests see that you are offline until you are back. After 15 minutes the relay gives up and closes the room.
- If the relay cannot be reached, the party starts anyway with a local link, and bside keeps trying. Phones on your Wi-Fi can open the local link if you started bside with `bside ui --host 0.0.0.0`.
- To do without the relay, turn off **Open to any network** in the room settings, or enter **Your own address** there: a domain, Tailscale Funnel or Cloudflare Tunnel that leads to your bside. Only the party page is reachable through it.
- If you entered a relay of your own for README cards, parties use it too.

What goes through the relay is under [Data & privacy](#data--privacy).

### README cards and OBS overlay

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/embeds/stats-dark.svg">
  <img alt="Card with 2,917 plays in the last 90 days: a calendar coloured by the most played artist of each day" src="docs/assets/embeds/stats-light.svg">
</picture>

Show your own listening on your GitHub profile or on stream. Turn it on under **Settings → Embeds & Badges**, pick a card and a style and copy the snippet.

| Path | What it shows | Options |
| --- | --- | --- |
| `/embed/now-playing.svg` | The track you are playing, or the last one you played | `style=native\|scarf`, `theme=dark\|light`, `compact=1` |
| `/embed/now-playing` | Opens the track on that card in Spotify | |
| `/embed/stats.svg` | Your top artists and how much you listened each day | `style`, `theme`, `compact=1`, `days=7\|30\|90`, `metric=plays\|time\|tracks`, `layout=calendar\|bars` |
| `/embed/overlay` | A live now-playing browser source for OBS, 420 × 120 | `theme`, `align=right`, `hide_idle=1` |

The default style, `native`, looks like a part of GitHub. With `style=scarf` the track is a scarf that is knitted while it plays, cover and title included, and the stats are a striped scarf in which every stitch stands for something you heard. A scarf has one size and shape, so `compact` and `layout` do not change it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/embeds/scarf-dark.svg">
  <img alt="Now playing as a knitted scarf: the cover, the title and the artist are made of stitches, and a needle marks the position in the track" src="docs/assets/embeds/scarf-light.svg">
</picture>

The cards in the snippet are links. A click on the now-playing card opens the track it shows, on Spotify; the address in your README stays the same while the tracks change. If there is nothing to open, for example for a local file, it leads to this page, and so does the stats card. A snippet you copied from an older bside has no link, so copy it again.

Embeds are off by default. GitHub loads images over the public internet, so there are two ways to get a card into a README:

- **Your bside is reachable from the internet**: publish `/embed/*` (and only that path) through a reverse proxy or a tunnel, then enter the public URL in the settings.
- **It runs on an ordinary PC**: send the cards through a relay.

#### Cards without a public server

A relay is a small public server that draws the cards for you. Under **Settings → Embeds & Badges**, turn on **Share cards through a relay**. The snippet builder then produces addresses on the relay, with the same options. bside uses the shared relay at `https://bside.dentry.rocks`, run by the author of bside, unless you enter the address of [another one](#run-your-own-relay).

- bside sends an update when the track changes, at most every 15 seconds, and your listening totals every 15 minutes. Only the dashboard (`bside ui`) and the desktop app do this; the background service does not.
- When your computer is off, the relay keeps showing the last state. A track that would be over by now is shown as last played, so a closed laptop does not look like it is still playing. A stats card that has not been updated today names the day its numbers go up to.
- There is no account and no name to choose. Your card address contains a random id, and only your bside has the key to change it.
- The overlay for OBS is not part of this. It is served by your own computer.

Exactly what is sent, and how to delete it, is under [Data & privacy](#data--privacy).

#### Run your own relay

```bash
bside relay --client-ip-header CF-Connecting-IP   # behind Cloudflare
```

The relay listens on `127.0.0.1:8790` and speaks plain HTTP, so put a proxy with HTTPS in front of it. It needs no Spotify account and serves nothing but the cards and the pages for party guests. In `relay.db` it keeps one row per bside that shares cards, and the key it signs room codes with. Parties are only in memory. If you keep `relay.db`, their links survive a restart of the relay.

- The cards are under `/cards/`, the pages for guests under `/p/`, and bside talks to the relay under `/api/v1/`. If the host name also serves something else, pass on all three paths.
- The host of a party holds a WebSocket open at `/api/v1/party/host`, and guests read an event stream under `/p/`. The proxy must allow WebSockets and must not buffer or cache these answers. Caddy and Cloudflare do that by themselves; nginx needs the `Upgrade` and `Connection` headers and `proxy_read_timeout` above 30 seconds.
- `--max-rooms` is the number of parties at the same time, 200 by default. With 0 the relay only serves cards, and parties fall back to their local link. One party has room for 300 guests.
- `--client-ip-header` names the header in which your proxy passes on the visitor's address: `CF-Connecting-IP` for Cloudflare, `X-Forwarded-For` for most others. New slots are limited to 3 per hour and address, new parties to 20, and wrong party codes to 30 per minute. Without this option everyone behind the proxy counts as one visitor, and hosts cannot block guests by their address. Set it only if the relay cannot be reached without the proxy, because anyone could forge the header otherwise.
- Cards ask GitHub's image proxy not to cache them, and let Cloudflare keep them for 20 seconds. In Cloudflare, set **Caching → Configuration → Browser Cache TTL** to **Respect Existing Headers**, or it replaces the first part.
- `bside relay block <ID>` takes a card down for good, `unblock` allows it again. The id is the part after `/cards/` in the address. Pass the same `--db` as the running relay, if you set one.

### Desktop app (Tauri)

A native window around the same dashboard. The server runs in-process on a random localhost port. Closing the window hides it to the system tray, which keeps logging and offers **Open**, **Launch at Login** and **Quit**. The app is single-instance and opens external links in your browser. It uses the same data directory as the CLI. On Linux it disables WebKitGTK's DMA-BUF renderer by default to avoid blank-window crashes, and runs without a tray icon if no appindicator is available.

### Background service

`bside service install` registers `bside watch` with your flags, plus any `--db` or `--cache-dir`, as a per-user service that starts at login:

| OS | Mechanism |
| --- | --- |
| macOS | LaunchAgent `~/Library/LaunchAgents/dev.bside.watch.plist` |
| Linux | `systemd --user` unit `~/.config/systemd/user/bside.service`, restarted on failure |
| Windows | Task Scheduler task `bside-watch`, triggered at logon |

Output goes to `bside.log` in the data directory. Read it with `bside service logs`.

## Commands

Global options work with every command: `--db <PATH>` (SQLite file) and `--cache-dir <DIR>` (credentials). Run `bside <command> --help` for details.

| Command | Description | Options (defaults) |
| --- | --- | --- |
| `bside login` | Browser OAuth via librespot. Credentials are cached for future runs. | `--no-browser` (print the URL only), `--redirect-uri <URI>` (`http://127.0.0.1:8898/login`) |
| `bside friends` | One-shot snapshot of everyone visible in Friend Activity | `-f, --friend <NAME\|URI>` (repeatable), `--raw` (raw spclient JSON) |
| `bside watch` | Foreground logger: realtime feed, plays, skips, repeats, sessions, profile sync | `-f, --friend` (repeatable), `-i, --interval <SECS>` (15, min 10), `--profile-interval <SECS>` (1800, `0` disables), `--max-inferred-repeats <N>` (0 = off), `--transport <auto\|dealer\|mercury\|poll>` (auto), `--debug-push` |
| `bside ui` | Local web dashboard with live feed, player and Listen Along. Logs to SQLite unless told not to. | `--host <IP>` (127.0.0.1), `--port <PORT>` (8787), `--no-open`, `--poll-interval <SECS>` (15), `--offline` (archive only), `--no-log`, `--transport`, `--debug-push`, `--allow-host <HOST>` (repeatable; env `BSIDE_ALLOWED_HOSTS`), `--api-token <TOKEN>` (env `BSIDE_API_TOKEN`), `--no-update-check` (env `BSIDE_NO_UPDATE_CHECK`) |
| `bside demo` | Full dashboard over a made-up friend circle and real albums, with a simulated live feed, player and Listen Along. No Spotify account needed. | `--host <IP>` (127.0.0.1), `--port <PORT>` (8787), `--no-open`, `--seed <N>` (1), `--data-dir <DIR>` (keep the generated archive instead of a temp dir), `--live-pace <X>` (1.0; higher means more track changes and friends tuning in), `--allow-host <HOST>`, `--api-token <TOKEN>` |
| `bside password reset` | Removes a forgotten [password](#password) of the dashboard | |
| `bside relay` | Public server that draws README cards for people whose bside GitHub cannot reach, and lets guests into their parties. See [Run your own relay](#run-your-own-relay). | `--host <IP>` (127.0.0.1), `--port <PORT>` (8790), `--client-ip-header <NAME>` (env `BSIDE_RELAY_CLIENT_IP_HEADER`), `--max-slots <N>` (10000), `--max-rooms <N>` (200, `0` = no parties), `block <ID>`, `unblock <ID>` |
| `bside service` | Background logger (launchd, systemd `--user`, Task Scheduler) | `install` (`-f`, `-i`, `--profile-interval`, `--max-inferred-repeats`), `uninstall`, `start`, `stop`, `restart` (only if it is running), `status`, `logs` (`-n, --lines <N>`, 50) |
| `bside update` | Replace the program with the newest release. See [Updating](#updating). | `--check` (only say whether there is a newer version) |
| `bside profiles` | Stored profiles: followers, public playlists, recently played artists | `-f, --friend`, `--refresh` (fetch fresh snapshots first) |
| `bside changes` | Changelog of profile, follower and playlist changes | `-f, --friend`, `-d, --days <N>`, `-l, --limit <N>` (30) |
| `bside contexts` | Every context seen: Liked Songs, private and public playlists, albums, artists | `-f, --friend`, `--private-only` |
| `bside rebuild` | Reconstruct a playlist or Liked Songs from logged plays | `-c, --context <NAME\|URI\|TYPE>` (required), `-f, --friend`, `--format <table\|urls\|m3u8\|csv\|json>` (table), `-o, --out <FILE>` |
| `bside stats` | Totals, streaks, skip rate, top lists, sources, decades, charts, 7×24 heatmap | `-f, --friend`, `-d, --days <N>` |
| `bside overlap` | Pairwise compatibility (artists, tracks and genres), shared artists and tracks, trendsetter leaderboard | `-d, --days <N>`, `-f, --friend` (repeatable) |
| `bside genres` | Per-friend genre taste map and genre similarity | `-d, --days <N>`, `-f, --friend`, `--refresh` (fetch missing artist genres first) |
| `bside history` | Recent listens with duration, skip and repeat badges | `-f, --friend`, `-d, --days <N>`, `-l, --limit <N>` (30) |
| `bside export` | Full enriched history (22 columns in CSV) | `-f, --format <csv\|json>` (csv), `-F, --friend`, `-d, --days <N>`, `-o, --out <FILE>` |
| `bside repair` | Merge duplicate listens and clear false-positive skip flags | none |

Friend filters match a display-name substring or a Spotify user URI or ID, case-insensitively. Note that `export` uses `-f` for `--format` and `-F` for `--friend`.

### Examples

```bash
# Explore the dashboard on fake data, on another port, without opening a browser
bside demo --port 9000 --no-open

# Log only two friends, pin the Dealer transport and print raw push frames
bside watch -f alice -f spotify:user:bob123 --transport dealer --debug-push

# Plain HTTP polling every 20 seconds
bside watch --transport poll --interval 20

# Background service
bside service install --interval 15
bside service status
bside service logs -n 100

# Dashboard variants
bside ui                  # live feed + logging
bside ui --no-log         # browse while `bside service` does the logging
bside ui --offline        # read the archive only, no Spotify connection

# Find private contexts, then rebuild them
bside contexts --private-only
bside rebuild -f alice -c liked_songs --format urls
bside rebuild -f alice -c spotify:playlist:PLAYLIST_ID --format m3u8 -o hidden.m3u8
bside rebuild -f alice -c "Late Night" --format csv -o late-night.csv

# Stats and taste overlap for the last 30 days
bside stats -d 30
bside stats -f alice -d 30
bside overlap -d 30
bside genres -d 30 --refresh

# Profile and playlist changes
bside profiles --refresh
bside changes -d 30

# History and export
bside history -f alice -l 50
bside export -f json -F alice -d 90 -o alice-90d.json

# Keep data somewhere else
bside --db ~/bside/history.db --cache-dir ~/bside/cache ui
```

## Data & privacy

Everything bside records lives in one directory on your machine:

| OS | Default data directory |
| --- | --- |
| macOS | `~/Library/Application Support/bside/` |
| Linux | `~/.local/share/bside/` (respects `$XDG_DATA_HOME`) |
| Windows | `%LOCALAPPDATA%\bside\` |

| File | Contents |
| --- | --- |
| `cache/credentials.json` | Reusable Spotify credentials from `bside login`. Treat this file like a password. |
| `history.db` (+ `-wal`, `-shm`) | SQLite database: listens, sessions, contexts, profiles, changelog, social graph |
| `bside.log` | Output of the background service |
| `relay.db` | Only if you run `bside relay`: the latest state of every card on it, and the key it signs party codes with |

- Override the locations with `--cache-dir <DIR>` and `--db <PATH>`. `bside service install` writes them into the service definition. The desktop app always uses the defaults, so it shares data with the CLI.
- To sign out, use the dashboard's account menu (it deletes `credentials.json`) or delete the file yourself. To erase your history, delete `history.db`.
- There is no telemetry and no analytics. bside talks to Spotify (OAuth, the access point, spclient, Dealer and Mercury), and to other servers only for the update check, lyrics, cards through a relay and the party queue. In the browser, the dashboard also loads cover art from Spotify's CDN and its fonts from Google Fonts. `bside demo` never contacts the shared relay, and gets its pictures from Deezer.
- **The update check** asks GitHub once a day for the number of the newest version. GitHub sees your IP address and which version of bside you have. Nothing about your listening is sent. Only the dashboard (`bside ui`) and the desktop app do this; `bside demo`, `bside ui --offline` and `bside watch` never ask. Turn it off under **Settings → About**, or start the dashboard with `--no-update-check` or `BSIDE_NO_UPDATE_CHECK=1`.
- **Lyrics** come from Spotify. If you open them in the player and Spotify has no synced ones for a track, bside asks [LRCLIB](https://lrclib.net) and sends the title, artist, album and length of that track. LRCLIB also sees your IP address and which version of bside you have.
- **Cards through a relay** are off by default, and bside does not contact a relay for them until you turn them on. The server is the shared relay at `bside.dentry.rocks`, run by the author of bside, or the one whose address you enter. While they are on:
  - **What is sent**: the track you are playing or played last (title, artists, its Spotify link unless it is a local file, cover address and colours, length, position, whether it is paused), and for the last 7, 30 and 90 days your totals per day or week for plays, minutes and different tracks, with the names and cover colours of the artists your cards show. Never your Spotify name or credentials, single plays from your history, or anything about your friends. Like any server, the relay also sees your IP address; it uses it to limit new registrations and does not save it.
  - **When**: when the track changes, is paused or skipped to another position, at most every 15 seconds; at least every 5 minutes while music plays; totals every 15 minutes if they changed. If you turn off the now-playing or the stats card in the settings, that part is not sent.
  - **Who sees it**: anyone who has the card address. The relay keeps only the latest state, no history.
  - **Your readers**: GitHub loads the cards for them, so the relay does not see who looks at your README. A click on the now-playing card goes through the relay, which then sees the reader's IP address. It does not save it.
  - **How to delete it**: turn the switch off. bside asks the relay to delete your slot at once, and the settings tell you if the relay did not answer; bside then tries again until it does. A card can stay in caches for about 20 seconds more. A slot that hears nothing for 30 days is deleted by itself. If you turn the switch on again, you get the same address back.
- **A party queue** goes through the same relay by default, so guests can join from any network. bside contacts the relay for it when you start the party, not before, and closes the connection when the party ends. While it runs:
  - **What the relay passes on**: the name of the room, which contains your Spotify display name unless you choose another; what is playing and the next songs in your queue; the songs guests added and the names they gave; what guests search for and what is found. Never your credentials, your history or anything about your friends.
  - **What it keeps**: nothing. The current state is in memory until the party ends, or until you have been offline for 15 minutes. It is neither saved nor written to a log.
  - **Who sees it**: anyone who has the link. The code in it is random, and guessing codes is limited. The relay itself could read what it passes on, so use your own address or [your own relay](#run-your-own-relay) if you would rather not trust ours.
  - **Your guests**: the relay sees their IP address, like any server, and tells it to your bside, so that blocking someone works. Both only keep it in memory. A cookie with a random id, valid for a day, lets the relay recognise a guest who comes back. Their browser loads covers from Spotify's CDN and fonts from Google Fonts.
  - **How to turn it off**: switch off **Open to any network** in the room settings before you start. Like all room settings, it is back to its default after a restart of bside.
- The dashboard binds to `127.0.0.1` by default and has no password until you [set one](#password). Without it, anyone who can reach the port can read your history and control your playback, so only use `--host 0.0.0.0` with a password, on a trusted network or behind an authenticating proxy. `history.db` keeps a salted hash of the password (PBKDF2), not the password itself.
- Against DNS rebinding and cross-site requests, the dashboard only answers requests whose `Host` is `localhost`, an IP address, a [Tailscale](#tailscale) name (`*.ts.net`) or the name of the computer it runs on, and rejects state-changing requests from other origins. To open it under another name through a reverse proxy, allow that name: `bside ui --allow-host bside.example.com` (repeatable or comma-separated, or `BSIDE_ALLOWED_HOSTS`). The proxy must keep the browser's `Host` and, when it terminates TLS, send `X-Forwarded-Proto: https`. Tailscale Serve (`tailscale serve --bg 8787`) and Caddy do both by default; nginx needs `proxy_set_header Host $host;` and `proxy_set_header X-Forwarded-Proto $scheme;`.
- Public embeds are the exception to the host check. Once you enable them, anyone who can reach the port can load `/embed/*` under any host name. Those pages are read-only and show only your own listening, never your friends'.
- An API token (`--api-token`, `BSIDE_API_TOKEN` or **Settings → Embeds & Badges**) lets a native client call `/api/*` under any host name with `Authorization: Bearer <TOKEN>`. It grants full access, including playback, so treat it like a password. It is not the [password of the dashboard](#password), and setting it does not protect the dashboard.

## How it works

```mermaid
flowchart LR
    L["bside login<br/>(librespot OAuth)"] --> S["librespot session"]
    S --> D["Dealer WebSocket push"]
    S --> M["Mercury presence"]
    S --> P["spclient polling"]
    S --> O["Own playback observer<br/>(hidden Connect device)"]
    D & M & P --> F["Activity stream<br/>+ metadata enrichment"]
    F --> T["Play tracker<br/>plays · skips · repeats · sessions"]
    O --> T
    T --> DB[("SQLite")]
    DB --> API["axum JSON API"]
    F --> SSE["SSE streams<br/>live · player · listen-along"]
    API & SSE --> UI["Embedded React UI"]
    UI --> B["Browser"] & W["Tauri desktop shell"]
```

bside runs as a single tokio process. A librespot session, restored from cached OAuth credentials, feeds an activity stream that picks the best available transport and enriches each event with extended metadata. A per-listener play tracker turns those events into plays, skips, repeats and sessions, and writes them to SQLite in WAL mode. `bside ui` serves an axum JSON API over the database plus three Server-Sent Event streams, and the React UI is compiled into the binary with `rust-embed`. The player bar and Listen Along send Spotify Connect commands through the same session. The desktop app links the same library and runs the server behind a Tauri window.

<details>
<summary>HTTP API</summary>

All endpoints live under `/api`. Read endpoints accept `days`, and `users` (a comma-separated list of names or URIs) where it applies.

| Endpoint | Purpose |
| --- | --- |
| `GET /overview` | Stats, per-friend summary, recent listens |
| `GET /history` | Paginated history (`q`, `limit`, `offset`) |
| `GET /contexts`, `GET /rebuild?context=…` | Discovered contexts (`private_only`), rebuilt tracklists |
| `GET /overlap` | Compatibility pairs, taste bridges, shared items, trendsetters |
| `GET /profiles`, `/changes`, `/social`, `/social/network` | Profiles, changelog, followers and following, circle graph |
| `GET /live`, `GET /live/stream` (SSE), `POST /live/refresh` | Live friend snapshot |
| `GET /player`, `GET /player/stream` (SSE), `GET /player/devices` | Your playback state and Spotify Connect devices |
| `POST /player/{play,pause,resume,toggle,next,previous,seek,volume,shuffle,repeat,queue,transfer}` | Playback control |
| `GET /listen-along`, `GET /listen-along/stream` (SSE), `POST /listen-along/{start,stop,resync}`, `PATCH /listen-along/settings` | Listen Along |
| `GET /auth/status`, `POST /auth/login`, `POST /auth/logout` | Sign-in state |
| `GET /update`, `PATCH /update/settings`, `POST /update/{check,install}` | Newest version, daily check, update of the desktop app |

</details>

## Notes & limitations

- **Spotify Premium is required.** librespot, which bside uses to talk to Spotify, does not work with other plans.
- **Visibility.** Only friends who have enabled *Share my listening activity on Spotify* show up. This is the same data as the Friend Activity panel in Spotify's desktop app.
- **Rebuilds only see what was played.** bside captures only tracks that were actually played while a logger was running (`watch`, `service`, `ui` or the desktop app). It never sees unplayed tracks in a private playlist or Liked Songs. Rebuilt lists are ordered by play count, not by the original playlist order. Without `--friend`, a query like `-c liked_songs` merges everyone's Liked Songs.
- **Unofficial API.** bside relies on librespot and Spotify's internal endpoints (spclient, Dealer, Mercury, connect-state). These are undocumented and may change without notice. Use them responsibly.
- **One logger per account.** Each `watch`, `service`, logging `ui` and desktop app opens its own Spotify session and writes to the database. Run one at a time, and use `bside ui --no-log` to browse while the service logs.
- **Playback control needs an open Spotify client.** The player bar and Listen Along send commands to one of your Spotify Connect devices. Liked Songs, private playlists and DJ can't be handed to another account as a context, so Listen Along plays those tracks one by one.
- **Polling floor.** HTTP polling is clamped to a 10-second minimum.
- **Genres.** Spotify no longer ships genres in its protobuf metadata, so bside looks them up from Web API artist objects (batches of 50, with your session token) and caches them. Many smaller artists have no genres; their plays are left out of the genre map. Spotify deprecated audio features (energy, tempo) in November 2024, so they aren't used.

## Development

```bash
# Backend: synthetic data, no Spotify account needed
cargo run -- demo --no-open
# ...or your real data
cargo run -- ui --no-open

# Frontend with hot reload on http://localhost:5173 (Vite proxies /api to 127.0.0.1:8787)
cd web && npm ci && npm run dev
```

```bash
cargo test --all-targets
cargo clippy --all-targets -- -D warnings
(cd web && npm run build && npm run lint && npm test) # type-check, bundle, lint and test
cargo check --manifest-path src-tauri/Cargo.toml      # desktop crate
```

- The binary embeds `web/dist` at compile time. Build the web UI before `cargo build --release`, or the dashboard won't load.
- Desktop builds need the Tauri CLI v2 (`npm install -g @tauri-apps/cli@^2`), then `tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'` inside `src-tauri/`. Without that option the build asks for the key that signs updates. On Linux, also install `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `libssl-dev` and `pkg-config`.
- UI conventions are documented in [DESIGN.md](DESIGN.md).
- README screenshots and the demo GIF are generated from `bside demo`, so they never contain real listening data: build the web UI and binary, then run `cd scripts/media && npm install && npm run capture` (needs Chrome or Chromium and `ffmpeg`). The demo's music catalog (`src/demo/catalog.json`) is rebuilt from Deezer's public API with `node scripts/media/catalog.mjs`. It also writes a full-quality `scripts/media/out/demo.mp4`.
- Feature branches start from `dev` and pull requests target `dev`. Merging `dev` into `main` cuts a release automatically (binaries, desktop installers and the `ghcr.io/002love/bside` image). The version bump follows Conventional Commits: `feat:` bumps the minor version, `BREAKING CHANGE` the major, anything else the patch.

## Contributing & community

Contributions, bug reports, and ideas are all welcome.

- **Questions, ideas & show-and-tell**: join [GitHub Discussions](https://github.com/002love/bside/discussions).
- **Bugs & feature requests**: open an [Issue](https://github.com/002love/bside/issues/new/choose).
- **Pull requests**: read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, Conventional Commits, and the `dev` → `main` branch workflow.
- **Community & security**: participation is governed by our [Code of Conduct](CODE_OF_CONDUCT.md). For security issues, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

The knitted letters of the scarf cards are drawn after [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) and [Tiny5](https://github.com/Gissio/font_tiny5). Their bitmaps in [`knit_font.txt`](src/web/embed/knit_font.txt) stay under the [SIL Open Font License 1.1](https://openfontlicense.org), which is part of that file and of the binary.
