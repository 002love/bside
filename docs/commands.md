# Commands

Global options work with every command: `--db <PATH>` (SQLite file) and `--cache-dir <DIR>` (credentials). Run `bside <command> --help` for details.

| Command | Description | Options (defaults) |
| --- | --- | --- |
| `bside login` | Browser OAuth via librespot. Credentials are cached for future runs. | `--no-browser` (print the URL only), `--redirect-uri <URI>` (`http://127.0.0.1:8898/login`) |
| `bside friends` | One-shot snapshot of everyone visible in Friend Activity | `-f, --friend <NAME\|URI>` (repeatable), `--raw` (raw spclient JSON) |
| `bside watch` | Foreground logger: realtime feed, plays, skips, repeats, sessions, profile sync | `-f, --friend` (repeatable), `-i, --interval <SECS>` (15, min 10), `--profile-interval <SECS>` (1800, `0` disables), `--max-inferred-repeats <N>` (0 = off), `--transport <auto\|dealer\|mercury\|poll>` (auto), `--debug-push` |
| `bside ui` | Local web dashboard with live feed, player and Listen Along. Logs to SQLite unless told not to. | `--host <IP>` (127.0.0.1), `--port <PORT>` (8787), `--no-open`, `--poll-interval <SECS>` (15), `--offline` (archive only), `--no-log`, `--transport`, `--debug-push`, `--allow-host <HOST>` (repeatable; env `BSIDE_ALLOWED_HOSTS`), `--api-token <TOKEN>` (env `BSIDE_API_TOKEN`), `--no-update-check` (env `BSIDE_NO_UPDATE_CHECK`) |
| `bside demo` | Full dashboard over a made-up friend circle and real albums, with a simulated live feed, player and Listen Along. No Spotify account needed. | `--host <IP>` (127.0.0.1), `--port <PORT>` (8787), `--no-open`, `--seed <N>` (1), `--data-dir <DIR>` (keep the generated archive instead of a temp dir), `--live-pace <X>` (1.0; higher means more track changes and friends tuning in), `--allow-host <HOST>`, `--api-token <TOKEN>` |
| `bside password reset` | Removes a forgotten [password](access.md#password) of the dashboard | |
| `bside relay` | Public server that draws README cards for people whose bside GitHub cannot reach, and lets guests into their parties. See [Run your own relay](relay.md). | `--host <IP>` (127.0.0.1), `--port <PORT>` (8790), `--client-ip-header <NAME>` (env `BSIDE_RELAY_CLIENT_IP_HEADER`), `--max-slots <N>` (10000), `--max-rooms <N>` (200, `0` = no parties), `block <ID>`, `unblock <ID>` |
| `bside service` | Background logger (launchd, systemd `--user`, Task Scheduler) | `install` (`-f`, `-i`, `--profile-interval`, `--max-inferred-repeats`), `uninstall`, `start`, `stop`, `restart` (only if it is running), `status`, `logs` (`-n, --lines <N>`, 50) |
| `bside update` | Replace the program with the newest release. See [Updating](install.md#updating). | `--check` (only say whether there is a newer version) |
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

## Examples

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

## Background service

`bside service install` registers `bside watch` with your flags, plus any `--db` or `--cache-dir`, as a per-user service that starts at login:

| OS | Mechanism |
| --- | --- |
| macOS | LaunchAgent `~/Library/LaunchAgents/dev.bside.watch.plist` |
| Linux | `systemd --user` unit `~/.config/systemd/user/bside.service`, restarted on failure |
| Windows | Task Scheduler task `bside-watch`, triggered at logon |

Output goes to `bside.log` in the data directory. Read it with `bside service logs`.
