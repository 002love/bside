import { requestPlaybackJson } from '@/lib/playerApi';
import type { SleepTimerState } from '@/types/sleepTimer';

export const SLEEP_TIMER_MAX_MINUTES = 1440;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isSleepTimerState(value: unknown): value is SleepTimerState {
  if (!isRecord(value)) return false;
  return (
    typeof value.active === 'boolean' &&
    (value.mode === null || value.mode === 'duration' || value.mode === 'end_of_track') &&
    typeof value.updated_at_ms === 'number'
  );
}

export function getSleepTimerState(): Promise<SleepTimerState> {
  return requestPlaybackJson<SleepTimerState>('/api/player/sleep-timer', {
    method: 'GET',
  });
}

export function setSleepTimerDuration(minutes: number): Promise<SleepTimerState> {
  return requestPlaybackJson<SleepTimerState>('/api/player/sleep-timer', {
    method: 'POST',
    body: JSON.stringify({ mode: 'duration', minutes }),
  });
}

export function setSleepTimerEndOfTrack(): Promise<SleepTimerState> {
  return requestPlaybackJson<SleepTimerState>('/api/player/sleep-timer', {
    method: 'POST',
    body: JSON.stringify({ mode: 'end_of_track' }),
  });
}

export function cancelSleepTimer(): Promise<SleepTimerState> {
  return requestPlaybackJson<SleepTimerState>('/api/player/sleep-timer', {
    method: 'DELETE',
  });
}

/** Formats remaining milliseconds as `m:ss` (or `h:mm:ss` when 1 hour or longer). */
export function formatSleepTimerRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  }
  return `${minutes}:${ss}`;
}
