import type { FeedItem } from '@/types/feed';

export interface FeedSentence {
  /** Pieces of the sentence; `strong` ones are names of people and music. */
  parts: { text: string; strong?: boolean }[];
  detail: string | null;
}

const strong = (text: string) => ({ text, strong: true });

/** Puts a fact into words, or returns null when it lacks what its sentence is about. */
export function describeFeedItem(item: FeedItem): FeedSentence | null {
  const who = strong(item.user_name);
  const { artist_name: artist, track_name: track, context_name: playlist, count } = item;

  switch (item.kind) {
    case 'artist_streak':
      if (!artist) return null;
      return {
        parts: [who, { text: ' has played ' }, strong(artist), { text: ` ${count} days in a row` }],
        detail: track ? `Last one: ${track}` : null,
      };
    case 'on_repeat':
      if (!track) return null;
      return {
        parts: [who, { text: ' has ' }, strong(track), { text: ' on repeat' }],
        detail: `${count} plays in two days${artist ? ` · ${artist}` : ''}`,
      };
    case 'new_artist':
      if (!artist) return null;
      return {
        parts: [who, { text: ' just got into ' }, strong(artist)],
        detail: `${count} plays since the first one this week`,
      };
    case 'shared_track':
      if (!track) return null;
      return {
        parts: [{ text: 'You and ' }, who, { text: ' are both playing ' }, strong(track)],
        detail: `${count} plays between you this week${artist ? ` · ${artist}` : ''}`,
      };
    case 'playlist_added':
      if (!playlist) return null;
      return {
        parts: [who, { text: ' added a playlist, ' }, strong(playlist)],
        detail: null,
      };
    case 'taste_match':
      return {
        parts: [{ text: 'You and ' }, who, { text: ` are a ${count}% match` }],
        detail: 'Your closest taste over the last 30 days',
      };
    default:
      // A newer server may know kinds this page does not.
      return null;
  }
}
