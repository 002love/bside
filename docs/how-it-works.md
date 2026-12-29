# How it works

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
    S --> H["Play history of the account<br/>(once, after sign-in)"]
    H --> DB
    T --> DB[("SQLite")]
    DB --> API["axum JSON API"]
    F --> SSE["SSE streams<br/>live · player · listen-along"]
    API & SSE --> UI["Embedded React UI"]
    UI --> B["Browser"] & W["Tauri desktop shell"]
```

bside runs as a single tokio process. A librespot session, restored from cached OAuth credentials, feeds an activity stream that picks the best available transport and enriches each event with extended metadata. A per-listener play tracker turns those events into plays, skips, repeats and sessions, and writes them to SQLite in WAL mode. `bside ui` serves an axum JSON API over the database plus three Server-Sent Event streams, and the React UI is compiled into the binary with `rust-embed`. The player bar, Listen Along and a Jam send Spotify Connect commands through the same session. The desktop app links the same library and runs the server behind a Tauri window.

## The desktop app and a server

The app can show the bside of a server instead of its own ([how to](docker.md#one-history-for-the-server-and-the-app)). It then starts no Spotify session and leaves its database alone. The window still talks to a server on `127.0.0.1`, which passes everything on to the other bside (`src/web/remote/`). That small server holds the session cookie, writes the address of the other bside into the page, reads its notifications from `GET /api/notifications/stream`, answers `/api/server`, `/api/autostart` and `/api/update` itself, and explains when the other bside is away. The dashboard comes from the server too, so it always fits the API behind it. Switching starts the app again.

## Jams

```mermaid
flowchart LR
    HS["Host's Spotify"] <--> H["Host's bside"]
    H <-- "WebSocket" --> R["Relay<br/>room in memory"]
    R <-- "SSE + HTTP" --> M["Friend's bside"]
    M <--> MS["Friend's Spotify"]
    R <-- "SSE + HTTP" --> P["Browser<br/>adds songs, no music"]
```

A [Jam](jam.md) is a room of the party queue whose guests may also be other bsides. The host's Spotify leads. The host's bside sends the relay what plays, with the time by the relay's clock, and hands songs from the shared queue to Spotify shortly before they are due. A friend's bside reads the same stream as the guest page and steers its own Spotify after it (`src/jam/follow.rs`). When someone skips or pauses, their bside asks the host's bside to do it. The answer comes back to everyone the same way.

## Podcasts

The library uses Spotify’s internal Pathfinder GraphQL API for followed shows (`libraryV3`), saved episodes (`Your Episodes`), show pages, podcast search, membership checks, and follow/save mutations, avoiding the public Web API rate-limit bucket. For search episodes returned without a parent show, it fills in the link from batched `EPISODE_V4` metadata. If Spotify withholds progress, an episode starts at the beginning. An unfinished episode passes its position to the same Connect play command used for music, including on Soloist.

## HTTP API

All endpoints live under `/api`. Read endpoints accept `days`, and `users` (a comma-separated list of names or URIs) where it applies.

| Endpoint | Purpose |
| --- | --- |
| `GET /overview` | Stats, per-friend summary, recent listens |
| `GET /history` | Paginated history (`q`, `kind`: `completed`, `skipped` or `repeats`, `limit`, `offset`) |
| `GET /contexts`, `GET /rebuild?context=…` | Discovered contexts (`private_only`), rebuilt tracklists |
| `GET /overlap` | Compatibility pairs, taste bridges, shared items, trendsetters |
| `GET /profiles`, `/changes`, `/social`, `/social/network` | Profiles, changelog, followers and following, circle graph |
| `GET /stream` (SSE) | Everything a page needs to hear about, over one connection: friends, player, sleep timer, Listen Along, party and Jam. A browser only opens six connections to a server for all of its tabs, so the dashboard uses this and none of the streams below |
| `GET /live`, `GET /live/stream` (SSE), `POST /live/refresh` | Live friend snapshot |
| `GET /library/podcasts` | Choose `list=shows`, `episodes`, `show&uri=spotify:show:…` or `search&q=…`. Pass `next_offset` as `offset` for more. |
| `POST /library/keep` | Set `kept` for a show or episode `uri` |
| `GET /player`, `GET /player/stream` (SSE), `GET /player/devices` | Your playback state and Spotify Connect devices |
| `POST /player/{play,pause,resume,toggle,next,previous,seek,volume,shuffle,repeat,queue,transfer}` | Playback control |
| `GET /player/sleep-timer`, `POST /player/sleep-timer`, `DELETE /player/sleep-timer` | Server-side sleep timer (duration or end of current track) synced over `/api/stream` |
| `GET /listen-along`, `GET /listen-along/stream` (SSE), `POST /listen-along/{start,stop,resync}`, `PATCH /listen-along/settings` | Listen Along |
| `GET /jam`, `GET /jam/stream` (SSE), `POST /jam/{start,look,join,leave,rejoin,settings,people/remove}` | A [Jam](jam.md) of yours, or the one you joined. `look` shows who is in one before you join |
| `GET /jam/search`, `POST /jam/{queue,queue/move,queue/remove}` | The queue everyone in it shares |
| `GET /auth/status`, `POST /auth/login`, `POST /auth/logout` | Sign-in state |
| `GET /notifications/stream` (SSE) | Notifications for a desktop app that shows this bside |
| `GET /server`, `PUT /server`, `DELETE /server` | Which bside the desktop app shows. Only the app can change it. |
| `GET /autostart`, `PUT /autostart` | Whether the desktop app starts with the computer. Only the app can change it. |
| `GET /storage`, `PATCH /storage`, `POST /storage/clear` | How much room kept songs and pictures take, their limits, and clearing them |
| `GET /picture?url=…` | A picture from Spotify's CDN out of the folder of bside. Leads to Spotify the first time |
| `GET /update`, `PATCH /update/settings`, `POST /update/{check,install}` | Newest version, automatic check, update of the desktop app |

