import { memo, useMemo, type ComponentProps } from 'react';
import { LyricsView, type LyricsViewProps } from '@/components/LyricsView';
import { RecordLyrics } from '@/components/lyrics/RecordLyrics';
import { positionNow, useReportedPosition, type ReportedPosition } from '@/hooks/useSongClock';

const MemoLyricsView = memo(LyricsView);
const MemoRecordLyrics = memo(RecordLyrics);

class FreezeSlot {
  private held: ReportedPosition | undefined = undefined;

  resolve(live: ReportedPosition, frozen: boolean): ReportedPosition {
    const liveTrackUri = live.clockSnapshot?.track?.uri ?? null;
    const heldTrackUri = this.held?.clockSnapshot?.track?.uri ?? null;
    if (!frozen || !this.held || liveTrackUri !== heldTrackUri) {
      this.held = live;
      return live;
    }
    return this.held;
  }
}

class FrozenProgressSlot {
  private value = 0;
  private wasFrozen = false;
  private trackUri: string | null = null;

  resolve(
    frozen: boolean,
    explicit: number | undefined,
    reported: ReportedPosition,
    durationMs: number,
  ): number | undefined {
    if (!frozen || explicit !== undefined) {
      this.wasFrozen = false;
      this.trackUri = null;
      return explicit;
    }
    const currentTrackUri = reported.clockSnapshot?.track?.uri ?? null;
    if (!this.wasFrozen || this.trackUri !== currentTrackUri) {
      const snap = reported.clockSnapshot;
      const estimatedMs = positionNow(
        reported.positionMs,
        Boolean(snap?.is_playing && !snap.is_paused && !snap.is_buffering),
        reported.positionAt,
        reported.playbackSpeed,
      );
      this.value = durationMs > 0 ? Math.min(1, Math.max(0, estimatedMs / durationMs)) : 0;
      this.wasFrozen = true;
      this.trackUri = currentTrackUri;
    }
    return this.value;
  }
}

/**
 * Keeps the last reported position while `frozen` is true so covered views
 * don't re-render their lyrics subtree on background position heartbeats, while
 * refreshing on track transitions and returning the live position synchronously
 * as soon as `frozen` clears.
 */
function useFreezableReportedPosition(frozen: boolean): ReportedPosition {
  const live = useReportedPosition();
  const slot = useMemo(() => new FreezeSlot(), []);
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
