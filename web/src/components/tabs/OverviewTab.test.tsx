// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewResponse } from '@/types/api';
import { ListeningStats } from './OverviewTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/RollingNumber', () => ({
  RollingNumber: ({ value }: { value: string }) => value,
}));
vi.mock('@/components/ActivityHeatmap', () => ({
  ActivityHeatmap: () => null,
}));

const DAY_MS = 86_400_000;

let root: Root;
let container: HTMLDivElement;
let visibilityState: DocumentVisibilityState;

const setVisibility = (next: DocumentVisibilityState) =>
  act(async () => {
    visibilityState = next;
    document.dispatchEvent(new Event('visibilitychange'));
  });

function buildOverview(firstPlayedMs: number): OverviewResponse {
  return {
    stats: {
      total_plays: 12,
      imported_plays: 0,
      unique_tracks: 5,
      unique_artists: 3,
      first_played_ms: firstPlayedMs,
      last_played_ms: Date.now(),
      top_tracks: [],
      top_artists: [],
      hourly: Array<number>(24).fill(0),
      total_listened_ms: 1_800_000,
      known_duration_plays: 12,
      skipped_plays: 0,
      completed_plays: 12,
      most_skipped_tracks: [],
      avg_popularity: 50,
      most_obscure_track: null,
      most_mainstream_track: null,
      explicit_plays: 0,
      release_decades: [],
      context_breakdown: [],
      active_days: 7,
      longest_streak_days: 7,
      current_streak_days: 7,
      weekday: Array<number>(7).fill(0),
      heatmap_grid: [],
      session_count: 3,
      avg_session_ms: 600_000,
    },
    friends_summary: [],
    recent_listens: [],
    previous_period: {
      total_plays: 22,
      imported_plays: 0,
      first_played_ms: firstPlayedMs,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-15T12:00:00Z'));
  visibilityState = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibilityState,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('OverviewTab PeriodChange visibility pause', () => {
  it('pauses its minute interval while hidden and updates cleanly when visible again', async () => {
    const now = Date.now();
    // For days = 7: playsChange activates once first_played_ms <= now - 13 * DAY_MS.
    // Start 30 seconds after that boundary so the comparison appears after time advances.
    const firstPlayedMs = now - 13 * DAY_MS + 30_000;
    const data = buildOverview(firstPlayedMs);

    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    await act(async () => {
      root.render(
        <ListeningStats
          overview={{
            data,
            dataDays: 7,
            loading: false,
            stale: false,
            failed: false,
            retry: () => {},
          }}
          selectedUsers={[]}
          days={7}
          refreshTick={0}
          avatarMap={{}}
        />,
      );
    });

    expect(container.textContent).not.toContain('more than the 7 days before');
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    // Hide the document: interval is cleared and advancing time does not re-render.
    await setVisibility('hidden');
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(container.textContent).not.toContain('more than the 7 days before');

    // Return to visible: updates immediately and restarts the minute interval.
    await setVisibility('visible');
    expect(container.textContent).toContain('20% more than the 7 days before');
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);

    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });
});
