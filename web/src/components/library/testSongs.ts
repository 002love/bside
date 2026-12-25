import type { Song } from '@/types/library';

/** A song for tests. */
export function testSong(id: string, more: Partial<Song> = {}): Song {
  return {
    uri: `spotify:track:${id}`,
    name: `Song ${id}`,
    artists: [{ uri: 'spotify:artist:a', name: 'Artist A' }],
    album: { uri: 'spotify:album:a', name: 'Album A' },
    cover_url: null,
    duration_ms: 217_000,
    explicit: false,
    playable: true,
    spotify_plays: null,
    added_at_ms: null,
    added_by: null,
    row_id: id,
    is_saved: false,
    listeners: [],
    ...more,
  };
}
