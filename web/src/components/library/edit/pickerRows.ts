import type { ThingArtKind } from '@/components/library/ThingArt';
import { LIKED_SONGS_URI, type LibraryEntry, type LibraryPlaylist } from '@/types/library';

/** One line of the picker: Liked Songs, a playlist or a folder. */
export interface PickerRow {
  /** Its own even if the same playlist is there twice. */
  key: string;
  kind: Extract<ThingArtKind, 'liked' | 'playlist' | 'folder' | 'folder-open'>;
  name: string;
  imageUrl: string | null;
  /** How many folders it is in. */
  depth: number;
  /** The second line. */
  detail: string | null;
  /** Null for a folder. */
  uri: string | null;
  /** Null for everything else. */
  folderId: string | null;
}

const LIKED: PickerRow = {
  key: LIKED_SONGS_URI,
  kind: 'liked',
  name: 'Liked Songs',
  imageUrl: null,
  depth: 0,
  detail: null,
  uri: LIKED_SONGS_URI,
  folderId: null,
};

const playlistRow = (
  list: LibraryPlaylist,
  parentId: string | null,
  depth: number,
  detail: string | null,
): PickerRow => ({
  key: `${parentId ?? ''} ${list.uri}`,
  kind: 'playlist',
  name: list.name,
  imageUrl: list.image_url,
  depth,
  detail,
  uri: list.uri,
  folderId: null,
});

/** Whether songs can be put into it, or into something in it. */
const canTakeSongs = (entry: LibraryEntry): boolean =>
  entry.type === 'folder' ? entry.entries.some(canTakeSongs) : entry.can_edit;

/** Liked Songs and everything the account may change, in the order of the library. */
export function pickerRows(
  entries: readonly LibraryEntry[],
  openFolders: ReadonlySet<string>,
): PickerRow[] {
  const rows: PickerRow[] = [LIKED];
  const add = (inside: readonly LibraryEntry[], parentId: string | null, depth: number) => {
    for (const entry of inside.filter(canTakeSongs)) {
      if (entry.type === 'playlist') {
        rows.push(playlistRow(entry, parentId, depth, null));
        continue;
      }
      const isOpen = openFolders.has(entry.id);
      rows.push({
        key: entry.id,
        kind: isOpen ? 'folder-open' : 'folder',
        name: entry.name,
        imageUrl: null,
        depth,
        detail: null,
        uri: null,
        folderId: entry.id,
      });
      if (isOpen) add(entry.entries, entry.id, depth + 1);
    }
  };
  add(entries, null, 0);
  return rows;
}

/** Small letters without accents, so that "cafe" finds "Café". */
const plain = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** What is called like `typed`, without folders: each says which one it is in. */
export function foundRows(entries: readonly LibraryEntry[], typed: string): PickerRow[] {
  const text = plain(typed);
  const rows = plain(LIKED.name).includes(text) ? [LIKED] : [];
  const add = (inside: readonly LibraryEntry[], folder: { id: string; name: string } | null) => {
    for (const entry of inside) {
      if (entry.type === 'folder') add(entry.entries, entry);
      else if (entry.can_edit && plain(entry.name).includes(text)) {
        rows.push(playlistRow(entry, folder?.id ?? null, 0, folder?.name ?? null));
      }
    }
  };
  add(entries, null);
  return rows;
}

/** The folders around playlists that have the song, the outer ones as well. */
export function foldersWith(
  entries: readonly LibraryEntry[],
  hasSong: (playlistUri: string) => boolean,
): string[] {
  return entries.flatMap((entry) => {
    if (entry.type !== 'folder') return [];
    const inside = foldersWith(entry.entries, hasSong);
    const isHere = entry.entries.some((item) => item.type === 'playlist' && hasSong(item.uri));
    return isHere || inside.length > 0 ? [entry.id, ...inside] : [];
  });
}

/** Rows there are with every folder open. */
export function rowsAtMost(entries: readonly LibraryEntry[]): number {
  const count = (inside: readonly LibraryEntry[]): number =>
    inside
      .filter(canTakeSongs)
      .reduce((sum, entry) => sum + 1 + (entry.type === 'folder' ? count(entry.entries) : 0), 0);
  return 1 + count(entries);
}

export const PICKER_ROW = 44;
/** For fingers. */
export const BIG_PICKER_ROW = 58;
export const NOTE_LINE = 18;
/** Letters that surely fit into one line of a note, also in a folder. */
const NOTE_LETTERS = 30;

/** Room for a sentence below a row. The list has to know its heights without measuring them. */
export const noteHeight = (note: string | null): number =>
  note === null ? 0 : Math.ceil(note.length / NOTE_LETTERS) * NOTE_LINE + 6;
