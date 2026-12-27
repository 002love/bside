# Jam

You and your friends hear the same song at the same time, and share one queue. Everyone listens in their own Spotify, with their own bside and Spotify Premium. You do not have to follow each other.

1. Press **Start a Jam** on Home. The room opens at once. **Invite** copies the link for your friends.
2. They open the link on a computer. The page opens their bside, which shows who is there and what plays, and asks whether to join. Opening a link never joins by itself.
3. Play something. The Spotify of the person who started the Jam leads, the others follow.

## The way into your bside

- **Desktop app**: the page behind the link opens it with a `bside://` link. Your browser may ask you first. The app has to have been started once since you installed or updated it. No web page can tell whether you have bside, so if nothing opens, there are **Try again** and **Download bside**. Safari may show an error if bside is not installed. The page opens bside by itself only once per tab.
- **bside in a browser**, for example with `bside ui` or in Docker: press **I use bside in a browser** on that page and enter the address you open it at, such as `http://localhost:8787`. Your browser remembers it, so the next link leads there.
- **By hand**: paste the link anywhere in your bside, outside of a text field. The same question comes up.

bside only looks into a Jam before you join if it goes through the relay your bside uses itself. With any other relay the window names the server and shows no people or song.

## Who can do what

- Everyone who listens can pause, skip, seek, and add, move and remove songs. The buttons of the player in bside mean the whole room as long as you listen along.
- The host can keep the controls to themselves: turn off **Everyone can pause and skip** behind the three dots. Then the others can add songs, remove their own, and pause for themselves.
- Only the host can remove people, end the Jam, play whole playlists, and change shuffle and repeat.

The Spotify app works too. What the host does there, everyone hears. In a friend's app:

| You do this in your Spotify app | It is |
| --- | --- |
| Play another song, skip to the next one, seek, or press play while the Jam is paused | for everyone, unless the host keeps the controls |
| Add a song to the queue | for everyone |
| Pause | only for you, so that nobody has to stop because you take a call |

If you start a playlist or an album, everyone hears the song you started with. After it, the shared queue and the host's playlist go on. Podcasts and local files stay in your own Spotify. The pause button in bside stops the music for everyone.

## The queue

There is one queue, and everyone sees the same. Songs in it play before the rest of the host's playlist, which goes on after them. The host's bside gives them to Spotify one at a time, about fifteen seconds before they are due.

Songs that somebody adds to the queue of their Spotify app show up there as well, where everyone can move or remove them. What a friend had queued before they joined stays theirs. If you move or remove songs that the host queued in the Spotify app, the host may hear the start of the wrong song for a moment before bside skips it, because Spotify's own queue cannot be reordered from outside.

## On a phone, or without bside

If your friends are nearby, open the three dots in the Jam and choose **Show QR code**. Scanning it opens the same link as **Invite**. On a phone it leads straight to a page in the browser, and on a computer **Continue in browser** does. You say your name there, see what plays and what comes next, add songs and read the lyrics. **Music does not play on that page**, and it has no buttons to pause or skip: those are for people who listen.

## When something is different for you

- **You pause in your Spotify app**: the others go on. Press play to be back where they are.
- **You play something that is not for everyone**, because the host keeps the controls or it is a podcast: the Jam lets you go and does not pull you back. From then on, the buttons in bside are only for your own Spotify. Press **Listen again** to return.
- **The Jam cannot be reached**: pause still works, but only for you.
- **You use crossfade in Spotify**: when your app goes on to another song early, bside keeps it quiet until the room is there.
- **Spotify does not have the song in your country**: you hear nothing until the next one.
- **Local files and podcasts**: only the host hears them. The others wait for the next song.
- **Somebody's connection drops, or their laptop sleeps**: they catch up as soon as they are back. If it is the host, the song goes on for the others, and the link stays the same for 15 minutes.
- **Your speaker lags behind**: Bluetooth and some speakers play a little later than Spotify says. bside cannot measure that.

## How it stays together

The computers' clocks differ, so bside measures how far each one is from the relay's clock and compares positions only after that. It also learns how long your Spotify takes to start, resume and seek, and sends commands that much earlier. If you are more than a quarter of a second off, it corrects the position, but not again and again: a jump is easier to hear than a small difference.

A Jam goes through [the relay](relay.md), like the party queue. The relay passes on names, songs and positions. It never gets music or anybody's Spotify login. The details are under [Data and privacy](privacy.md#jam).
