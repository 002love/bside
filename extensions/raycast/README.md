# bside for Raycast

Control your running [bside](https://github.com/002love/bside) server directly from [Raycast](https://www.raycast.com) on macOS.

## Commands

| Command | Mode | What it does |
| --- | --- | --- |
| **Now Playing** | View | Current track with cover art, progress, queue preview, shuffle/repeat, volume, like/unlike, and quick navigation |
| **Now Playing (Menu Bar)** | Menu Bar | Compact track indicator and playback controls in the macOS menu bar |
| **Play / Pause** | No-view | Toggle playback on the active device (great for a global hotkey) |
| **Next Track** | No-view | Skip to the next track |
| **Previous Track** | No-view | Go back to the previous track |
| **Like / Unlike Current Track** | No-view | Save or remove the current track in Liked Songs |
| **Search & Play** | View | Search songs, albums, artists, and playlists via bside; play or add to queue |
| **Switch Device** | View | Transfer Spotify Connect playback to another available device and adjust volume |
| **Friend Activity & Listen Along** | View | See what friends are listening to right now and start, resync, or stop Listen Along |

## Requirements

- macOS with [Raycast](https://www.raycast.com) installed
- A running bside: the desktop app, `bside ui`, Docker, or a remote/Tailscale server
- Node.js 20+ (for installing/developing locally)

## Install locally

```bash
cd extensions/raycast
npm install
npm run dev
```

`npm run dev` builds the extension and registers it in Raycast automatically. Once loaded, you can close the dev watcher or run `npm run build` to verify a production bundle.

## Configuration

Open the extension preferences in Raycast (**Configure Extension**):

- **bside Server URL** (optional) — leave it empty for bside on this Mac: the extension finds the running desktop app by itself, and otherwise uses `http://127.0.0.1:8787` (`bside ui`, Docker). Fill it in for a server elsewhere, e.g. `https://<machine>.<tailnet>.ts.net`.
- **API Token** (optional) — Bearer token configured via `bside Settings -> Links` or `--api-token` / `BSIDE_API_TOKEN`. Recommended for remote servers.
- **Dashboard Password** (optional) — password if your bside dashboard is password-protected and no API Token is set. The extension unlocks automatically via `/api/password/unlock` and caches the session cookie locally in Raycast storage.

## Development & checks

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```
