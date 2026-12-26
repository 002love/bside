import { createOpened } from '@/components/library/edit/opened';
import type { DjMood } from '@/types/dj';

/** What `MoodEditor` was opened with. */
export interface MoodRequest {
  /** Null for a new one. */
  mood: DjMood | null;
  /** What a new one starts with. */
  words: string;
}

export const moodRequest = createOpened<MoodRequest>();

export const editMood = (mood: DjMood): void => moodRequest.open({ mood, words: mood.words });

export const newMood = (words = ''): void => moodRequest.open({ mood: null, words });
