import type { DjMood, DjTurn } from '@/types/dj';
import type { Song } from '@/types/library';

/** Made up for tests. */

export const ready = (name: string, more: Partial<DjMood> = {}): DjMood => ({
  id: name,
  name,
  words: `${name}, please`,
  color: '#4a1a7a',
  label: '#ff8a3d',
  picture: null,
  ...more,
});

export const song = (name: string): Song => ({
  uri: `spotify:track:${name}`,
  name,
  artists: [{ uri: 'spotify:artist:sza', name: 'SZA' }],
  album: null,
  cover_url: null,
  duration_ms: 1,
  explicit: false,
  playable: true,
  spotify_plays: null,
  added_at_ms: null,
  added_by: null,
  row_id: null,
  is_saved: false,
  listeners: [],
});

export const turn = (id: number, more: Partial<DjTurn> = {}): DjTurn => ({
  id,
  asked: `request ${id}`,
  asked_at_ms: id,
  mood_id: null,
  says: `answer ${id}`,
  songs: [song(`${id}a`), song(`${id}b`)],
  is_waiting: false,
  problem: null,
  ...more,
});
