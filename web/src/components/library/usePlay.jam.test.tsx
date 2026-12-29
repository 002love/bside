// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { usePlay, type Play } from '@/components/library/usePlay';
import { useThingEntries } from '@/components/library/useThingEntries';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import { JamStateContext } from '@/hooks/jamContext';
import type { JamState } from '@/types/jam';
import { LIKED_SONGS_URI } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const play = vi.fn();
const togglePlay = vi.fn();
const addToQueue = vi.fn();
const queueAll = vi.fn(() => Promise.resolve({ added: 5, total: 5 }));

let player: Record<string, unknown>;
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => ({ isFollowing: () => false, toggle: vi.fn() }),
}));
vi.mock('@/components/library/useLibrary', () => ({
  useLibrary: () => ({ data: null }),
}));
vi.mock('@/components/library/useAnswer', () => ({
  useAnswer: () => ({ data: null }),
}));
vi.mock('@/components/library/edit/playlistActions', () => ({
  usePlaylistActions: () => () => [],
}));

const JAM_BASE: JamState = {
  role: 'member',
  can_start: true,
  connection: 'online',
  message: null,
  ended: null,
  link: 'https://relay.example/p/ABCD2345',
  name: 'Maya’s Jam',
  everyone_controls: true,
  can_control: true,
  people: [],
  track: {
    uri: 'spotify:track:now',
    name: 'Now',
    artist_name: 'Artist',
    cover_url: null,
    duration_ms: 180_000,
  },
  context: {
    uri: 'spotify:playlist:jam',
    name: 'Jam List',
    context_type: 'playlist',
    image_url: null,
  },
  shuffle: false,
  smart_shuffle: false,
  repeat_mode: 'off',
  added_by: null,
  is_playing: true,
  position_ms: 0,
  position_timestamp_ms: 0,
  queue: [],
  sync: 'in_sync',
  on_a_break: false,
  drift_ms: null,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  player = {
    isPlaying: true,
    isPaused: false,
    track: { uri: 'spotify:track:now' },
    context: null,
    play,
    togglePlay,
    addToQueue,
    queueAll,
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function renderProbe(jamState: JamState | null, thingUri: string) {
  let latestPlay!: Play;
  let latestEntries: ContextMenuEntry[] = [];
  function Probe() {
    latestPlay = usePlay();
    latestEntries = useThingEntries({ uri: thingUri, name: 'Thing', imageUrl: null, isKept: false });
    return null;
  }
  await act(async () => {
    root.render(
      <JamStateContext value={jamState}>
        <LibraryProvider
          nav={{ selfUri: 'spotify:user:sam', refreshTick: 0, open: vi.fn(), showRebuilt: vi.fn() }}
          people={{ liveFriends: [], friends: [], avatarMap: {} }}
        >
          <Probe />
        </LibraryProvider>
      </JamStateContext>,
    );
  });
  return { playState: latestPlay, entries: latestEntries };
}

const entry = (entries: ContextMenuEntry[], id: string) =>
  entries.find((e): e is Extract<ContextMenuEntry, { type: 'item' }> => e.type === 'item' && e.id === id);

describe('usePlay and useThingEntries in a Jam', () => {
  it('recognizes the host context and allows controlling members to play and queue playlists/albums', async () => {
    const { playState, entries } = await renderProbe(JAM_BASE, 'spotify:album:other');
    expect(playState.canControl).toBe(true);
    expect(playState.isFrom('spotify:playlist:jam')).toBe(true);
    expect(entry(entries, 'play-pause')?.disabled).toBe(false);
    expect(entry(entries, 'add-to-queue')?.disabled).toBe(false);

    playState.playThing('spotify:album:other');
    expect(play).toHaveBeenLastCalledWith({ context_uri: 'spotify:album:other' });

    playState.playThing('spotify:playlist:jam');
    expect(togglePlay).toHaveBeenCalledOnce();

    entry(entries, 'add-to-queue')?.onSelect();
    expect(queueAll).toHaveBeenCalledExactlyOnceWith('spotify:album:other');
  });

  it('restricts non-controlling members from playing or queuing whole playlists/albums while keeping single-track queue', async () => {
    const restricted = { ...JAM_BASE, everyone_controls: false, can_control: false };
    const { playState, entries } = await renderProbe(restricted, 'spotify:album:other');
    expect(playState.canControl).toBe(false);
    expect(entry(entries, 'play-pause')?.disabled).toBe(true);
    expect(entry(entries, 'add-to-queue')?.disabled).toBe(true);

    playState.playThing('spotify:album:other');
    playState.playSong('spotify:track:other', 'spotify:album:other');
    expect(play).not.toHaveBeenCalled();

    // Pausing/resuming the current Jam song or context still works locally, and adding a single track works.
    playState.playSong('spotify:track:now', 'spotify:album:other');
    expect(togglePlay).toHaveBeenCalledOnce();
    playState.addToQueue('spotify:track:other');
    expect(addToQueue).toHaveBeenCalledExactlyOnceWith('spotify:track:other');
  });

  it('disables Liked Songs context play/queueAll for Jam members, but plays individual tracks from Liked Songs as single tracks', async () => {
    const { playState, entries } = await renderProbe(JAM_BASE, LIKED_SONGS_URI);
    expect(entry(entries, 'play-pause')?.disabled).toBe(true);
    expect(entry(entries, 'add-to-queue')?.disabled).toBe(true);

    playState.playThing(LIKED_SONGS_URI);
    expect(play).not.toHaveBeenCalled();

    playState.playSong('spotify:track:liked1', LIKED_SONGS_URI);
    expect(play).toHaveBeenLastCalledWith({ track_uri: 'spotify:track:liked1' });

    playState.playSong('spotify:track:liked2', 'spotify:user:sam:collection');
    expect(play).toHaveBeenLastCalledWith({ track_uri: 'spotify:track:liked2' });
  });
});
