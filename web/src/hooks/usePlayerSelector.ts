import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { usePlayerState as headlessUsePlayerState } from '@/headless';
import {
  useOptionalPlayerStore,
  usePlayerState as realUsePlayerState,
  type PlayerCommands,
} from '@/hooks/usePlayer';
import { samePlace } from '@/lib/libraryApi';
import { isDjVoiceClip } from '@/lib/utils';
import type { PlayerSnapshot } from '@/types/player';

export type PlaybackMatchStatus = 'none' | 'paused' | 'playing';

const NOOP_SUBSCRIBE = () => () => {};
// Constant for the lifetime of the bundle/test file: true only when a unit test mocks `@/headless`.
const IS_HEADLESS_MOCKED = headlessUsePlayerState !== realUsePlayerState;

const FALLBACK_COMMANDS: Pick<PlayerCommands, 'play' | 'togglePlay' | 'addToQueue'> = {
  play: async () => null,
  togglePlay: async () => null,
  addToQueue: async () => null,
};

function trackStatusFromSnapshot(
  snapshot: PlayerSnapshot | null,
  trackUri: string | null | undefined,
): PlaybackMatchStatus {
  if (!trackUri || !snapshot?.track || snapshot.track.uri !== trackUri) return 'none';
  return snapshot.is_playing && !snapshot.is_paused ? 'playing' : 'paused';
}

function contextStatusFromSnapshot(
  snapshot: PlayerSnapshot | null,
  uri: string | null | undefined,
  selfUri: string | null,
): PlaybackMatchStatus {
  if (!uri || !snapshot?.context?.uri) return 'none';
  if (!samePlace(uri, snapshot.context.uri, selfUri)) return 'none';
  return snapshot.is_playing && !snapshot.is_paused ? 'playing' : 'paused';
}

/**
 * Subscribe ONLY to whether `trackUri` is currently loaded/playing in the player.
 * Re-renders the row ONLY when its own status transitions among `'none' | 'paused' | 'playing'`.
 */
export function useTrackPlaybackStatus(
  trackUri: string | null | undefined,
): PlaybackMatchStatus {
  if (IS_HEADLESS_MOCKED) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const player = headlessUsePlayerState();
    if (!trackUri || player?.track?.uri !== trackUri) return 'none';
    return player.isPlaying && !player.isPaused ? 'playing' : 'paused';
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const store = useOptionalPlayerStore();
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const subscribe = useCallback(
    (listener: () => void) =>
      store && trackUri ? store.subscribe(listener) : NOOP_SUBSCRIBE(),
    [store, trackUri],
  );
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const getSnapshot = useCallback(
    () => (store ? trackStatusFromSnapshot(store.getSnapshot(), trackUri) : 'none'),
    [store, trackUri],
  );
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribe ONLY to whether `uri` (playlist/album/artist/Liked Songs) is the active context.
 */
export function useContextPlaybackStatus(
  uri: string | null | undefined,
  selfUri: string | null,
): PlaybackMatchStatus {
  if (IS_HEADLESS_MOCKED) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const player = headlessUsePlayerState();
    const contextUri = player?.context?.uri ?? null;
    if (!uri || !contextUri || !samePlace(uri, contextUri, selfUri)) return 'none';
    return player.isPlaying && !player.isPaused ? 'playing' : 'paused';
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const store = useOptionalPlayerStore();
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const subscribe = useCallback(
    (listener: () => void) => (store && uri ? store.subscribe(listener) : NOOP_SUBSCRIBE()),
    [store, uri],
  );
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const getSnapshot = useCallback(
    () => (store ? contextStatusFromSnapshot(store.getSnapshot(), uri, selfUri) : 'none'),
    [store, uri, selfUri],
  );
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribe ONLY to whether any playlist URI inside a folder is actively playing.
 */
export function useFolderPlaybackActive(
  playlistUris: readonly string[],
  selfUri: string | null,
): boolean {
  if (IS_HEADLESS_MOCKED) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const player = headlessUsePlayerState();
    const contextUri = player?.context?.uri ?? null;
    if (!contextUri || !player?.isPlaying || player.isPaused) return false;
    return playlistUris.some((uri) => samePlace(uri, contextUri, selfUri));
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const store = useOptionalPlayerStore();
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const subscribe = useCallback(
    (listener: () => void) =>
      store && playlistUris.length > 0 ? store.subscribe(listener) : NOOP_SUBSCRIBE(),
    [store, playlistUris.length],
  );
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const getSnapshot = useCallback(() => {
    if (!store) return false;
    const snap = store.getSnapshot();
    const contextUri = snap?.context?.uri ?? null;
    if (!contextUri || !snap?.is_playing || snap.is_paused) return false;
    return playlistUris.some((uri) => samePlace(uri, contextUri, selfUri));
  }, [store, playlistUris, selfUri]);
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribe ONLY to whether Spotify DJ is actively speaking (used only on DJ tiles).
 */
export function useDjSpeakingStatus(enabled: boolean): boolean {
  if (IS_HEADLESS_MOCKED) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const player = headlessUsePlayerState();
    return Boolean(
      enabled && player?.isPlaying && !player.isPaused && isDjVoiceClip(player.track?.uri ?? null),
    );
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const store = useOptionalPlayerStore();
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const subscribe = useCallback(
    (listener: () => void) => (store && enabled ? store.subscribe(listener) : NOOP_SUBSCRIBE()),
    [store, enabled],
  );
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const getSnapshot = useCallback(() => {
    if (!store || !enabled) return false;
    const snap = store.getSnapshot();
    return Boolean(snap?.is_playing && !snap.is_paused && isDjVoiceClip(snap.track?.uri ?? null));
  }, [store, enabled]);
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Stable playback command callbacks that NEVER re-render consumers on snapshot changes.
 */
export function usePlayerCommands(): Pick<PlayerCommands, 'play' | 'togglePlay' | 'addToQueue'> {
  if (IS_HEADLESS_MOCKED) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const player = headlessUsePlayerState();
    const play = player?.play ?? FALLBACK_COMMANDS.play;
    const togglePlay = player?.togglePlay ?? FALLBACK_COMMANDS.togglePlay;
    const addToQueue = player?.addToQueue ?? FALLBACK_COMMANDS.addToQueue;
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useMemo(() => ({ play, togglePlay, addToQueue }), [play, togglePlay, addToQueue]);
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const store = useOptionalPlayerStore();
  return store?.commands ?? FALLBACK_COMMANDS;
}
