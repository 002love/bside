import type { Blend, BlendedFor } from '@/types/library';

const BECAUSE = {
  plays_song: 'plays this song',
  plays_artist: 'plays this artist',
  added: 'added this song',
} satisfies Record<BlendedFor['because'], string>;

const STRENGTH = {
  plays_artist: 0,
  plays_song: 1,
  added: 2,
} satisfies Record<BlendedFor['because'], number>;

/** Name and reason separately, so the name can be brighter than the rest. */
export function blendReasonParts(
  person: BlendedFor,
  selfUri: string | null,
): { who: string; why: string } {
  const reason = BECAUSE[person.because];
  if (person.uri !== selfUri) return { who: person.name, why: reason };
  return { who: 'You', why: reason.replace(/^plays/, 'play') };
}

/** Why a song is in the blend for somebody. */
export function blendReason(person: BlendedFor, selfUri: string | null): string {
  const { who, why } = blendReasonParts(person, selfUri);
  return `${who} ${why}`;
}

/**
 * Left to right for overlapping faces: weaker reasons behind on the left, who brought the song
 * in front on the right. Within the same reason, Spotify's own order stays as it came.
 */
export function blendOrder(people: readonly BlendedFor[]): BlendedFor[] {
  return [...people].sort((a, b) => STRENGTH[a.because] - STRENGTH[b.because]);
}

/** What leads to the stories. Null if there are none. */
export function storiesLabel({ taste_match, stories }: Blend): string | null {
  if (stories.length === 0) return null;
  return taste_match === null ? 'See your taste match' : `${taste_match}% taste match`;
}
