import { canOpenMini, openMini } from '@/lib/miniPlayer';
import { MiniIcon } from '@/components/playerIcons';
import { SleepTimerRemaining } from '@/components/SleepTimerRemaining';
import { useMemo, type ReactNode } from 'react';
import {
  AudioLines,
  Blend,
  ChartNoAxesColumn,
  Check,
  Disc3,
  Headphones,
  House,
  ListMusic,
  Maximize,
  Mic2,
  MonitorSpeaker,
  Moon,
  PanelsTopLeft,
  Pause,
  Play,
  QrCode,
  Search,
  Settings,
  SkipBack,
  SkipForward,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { Face } from '@/components/library/Faces';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { useSearch } from '@/components/library/SearchAnswers';
import { matchFriends } from '@/components/library/SearchFriends';
import { ThingArt } from '@/components/library/ThingArt';
import { useLibrary } from '@/components/library/useLibrary';
import { usePlay, type Play as LibraryPlay } from '@/components/library/usePlay';
import { problemText } from '@/components/library/words';
import { useListenAlongState, usePlayerState } from '@/headless';
import type { NavKey } from '@/hooks/useAppRouter';
import { useSleepTimer } from '@/hooks/useSleepTimer';
import { setAppLook, type AppLook } from '@/lib/appLook';
import { plainText } from '@/lib/plainText';
import { currentSettingsShortcutLabel } from '@/lib/settingsUi';
import { SLEEP_TIMER_MAX_MINUTES } from '@/lib/sleepTimerApi';
import {
  DJ_URI,
  LIKED_SONGS_URI,
  type Library,
  type LibraryEntry,
  type SearchHit,
  type SearchResults,
} from '@/types/library';

export type PaletteSublist = 'devices' | 'sleep' | null;

export interface PaletteActions {
  onNavigate: (tab: NavKey) => void;
  onFolder: (path: string[]) => void;
  onSearch: (query: string) => void;
  onSettings: () => void;
  onJam: () => void;
  onParty: () => void;
  inJam: boolean;
  inParty: boolean;
  canMove: boolean;
  onLyrics: () => void;
  onFullscreen: () => void;
  look: AppLook | null;
}

export interface Command {
  id: string;
  name: string;
  icon: ReactNode;
  detail?: ReactNode;
  hint?: string;
  keywords?: string;
  run: () => void;
  queue?: () => void;
  keepOpen?: boolean;
}

interface Findable {
  /** Where typed words are looked for. */
  find: string;
  /** What starts with them comes first. */
  start: string;
}

export interface CommandGroup {
  name: string;
  rows: readonly Command[];
}

const NO_GROUPS: readonly CommandGroup[] = [];

/** Spelled out once for each set of commands, and not again for every letter typed. */
const findable = <T extends { name: string; keywords?: string }>(row: T): T & Findable => ({
  ...row,
  find: plainText(row.name + ' ' + (row.keywords ?? '')),
  start: plainText(row.name),
});

const art = (kind: SearchHit['type'] | 'folder' | 'dj' | 'liked', imageUrl?: string | null) => (
  <ThingArt kind={kind === 'song' ? 'album' : kind} imageUrl={imageUrl} isStill isSmall className="size-7" />
);

/** Something of the library. Its picture is made when it is shown: there can be thousands. */
type Kept = Omit<Command, 'icon'> &
  Findable & { kind: 'playlist' | 'folder'; imageUrl?: string | null };

function libraryCommands(
  library: Library,
  open: (uri: string) => void,
  folder: PaletteActions['onFolder'],
): Kept[] {
  const commands = new Map<string, Kept>();
  const addPlaylist = ({ uri, name, image_url }: Library['pins'][number]) => {
    if (uri === DJ_URI || commands.has(uri)) return;
    commands.set(
      uri,
      findable({ id: uri, name, kind: 'playlist' as const, imageUrl: image_url, run: () => open(uri) }),
    );
  };
  const walk = (entries: LibraryEntry[], parent: string[]) => {
    for (const entry of entries) {
      if (entry.type === 'playlist') {
        addPlaylist(entry);
      } else {
        const path = [...parent, entry.id];
        const id = 'folder:' + entry.id;
        commands.set(
          id,
          findable({
            id,
            name: entry.name,
            kind: 'folder' as const,
            detail: 'Folder',
            run: () => folder(path),
          }),
        );
        walk(entry.entries, path);
      }
    }
  };
  library.pins.forEach(addPlaylist);
  walk(library.entries, []);
  return [...commands.values()];
}

function matches<T extends Findable>(rows: readonly T[], text: string) {
  if (!text) return rows;
  const words = text.split(' ');
  return rows
    .filter(({ find }) => words.every((word) => find.includes(word)))
    .sort((a, b) => Number(b.start.startsWith(text)) - Number(a.start.startsWith(text)));
}

export function usePaletteCommands(
  actions: PaletteActions,
  query: string,
  sublist: PaletteSublist,
  showSublist: (next: PaletteSublist) => void,
) {
  const { open } = useLibraryNav();
  const { friends, liveFriends, avatarMap } = useLibraryPeople();
  const library = useLibrary();
  const {
    onNavigate,
    onFolder,
    onSearch,
    onSettings,
    onJam,
    onParty,
    onLyrics,
    onFullscreen,
    inJam,
    inParty,
    canMove,
    look,
  } = actions;
  const {
    devices,
    activeDevice,
    track,
    togglePlay,
    next,
    previous,
    refresh,
    transferDevice,
  } = usePlayerState();
  const { active: isAlong, target, toggle } = useListenAlongState();
  const alongWith = isAlong ? target?.user_uri : null;
  const sleepTimer = useSleepTimer(true, { fetchOnMount: sublist === 'sleep' });
  const play = usePlay();
  const { isPlaying } = play;
  const search = useSearch(sublist ? '' : query, 'all');
  const text = plainText(query);
  const hasMini = canOpenMini();

  const kept = useMemo(
    () => (library.data ? libraryCommands(library.data, open, onFolder) : []),
    [library.data, open, onFolder],
  );
  const libraryRows = useMemo<Command[]>(
    () =>
      matches(kept, text)
        .slice(0, 8)
        .map(({ kind, imageUrl, ...row }) => ({ ...row, icon: art(kind, imageUrl) })),
    [kept, text],
  );

  const people = useMemo(
    () =>
      text
        ? matchFriends(text, friends, avatarMap)
        : liveFriends.map((live) => ({
            uri: live.user_uri,
            name: live.user_name,
            imageUrl: live.user_image_url,
            live,
          })),
    [text, friends, avatarMap, liveFriends],
  );

  const sleepRows = useMemo(() => {
    if (sublist !== 'sleep') return null;
    const activeMinutes =
      sleepTimer.active && sleepTimer.mode === 'duration' && sleepTimer.state?.duration_ms != null
        ? Math.round(sleepTimer.state.duration_ms / 60_000)
        : null;
    const presetRows: Command[] = [];
    if (sleepTimer.active) {
      presetRows.push({
        id: 'sleep:cancel',
        name: 'Cancel sleep timer',
        keywords: 'off stop clear',
        icon: <X />,
        detail: <SleepTimerRemaining sleepTimer={sleepTimer} />,
        run: () => void sleepTimer.cancel(),
      });
    }
    const parsedMinutes = /^\d+$/.test(text) ? Number.parseInt(text, 10) : null;
    const customMinutes =
      parsedMinutes != null && parsedMinutes >= 1 && parsedMinutes <= SLEEP_TIMER_MAX_MINUTES
        ? parsedMinutes
        : null;
    if (customMinutes != null) {
      presetRows.push({
        id: `sleep:custom:${customMinutes}`,
        name: customMinutes === 1 ? '1 minute' : `${customMinutes} minutes`,
        icon: <Moon />,
        detail: 'Custom',
        run: () => void sleepTimer.setDuration(customMinutes),
      });
      return presetRows.map(findable);
    }
    for (const minutes of [15, 30, 45, 60] as const) {
      const selected = activeMinutes === minutes;
      presetRows.push({
        id: `sleep:${minutes}`,
        name: minutes === 60 ? '1 hour' : `${minutes} minutes`,
        keywords: minutes === 60 ? '60 minutes' : undefined,
        icon: selected ? <Check /> : <Moon />,
        detail: selected ? 'Active' : undefined,
        run: () => void sleepTimer.setDuration(minutes),
      });
    }
    if (track) {
      const selected = sleepTimer.active && sleepTimer.mode === 'end_of_track';
      presetRows.push({
        id: 'sleep:end_of_track',
        name: 'End of track',
        keywords: 'song finish pause',
        icon: selected ? <Check /> : <Moon />,
        detail: selected ? 'Active' : track.name,
        run: () => void sleepTimer.setEndOfTrack(),
      });
    }
    return matches(presetRows.map(findable), text);
  }, [sublist, sleepTimer, text, track]);

  const available = useMemo(
    () =>
      devices
        .filter((device) => !device.is_offline && !device.is_restricted)
        .map(({ id, name, is_active }) => {
          const current = is_active || activeDevice?.id === id;
          return findable({
            id,
            name,
            icon: current ? <Check /> : <MonitorSpeaker />,
            detail: current ? 'Current device' : undefined,
            run: () => {
              if (!current) void transferDevice(id, isPlaying);
            },
          });
        }),
    [devices, activeDevice?.id, transferDevice, isPlaying],
  );

  const pages = useMemo(() => {
    const rows: Command[] = [
      { id: 'home', name: 'Home', icon: <House />, run: () => onNavigate('home') },
      { id: 'friends', name: 'Friends', icon: <Users />, run: () => onNavigate('profiles') },
      { id: 'podcasts', name: 'Podcasts', icon: <Mic2 />, run: () => onNavigate('podcasts') },
      { id: 'library', name: 'Library', icon: <ListMusic />, run: () => onNavigate('library') },
      { id: 'liked', name: 'Liked Songs', icon: art('liked'), run: () => open(LIKED_SONGS_URI) },
      { id: 'dj', name: 'DJ', icon: art('dj'), run: () => open(DJ_URI) },
      {
        id: 'profile',
        name: 'Your profile',
        keywords: 'you overview',
        icon: <UserRound />,
        run: () => onNavigate('overview'),
      },
      {
        id: 'stats',
        name: 'Listening',
        detail: 'Your profile',
        keywords: 'you stats statistics heatmap',
        icon: <ChartNoAxesColumn />,
        run: () => onNavigate('listening'),
      },
      {
        id: 'friend-stats',
        name: 'Friends’ stats',
        keywords: 'everyone statistics',
        icon: <ChartNoAxesColumn />,
        run: () => onNavigate('friend-stats'),
      },
      {
        id: 'genres',
        name: 'Taste',
        detail: 'Your profile',
        keywords: 'you genres',
        icon: <Blend />,
        run: () => onNavigate('taste'),
      },
      {
        id: 'taste',
        name: 'Taste match',
        detail: 'Friends',
        keywords: 'you compare genres',
        icon: <Blend />,
        run: () => onNavigate('overlap'),
      },
      {
        id: 'settings',
        name: 'Settings',
        icon: <Settings />,
        hint: currentSettingsShortcutLabel(),
        run: onSettings,
      },
    ];
    return rows.map(findable);
  }, [onNavigate, open, onSettings]);
  const controls = useMemo(() => {
    const rows: Command[] = [
      {
        id: 'play',
        name: isPlaying ? 'Pause' : 'Play',
        keywords: 'toggle play pause',
        icon: isPlaying ? <Pause /> : <Play />,
        hint: 'Space',
        run: togglePlay,
      },
    ];
    if (hasMini) {
      rows.push({ id: 'mini', name: 'Open mini player', icon: <MiniIcon />, hint: 'Shift M', run: openMini });
    }
    if (canMove)
      rows.push(
        { id: 'next', name: 'Next track', icon: <SkipForward />, run: next },
        { id: 'previous', name: 'Previous track', icon: <SkipBack />, run: previous },
      );
    rows.push(
      { id: 'lyrics', name: 'Toggle lyrics', icon: <Mic2 />, hint: 'L', run: onLyrics },
      {
        id: 'fullscreen',
        name: 'Toggle fullscreen',
        icon: <Maximize />,
        hint: 'Shift F',
        run: onFullscreen,
      },
      {
        id: 'devices',
        name: 'Switch Spotify Connect device',
        icon: <MonitorSpeaker />,
        keepOpen: true,
        run: () => {
          void refresh();
          showSublist('devices');
        },
      },
      {
        id: 'sleep-timer',
        name: 'Sleep timer',
        keywords: 'stop pause timer moon bed',
        icon: <Moon />,
        detail: sleepTimer.active ? <SleepTimerRemaining sleepTimer={sleepTimer} /> : undefined,
        keepOpen: true,
        run: () => showSublist('sleep'),
      },
    );
    if (look)
      rows.push({
        id: 'look',
        name: look === 'panels' ? 'Switch to Big record' : 'Switch to Panels',
        keywords: 'switch look',
        icon: look === 'panels' ? <Disc3 /> : <PanelsTopLeft />,
        run: () => setAppLook(look === 'panels' ? 'record' : 'panels'),
      });
    if (!inParty)
      rows.push({
        id: 'jam',
        name: inJam ? 'Open Jam' : 'Start a Jam',
        icon: <AudioLines />,
        run: onJam,
      });
    if (!inJam)
      rows.push({
        id: 'party',
        name: inParty ? 'Open party' : 'Start a party',
        icon: <QrCode />,
        run: onParty,
      });
    return rows.map(findable);
  }, [
    isPlaying,
    togglePlay,
    next,
    previous,
    refresh,
    canMove,
    hasMini,
    onLyrics,
    onFullscreen,
    showSublist,
    sleepTimer,
    look,
    inParty,
    inJam,
    onJam,
    onParty,
  ]);

  const profiles = useMemo<Command[]>(
    () =>
      people.slice(0, 6).map(({ uri, name, imageUrl, live }) => ({
        id: uri,
        name,
        detail: live?.playing ? live.track_name : undefined,
        icon: (
          <Face
            name={name}
            imageUrl={imageUrl}
            live={live?.playing ? live : null}
            className="size-6"
          />
        ),
        run: () => open(uri),
      })),
    [people, open],
  );
  const listen = useMemo(
    () =>
      liveFriends
        .filter((friend) => friend.user_uri !== alongWith)
        .map((friend) =>
          findable({
            id: 'listen:' + friend.user_uri,
            name: 'Listen along with ' + friend.user_name,
            icon: <Headphones />,
            detail: friend.track_name,
            run: () => toggle(friend.user_uri),
          }),
        ),
    [liveFriends, alongWith, toggle],
  );
  const ownGroups = useMemo<readonly CommandGroup[]>(
    () =>
      sublist
        ? NO_GROUPS
        : [
            { name: 'Go to', rows: matches(pages, text) },
            { name: 'Actions', rows: matches(controls, text) },
            { name: 'Friends', rows: profiles },
            { name: 'Listen along', rows: matches(listen, text).slice(0, 6) },
            { name: 'Your library', rows: libraryRows },
          ],
    [sublist, pages, controls, profiles, listen, libraryRows, text],
  );

  // The search page keeps old answers while typing. Enter must only act on the current query.
  const isCurrent = search.text === query;
  const results = isCurrent && search.isCurrent ? search.results : null;
  const searchError = isCurrent ? search.error : null;

  return useMemo<{ groups: readonly CommandGroup[]; status: string }>(() => {
    if (sleepRows) {
      return {
        groups: [{ name: 'Sleep timer', rows: sleepRows }],
        status: sleepRows.length ? '' : `Enter a number between 1 and ${SLEEP_TIMER_MAX_MINUTES}.`,
      };
    }
    if (sublist === 'devices') {
      const rows = matches(available, text);
      return {
        groups: [{ name: 'Spotify Connect', rows }],
        status: rows.length
          ? ''
          : available.length
            ? 'No matching devices'
            : 'Open Spotify on a device to see it here.',
      };
    }

    const groups = [...ownGroups];
    let status = '';
    if (results) {
      const seen = new Set(groups.flatMap(({ rows }) => rows.map(({ id }) => id)));
      for (const [name, rows] of musicCommands(results, seen, play, open)) {
        groups.push({ name, rows });
      }
    } else if (query) {
      status = searchError ? problemText(searchError, 'music') : 'Searching Spotify…';
    }
    if (results?.podcasts) {
      groups.push(
        {
          name: 'Podcasts',
          rows: results.podcasts.shows.slice(0, 4).map((show) => ({
            id: show.uri,
            name: show.name,
            icon: art('album', show.image_url),
            detail: show.publisher,
            run: () => open(show.uri),
          })),
        },
        {
          name: 'Episodes',
          rows: results.podcasts.episodes
            .filter((ep) => ep.playable && (play.canControl || play.isSong(ep.uri)))
            .slice(0, 4)
            .map((ep) => ({
              id: ep.uri,
              name: ep.name,
              icon: art('album', ep.image_url),
              detail: ep.show?.name,
              run: () => play.playSong(ep.uri, ep.show?.uri ?? null, ep.resume_ms),
            })),
        },
      );
    }
    if (query) {
      groups.push({
        name: 'Search',
        rows: [
          {
            id: 'search:all',
            name: `Search for "${query}"`,
            detail: 'All results',
            icon: <Search />,
            run: () => onSearch(query),
          },
        ],
      });
    }
    return { groups, status };
  }, [
    sublist,
    sleepRows,
    available,
    text,
    ownGroups,
    results,
    searchError,
    query,
    play,
    open,
    onSearch,
  ]);
}

/** Start with Spotify's best match, then show a few more of each kind, once per URI. */
function musicCommands(
  results: SearchResults,
  seen: Set<string>,
  play: LibraryPlay,
  open: (uri: string) => void,
) {
  const music = new Map<string, Command[]>();
  const add = (hit: SearchHit) => {
    if (!hit.name || seen.has(hit.uri) || (hit.type === 'song' && !hit.playable)) return;
    seen.add(hit.uri);
    const group = { song: 'Songs', artist: 'Artists', album: 'Albums', playlist: 'Playlists' }[hit.type];
    const rows = music.get(group) ?? [];
    if (rows.length === 4) return;
    // Jam guests who cannot change the song can still add it to the shared queue.
    const queueOnly = hit.type === 'song' && !play.canControl && !play.isSong(hit.uri);
    rows.push({
      id: hit.uri,
      name: hit.name,
      icon: art(hit.type, 'cover_url' in hit ? hit.cover_url : hit.image_url),
      detail: 'artists' in hit ? hit.artists.map((artist) => artist.name).join(', ') : undefined,
      hint: queueOnly ? 'Add to queue' : undefined,
      run: () => {
        if (hit.type !== 'song') open(hit.uri);
        else if (queueOnly) play.addToQueue(hit.uri);
        else play.playSong(hit.uri, null);
      },
      queue: hit.type === 'song' && !queueOnly ? () => play.addToQueue(hit.uri) : undefined,
    });
    music.set(group, rows);
  };
  if (results.top) add(results.top);
  results.songs.items.forEach((song) => add({ ...song, type: 'song' }));
  results.artists.items.forEach((artist) => add({ ...artist, type: 'artist' }));
  results.albums.items.forEach((album) => add({ ...album, type: 'album' }));
  results.playlists.items.forEach((playlist) => add({ ...playlist, type: 'playlist' }));
  return music;
}
