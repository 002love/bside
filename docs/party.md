# Party queue

Guests add songs to your Spotify queue from their phones. Open **Party queue**, press **Start the party** and show the QR code. Guests need no Spotify account and no app, and they do not have to be on your Wi-Fi: the link goes through the shared relay at `https://bside.dentry.rocks`, run by the author of bside. Your bside opens the connection to it, so there are no ports to open and no tunnel to set up. This works with `bside ui` and with the desktop app.

- Guests can join, see what plays and what comes next, search, and add songs. Nothing else of your bside can be reached through the relay, neither the dashboard nor the player.
- You decide how many songs a guest can have waiting, how long they wait between requests and whether they have to give a name. You can pause requests, block a guest and make a new link. Blocking also covers the guest's address, unless other guests are at the party from the same one, as on a shared Wi-Fi.
- When you end the party, the link stops working. If only your connection drops, the link and the QR code stay the same, and guests see that you are offline until you are back. After 15 minutes the relay gives up and closes the room.
- If the relay cannot be reached, the party starts anyway with a local link, and bside keeps trying. Phones on your Wi-Fi can open the local link if you started bside with `bside ui --host 0.0.0.0`.
- To do without the relay, turn off **Open to any network** in the room settings, or enter **Your own address** there: a domain, Tailscale Funnel or Cloudflare Tunnel that leads to your bside. Only the party page is reachable through it.
- If you entered a relay of your own for README cards, parties use it too.

What goes through the relay is under [Data & privacy](privacy.md).
