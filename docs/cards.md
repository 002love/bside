# README cards and OBS overlay

<a href="https://bside.dentry.rocks">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/embeds/stats-dark.svg">
    <img alt="Card with 2,917 plays in the last 90 days: a calendar coloured by the most played artist of each day" src="assets/embeds/stats-light.svg">
  </picture>
</a>

Show your own listening on your GitHub profile or on stream. Open **Settings → Cards**, pick a card and a style, choose who serves it and copy the snippet.

| Path | What it shows | Options |
| --- | --- | --- |
| `/embed/now-playing.svg` | The track you are playing, or the last one you played | `style=native\|scarf`, `theme=dark\|light`, `compact=1` |
| `/embed/now-playing` | Opens the track on that card in Spotify | |
| `/embed/stats.svg` | Your top artists and how much you listened each day | `style`, `theme`, `compact=1`, `days=7\|30\|90`, `metric=plays\|time\|tracks`, `layout=calendar\|bars` |
| `/embed/overlay` | A live now-playing browser source for OBS, 420 × 120 | `theme`, `align=right`, `hide_idle=1` |

The default style, `native`, looks like a part of GitHub. With `style=scarf` the track is a scarf that is knitted while it plays, cover and title included, and the stats are a striped scarf in which every stitch stands for something you heard. A scarf has one size and shape, so `compact` and `layout` do not change it.

<a href="https://bside.dentry.rocks">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/embeds/scarf-dark.svg">
    <img alt="Now playing as a knitted scarf: the cover, the title and the artist are made of stitches, and a needle marks the position in the track" src="assets/embeds/scarf-light.svg">
  </picture>
</a>

The cards in the snippet are links. A click on the now-playing card opens the track it shows, on Spotify; the address in your README stays the same while the tracks change. If there is nothing to open, for example for a local file, it leads to bside's page on GitHub, and so does the stats card. A snippet you copied from an older bside has no link, so copy it again.

Embeds are off by default. GitHub loads images over the public internet, so there are two ways to get a card into a README:

- **Your bside is reachable from the internet**: publish `/embed/*` (and only that path) through a reverse proxy or a tunnel, enter that address under **Settings → Links** and choose **Own address** for the card. bside does not guess this address: `192.168.1.5:8787`, where you may have it open, means nothing to GitHub.
- **It runs on an ordinary PC**: send the cards through a relay.

## Cards without a public server

A relay is a small public server that draws the cards for you. Under **Settings → Cards**, choose **bside relay** next to **Served by**. The snippet then has addresses on the relay, with the same options. That is the shared relay at `https://bside.dentry.rocks`, run by the author of bside, unless you enter the address of [another one](relay.md) under **Settings → Links**.

- bside sends an update when the track changes, at most every 15 seconds, and your listening totals every 15 minutes. Only the dashboard (`bside ui`) and the desktop app do this; the background service does not.
- When your computer is off, the relay keeps showing the last state. A track that would be over by now is shown as last played, so a closed laptop does not look like it is still playing. A stats card that has not been updated today names the day its numbers go up to.
- There is no account and no name to choose. Your card address contains a random id, and only your bside has the key to change it.
- The overlay for OBS is not part of this. It is served by your bside, at your own address if you entered one and otherwise at the address you have bside open at.

Exactly what is sent, and how to delete it, is under [Data & privacy](privacy.md).

## Fonts

The knitted letters of the scarf cards are drawn after [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) and [Tiny5](https://github.com/Gissio/font_tiny5). Their bitmaps in [`knit_font.txt`](../src/web/embed/knit_font.txt) stay under the [SIL Open Font License 1.1](https://openfontlicense.org), which is part of that file and of the binary.
