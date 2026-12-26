import { useMemo, useState } from 'react';
import { saidIn, wordsOf, wordStarts, type Said } from '@/components/dj/voice';
import { usePlayerState } from '@/headless';
import { computeInterpolatedPositionMs } from '@/lib/playerApi';
import { isDjVoiceClip } from '@/lib/utils';
import type { DjTurn } from '@/types/dj';

/** The DJ in the middle of a sentence. */
export interface Voice {
  said: Said;
  words: readonly string[];
  /** In how many milliseconds each word begins. Less than 0 for what was said already. */
  startsIn: readonly number[];
  isPaused: boolean;
}

/** Whether the DJ talks right now, and what of a turn it says if that is known already. */
export function useVoice(turn: DjTurn): { isTalking: boolean; voice: Voice | null } {
  const { track, snapshot, durationMs, isPlaying, isPaused, isBuffering } = usePlayerState();
  const clipUri = track && isDjVoiceClip(track.uri) ? track.uri : null;
  const heard = clipUri === null ? null : saidIn(clipUri, turn);
  // Its next words can be a moment late. The first ones are not said twice because of that.
  const [firstClip, setFirstClip] = useState<string | null>(null);
  if (heard === 'says' && firstClip === null) setFirstClip(clipUri);
  const isOldNews = heard === 'says' && firstClip !== null && firstClip !== clipUri;
  const said = isOldNews ? null : heard;
  const text = said && (turn[said] ?? null);
  const spoken = useMemo(() => {
    if (text === null) return null;
    const words = wordsOf(text);
    const at = computeInterpolatedPositionMs(snapshot);
    return { words, startsIn: wordStarts(words, durationMs).map((start) => start - at) };
    // Only where the clip is when its words come up: from there on the page counts by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipUri, text]);
  return {
    isTalking: clipUri !== null,
    voice: said && spoken && { said, ...spoken, isPaused: !isPlaying || isPaused || isBuffering },
  };
}
