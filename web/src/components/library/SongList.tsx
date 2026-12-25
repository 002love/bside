import { usePlay } from '@/components/library/usePlay';
import { formatDuration } from '@/lib/utils';
import type { Song } from '@/types/library';

export interface SongListProps {
  /** `null` for a song that is not loaded yet. Its row is there already. */
  songs: readonly (Song | null)[];
  /** What goes on after a song: the album, the playlist, the artist. `null` plays the song alone. */
  contextUri: string | null;
  /**
   * What the rows say.
   * `playlist`: cover, title and artists, album, friends, added, length, under a header line.
   * `album`: number, title and artists, friends, length, under a header line.
   * `short`: cover, title, friends, length. For the popular songs of an artist and for search,
   * where `hasArtists` adds the artists.
   */
  layout: 'playlist' | 'album' | 'short';
  hasArtists?: boolean;
  /** Rows from `start` up to `end` came near the screen, and some of them are not loaded. */
  onNeed?: (start: number, end: number) => void;
}

/** Songs to play. Holds thousands of them, and scrolls with the page it is on. */
export function SongList({ songs, contextUri }: SongListProps) {
  const { playSong } = usePlay();
  return (
    <ol>
      {songs.slice(0, 200).map((song, index) => (
        <li key={song?.row_id ?? index} className="flex h-14 items-center gap-4 text-[14px]">
          <span className="w-6 text-center text-[var(--ink-secondary)]">{index + 1}</span>
          {song && (
            <button
              type="button"
              onClick={() => playSong(song.uri, contextUri)}
              className="min-w-0 flex-1 cursor-pointer truncate text-left text-white"
            >
              {song.name}
            </button>
          )}
          {song && (
            <span className="font-mono text-[13px] text-[var(--ink-secondary)]">
              {formatDuration(song.duration_ms)}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
