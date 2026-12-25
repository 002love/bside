# Running bside with Docker

The image `ghcr.io/002love/bside` contains the single `bside` binary with the web
dashboard embedded. It is published for `linux/amd64` and `linux/arm64`.

| Tag            | Meaning                                         |
| -------------- | ----------------------------------------------- |
| `latest`       | newest release                                  |
| `0.7.0`, `0.7` | a specific release / newest patch of a minor    |
| `edge`         | latest commit on `dev`                          |
| `sha-abc1234`  | a specific commit                               |

The default command is `ui --host 0.0.0.0 --no-open` (dashboard plus live logging on
port 8787). Any other subcommand works the same way as the native binary:
`docker run ... ghcr.io/002love/bside <subcommand> [flags]`.

## Quick start (Docker Compose)

From a checkout of this repository (or just a copy of `docker-compose.yml`):

```sh
docker compose up -d
# log in to Spotify once (see "Spotify login" below), then:
docker compose restart bside
```

Open <http://127.0.0.1:8787>.

### On a home server

Save this as `compose.yaml` on the server, run `docker compose up -d` and open
`http://<server-ip>:8787` from any device at home. You don't need the rest of the
repository.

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

The first time you open it from another device, bside offers to set a
[password](access.md#password). Without one, everyone on your network can open the
dashboard and control your Spotify. Don't forward the port to the internet: to reach
bside from outside, use [Tailscale](access.md#tailscale).

### One history for the server and the app

The [desktop app](install.md#desktop-app) can show the bside of your server, so that both have
the same friends and the same history. Press **Connect to it** when you start the app for the
first time, or **Settings → Account → Connect** later, and enter the address you open bside at in
a browser. The app starts again and asks for the password, if there is one.

- The server does the work: it records also while your computer is off. The app itself records
  nothing and does not sign in to Spotify as long as it is connected.
- Notifications, `bside://` links and updates of the app work as before. Update the server
  yourself, and before the app if it says that the server is too old.
- What the app recorded earlier stays on your computer. It is not merged with the server, and is
  back when you press **Disconnect**.
- The address can be a [Tailscale](access.md#tailscale) name, or a domain on a reverse proxy that
  [bside accepts](#network-exposure). A sign-in page of the proxy in front of bside does not work.
- On a Mac, allow bside to find devices on your local network when macOS asks. You can change it
  under **System Settings → Privacy & Security → Local Network**.

### Without Compose

```sh
docker run -d --name bside --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v bside-data:/data \
  ghcr.io/002love/bside:latest ui --host 0.0.0.0 --no-open
```

The container must bind `0.0.0.0`, so without a password publish the port on localhost
only, as above.

## Try the demo (no Spotify account needed)

```sh
docker compose --profile demo up bside-demo        # http://127.0.0.1:8788
# or without compose:
docker run --rm -p 127.0.0.1:8787:8787 ghcr.io/002love/bside demo --host 0.0.0.0 --no-open
```

## Spotify login

`bside login` uses Spotify's OAuth flow. Normally it starts a callback listener on
`127.0.0.1:8898`, but inside a container that address is the container's own
loopback interface: it is not reachable through `-p 8898:8898`, and the container
cannot open your browser. Both ways below finish the login by pasting the redirect
URL instead.

### Easiest: Connect Spotify in the dashboard

1. Open the dashboard (<http://127.0.0.1:8787>). Without an account it opens on the start
   screen; later on, click **Connect Spotify**.
2. Click **Continue with Spotify** and approve access on Spotify's page.
3. The browser is redirected to `http://127.0.0.1:8898/login?code=...` and shows a
   "can't connect" error page. That is expected.
4. Copy the full URL from the address bar and go back to the dashboard. If it says it is
   waiting for Spotify, click **Finish it here**. Paste the URL: it is sent right away.
   The code is single-use and expires after a few minutes. An access token works too.

### From the command line: paste the redirect URL

Using a redirect URI without a port makes bside ask for the redirect URL on stdin
instead of listening for it (the same headless mode librespot uses for
`--oauth-port 0`):

```sh
docker compose run --rm bside login --no-browser --redirect-uri http://127.0.0.1/login
# without compose:
docker run --rm -it -v bside-data:/data ghcr.io/002love/bside \
  login --no-browser --redirect-uri http://127.0.0.1/login
```

1. bside prints `Browse to: https://accounts.spotify.com/authorize?...` and then
   `Provide redirect URL`.
2. Open that URL in a browser on any machine and approve access.
3. The browser is redirected to `http://127.0.0.1/login?code=...` and shows a
   "can't connect" error page. That is expected.
4. Copy the full URL from the address bar, paste it into the terminal and press Enter.
   Do it promptly: the code is single-use and expires after a few minutes.

You should see `Logged in as '...' — credentials saved to /data/bside/cache`. A
running dashboard does not notice new credentials on its own, so restart it with
`docker compose restart bside`.

### Alternative (Linux only): host networking

With `--network host` the container shares the host's loopback interface, so the
normal callback listener works if your browser runs on the Docker host itself:

```sh
docker run --rm -it --network host -v bside-data:/data ghcr.io/002love/bside login --no-browser
```

Open the printed URL in a browser on the same machine. For a remote server, forward
the port first with `ssh -L 8898:127.0.0.1:8898 your-server`. This does not work
reliably on Docker Desktop (macOS/Windows), so use the paste flow there.

### Alternative: reuse credentials from a native install

If you have already logged in with the native binary, copy its
`cache/credentials.json` (Linux: `~/.local/share/bside/cache/`, macOS:
`~/Library/Application Support/bside/cache/`) into the volume:

```sh
docker compose run --rm -T --entrypoint sh bside \
  -c 'mkdir -p /data/bside/cache && cat > /data/bside/cache/credentials.json' \
  < ~/.local/share/bside/cache/credentials.json
docker compose restart bside
```

## Data

| Path in container               | Contents                        |
| ------------------------------- | ------------------------------- |
| `/data/bside/history.db`        | SQLite listening history        |
| `/data/bside/cache/`            | Spotify credentials             |

`/data` is a volume (`bside-data` in the compose file). The layout matches the
native data directory (`~/.local/share/bside/` on Linux), so you can move an
existing install over by copying that directory's contents into `/data/bside/`.
`--db` and `--cache-dir` still work, before or after the subcommand.

The container runs as the unprivileged user `bside` (UID/GID 10001). Named volumes
need no setup. For a bind mount, make the directory writable for that UID, or run
the container as your own user:

```sh
mkdir -p ./bside-data && sudo chown 10001:10001 ./bside-data
# or: docker run --user "$(id -u):$(id -g)" -v "$PWD/bside-data:/data" ...
```

Stats, streaks and the heatmap use local time. The container defaults to UTC, so set
`TZ`, for example `TZ=Europe/Berlin docker compose up -d` or `-e TZ=Europe/Berlin`.

Backup:

```sh
docker compose run --rm -T --entrypoint sh bside -c 'tar -C /data -cf - bside' > bside-backup.tar
```

## Updating

```sh
docker compose pull && docker compose up -d
```

Your data stays in the volume. If you pinned a version with `BSIDE_TAG`, change it
first. Without compose, run `docker pull ghcr.io/002love/bside:latest`, remove the
container and start it again with the same command. `bside update` does not work in a
container, because the program is part of the image.

When it starts, every 6 hours after that and more often while you have it open, the
dashboard asks GitHub whether there is a newer release, and tells you if there is. Turn that off under **Settings → bside**, or set
`BSIDE_NO_UPDATE_CHECK=1`, for example in `.env` or with `-e BSIDE_NO_UPDATE_CHECK=1`.

## Other commands

```sh
docker compose run --rm bside stats --days 30
docker compose run --rm bside history --limit 50
docker compose run --rm -T bside export --format csv > listens.csv   # -T: no TTY, clean output
```

To log listens without the dashboard, run `watch` as the long-running command
instead, e.g. `command: ["watch"]` in a compose override. `docker stop` sends
SIGINT, which `watch` handles to close open listening sessions cleanly.

## Network exposure

The dashboard can control your Spotify playback and has no password until you set
one, so the compose file publishes it on `127.0.0.1` only. To reach it from other
devices at home, set `BSIDE_BIND=0.0.0.0` (and optionally `BSIDE_PORT`). bside then
offers to set a password when you first open it from one of them. If you forget it:

```sh
docker compose exec bside bside password reset
```

To reach it from anywhere, run `tailscale serve --bg 8787` on the Docker host and open
`https://<machine>.<tailnet>.ts.net`. That works with the port on `127.0.0.1` and needs
no settings in bside.

The dashboard only answers requests whose `Host` is `localhost`, an IP address or a
Tailscale name (a DNS-rebinding guard). To open it under another name, such as the
server's name on your network or a domain on a reverse proxy, allow that name with
`BSIDE_ALLOWED_HOSTS` (comma-separated), e.g. in `.env`:

```sh
BSIDE_ALLOWED_HOSTS=homeserver.local,bside.example.com
```

The proxy must keep the browser's `Host` header and, when it terminates TLS,
send `X-Forwarded-Proto: https` (Caddy does both by default;
nginx needs `proxy_set_header Host $host;` and
`proxy_set_header X-Forwarded-Proto $scheme;`).

## Links for guests and READMEs

[Party](party.md) links and [README cards](cards.md) need an address that other people can
open. Inside a container bside cannot find out what that is, so it does not guess:
**Settings → Links** shows what is used and lets you change it.

- With a **relay** nothing has to be reachable from outside. Parties use the shared one
  unless you choose otherwise, cards only if you turn that on.
- **Your own address** is a domain or tunnel that leads to the published port. It only goes
  into links. To open the dashboard under that name too, add it to `BSIDE_ALLOWED_HOSTS`.
- For guests on your **Wi-Fi**, set `BSIDE_BIND=0.0.0.0` and open bside by the IP address of
  the server: the link then has that address.

These settings are in the volume, so they survive an update. There are no environment
variables for them.

## Building the image yourself

```sh
docker build -t bside .
# or
docker compose build
```

The Dockerfile uses BuildKit features (cache mounts), so it needs Docker 23+ with
the buildx plugin, or Docker Desktop. It builds the web UI with Node 22, compiles
the binary with `cargo build --release --locked`, and ships it on
`debian:trixie-slim`. Build arguments: `RUST_VERSION` (default `1`),
`NODE_VERSION` (`22`), `DEBIAN_RELEASE` (`trixie`).
