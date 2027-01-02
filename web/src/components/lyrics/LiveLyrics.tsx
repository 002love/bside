import { memo, useMemo, type ComponentProps } from 'react';
import { LyricsView, type LyricsViewProps } from '@/components/LyricsView';
import { RecordLyrics } from '@/components/lyrics/RecordLyrics';
import { positionNow, useReportedPosition, type ReportedPosition } from '@/hooks/useSongClock';

const MemoLyricsView = memo(LyricsView);
const MemoRecordLyrics = memo(RecordLyrics);

class FreezeSlot<T> {
  private held: T | undefined = undefined;
  private hasHeld = false;

  resolve(live: T, frozen: boolean): T {
    if (!frozen || !this.hasHeld) {
      this.held = live;
      this.hasHeld = true;
      return live;
    }
    return this.held as T;
  }
}

class FrozenProgressSlot {
  private value = 0;
  private wasFrozen = false;

  resolve(
    frozen: boolean,
    explicit: number | undefined,
    reported: ReportedPosition,
    durationMs: number,
  ): number | undefined {
    if (!frozen || explicit !== undefined) {
      this.wasFrozen = false;
      return explicit;
    }
    if (!this.wasFrozen) {
      const estimatedMs = positionNow(
        reported.positionMs,
        Boolean(reported.clockSnapshot?.is_playing && !reported.clockSnapshot.is_paused),
        reported.positionAt,
        reported.playbackSpeed,
      );
      this.value = durationMs > 0 ? Math.min(1, Math.max(0, estimatedMs / durationMs)) : 0;
      this.wasFrozen = true;
    }
    return this.value;
  }
}

/**
 * Keeps the last reported position while `frozen` is true so covered views
 * don't re-render their lyrics subtree on background position heartbeats, while
 * returning the live position synchronously as soon as `frozen` clears.
 */
function useFreezableReportedPosition(frozen: boolean): ReportedPosition {
  const live = useReportedPosition();
  const slot = useMemo(() => new FreezeSlot<ReportedPosition>(), []);
  return slot.resolve(live, frozen);
}

export type LiveLyricsViewProps = Omit<
  LyricsViewProps,
  'positionMs' | 'positionAt' | 'playbackSpeed' | 'clockSnapshot'
> & {
  /** Freezes updates while covered beneath another full-screen layer. */
  frozen?: boolean;
};

/**
 * Leaf subscriber to `useReportedPosition()` for `LyricsView`, isolating
 * server position heartbeats from parent views (`CoverBackdrop`, headers, etc.).
 */
export const LiveLyricsView = memo(function LiveLyricsView({
  frozen = false,
  ...props
}: LiveLyricsViewProps) {
  const reported = useFreezableReportedPosition(frozen);
  return <MemoLyricsView {...props} {...reported} />;
});

export type LiveRecordLyricsProps = Omit<
  ComponentProps<typeof RecordLyrics>,
  'positionMs' | 'positionAt' | 'playbackSpeed' | 'clockSnapshot'
> & {
  /** Freezes position and disc progress ring subscriptions while covered. */
  frozen?: boolean;
};

/**
 * Leaf subscriber to `useReportedPosition()` for `RecordLyrics`. When `frozen`
 * is true, also supplies a frozen `progress` value so `LiveDiscProgress`
 * detaches its 1Hz `usePlayerProgress()` subscription without a visual jump.
 */
export const LiveRecordLyrics = memo(function LiveRecordLyrics({
  frozen = false,
  progress,
  durationMs = 0,
  ...props
}: LiveRecordLyricsProps) {
  const reported = useFreezableReportedPosition(frozen);
  const progressSlot = useMemo(() => new FrozenProgressSlot(), []);
  const effectiveProgress = progressSlot.resolve(frozen, progress, reported, durationMs);

  return (
    <MemoRecordLyrics
      {...props}
      {...reported}
      durationMs={durationMs}
      progress={effectiveProgress}
    />
  );
});
