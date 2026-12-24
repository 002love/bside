import { useEffect, useState } from 'react';
import { lookIntoJam } from '@/lib/jamApi';
import type { JamLook } from '@/types/jam';

/** People do not wait longer than this to see who is there. */
const PATIENCE_MS = 8_000;
/** Songs end and people come while somebody thinks about it. */
const AGAIN_MS = 15_000;

const UNKNOWN: JamLook = {
  status: 'unknown',
  name: '',
  people: [],
  track: null,
  is_playing: false,
  position_ms: 0,
  position_timestamp_ms: 0,
};

/** What there is behind a link. Null until that is known. */
export function useJamLook(link: string): JamLook | null {
  const [look, setLook] = useState<JamLook | null>(null);

  useEffect(() => {
    let controller = new AbortController();
    let timer: number | undefined;
    const ask = async () => {
      controller = new AbortController();
      const patience = window.setTimeout(() => controller.abort(), PATIENCE_MS);
      const next = await lookIntoJam(link, controller.signal).catch(() => null);
      window.clearTimeout(patience);
      return next;
    };
    let isDone = false;
    const lookAgain = async () => {
      const next = document.hidden ? null : await ask();
      if (isDone) return;
      // Whatever goes wrong now, what they see was true a moment ago.
      if (next && next.status !== 'unknown') setLook(next);
      if (next?.status !== 'over') timer = window.setTimeout(() => void lookAgain(), AGAIN_MS);
    };
    void ask().then((first) => {
      if (isDone) return;
      setLook(first ?? UNKNOWN);
      if (first?.status === 'open') timer = window.setTimeout(() => void lookAgain(), AGAIN_MS);
    });
    return () => {
      isDone = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [link]);

  return look;
}
