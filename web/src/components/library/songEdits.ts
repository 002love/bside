import type { Song } from '@/types/library';

type Rows = readonly (Song | null)[];

/** A change of a playlist that shows before Spotify has it. */
export type SongEdit =
  /** The row with `rowId`, or every copy of the song without one. */
  | { kind: 'remove'; songUri: string; rowId: string | null }
  /** In front of another row, or to the end. */
  | { kind: 'move'; rowId: string; beforeRowId: string | null }
  /** All of them, in this order. */
  | { kind: 'arrange'; rowIds: readonly string[] };

const placeOf = (songs: Rows, rowId: string) => songs.findIndex((song) => song?.row_id === rowId);

/** The rows in the order of `rowIds`. Those that are not in it follow as they are. */
export function inOrder<T extends Song | null>(
  songs: readonly T[],
  rowIds: readonly string[],
): readonly T[] {
  const places = new Map(rowIds.map((rowId, place) => [rowId, place]));
  const place = (song: T) => places.get(song?.row_id ?? '') ?? rowIds.length;
  return [...songs].sort((a, b) => place(a) - place(b));
}

/** Does nothing to a list that has the change already, so it does not matter when it was read. */
export function applyEdit(songs: Rows, edit: SongEdit): Rows {
  if (edit.kind === 'remove') {
    return songs.filter(
      (song) =>
        song?.uri !== edit.songUri || (edit.rowId !== null && song.row_id !== edit.rowId),
    );
  }
  if (edit.kind === 'arrange') return inOrder(songs, edit.rowIds);
  const from = placeOf(songs, edit.rowId);
  const before = edit.beforeRowId === null ? songs.length : placeOf(songs, edit.beforeRowId);
  if (from < 0 || before < 0 || before === from) return songs;
  const moved = [...songs];
  const [song] = moved.splice(from, 1);
  moved.splice(before > from ? before - 1 : before, 0, song);
  return moved;
}

/**
 * Where a row lands in `gap`, which is the place above the row with that number. Null where it
 * would stay as it is, and where nobody knows yet which song comes next.
 */
export function landing(songs: Rows, rowId: string, gap: number): { before: string | null } | null {
  const from = placeOf(songs, rowId);
  if (from < 0 || gap === from || gap === from + 1 || gap < 0 || gap > songs.length) return null;
  if (gap === songs.length) return { before: null };
  const before = songs[gap]?.row_id ?? null;
  return before === null ? null : { before };
}
