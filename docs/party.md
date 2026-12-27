# Party queue

Guests add songs to your Spotify queue from their phones. Press **Start a party** on Home and show the QR code, also full screen on a TV. Guests need no Spotify account and no app, and they do not have to be on your Wi-Fi: the link goes through the shared relay at `https://bside.dentry.rocks`, run by the author of bside. Your bside opens the connection to it, so there are no ports to open and no tunnel to set up. This works with `bside ui` and with the desktop app.

- Guests can join, see what plays and what comes next, search, and add songs. Nothing else of your bside can be reached through the relay, neither the dashboard nor the player.
- Press **Lyrics** beside **Add a song** to follow the words on your phone. The screen follows the current line when the song has timed lyrics and changes with the music. Scrolling through the words does not move playback. The **Aa** button changes the size of the words, and your phone remembers it. It works with the phone held sideways too. Press the down arrow to return to the queue. Both the host and the relay need a version with guest lyrics.
- Who opens the link for the first time says their name first. It gets them a face of their own, drawn from the name, which shows next to the songs they add, on their phones and on yours. Their phone remembers the name.
- You decide how many songs a guest can have waiting, how long they wait between requests and whether they have to give a name. You can pause requests, block a guest and make a new link. The rules are in the room settings, behind the three dots. Blocking also covers the guest's address, unless other guests are at the party from the same one, as on a shared Wi-Fi.
- When you end the party, the link stops working. If only your connection drops, the link and the QR code stay the same, and guests see that you are offline until you are back. After 15 minutes the relay gives up and closes the room.
- If the relay cannot be reached, the party starts anyway with a local link, and bside keeps trying. Phones on your Wi-Fi can open the local link if bside runs in Docker or was started with `bside ui --host 0.0.0.0`.
- Under **Guests come in through** in the room settings you choose the way, and see the address guests get. bside remembers the choice, also after a restart:
  - **Relay**: from any network. **Settings → Links** says which relay that is, and takes the address of [your own](relay.md). README cards use the same one.
  - **Own address**: a domain, Tailscale Funnel or Cloudflare Tunnel that leads to your bside. Enter it under **Settings → Links**. That puts it into the link and opens nothing else: guests get the party page there, and the dashboard still answers only to [names you allowed](access.md#reverse-proxies-and-other-names). A proxy that only passes on `/embed/*` for the cards has to pass on `/party/*`, `/api/party/room/*` and `/assets/*` too.
  - **Wi-Fi**: the address you have bside open at, or the one of this computer on your network. If phones cannot open either, bside tells you what to do. In [Docker](docker.md#links-for-guests-and-readmes), open bside by the IP address of the server. The desktop app cannot be opened from phones, so it only has the first two.

To hear the music together instead, each in your own Spotify, start a [Jam](jam.md). A party and a Jam cannot run at the same time.

What goes through the relay is under [Data & privacy](privacy.md).
