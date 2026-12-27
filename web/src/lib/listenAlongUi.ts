import type { ListenAlongStatus } from '@/types/listenAlong';

export const DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS = 5_000;
export const MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS = 1_500;
export const MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS = 60_000;

export const DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS = 500;
export const MIN_LISTEN_ALONG_LATENCY_OFFSET_MS = -5_000;
export const MAX_LISTEN_ALONG_LATENCY_OFFSET_MS = 10_000;

export const LATENCY_OFFSET_PRESETS_MS = [-500, 0, 500, 1000, 2000] as const;
export const DRIFT_THRESHOLD_PRESETS_MS = [2000, 3000, 5000, 8000, 15000] as const;

export type ListenAlongStatusTone = 'default' | 'accent' | 'warning' | 'danger';

export interface ListenAlongStatusInfo {
  label: string;
  shortLabel: string;
  tone: ListenAlongStatusTone;
  description: string;
}

export function formatSignedDrift(driftMs: number): string {
  const secs = (driftMs / 1000).toFixed(1);
  return driftMs > 0 ? `+${secs}s` : `${secs}s`;
}

export function formatLatencyMs(ms: number): string {
  return ms > 0 ? `+${ms}ms` : `${ms}ms`;
}

export function formatDriftThresholdSeconds(ms: number): string {
  const secs = ms / 1000;
  return Number.isInteger(secs) ? `${secs}s` : `${secs.toFixed(1)}s`;
}

export function formatListenAlongStatus(
  status: ListenAlongStatus,
  driftMs: number | null,
  lastError: string | null,
): ListenAlongStatusInfo {
  switch (status) {
    case 'synced': {
      if (driftMs != null && Math.abs(driftMs) >= 600) {
        const signed = formatSignedDrift(driftMs);
        return {
          label: `Synced · ${signed}`,
          shortLabel: `Synced (${signed})`,
          tone: 'accent',
          description: 'Your playback is locked to the host stream.',
        };
      }
      return {
        label: 'Synced',
        shortLabel: 'Synced',
        tone: 'accent',
        description: 'Your playback is locked to the host stream.',
      };
    }
    case 'connecting':
      return {
        label: 'Connecting…',
        shortLabel: 'Connecting…',
        tone: 'default',
        description: 'Subscribing to host activity and preparing playback.',
      };
    case 'syncing':
      return {
        label: 'Syncing…',
        shortLabel: 'Syncing…',
        tone: 'default',
        description: 'Starting or seeking your Spotify player to match the host.',
      };
    case 'waiting':
      return {
        label: 'Waiting for host',
        shortLabel: 'Waiting',
        tone: 'default',
        description: 'Your player will start automatically as soon as the host plays a track.',
      };
    case 'host_paused':
      return {
        label: 'Host paused',
        shortLabel: 'Host paused',
        tone: 'default',
        description: 'Waiting for the host to resume or start a new track.',
      };
    case 'paused':
      return {
        label: 'You paused',
        shortLabel: 'You paused',
        tone: 'default',
        description: 'It stays paused until you press play. Then you are back with them.',
      };
    case 'diverged': {
      if (driftMs != null && Math.abs(driftMs) >= 500) {
        const secs = (Math.abs(driftMs) / 1000).toFixed(1);
        return {
          label: `Out of sync · ${secs}s`,
          shortLabel: 'Out of sync',
          tone: 'warning',
          description: 'You switched away from the host track. Click Resync to jump back in.',
        };
      }
      return {
        label: 'Out of sync',
        shortLabel: 'Out of sync',
        tone: 'warning',
        description: 'You switched away from the host track. Click Resync to jump back in.',
      };
    }
    case 'error':
      return {
        label: lastError || 'Sync error',
        shortLabel: 'Sync error',
        tone: 'danger',
        description: lastError || 'Unable to sync playback right now.',
      };
    default:
      return {
        label: 'Idle',
        shortLabel: 'Idle',
        tone: 'default',
        description: 'Pick a friend to sync your Spotify playback in real time.',
      };
  }
}

export function formatListenAlongError(
  code: string | null | undefined,
  message?: string | null,
  offerBuiltInPlayer = false,
): string {
  switch (code) {
    case 'no_active_device':
      return offerBuiltInPlayer
        ? 'No active Spotify device. Play right inside bside, or open Spotify on another device.'
        : 'No active Spotify device. Open Spotify on any device or choose one below.';
    case 'unauthenticated':
      return 'Connect your Spotify account to use Listen Along.';
    case 'offline':
      return 'Listen Along is unavailable in offline mode.';
    case 'self_target':
      return 'You cannot listen along with your own account.';
    case 'invalid_input':
      return message || 'Enter a valid Spotify username, user URI, or profile link.';
    case 'not_active':
      return 'No active Listen Along session.';
    default:
      return message || 'Listen Along command failed.';
  }
}

export function formatSessionElapsed(startedAtMs: number | null, nowMs: number): string | null {
  if (!startedAtMs || startedAtMs <= 0) return null;
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const hours = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}
