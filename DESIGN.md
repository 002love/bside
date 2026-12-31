# bside Design System — True Dark Full-Bleed Studio

## Philosophy
`bside` is a **true-dark, full-bleed desktop music studio** (Spotify Desktop × Apple Music macOS × Linear). Content paints directly across the full width of the canvas with **vivid, unmistakable dynamic accent colors extracted from real track/playlist/profile artwork**.

### Structure
- The sections live in `web/src/components/shell/sections.ts`. On desktop, **Home**, **Friends** (Everyone, Activity, Stats, Taste match) and **Library** sit in the panel or top row. The account picture opens **Your profile** and the adjacent dots open account settings and sign out. Both share one hover: a light in several colors of the portrait (`.account-light`) that flows to the button under the pointer. The dots get no plate of their own. Phones keep **You** as the fourth bottom tab with the account picture.
- **Home** is one's own music to go on with, one row of friends who play, and what they all play this week. It has no numbers and no feed: those are in Friends and You.
- **Friends** shows everyone, with the people playing now on records at the top. A profile starts with a full portrait. At 640px of page width the current or last song gets its own sleeve and record beside the person, with progress around the rim. On narrow pages the song sits below the portrait with a small playable cover. When there is no song the portrait stands alone.
- **Your profile** opens on Overview with artists, top tracks, recent plays and public playlists. Listening holds statistics and sources. Taste shows genres and closest matches. On a friend’s page it compares your music with theirs. Connections shows people. A visit outside the synced circle can read public information from Spotify without starting to track the person.
- A song title opens its album, or the song menu when the album is unknown. Artists open in Library. Opening Spotify is an explicit menu action.
- Listen along, Jam and Party queue are actions. They start from a friend, from Home or from the player, and appear in the left panel only while they run or while their page is open. **Start a Jam** and **Start a party** open the room with one press. Listen along has no page of its own: its controls live in the player bar and its popover, and its settings live under **Settings → Listen along**.
- A room shows people and music. Everything that can be set about it, and its end, waits behind three dots (`room/RoomMenu.tsx`). Its start page has no settings either.
- A link from outside, such as the invitation to a Jam (`/jam?link=…`, `bside://jam?link=…`), opens a question with one main button over the page. Any website can open such a link, so it never does anything by itself, asks no server that this bside does not use anyway, and ignores a click in its first moments.
- Clicking a person always opens their page. It never filters the current view.
- Pressing the open section or page once more starts it from the beginning, also from inside a folder.
- When bside itself does not answer, one line above everything says so (`GoneStrip`), and nobody is shown as playing. Everything that fails says who did not answer, bside or Spotify, and never the words of the browser.
- Space pauses, also after a click on a button. Whatever lies on top of the page has the keys until it is gone (`lib/onTop.ts`).
- A control changes only the page it is on, and is visible there. The Library filter does not affect other sections.
- Every list row about a play names the listener, on phones too.
- A new version of bside is one quiet line of text above the account in the left panel (`UpdateNotice`), an icon with a tooltip when that is shrunk or when there is no panel, or in the top bar of a narrow window. It never becomes a box, badge or dialog, and it can be hidden until the next version. Phones only show it in Settings, About: bside is updated on the computer it runs on.
- After an update the same line says what is new, until it is opened or hidden. Only a press on Update opens the notes by itself, once, and only if they have a picture. They are a page over the whole window (`WhatsNew`), never a dialog.

### The Frame (`web/src/components/shell/PanelFrame.tsx`)
- Three parts from left to right: the own library, the page, and a compact panel with queue, friends and history. Only the frame knows where a part is and how wide. The second look is another frame around the same parts (see below).
- A new page never asks for the size of the window. Its place is a container: use `@container/page` steps like `@3xl/page:`. The one exception is the page of a party, whose big screen has to get out of it.
- The left panel is the sections and, below a hairline, everything one has in the library, with folders that open in place. Shrunk it is a strip of covers with tooltips. Under 1100px it is always the strip, and opens over the page.
- Spotify's DJ stands below Liked Songs, there and in the Library. Its moods stand below it like in a folder. A mood has no page, so pressing its row plays or pauses it, and a play sign under the pointer says so.
- Folders, their order and pins are bside's own, and Spotify never hears of them. Pinned playlists stand below Liked Songs and the DJ and are not shown again on the top level.
- Whatever can be dragged can also be moved with Alt and the arrows, or with "Move to folder" in its menu. A thin line in the color of the cover shows where it lands.
- The right panel stands next to the page from 1280px. Below that it lies on top, only after a press on the queue button, and Escape or a press beside it puts it away.
- In the fullscreen player it is no panel (`NowPlayingSide.tsx`): the rows stand in the light of the cover with nothing behind them, no fill, blur, edge or shadow. The cover and the words move over for it from 1024px, and below that it takes their place and the cover goes to the corner. When the controls fade out, only the songs stay.
- Both can be resized by their inner edge (`PanelEdge.tsx`), which shows nothing but a lighter hairline. The page keeps 480px, and the right panel gives way first. During a drag the width goes straight to the element, never through React.
- What the panels look like is remembered on the computer. A narrow window changes what is shown, never what was chosen.
- One search field for everything is above every page (`TopBar.tsx`), with back and forward next to it. No page gets a second one for finding music. The magnifier above the songs of a playlist (`SongFilter`) is no search: it only shows fewer of the songs that are there. It is an icon until it is pressed, and an icon again when it is left empty. Only a Jam and a party fill the whole place, without the field and the right panel.
- Going back brings a page back to where it was scrolled to. Put a new page into `PagePlace`, which sees to that.

### The Second Look (`web/src/components/shell/WideFrame.tsx`)
- **Settings → Look** switches between the panels and a big record (`lib/appLook.ts`, kept on each device). The panels are the default. Phones and windows under 1024px have a layout of their own and no such choice.
- There are no side panels. One row above the pages has what is otherwise in them (`TopRow.tsx`): the sections as words, what is running, back and forward, the search, the faces of friends who play right now with a ring in the color of the cover, a new version as an icon, the settings and the account. The row is the same on every page, also in a Jam and at a party.
- Playlists, folders and pins are in Library, where the pins come first. The queue button opens the right panel over the page, the lyrics cover everything but the player.
- A page never asks which look it is in. It may ask whether it is on a stage (`useStage()`), which means that the frame gives it the whole window. Then sleeve and record take half of the page, the songs scroll next to them and the record stays in place (`ThingTop.tsx`). In that frame `cqh` is the height of the page.
- Something new in the left panel needs a place in the row or in Library as well. Something that runs comes from `useRunning`, which both show.

### The DJ (`web/src/components/dj/`)
- Its page is a talk: what somebody asked for, small, and below it what the DJ says to it, as large as a headline, with the covers of the songs. Only the last answer is large. Of the things the DJ says before the songs, the latest is large and the one before it small; what it says after them is small and stands below the covers, and not before it has said it. The field and the moods are always at the bottom, and the talk begins there.
- While the DJ talks, its words stand there dim and become white one after another, in time with its voice (`voice.ts`). When the DJ finishes a line, it fades to the same grey as earlier replies. The covers are dim meanwhile. The ones it names come up at that word, the others from left to right once it is done. During the set only what was already played is dim. Nothing jumps, grows or turns for this, and with reduced motion the current line and named covers are bright throughout the clip.
- Three dots at the top right of the page open its menu (`DjMenu`): who the DJ is, how much it talks, and **Clear the talk**. The first two have a page each inside the menu, with a check in the color of the cover at the one that is on. A pick shows at once, and a line says why if Spotify refuses. On phones it is a `Sheet`.
- The sample of a voice is a play sign without a plate at the end of its row. The music waits for it and goes on by itself, except in a Jam and while listening along, where others hear the same.
- A mood is a record (`MoodRecord`). It has either two colors or one picture over all of it, never both. The one that plays turns. The page has color through the records and covers and nothing else.
- Without a talk the moods are the page. A new way to begin one belongs there, as words or as a record, not as a card or a button with a plate.

### The Songs of a Playlist (`web/src/components/library/SongList.tsx`)
- Mix (`MixButton`) stands with the magnifier and the order of a playlist, as an outlined button with a waveform and its name. When on, it fills with the color of the cover. Any playlist Spotify marks as mixable can have Mix, even when its songs cannot be edited.
- **Smart reorder** (`SmartOrderButtons`) stands next to Mix while that is on, as plain words. While the order is new, **Save order** in white (when the playlist can be edited) and **Undo** take its place, and the sort says **Smart order**. There is no line or window about it. On a narrow page they make room for the open magnifier.
- Tempo and key are two quiet columns, shown only while Mix is on, from 960px, with the key in the color Spotify gives it. In a list sorted by one of them they stand at every width.
- A song that Spotify put into the queue with Smart Shuffle has a star there (`PickIcon`), the same as in the sign of the shuffle button. It is not marked anywhere else.

### Blends (`web/src/components/library/blend/`)
- A blend is about the people it is made of and nobody else. Its page has no friends column, no line about friends who listen and no such entry in its menu, and its cover has no faces of friends in lists, tiles and the search.
- The cover sits in the center of the record. Faces on the rim open profiles, with a ring when someone is playing the blend. For more than four people, the last spot shows how many others there are. **Added by** shows whose song each one is.
- The taste match stands next to the faces above the play button and opens Spotify's story cards (`BlendStories`). Those are the one place with colors that Spotify picked. They fill a phone and are a tall card on a black screen elsewhere. Holding one stops the time.

### Changing the Library (`web/src/components/library/edit/`)
- A plus stands wherever a song is shown (`SaveButton`). It is a check in the color of the cover as soon as the song is in Liked Songs or in any playlist of one's own (`lib/heldSongs.ts`). A press on the plus saves the song to Liked Songs, a press on the check opens the list of playlists (`SongPicker`), with Liked Songs on top. There is no heart.
- The same plus is on the page of an album, an artist and somebody else's playlist (`KeepButton`). It keeps the thing in the library, and a press on the check takes it out again. No words on the page repeat what the sign says.
- A thing has the same menu everywhere (`useThingEntries`): tile, row, search result and the three dots on its page. New entries go there. The menu of a song is `TrackContextMenu`. Go to radio opens the station for a song or playlist and leaves playback alone until Play is pressed.
- Songs of a playlist one may change are dragged with the mouse, only in the playlist's own order. A small label follows the pointer, a thin line in the color of the cover shows where the song lands, and Alt with the arrows does the same.
- Questions about playlists and folders are one small window with one field or one sentence. What fails is said in that window.
- Every change is shown at once and has no Done button. When Spotify refuses, the list goes back to what is true and one line says so in plain words (`ChangeNotice`).
- Only what cannot be taken back asks first: deleting a playlist, a folder or a mood.
- On phones the Library is a list, not tiles. Three dots open the menu there, and so does holding a finger on a row. Menus, the list of playlists and dialogs of that kind come up from the bottom as a `Sheet`, with what they are about on top.

### Hard Rules (Anti-Slop & Anti-Washed-Out)
1. **True Deep Dark, NEVER muddy gray**:
   - Side panels: `#000000` (`--bg-rail`)
   - Main canvas: `#09090b` (`--bg-canvas`)
   - Primary ink: `#ffffff` (`--ink-primary`) — crisp contrast, never dusty gray
   - Secondary ink: `#b3b3bd` (`--ink-secondary`)
2. **NO Duplicate Headers**:
   - Library and Friends get their title, page switch and controls from `SectionBar`. Use a 34px title and plain text links with the current page in white. Profiles have their own navigation just below the portrait. The period is a single text dropdown.
   - Every other page owns its single, confident edge-to-edge hero or header at the top of the canvas.
3. **Full-Bleed Edge-to-Edge Canvas**:
   - NEVER center the app in a narrow webpage column (`max-w-[1220px] mx-auto` is banned!).
   - Views span `w-full` edge-to-edge across the right pane with consistent `px-6 lg:px-8` inner gutters and full-bleed color-washed hero bands (`-mx-*` or full-width hero sections that touch both edges!). A glow at the top fades in below the search field (`glow-from-below-bar`), or it would begin with a hard line.
4. **Cardless by Default**:
   - Do NOT wrap lists, tables, charts, or directories in `.bside-card` boxes!
   - Paint lists, tracklists, history streams, and charts directly on the deep dark `#09090b` canvas using clean spacing, subtle `1px solid rgba(255,255,255,0.075)` hairlines, and crisp `hover:bg-white/[0.055]` row feedback.
   - Reserve enclosed surfaces strictly for floating popovers, inputs, or compact interactive spotlights where separation truly helps. Friends who play have no box: the cover and the record coming out of it, with the friend on its label, are the card (`friends/LiveCard.tsx`). The rooms are records too: in a Jam everyone sits on the rim, with a ring in the color of the cover when they hear the same (`jam/JamRecord.tsx`), and at a party the sleeve is the QR code (`party/PartyStage.tsx`). They have no gradient. The paper of a QR code takes the color of the cover and stays light enough to scan (`lib/tintedPaper.ts`). A control that repeats on every card is quiet (`#1b1b21`) and turns white under the pointer.
5. **Real Dynamic Accent Colors Everywhere (`web/src/lib/extractColor.ts`)**:
   - Use `useCoverAccent(imageUrl, seed, spotifyColorInt)` on tracks, playlists, and friend profiles!
   - Spread the extracted `palette.accent` color directly to:
     - Full-bleed hero gradient washes (`<AmbientArtGlow palette={palette} intensity="vivid" />`)
     - Playback progress bars (`backgroundColor: palette.accent` + subtle glow)
     - Dancing audio bars (`<PixelEq active color={palette.accent} />`)
     - Live avatar rings (`<UserAvatar isLive ringColor={palette.accent} />`)
     - Play-count / match / rank bars and active row accents
   - Everything without artwork of its own (switches, charts, heatmaps, selected items) uses `--accent-ember` and what `index.css` derives from it. It follows the cover in the player (`web/src/hooks/useAppAccent.ts`), keeps the last color on pause, and is the lilac of the logo (`#c8b6ff`) only until something has played. Never write its value into a component.
   - Color stays on small things: body text and large buttons are neutral. Colors with a meaning (`--danger`, `--warning`, `--spotify`) and colors that tell things apart (`--accent-orange`, `--accent-blue`, `--accent-sage`) never follow the track.
6. **Zero AI-Slop Tropes**:
   - NO pulsing/blinking dots (`animate-pulse`, `animate-ping`).
   - NO ALL-CAPS monospace UI labels/buttons. Use Sentence case sans-serif with `tabular-nums` for durations (`03:42`), timestamps, and counts; reserve `font-mono` (system monospace) strictly for code, CLI commands, tokens, and URIs.
   - NO badge/pill soup.

7. **Readable Text**:
   - Nothing a person needs to read is smaller than 12px; names and rows are 13–14px (`text-xs` is 13px here). Only avatar initials, the explicit badge and heatmap axes may go lower.
   - `--ink-muted` is for details that can be missed. Anything needed to understand a row uses `--ink-secondary`.
   - Touch targets on phones are at least 40px tall.
   - Text fields are 16px on an iPhone, which otherwise zooms in and stays there. `index.css` sees to that.

8. **On the Home Screen of a Phone**:
   - bside can be put there and then opens without a browser around it (`web/public/manifest.webmanifest`). Settings → bside says how, only on phones, and nothing else in the app asks for it.
   - The page reaches to the edges. Backgrounds go all the way, content stays clear of the camera and of the line at the bottom: `edge-x` and `edge-b` on every bar and every full screen view. The top needs nothing, the status bar is above the page.
   - `short:` is a phone held sideways. What stands under each other goes next to each other there.

9. **Floating Surfaces Are Solid, Never Stacked Glass**:
   - Modals and popovers use the solid surface tokens in `index.css` (`--surface-overlay` → `--surface-group` → `--surface-raised`), each step a little lighter, separated by `--hairline` borders.
   - Never pile translucent `bg-white/[0.0x]` fills on top of each other or on a blurred translucent panel: that is what reads as washed-out gray.
   - Settings live in the `SettingsDialog` modal with a left tab rail and grouped rows built from `primitives.tsx`. Library and Friends’ stats share `FiltersPopover` and `ListenerPicker`. Taste match keeps its comparisons inline, with a people picker in Filters.

   - Addresses that people outside open are entered in one place, Settings → Links. Where a link is made, it shows the address it has and leads there. Never fill in the address of the page as if it were one of them.

10. **First Run and Empty Pages**:
   - Without an account the app opens on the start screen (`web/src/components/onboarding/`), never on an empty dashboard. One record stays on screen through every step: side A has made-up friends, and signing in turns it over to the real ones. Only the choice of the look rolls it out of the window, because the two pictures need the room.
   - After meeting their friends, people on supported desktop builds can set up playback before choosing a look. The same record stays in view while they get their key and the player signs in. **Maybe later** is available immediately. People who already use bside see the offer once if they have no key, even when Spotify is open.
   - The look is chosen from two large pictures side by side (`web/src/components/look/LookPicker.tsx`), at the first start, once after an update for everybody who never chose (`LookQuestion.tsx`), and under Settings → Look. They are the app itself, drawn small with the songs of your friends, never a screenshot. Each has who it is for, two good things and one that is less good. The chosen one has a white ring; its record turns.
   - One idea and one main button per step. Body text is 15px or larger; nothing there needs explaining in small print. Ports, tokens and commands stay out of it.
   - A new bside opened from another device starts with the password step (`web/src/components/password/`), which can be skipped. The lock screen is the same screen with one field.
   - The desktop app turns on starting with the computer by itself, once, after the first sign-in. The last step of the first run says so in one line, Settings → About has the switch. It then starts without a window; only a person opens one.
   - The desktop app can show the bside of a server. The first screen offers that in one line of text under the button, Settings → Account has it later. While it is connected, every screen that can keep people out (the lock screen, `unreachable.html`) also has the way back to **bside on this computer**. Use `bsideOrigin()` from `lib/server.ts` for the address of bside, never `window.location`.
   - The sleeves and faces on side A are drawn in `art.tsx`. Don't load real covers before someone signs in.
   - The public demo (`bside demo` on any address but your own computer) opens on one such screen too (`web/src/components/demo/`), once per browser, and keeps a strip on top that says it is a demo. Both have **Get bside**, which opens the download window (`DownloadDialog.tsx`, also at `/#download`): the visitor's own system first, and after the click what to do with the file. A real bside and a local demo never show any of this.
   - An empty page says what will be there and how it gets there (`EmptyState`), with something to do when there is something. It never shows a shell command.

## Motion (`web/src/components/ui/motion.tsx`)
- Keep crisp spring animations (`SPRING_SNAPPY` for `layoutId` pills, `SPRING_SMOOTH` for layout/view transitions, `AnimatePresence mode="wait"` for swaps inside a page (pages and people only fade in: opening one never waits for the last to fade out), `tactile-press` on interactive buttons/rows, `hoverZoom` on cover art).
- A sliding `layoutId` pill always passes under the labels: the row is `isolate`, the chosen option `z-0`, the others `z-10`. Without that it covers the labels on its way to the right or down.

## Player Bar (`web/src/components/PlayerBar.tsx`)
- Track on the left, transport and seek line in the middle, tools on the right. The outer columns are equally wide at every size, so the play button is always in the middle of the window.
- The bar follows its own width (container query steps `dock`, `wide`, `roomy` in `index.css`), not the window's breakpoints. Below `dock` it is a mini player and the track opens the fullscreen view, which has everything the mini player leaves out. When space runs out, drop a control that is one tap away elsewhere; never let things overlap or shrink the seek line to a stub.
- Its icons come from `playerIcons.tsx`: solid shapes on one grid, 20px or larger. No thin outline icons in the bar.
- Nothing sits behind an icon: no plate, outline or dot, in any state. Off is dim, hover is white, on (shuffle, repeat, Listen along) is the cover's color with heavier lines.
- Plain dark, no color wash and no glow. Only the song's own line and what is switched on take the cover's color; the volume line is neutral.
- The strip above the bar, for Listen along or a Jam, uses the same three columns: who, how it is going, what you can do. On phones the first two are two lines.
- Popovers open above the bar's top edge and never cover the transport. The queue is no popover: its button opens the right panel.

## Lyrics (`web/src/components/LyricsView.tsx`, `web/src/components/lyrics/`)
- One view for all places: over the page in the window, next to the cover or alone in the fullscreen player, and small in the settings. Its text is sized by its own width (`LyricsRoom`), never by the window's breakpoints, and everything inside is in `em` so that it grows along.
- How lyrics look is kept in `useLyricsPrefs`, per device. `LyricsOptions` is the only place with the controls. The settings and the popover next to the lyrics both show it.
- In the window they lie over the page that is open, and going anywhere puts them away. They are not a fifth section.
- There are two looks, and both have to work everywhere: `LyricsView` with all lines, which is the default, and `RecordLyrics` with one line on a record as large as the room. The record is the one from the Friends page, with you on its label, or whoever you listen along with. Its sizes are all in `--u` (index.css).
- The one line being sung is white and larger. The others get darker with every line. No glow, and nothing behind the text.
- The background is `CoverBackdrop`: the light of the cover, its one color, or black, as the listener chooses. Its colors come from `lib/coverColors.ts` and are never made up, so a grey cover stays grey. `accent` is only for small things, as it is brighter than the cover. While the DJ talks it is black, because the picture of the DJ's voice is Spotify's and not the cover of a song. That picture is never shown: `SongCover` draws bside's own in its place.
- The light of the cover is a 64 px picture, blurred once in JavaScript and moved with transforms. Never blur a cover with a CSS filter behind something that moves.
- `MoodStage` reads the same playback clock as the lyrics. Apply beat and drop effects to the light, cover and record only, so the words stay still. Keep the black background black. A system that asks for less motion only decides where the setting starts (`useSongMoves`); what the listener chooses counts, and the setting says so.
- What a song does to the light is decided in three steps: the server finds drums, notes, chords and drops (`src/spotify/mood/`), `lib/moodMix.ts` decides who is heard and how much, and `lib/mood.ts` turns that into one frame per moment, with a style for each kind of song. A new effect belongs in the frame, not in a component.
- The lamps (`MoodLamps`, `lib/moodLamps.ts`) shine in colors of the cover and only by `transform` and `opacity`. One sees their light and never the lamp: it is outside of the room or behind the cover, and wide. No dots, rings or other things that appear on the screen; waves only run over the grooves of the record. Dim yellow is turned to amber, or it looks olive. Something that hits comes with an attack of a few frames; everything else fades from one to the next. No more than three flashes a second, and the whole screen only gets brighter at a drop.
- Nothing that happens with every line may touch the styles of the page. `AnimatePresence mode="popLayout"` does, with a `<style>` that comes and goes, and WebKit then paints everything on the page again. Use `lyrics/LeaveInPlace.tsx` there. Large things that move keep a layer of their own (`will-change`) instead of getting one for each move.
- Lines with times move with `lib/glide.ts`: the text is put at its new place at once and every line gets there on its own. Never scroll them smoothly.
- Text that somebody has scrolled goes back to the song after 4 seconds, but only while it plays.
- Words without times glide by slowly as a whole (`lib/lyricsScroll.ts`, `useUntimedScroll`), because their place is only a guess. The text says so, and no line is ever lit up. After somebody has scrolled them they go on from there, until the song jumps or the text is opened anew. They stand still with reduced motion.
- Switching the fullscreen player between cover, cover with text and text only moves the one cover that is there (`COVER_LAYOUT_ID`). It never disappears and comes back.
- The options open where they do not cover the line being sung.
- Words light up one by one only if the source has their times. Never guess them from the length of the line.
