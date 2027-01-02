import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { normalizedSpeed } from '@/hooks/useSongClock';
import { WORD_LEAD_MS, countSungSyllables } from '@/lib/lyrics';
import type { LyricSyllable } from '@/types/player';

/** For a last syllable that does not say how long it is. */
const DEFAULT_SYLLABLE_MS = 400;

interface SyllableSnapshot {
  index: number;
  share: number;
  restMs: number;
}

interface RunningSession {
  snapshot: SyllableSnapshot | null;
}

/**
 * Pure-during-render session tracker (committed in `useLayoutEffect`): mints a unique
 * `RunningSession` object once per mount, `syllables` change, or `isRunning: false -> true`
 * transition. Prevents routine `clockKey` heartbeats from hitching active CSS transitions AND
 * prevents `null === null` collisions across pause → seek-to-start → resume.
 */
class RunningSessionSlot {
  private committedSyllables: readonly LyricSyllable[] | null = null;
  private committedRunning = false;
  private committedSession: RunningSession | null = null;

  peek(
    syllables: readonly LyricSyllable[],
    isRunning: boolean,
    sample: () => SyllableSnapshot | null,
  ): RunningSession | null {
    if (!isRunning) return null;
    if (
      this.committedSession &&
      this.committedRunning &&
      this.committedSyllables === syllables
    ) {
      return this.committedSession;
    }
    return { snapshot: sample() };
  }

  commit(
    syllables: readonly LyricSyllable[],
    isRunning: boolean,
    session: RunningSession | null,
  ): void {
    this.committedSyllables = syllables;
    this.committedRunning = isRunning;
    this.committedSession = session;
  }
}

function lengthOf(syllables: readonly LyricSyllable[], index: number): number {
  const { start_time_ms: startMs, end_time_ms: endMs } = syllables[index];
  const until = endMs ?? syllables[index + 1]?.start_time_ms ?? startMs + DEFAULT_SYLLABLE_MS;
  return Math.min(4_000, Math.max(60, until - startMs));
}

function snapshotAt(
  syllables: readonly LyricSyllable[],
  positionMs: number,
): SyllableSnapshot | null {
  const index = countSungSyllables(syllables, positionMs) - 1;
  if (index < 0) return null;
  const lengthMs = lengthOf(syllables, index);
  const sungMs = Math.min(lengthMs, Math.max(0, positionMs - syllables[index].start_time_ms));
  return { index, share: sungMs / lengthMs, restMs: lengthMs - sungMs };
}

/** The line being sung, filling up with white syllable by syllable. */
export function SungText({
  syllables,
  getPositionMs,
  getRenderPositionMs = getPositionMs,
  isRtl,
  isRunning = true,
  playbackSpeed = 1,
  clockKey,
}: {
  syllables: readonly LyricSyllable[];
  /** Stable ref-backed clock reader for timers and animation frames. */
  getPositionMs: () => number;
  /** Pure render-phase clock reader derived from current render inputs (defaults to `getPositionMs`). */
  getRenderPositionMs?: () => number;
  isRtl: boolean;
  /** False when paused, buffering, or covered beneath fullscreen: freezes fill with zero timers/rAFs. */
  isRunning?: boolean;
  /** Playback speed multiplier (default 1). */
  playbackSpeed?: number;
  /** Changes on seek, clock anchor, or offset changes to re-arm syllable cues immediately. */
  clockKey?: string | number;
}) {
  const speed = normalizedSpeed(playbackSpeed);
  // Somebody may come in the middle of a syllable (on mount or resume). Sample from the pure
  // render-phase reader so `entry` never reads a `useLayoutEffect`-lagged ref, and mint a unique
  // session object so `null === null` can never collide across pause -> seek -> resume.
  const sessionSlot = useMemo(() => new RunningSessionSlot(), []);
  const session = sessionSlot.peek(syllables, isRunning, () =>
    snapshotAt(syllables, getRenderPositionMs() + WORD_LEAD_MS),
  );
  useLayoutEffect(() => {
    sessionSlot.commit(syllables, isRunning, session);
  }, [sessionSlot, syllables, isRunning, session]);

  const entry = session?.snapshot ?? null;

  // While paused/covered (`!isRunning`), sample synchronously from the render-fresh clock so
  // seeks/offsets update the frozen partial fill immediately with zero rAFs, timers, or transitions.
  const pausedSnapshot = useMemo(
    () => (!isRunning ? snapshotAt(syllables, getRenderPositionMs() + WORD_LEAD_MS) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `clockKey` triggers re-sample on seek/offset while paused
    [syllables, getRenderPositionMs, isRunning, clockKey],
  );
  const [ticked, setTicked] = useState<{
    session: RunningSession;
    count: number;
  } | null>(null);
  const hasTicked = Boolean(isRunning && session && ticked && ticked.session === session);
  const begun = hasTicked ? ticked!.count : (entry?.index ?? 0);

  useEffect(() => {
    if (!isRunning || !session) return;
    let timer: number | null = null;
    let frame: number | null = null;

    const stopTimer = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const stopFrame = () => {
      if (frame != null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
    };
    const armNext = (posMs: number, count: number) => {
      stopTimer();
      if (count >= syllables.length) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const nextStartMs = syllables[count].start_time_ms;
      const delayMs = Math.max(1, Math.ceil((nextStartMs - posMs) / speed));
      timer = window.setTimeout(sync, delayMs);
    };
    const sync = () => {
      stopFrame();
      stopTimer();
      const posMs = getPositionMs() + WORD_LEAD_MS;
      const count = countSungSyllables(syllables, posMs);
      setTicked((prev) =>
        prev && prev.session === session && prev.count === count ? prev : { session, count },
      );
      armNext(posMs, count);
    };
    const onFrame = () => {
      frame = null;
      sync();
    };

    const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!isHidden) {
      // One rAF lets an entry mid-syllable commit its starting fill before transitioning to 100%.
      frame = window.requestAnimationFrame(onFrame);
      const initialPos = getPositionMs() + WORD_LEAD_MS;
      armNext(initialPos, countSungSyllables(syllables, initialPos));
    }

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopFrame();
        stopTimer();
      } else {
        sync();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      stopFrame();
      stopTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [syllables, getPositionMs, isRunning, speed, clockKey, session]);

  return syllables.map((syllable, index) => {
    const isEntrySyllable =
      entry != null && index === entry.index && (!hasTicked || begun === entry.index + 1);
    const share = isRunning
      ? index < begun
        ? 1
        : isEntrySyllable
          ? entry.share
          : 0
      : pausedSnapshot == null
        ? 0
        : index < pausedSnapshot.index
          ? 1
          : index === pausedSnapshot.index
            ? pausedSnapshot.share
            : 0;
    const rawMs = isEntrySyllable ? entry.restMs : lengthOf(syllables, index);
    const lengthMs = speed === 1 ? rawMs : Math.round(rawMs / speed);
    return (
      <span
        key={index}
        // The padding only makes room for letters taller or deeper than the main font, such as Arabic.
        className="bg-clip-text py-[0.3em] text-transparent"
        style={{
          // Twice as wide as the word: white on the side it is sung from, dim on the other.
          backgroundImage: `linear-gradient(${isRtl ? 270 : 90}deg, #fff 48%, rgba(255,255,255,0.5) 52%)`,
          backgroundSize: '208% 100%',
          backgroundPositionX: `${(isRtl ? share : 1 - share) * 100}%`,
          // Only the syllable that is being sung moves. After a jump or resume the ones before it are full at once.
          transition:
            isRunning && hasTicked && index === begun - 1
              ? `background-position-x ${lengthMs}ms linear`
              : undefined,
        }}
      >
        {syllable.text}
      </span>
    );
  });
}
