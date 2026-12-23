# Running your own relay

```bash
bside relay --client-ip-header CF-Connecting-IP   # behind Cloudflare
```

The relay listens on `127.0.0.1:8790` and speaks plain HTTP, so put a proxy with HTTPS in front of it. To use it, enter its address under **Settings → Links**: cards, parties and Jams that go through a relay then use yours. It needs no Spotify account and serves nothing but the cards and the pages for guests of parties and [Jams](jam.md). In `relay.db` it keeps one row per bside that shares cards, and the key it signs room codes with. Parties and Jams are only in memory. If you keep `relay.db`, their links survive a restart of the relay.

- The cards are under `/cards/`, the pages for guests under `/p/`, and bside talks to the relay under `/api/v1/`. If the host name also serves something else, pass on all three paths.
- The host of a party or a Jam holds a WebSocket open at `/api/v1/party/host`. Guests, and the bsides of those who joined a Jam, read an event stream under `/p/`. The proxy must allow WebSockets and must not buffer or cache these answers. Caddy and Cloudflare do that by themselves; nginx needs the `Upgrade` and `Connection` headers and `proxy_read_timeout` above 30 seconds.
- Update the relay before you start Jams on it. An older one knows only parties, and bside says so. The page behind a link comes from the relay too, so it gets new buttons only with an update.
- `--max-rooms` is the number of parties and Jams at the same time, 200 by default. With 0 the relay only serves cards, parties fall back to their local link, and there are no Jams. One room has space for 300 guests.
- `--client-ip-header` names the header in which your proxy passes on the visitor's address: `CF-Connecting-IP` for Cloudflare, `X-Forwarded-For` for most others. New slots are limited to 3 per hour and address, new parties to 20, and wrong party codes to 30 per minute. Without this option everyone behind the proxy counts as one visitor, and hosts cannot block guests by their address. Set it only if the relay cannot be reached without the proxy, because anyone could forge the header otherwise.
- Cards ask GitHub's image proxy not to cache them, and let Cloudflare keep them for 20 seconds. In Cloudflare, set **Caching → Configuration → Browser Cache TTL** to **Respect Existing Headers**, or it replaces the first part.
- `bside relay block <ID>` takes a card down for good, `unblock` allows it again. The id is the part after `/cards/` in the address. Pass the same `--db` as the running relay, if you set one.
