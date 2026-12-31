import { cachedPlaylistLength } from '@/components/library/playlistLength';
import { totalLength } from '@/components/library/words';
import { allPlaylists } from '@/lib/libraryApi';
import { DJ_URI } from '@/types/library';
import type {
  AlbumCard,
  AlbumKind,
  ArtistCard,
  LibraryEntry,
  LibraryFolder,
  NamedUri,
  PlaylistCard,
} from '@/types/library';

/** Something in the library, ready to be put in order and shown as a tile. */
export type LibraryItem =
  | { type: 'folder'; key: string; name: string; folder: LibraryFolder }
  | {
      type: 'thing';
      key: string;
      kind: 'playlist' | 'album' | 'artist';
      name: string;
      detail: string;
      imageUrl: string | null;
      /** Not known for albums and artists. */
      addedAtMs: number | null;
      /** Null for albums and artists. */
      card: PlaylistCard | null;
      /** Who made an album. */
      artists?: readonly NamedUri[];
    };

const ALBUM_KINDS: Record<AlbumKind, string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  compilation: 'Compilation',
};

export function countOf(count: number, one: string): string {
  if (count === 0) return `No ${one}s`;
  return `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;
}

export function playlistCount(uri: string, total: number): string {
  const count = countOf(total, 'song');
  const ms = cachedPlaylistLength(uri, total);
  return ms ? `${count} · ${totalLength(ms)}` : count;
}

/** Whose playlist it is, or how long one's own is. */
export function playlistDetail(card: PlaylistCard): string {
  if (!card.is_own && card.owner?.name) return `by ${card.owner.name}`;
  return card.total_songs === null ? 'Playlist' : playlistCount(card.uri, card.total_songs);
}

/** Who made an album. An ordinary one is only called an album where other things stand next to it. */
export function albumDetail(card: AlbumCard, { isMixed }: { isMixed: boolean }): string {
  const artists = card.artists.map((artist) => artist.name).join(', ');
  const kind = ALBUM_KINDS[card.kind];
  if (!artists) return card.year === null ? kind : `${kind}, ${card.year}`;
  return isMixed || card.kind !== 'album' ? `${kind}, ${artists}` : artists;
}

export function folderDetail(folder: LibraryFolder): string {
  const count = allPlaylists(folder.entries).length;
  return count === 0 ? 'Empty' : countOf(count, 'playlist');
}

/** Without the DJ, which has a place of its own. */
export function entryItems(entries: readonly LibraryEntry[]): LibraryItem[] {
  const shown = entries.filter((entry) => entry.type === 'folder' || entry.uri !== DJ_URI);
  return shown.map((entry) =>
    entry.type === 'folder'
      ? { type: 'folder', key: `folder:${entry.id}`, name: entry.name, folder: entry }
      : {
          type: 'thing',
          key: entry.uri,
          kind: 'playlist',
          name: entry.name,
          detail: playlistDetail(entry),
          imageUrl: entry.image_url,
          addedAtMs: entry.added_at_ms,
          card: entry,
        },
  );
}

/** Playlists that are pinned, in the order they were given. */
export const pinItems = (pins: readonly PlaylistCard[]): LibraryItem[] =>
  entryItems(pins.map((card) => ({ ...card, type: 'playlist' })));

export function albumItems(
  albums: readonly AlbumCard[],
  { isMixed }: { isMixed: boolean },
): LibraryItem[] {
  return albums.map((album) => ({
    type: 'thing',
    key: album.uri,
    kind: 'album',
    name: album.name,
    detail: albumDetail(album, { isMixed }),
    imageUrl: album.cover_url,
    addedAtMs: null,
    card: null,
    artists: album.artists,
  }));
}

export function artistItems(artists: readonly ArtistCard[]): LibraryItem[] {
  return artists.map((artist) => ({
    type: 'thing',
    key: artist.uri,
    kind: 'artist',
    name: artist.name,
    detail: '',
    imageUrl: artist.image_url,
    addedAtMs: null,
    card: null,
  }));
}

/**
 * The folders on the way into the last one, by their ids. Ends early if one of them is gone, and is
 * empty for the library itself.
 */
export function foldersAt(
  entries: readonly LibraryEntry[],
  path: readonly string[],
): LibraryFolder[] {
  const found: LibraryFolder[] = [];
  for (const id of path) {
    const next = (found.at(-1)?.entries ?? entries).find(
      (entry): entry is LibraryFolder => entry.type === 'folder' && entry.id === id,
    );
    if (!next) break;
    found.push(next);
  }
  return found;
}
