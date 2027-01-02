import { useEffect, useState } from 'react';
import { normalizedSpeed } from '@/hooks/useSongClock';
import { WORD_LEAD_MS, countSungSyllables } from '@/lib/lyrics';
import type { LyricSyllable } from '@/types/player';

/** For a last syllable that does not say how long it is. */
const DEFAULT_SYLLABLE_MS = 400;

function lengthOf(syllables: readonly LyricSyllable[], index: number): number {
  const { start_time_ms: startMs, end_time_ms: endMs } = syllables[index];
  const until = endMs ?? syllables[index + 1]?.start_time_ms ?? startMs + DEFAULT_SYLLABLE_MS;
  return Math.min(4_000, Math.max(60, until - startMs));
}

/** The line being sung, filling up with white syllable by syllable. */
export function SungText({
  syllables,
  getPositionMs,
  isRtl,
  isRunning = true,
  playbackSpeed = 1,
  clockKey,
}: {
  syllables: readonly LyricSyllable[];
  /** Where the song is, with the timing the listener has set. */
  getPositionMs: () => number;
  isRtl: boolean;
  /** False when paused, buffering, or covered beneath fullscreen: stops cue timers. */
  isRunning?: boolean;
  /** Playback speed multiplier (default 1). */
  playbackSpeed?: number;
  /** Changes on seek, clock anchor, or offset changes to re-arm syllable cues immediately. */
  clockKey?: string | number;
}) {
  const speed = normalizedSpeed(playbackSpeed);
  // Somebody may come in the middle of a syllable. It starts where it would be by now, and fills up
  // in the time that is left, or it would still be filling while the next one is sung.
  const [entry] = useState(() => {
    const positionMs = getPositionMs() + WORD_LEAD_MS;
    const index = countSungSyllables(syllables, positionMs) - 1;
    if (index < 0) return null;
    const lengthMs = lengthOf(syllables, index);
    const sungMs = Math.min(lengthMs, positionMs - syllables[index].start_time_ms);
    return { index, share: sungMs / lengthMs, restMs: lengthMs - sungMs };
  });
  const [begun, setBegun] = useState(entry?.index ?? 0);

  useEffect(() => {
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
      if (!isRunning || count >= syllables.length) return;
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
      setBegun(count);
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
      if (isRunning) {
        const initialPos = getPositionMs() + WORD_LEAD_MS;
        armNext(initialPos, countSungSyllables(syllables, initialPos));
      }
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
  }, [syllables, getPositionMs, isRunning, speed, clockKey]);

  return syllables.map((syllable, index) => {
    const share = index < begun ? 1 : index === entry?.index ? entry.share : 0;
    const rawMs = index === entry?.index ? entry.restMs : lengthOf(syllables, index);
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
          // Only the syllable that is being sung moves. After a jump the ones before it are full at once.
          transition:
            index === begun - 1
              ? `background-position-x ${lengthMs}ms linear`
              : undefined,
        }}
      >
        {syllable.text}
      </span>
    );
  });
}
