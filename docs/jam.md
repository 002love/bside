# Jam

You and your friends hear the same song at the same time, and share one queue. Everyone listens in their own Spotify, with their own bside and Spotify Premium. You do not have to follow each other.

1. Press **Start a Jam** on the Now page and send your friends the link.
2. They open the link and press **Listen in bside**. Their bside comes up and asks whether to join. Opening a link never joins by itself.
3. Play something. The Spotify of the person who started the Jam leads, the others follow.

## The way into your bside

- **Desktop app**: **Listen in bside** opens it with a `bside://` link. The app has to have been started once since you installed or updated it.
- **bside in a browser**, for example with `bside ui` or in Docker: press **I use bside in a browser** on the page behind the link and enter the address you open it at, such as `http://localhost:8787`. Your browser remembers it, so the next time the button leads there.
- **By hand**: open **Jam** in your bside and paste the link anywhere on the page. That joins right away.

## Who can do what

- Everyone who listens can pause, skip, seek, and add, move and remove songs. The buttons of the player mean the whole room as long as you are in a Jam.
- The host can keep the controls to themselves with **Everyone can pause and skip**. Then the others can add songs, remove their own, and pause for themselves.
- Only the host can remove people and end the Jam.
- Songs that people add play before the rest of the host's playlist, which goes on after them. The host's bside gives them to Spotify one at a time, about ten seconds before they are due.

## On a phone, or without bside

The same link opens a page in the browser. It shows what plays and what comes next, and you can add songs there. **Music does not play on that page.**

## When something is different for you

- **You pick another song in Spotify yourself**: the Jam lets you go and does not pull you back. Press **Listen again** to return.
- **Spotify does not have the song in your country**: you hear nothing until the next one.
- **Local files and podcasts**: only the host hears them. The others wait for the next song.
- **Somebody's connection drops, or their laptop sleeps**: they catch up as soon as they are back. If it is the host, the song goes on for the others, and the link stays the same for 15 minutes.
- **Your speaker lags behind**: Bluetooth and some speakers play a little later than Spotify says. bside cannot measure that.

## How it stays together

The computers' clocks differ, so bside measures how far each one is from the relay's clock and compares positions only after that. It also learns how long your Spotify takes to start, resume and seek, and sends commands that much earlier. If you are more than a quarter of a second off, it corrects the position, but not again and again: a jump is easier to hear than a small difference.

A Jam goes through [the relay](relay.md), like the party queue. The relay passes on names, songs and positions. It never gets music or anybody's Spotify login. The details are under [Data and privacy](privacy.md#jam).
