import { putResource, sendChange } from '@/lib/resourceCache';
import type { DjMood, DjMoodForm, DjTalk, DjTalks, DjVoices } from '@/types/dj';

export const DJ_URL = '/api/dj';
export const DJ_IDEAS_URL = '/api/dj/ideas';
export const DJ_VOICES_URL = '/api/dj/voices';

/** As many letters as the server takes. */
export const LONGEST_REQUEST = 300;
export const LONGEST_MOOD_NAME = 60;

export const isDjTalk = (value: unknown): value is DjTalk => {
  const { turns, moods } = (value ?? {}) as Partial<DjTalk>;
  return Array.isArray(turns) && Array.isArray(moods);
};

export const isDjIdeas = (value: unknown): value is { ideas: string[] } =>
  Array.isArray((value as { ideas?: unknown } | null)?.ideas);

export const isDjVoices = (value: unknown): value is DjVoices =>
  Array.isArray((value as { languages?: unknown } | null)?.languages);

/** Where the picture of a mood is. One that is not saved yet is its own address. */
export const moodPictureUrl = (picture: string): string =>
  picture.startsWith('data:') ? picture : `/api/dj/moods/picture/${encodeURIComponent(picture)}`;

/** Counts what the stream has brought. */
let streamed = 0;

/** Takes the talk as the stream tells it, which is always how it is now. */
export function putStreamedTalk(talk: DjTalk): void {
  streamed += 1;
  putResource(DJ_URL, talk);
}

/** Sends a change. Its answer is older than anything the stream has brought in the meantime. */
async function change<T>(url: string, body: unknown, talkOf: (answer: T) => DjTalk): Promise<T> {
  const before = streamed;
  const answer = await sendChange<T>(url, body);
  if (streamed === before) putResource(DJ_URL, talkOf(answer));
  return answer;
}

const itself = (talk: DjTalk) => talk;

/** Tells the DJ what to play, and starts it if it is not on. What it answers comes by itself. */
export const askDj = (words: string, moodId: string | null = null): Promise<DjTalk> =>
  change('/api/dj/ask', { words, mood_id: moodId }, itself);

/** Clears the talk and returns to the moods. */
export const clearDjTalk = (): Promise<DjTalk> => change('/api/dj/clear', {}, itself);

/** Tells the DJ to switch to a different vibe, or starts it if it is not on. */
export async function jumpDj(): Promise<void> {
  await sendChange('/api/dj/jump', {});
}

/** Makes the DJ somebody else, here and on the phone. */
export const saveDjVoice = (id: string): Promise<DjTalk> => change('/api/dj/voice', { id }, itself);

export const saveDjTalks = (talks: DjTalks): Promise<DjTalk> =>
  change('/api/dj/talks', { talks }, itself);

export async function saveMood(form: DjMoodForm): Promise<DjMood> {
  const answer = await change<{ mood: DjMood; dj: DjTalk }>(
    '/api/dj/moods/save',
    form,
    ({ dj }) => dj,
  );
  return answer.mood;
}

export async function deleteMood(id: string): Promise<void> {
  await change('/api/dj/moods/delete', { id }, itself);
}
