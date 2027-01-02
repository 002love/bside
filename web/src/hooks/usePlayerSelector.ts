import { useCallback, useMemo, useSyncExternalStore } from 'react';
import * as headless from '@/headless';
import {
  useOptionalPlayerStore,
  usePlayerState as realUsePlayerState,
  type PlayerCommands,
  type UsePlayerStateResult,
} from '@/hooks/usePlayer';
import { samePlace } from '@/lib/libraryApi';
import { isDjVoiceClip } from '@/lib/utils';
import type { PlayerSnapshot } from '@/types/player';

export type PlaybackMatchStatus = 'none' | 'paused' | 'playing';

/** The little of the player that songs, covers and rows show. */
export interface PlayerView {
  trackUri: string | null;
  contextUri: string | null;
  /** Music comes from it right now. */
  isPlaying: boolean;
}

type ListCommands = Pick<PlayerCommands, 'play' | 'togglePlay' | 'addToQueue' | 'queueAll'>;

const NOOP_SUBSCRIBE = () => () => {};
// A unit test can leave it out of its mock if nothing there is about the player.
const headlessUsePlayerState: () => UsePlayerStateResult | undefined =
  Object.prototype.hasOwnProperty.call(headless, 'usePlayerState')
    ? headless.usePlayerState
    : () => undefined;
// Constant for the lifetime of the bundle/test file: true only when a unit test mocks `@/headless`.
const IS_HEADLESS_MOCKED = headlessUsePlayerState !== realUsePlayerState;

const FALLBACK_COMMANDS: ListCommands = {
  play: async () => null,
  togglePlay: async () => null,
  addToQueue: async () => null,
  queueAll: async () => null,
};

const viewOf = (snapshot: PlayerSnapshot | null): PlayerView => ({
  trackUri: snapshot?.track?.uri ?? null,
  contextUri: snapshot?.context?.uri ?? null,
  isPlaying: Boolean(snapshot?.is_playing && !snapshot.is_paused),
});

const mockedViewOf = (player: UsePlayerStateResult | undefined): PlayerView => ({
  trackUri: player?.track?.uri ?? null,
  contextUri: player?.context?.uri ?? null,
  isPlaying: Boolean(player?.isPlaying && !player.isPaused),
});

function useStoredNow(): () => PlayerView {
  const store = useOptionalPlayerStore();
  return useCallback(() => viewOf(store?.getSnapshot() ?? null), [store]);
}

function useMockedNow(): () => PlayerView {
  const player = headlessUsePlayerState();
  return useCallback(() => mockedViewOf(player), [player]);
}

/** Says what is on at the moment it is called, for presses and menus. NEVER re-renders. */
export const usePlayerNow: () => () => PlayerView = IS_HEADLESS_MOCKED
  ? useMockedNow
  : useStoredNow;

type Plain = string | number | boolean | null;

function useStoredSelector<T extends Plain>(select: (view: PlayerView) => T, isAsked = true): T {
  const store = useOptionalPlayerStore();
  const read = () => select(viewOf(store?.getSnapshot() ?? null));
  return useSyncExternalStore(store && isAsked ? store.subscribe : NOOP_SUBSCRIBE, read, read);
}

function useMockedSelector<T extends Plain>(select: (view: PlayerView) => T): T {
  return select(mockedViewOf(headlessUsePlayerState()));
}

/**
 * Subscribe ONLY to what `select` makes of the player, which has to be a plain value.
 * `isAsked` is false for whoever cannot be concerned by any change.
 */
export const usePlayerSelector: <T extends Plain>(
  select: (view: PlayerView) => T,
  isAsked?: boolean,
) => T = IS_HEADLESS_MOCKED ? useMockedSelector : useStoredSelector;

/** How what `isIt` says to be on is doing. */
export const statusOf = (isIt: boolean, isPlaying: boolean): PlaybackMatchStatus =>
  !isIt ? 'none' : isPlaying ? 'playing' : 'paused';

/**
 * Subscribe ONLY to whether `trackUri` is currently loaded/playing in the player.
 * Re-renders the row ONLY when its own status transitions among `'none' | 'paused' | 'playing'`.
 */
export function useTrackPlaybackStatus(
  trackUri: string | null | undefined,
): PlaybackMatchStatus {
  return usePlayerSelector(
    (view) => statusOf(Boolean(trackUri) && view.trackUri === trackUri, view.isPlaying),
    Boolean(trackUri),
  );
}

/**
 * Subscribe ONLY to whether `uri` (playlist/album/artist/Liked Songs) is the active context.
 */
export function useContextPlaybackStatus(
  uri: string | null | undefined,
  selfUri: string | null,
): PlaybackMatchStatus {
  return usePlayerSelector(
    ({ contextUri, isPlaying }) =>
      statusOf(Boolean(uri && contextUri && samePlace(uri, contextUri, selfUri)), isPlaying),
    Boolean(uri),
  );
}

/**
 * Subscribe ONLY to whether any playlist URI inside a folder is actively playing.
 */
export function useFolderPlaybackActive(
  playlistUris: readonly string[],
  selfUri: string | null,
): boolean {
  return usePlayerSelector(
    ({ contextUri, isPlaying }) =>
      isPlaying &&
      contextUri !== null &&
      playlistUris.some((uri) => samePlace(uri, contextUri, selfUri)),
    playlistUris.length > 0,
  );
}

/**
 * Subscribe ONLY to whether Spotify DJ is actively speaking (used only on DJ tiles).
 */
export function useDjSpeakingStatus(enabled: boolean): boolean {
  return usePlayerSelector(
    (view) => enabled && view.isPlaying && isDjVoiceClip(view.trackUri),
    enabled,
  );
}

function useStoredCommands(): ListCommands {
  return useOptionalPlayerStore()?.commands ?? FALLBACK_COMMANDS;
}

function useMockedCommands(): ListCommands {
  const player = headlessUsePlayerState();
  const play = player?.play ?? FALLBACK_COMMANDS.play;
  const togglePlay = player?.togglePlay ?? FALLBACK_COMMANDS.togglePlay;
  const addToQueue = player?.addToQueue ?? FALLBACK_COMMANDS.addToQueue;
  const queueAll = player?.queueAll ?? FALLBACK_COMMANDS.queueAll;
  return useMemo(
    () => ({ play, togglePlay, addToQueue, queueAll }),
    [play, togglePlay, addToQueue, queueAll],
  );
}

/**
 * Stable playback command callbacks that NEVER re-render consumers on snapshot changes.
 */
export const usePlayerCommands: () => ListCommands = IS_HEADLESS_MOCKED
  ? useMockedCommands
  : useStoredCommands;
