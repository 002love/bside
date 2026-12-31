import { canOpenMini, openMini } from '@/lib/miniPlayer';
import { MiniIcon } from '@/components/playerIcons';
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
import { SLEEP_TIMER_MAX_MINUTES, formatSleepTimerRemaining } from '@/lib/sleepTimerApi';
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

interface Command {
  id: string;
  name: string;
  icon: ReactNode;
  detail?: string;
  hint?: string;
  keywords?: string;
  run: () => void;
  queue?: () => void;
  keepOpen?: boolean;
}

const art = (kind: SearchHit['type'] | 'folder' | 'dj' | 'liked', imageUrl?: string | null) => (
  <ThingArt kind={kind === 'song' ? 'album' : kind} imageUrl={imageUrl} isStill isSmall className="size-7" />
);

function libraryCommands(library: Library, open: (uri: string) => void, folder: PaletteActions['onFolder']) {
  const commands = new Map<string, Command>();
  const addPlaylist = ({ uri, name, image_url }: Library['pins'][number]) => {
    if (uri === DJ_URI || commands.has(uri)) return;
    commands.set(uri, { id: uri, name, icon: art('playlist', image_url), run: () => open(uri) });
  };
  const walk = (entries: LibraryEntry[], parent: string[]) => {
    for (const entry of entries) {
      if (entry.type === 'playlist') {
        addPlaylist(entry);
      } else {
        const path = [...parent, entry.id];
        const id = 'folder:' + entry.id;
        commands.set(id, {
          id,
          name: entry.name,
          icon: art('folder'),
          detail: 'Folder',
          run: () => folder(path),
        });
        walk(entry.entries, path);
      }
    }
  };
  library.pins.forEach(addPlaylist);
  walk(library.entries, []);
  return [...commands.values()];
}

function matches(rows: Command[], text: string) {
  if (!text) return rows;
  const words = text.split(' ');
  return rows
    .filter(({ name, keywords }) => {
      const label = plainText(name + ' ' + (keywords ?? ''));
      return words.every((word) => label.includes(word));
    })
    .sort((a, b) => Number(plainText(b.name).startsWith(text)) - Number(plainText(a.name).startsWith(text)));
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
  const { onFolder, onNavigate, onJam, onParty, look } = actions;
  const kept = useMemo(
    () => (library.data ? libraryCommands(library.data, open, onFolder) : []),
    [library.data, open, onFolder],
  );
  const player = usePlayerState();
  const along = useListenAlongState();
  const sleepTimer = useSleepTimer(true, { fetchOnMount: sublist === 'sleep' });
  const play = usePlay();
  const search = useSearch(sublist ? '' : query, 'all');
  const text = plainText(query);
  const libraryRows = useMemo(() => matches(kept, text).slice(0, 8), [kept, text]);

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

  if (sublist === 'sleep') {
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
        detail:
          sleepTimer.mode === 'duration' && sleepTimer.remainingMs != null
            ? formatSleepTimerRemaining(sleepTimer.remainingMs)
            : 'End of track',
        run: () => void sleepTimer.cancel(),
      });
    }
    const parsedMinutes = /^\d+$/.test(text) ? Number.parseInt(text, 10) : null;
    if (parsedMinutes != null && parsedMinutes >= 1 && parsedMinutes <= SLEEP_TIMER_MAX_MINUTES) {
      presetRows.push({
        id: `sleep:custom:${parsedMinutes}`,
        name: parsedMinutes === 1 ? '1 minute' : `${parsedMinutes} minutes`,
        icon: <Moon />,
        detail: 'Custom',
        run: () => void sleepTimer.setDuration(parsedMinutes),
      });
    }
    for (const minutes of [15, 30, 45, 60] as const) {
      if (parsedMinutes === minutes) continue;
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
    if (player.track) {
      const selected = sleepTimer.active && sleepTimer.mode === 'end_of_track';
      presetRows.push({
        id: 'sleep:end_of_track',
        name: 'End of track',
        keywords: 'song finish pause',
        icon: selected ? <Check /> : <Moon />,
        detail: selected ? 'Active' : player.track.name,
        run: () => void sleepTimer.setEndOfTrack(),
      });
    }
    const rows =
      parsedMinutes != null && parsedMinutes >= 1 && parsedMinutes <= SLEEP_TIMER_MAX_MINUTES
        ? presetRows.filter((row) => row.id === `sleep:custom:${parsedMinutes}` || row.id === 'sleep:cancel')
        : matches(presetRows, text);
    return {
      groups: [{ name: 'Sleep timer', rows }],
      status: rows.length ? '' : `Enter a number between 1 and ${SLEEP_TIMER_MAX_MINUTES}.`,
    };
  }

  if (sublist === 'devices') {
    const available = player.devices.filter((device) => !device.is_offline && !device.is_restricted);
    const rows = matches(
      available.map(({ id, name, is_active }) => {
        const current = is_active || player.activeDevice?.id === id;
        return {
          id,
          name,
          icon: current ? <Check /> : <MonitorSpeaker />,
          detail: current ? 'Current device' : undefined,
          run: () => {
            if (!current) void player.transferDevice(id, play.isPlaying);
          },
        };
      }),
      text,
    );
    return {
      groups: [{ name: 'Spotify Connect', rows }],
      status: rows.length
        ? ''
        : available.length
          ? 'No matching devices'
          : 'Open Spotify on a device to see it here.',
    };
  }

  const pages: Command[] = [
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
      run: actions.onSettings,
    },
  ];
  const controls: Command[] = [
    {
      id: 'play',
      name: play.isPlaying ? 'Pause' : 'Play',
      keywords: 'toggle play pause',
      icon: play.isPlaying ? <Pause /> : <Play />,
      hint: 'Space',
      run: player.togglePlay,
    },
  ];
  if (canOpenMini()) {
    controls.push({ id: 'mini', name: 'Open mini player', icon: <MiniIcon />, hint: 'Shift M', run: openMini });
  }
  if (actions.canMove)
    controls.push(
      { id: 'next', name: 'Next track', icon: <SkipForward />, run: player.next },
      { id: 'previous', name: 'Previous track', icon: <SkipBack />, run: player.previous },
    );
  controls.push(
    { id: 'lyrics', name: 'Toggle lyrics', icon: <Mic2 />, hint: 'L', run: actions.onLyrics },
    {
      id: 'fullscreen',
      name: 'Toggle fullscreen',
      icon: <Maximize />,
      hint: 'Shift F',
      run: actions.onFullscreen,
    },
    {
      id: 'devices',
      name: 'Switch Spotify Connect device',
      icon: <MonitorSpeaker />,
      keepOpen: true,
      run: () => {
        void player.refresh();
        showSublist('devices');
      },
    },
    {
      id: 'sleep-timer',
      name: 'Sleep timer',
      keywords: 'stop pause timer moon bed',
      icon: <Moon />,
      detail: sleepTimer.active
        ? sleepTimer.mode === 'duration' && sleepTimer.remainingMs != null
          ? formatSleepTimerRemaining(sleepTimer.remainingMs)
          : 'End of track'
        : undefined,
      keepOpen: true,
      run: () => showSublist('sleep'),
    },
  );
  if (look)
    controls.push({
      id: 'look',
      name: look === 'panels' ? 'Switch to Big record' : 'Switch to Panels',
      keywords: 'switch look',
      icon: look === 'panels' ? <Disc3 /> : <PanelsTopLeft />,
      run: () => setAppLook(look === 'panels' ? 'record' : 'panels'),
    });
  if (!actions.inParty)
    controls.push({
      id: 'jam',
      name: actions.inJam ? 'Open Jam' : 'Start a Jam',
      icon: <AudioLines />,
      run: onJam,
    });
  if (!actions.inJam)
    controls.push({
      id: 'party',
      name: actions.inParty ? 'Open party' : 'Start a party',
      icon: <QrCode />,
      run: onParty,
    });

  const profiles: Command[] = people.slice(0, 6).map(({ uri, name, imageUrl, live }) => ({
    id: uri,
    name,
    detail: live?.playing ? live.track_name : undefined,
    icon: <Face name={name} imageUrl={imageUrl} live={live?.playing ? live : null} className="size-6" />,
    run: () => open(uri),
  }));
  const listen = liveFriends
    .filter((friend) => !along.active || friend.user_uri !== along.target?.user_uri)
    .map((friend) => ({
      id: 'listen:' + friend.user_uri,
      name: 'Listen along with ' + friend.user_name,
      icon: <Headphones />,
      detail: friend.track_name,
      run: () => along.toggle(friend.user_uri),
    }));
  const groups = [
    { name: 'Go to', rows: matches(pages, text) },
    { name: 'Actions', rows: matches(controls, text) },
    { name: 'Friends', rows: profiles },
    { name: 'Listen along', rows: matches(listen, text).slice(0, 6) },
    { name: 'Your library', rows: libraryRows },
  ];

  // The search page keeps old answers while typing. Enter must only act on the current query.
  const current = search.text === query;
  const results = current && search.isCurrent ? search.results : null;
  let status = '';
  if (results) {
    const seen = new Set(groups.flatMap(({ rows }) => rows.map(({ id }) => id)));
    for (const [name, rows] of musicCommands(results, seen, play, open)) groups.push({ name, rows });
  } else if (query) {
    status = current && search.error ? problemText(search.error, 'music') : 'Searching Spotify…';
  }
  if (results?.podcasts) {
    groups.push({
      name: 'Podcasts',
      rows: results.podcasts.shows.slice(0, 4).map((show) => ({
        id: show.uri, name: show.name, icon: art('album', show.image_url),
        detail: show.publisher, run: () => open(show.uri),
      })),
    }, {
      name: 'Episodes',
      rows: results.podcasts.episodes.filter((ep) => ep.playable && (play.canControl || play.isSong(ep.uri))).slice(0, 4).map((ep) => ({
        id: ep.uri, name: ep.name, icon: art('album', ep.image_url),
        detail: ep.show?.name, run: () => play.playSong(ep.uri, ep.show?.uri ?? null, ep.resume_ms),
      })),
    });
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
          run: () => actions.onSearch(query),
        },
      ],
    });
  }
  return { groups, status };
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
