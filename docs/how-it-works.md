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

bside runs as a single tokio process. A librespot session, restored from cached OAuth credentials, feeds an activity stream that picks the best available transport and enriches each event with extended metadata. A per-listener play tracker turns those events into plays, skips, repeats and sessions, and writes them to SQLite in WAL mode. `bside ui` serves an axum JSON API over the database plus three Server-Sent Event streams, and the React UI is compiled into the binary with `rust-embed`. The player bar and Listen Along send Spotify Connect commands through the same session. The desktop app links the same library and runs the server behind a Tauri window.

## HTTP API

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

