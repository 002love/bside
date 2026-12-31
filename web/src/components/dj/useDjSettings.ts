import { useRef, useState } from 'react';
import { tellProblem } from '@/components/library/edit/notice';
import { saveDjTalks, saveDjVoice } from '@/lib/djApi';
import type { DjTalk, DjTalks, DjVoice } from '@/types/dj';

/** The same for `DJ Maïa` in a clip and `Maia` in the list. */
const plain = (name: string): string =>
  name.normalize('NFD').replace(/\p{M}/gu, '').replace(/^DJ /, '').toLowerCase();

export const isVoice = (voice: DjVoice, name: string | null | undefined): boolean =>
  !!name && plain(voice.name) === plain(name);

/** Shows what was picked at once, and what is true again if Spotify refuses. */
function usePick<T>(known: T, save: (picked: T) => Promise<unknown>): [T, (picked: T) => void] {
  const [picked, setPicked] = useState<{ value: T } | null>(null);
  const picks = useRef(0);
  const pick = (value: T) => {
    const id = (picks.current += 1);
    setPicked({ value });
    save(value)
      .catch(tellProblem)
      .finally(() => {
        // Only the last one says what is on now.
        if (picks.current === id) setPicked(null);
      });
  };
  return [picked ? picked.value : known, pick];
}

export interface DjSettings {
  /** The name of the DJ. Null while nobody has picked or heard one. */
  voice: string | null;
  pickVoice: (voice: DjVoice) => void;
  /** Null while Spotify has not said it. */
  talks: DjTalks | null;
  pickTalks: (talks: DjTalks) => void;
}

export function useDjSettings(talk: DjTalk): DjSettings {
  const [voice, pickVoice] = usePick<{ name: string; id: string | null } | null>(
    talk.voice ? { name: talk.voice, id: null } : null,
    (picked) => saveDjVoice(picked!.id!),
  );
  const [talks, pickTalks] = usePick<DjTalks | null>(talk.talks ?? null, (picked) =>
    saveDjTalks(picked!),
  );
  return { voice: voice?.name ?? null, pickVoice, talks, pickTalks };
}
