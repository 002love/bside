# Password and access from other devices

The dashboard binds to `127.0.0.1` by default and has no password until you [set one](#password). Without it, anyone who can reach the port can read your history and control your playback, so only use `--host 0.0.0.0` with a password, on a trusted network or behind an authenticating proxy. `history.db` keeps a salted hash of the password (PBKDF2), not the password itself.

## Password

The dashboard asks for a password once you set one: on the start screen when you open a new bside from another device, or any time under **Settings → Account**. Every browser enters it once and stays signed in for a year.

- Changing the password needs the old one and signs out every other browser.
- Forgot it? `bside password reset` removes it, also while the dashboard runs. In Docker: `docker compose exec bside bside password reset`.
- Party guests, [README cards](cards.md) that you turned on and clients with an API token don't need it. The desktop app and the demo have no password.
- A desktop app that is [connected to a server](docker.md#one-history-for-the-server-and-the-app) asks for the password of that server once. It keeps the session, not the password, in its own `history.db`. As before, whoever uses your computer can use the app.
- On plain `http` the password crosses the network unencrypted. At home that is usually fine; from anywhere else use Tailscale or a proxy with HTTPS.

## Tailscale

Open your bside from any of your devices, wherever you are, without opening a port. On the computer or server that runs it:

```bash
tailscale serve --bg 8787
```

Then open `https://<machine>.<tailnet>.ts.net`. bside accepts the names of your tailnet by itself, so there is nothing to set up. With `bside ui --host 0.0.0.0` you can also go straight to the port, by name (`http://<machine>:8787`) or by Tailscale IP. Set a [password](#password) if you share your tailnet with others.

**Funnel** opens an address to the whole internet. bside recognises such visitors (Tailscale 1.74 or newer) and only lets them into a running [party](party.md). The dashboard stays closed to them unless you both set a password and allow the name with `--allow-host`.

## On your phone

Put bside on the home screen of your phone and it opens like an app, with its own icon and without the browser around it. bside still runs on your computer or server, so that has to be on. The phone shows it and controls the music, it does not play any itself.

1. Open your bside in the browser of the phone, at the address of your [Tailscale](#tailscale) or at `http://<machine>:8787` on your network. For the second one, bside has to run in Docker or with `bside ui --host 0.0.0.0`. The bside inside the desktop app cannot be opened from a phone.
2. **iPhone and iPad**: press **Share**, then **Add to Home Screen**. **Android**: open **Settings → bside** in bside and press **Add**, or use **Add to Home screen** in the menu of the browser.

- On Android, the address has to start with `https`, which `tailscale serve` gives you. With plain `http`, Chrome usually makes only a bookmark that opens in the browser. An iPhone takes both.
- The app belongs to the address you added it from. If that one only works at home, so does the app.
- On an iPhone, the app does not share the sign-in of Safari. If your bside has a [password](#password), it asks for it once more.

## Reverse proxies and other names

Against DNS rebinding and cross-site requests, the dashboard only answers requests whose `Host` is `localhost`, an IP address, a [Tailscale](#tailscale) name (`*.ts.net`) or the name of the computer it runs on, and rejects state-changing requests from other origins. To open it under another name through a reverse proxy, allow that name: `bside ui --allow-host bside.example.com` (repeatable or comma-separated, or `BSIDE_ALLOWED_HOSTS`). The proxy must keep the browser's `Host` and, when it terminates TLS, send `X-Forwarded-Proto: https`. Tailscale Serve (`tailscale serve --bg 8787`) and Caddy do both by default; nginx needs `proxy_set_header Host $host;` and `proxy_set_header X-Forwarded-Proto $scheme;`.

Public embeds are the exception to the host check. Once you enable them, anyone who can reach the port can load `/embed/*` under any host name. Those pages are read-only and show only your own listening, never your friends'.

## API token

An API token (`--api-token`, `BSIDE_API_TOKEN` or **Settings → bside**) lets a native client call `/api/*` under any host name with `Authorization: Bearer <TOKEN>`. It grants full access, including playback, so treat it like a password. It is not the [password of the dashboard](#password), and setting it does not protect the dashboard.
