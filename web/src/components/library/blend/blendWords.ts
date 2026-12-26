import type { Blend, BlendedFor } from '@/types/library';

const BECAUSE = {
  plays_song: 'plays this song',
  plays_artist: 'plays this artist',
  added: 'added this song',
} satisfies Record<BlendedFor['because'], string>;

/** Why a song is in the blend for somebody. */
export function blendReason(person: BlendedFor, selfUri: string | null): string {
  const reason = BECAUSE[person.because];
  if (person.uri !== selfUri) return `${person.name} ${reason}`;
  return `You ${reason.replace(/^plays/, 'play')}`;
}

/** What leads to the stories. Null if there are none. */
export function storiesLabel({ taste_match, stories }: Blend): string | null {
  if (stories.length === 0) return null;
  return taste_match === null ? 'See your taste match' : `${taste_match}% taste match`;
}
