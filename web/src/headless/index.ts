import { createElement, type ReactNode } from 'react';
import {
  ListenAlongProvider,
  type ListenAlongProgress,
  type ListenAlongProviderProps,
  type StartListenAlongOptions,
  type UseListenAlongOptions,
  type UseListenAlongResult,
  type UseListenAlongStateResult,
  useListenAlong,
  useListenAlongContext,
  useListenAlongProgress,
  useListenAlongState,
} from '@/hooks/useListenAlong';
import {
  PlayerProvider,
  type PlayerProgress,
  type PlayerProviderProps,
  type UsePlayerOptions,
  type UsePlayerResult,
  type UsePlayerStateResult,
  usePlayer,
  usePlayerClockSnapshot,
  usePlayerPositionNow,
  usePlayerContext,
  usePlayerProgress,
  usePlayerState,
} from '@/hooks/usePlayer';

export type {
  DeviceCommandPayload,
  MoveInQueuePayload,
  PlayCommandPayload,
  PlayerCommandResponse,
  PlayerContext,
  PlayerDevice,
  PlayerDevicesResponse,
  PlayerErrorCode,
  PlayerNamedUri,
  PlayerQueueItem,
  PlayerRestrictions,
  PlayerSnapshot,
  PlayerTrack,
  QueueAllResponse,
  QueueCommandPayload,
  RemoveFromQueuePayload,
  RepeatCommandPayload,
  RepeatMode,
  SeekCommandPayload,
  ShuffleCommandPayload,
  ShuffleMode,
  TransferCommandPayload,
  VolumeCommandPayload,
} from '@/types/player';

export type {
  ListenAlongErrorCode,
  ListenAlongSettings,
  ListenAlongState,
  ListenAlongStatus,
  ListenAlongTarget,
  ResyncListenAlongPayload,
  StartListenAlongPayload,
  StopListenAlongPayload,
  UpdateListenAlongSettingsPayload,
} from '@/types/listenAlong';

export {
  PLAYER_STREAM_URL,
  PlaybackApiError,
  addToQueue,
  clearQueue,
  computeInterpolatedPositionMs,
  getNextRepeatMode,
  getPlayerDevices,
  getPlayerState,
  isPlayerSnapshot,
  moveInQueue,
  pause,
  play,
  queueAll,
  removeFromQueue,
  requestPlaybackJson,
  resume,
  seekTo,
  setRepeat,
  setShuffle,
  setVolume,
  skipNext,
  skipPrevious,
  toPlaybackApiError,
  togglePlayback,
  transferPlayback,
  type PlaybackApiErrorInit,
} from '@/lib/playerApi';

export {
  LISTEN_ALONG_STREAM_URL,
  computeEstimatedHostPositionMs,
  getListenAlongState,
  isListenAlongState,
  normalizeSpotifyUserId,
  resyncListenAlong,
  startListenAlong,
  stopListenAlong,
  updateListenAlongSettings,
} from '@/lib/listenAlongApi';

export {
  ListenAlongProvider,
  PlayerProvider,
  useListenAlong,
  useListenAlongContext,
  useListenAlongProgress,
  useListenAlongState,
  usePlayer,
  usePlayerClockSnapshot,
  usePlayerPositionNow,
  usePlayerContext,
  usePlayerProgress,
  usePlayerState,
  type ListenAlongProgress,
  type ListenAlongProviderProps,
  type PlayerProgress,
  type PlayerProviderProps,
  type StartListenAlongOptions,
  type UseListenAlongOptions,
  type UseListenAlongResult,
  type UseListenAlongStateResult,
  type UsePlayerOptions,
  type UsePlayerResult,
  type UsePlayerStateResult,
};

export interface PlaybackProviderProps {
  children: ReactNode;
  playerOptions?: UsePlayerOptions;
  listenAlongOptions?: UseListenAlongOptions;
}

export function PlaybackProvider({
  children,
  playerOptions,
  listenAlongOptions,
}: PlaybackProviderProps) {
  return createElement(PlayerProvider, {
    options: playerOptions,
    children: createElement(ListenAlongProvider, {
      options: listenAlongOptions,
      children,
    }),
  });
}
