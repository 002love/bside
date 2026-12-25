import type {
  Library,
  LibraryEntry,
  LibraryFolder,
  LibraryPlaylist,
  PlaylistCard,
} from '@/types/library';

/*
 * What a change makes of the library, to show it before the server answers. The rules are those of
 * `src/library/shelf.rs`.
 */

/** What requests call a playlist or a folder. */
export const entryId = (entry: LibraryEntry): string =>
  entry.type === 'folder' ? entry.id : entry.uri;

/** Every folder, the ones in folders as well, with the folder it is in. */
export function allFolders(
  entries: readonly LibraryEntry[],
  parent: LibraryFolder | null = null,
): { folder: LibraryFolder; parent: LibraryFolder | null }[] {
  return entries.flatMap((entry) =>
    entry.type === 'folder'
      ? [{ folder: entry, parent }, ...allFolders(entry.entries, entry)]
      : [],
  );
}

/** Where a playlist or a folder is: the folder, or null for the top level. Undefined if nowhere. */
export function folderOf(
  entries: readonly LibraryEntry[],
  id: string,
  parent: string | null = null,
): string | null | undefined {
  for (const entry of entries) {
    if (entryId(entry) === id) return parent;
    if (entry.type !== 'folder') continue;
    const inside = folderOf(entry.entries, id, entry.id);
    if (inside !== undefined) return inside;
  }
  return undefined;
}

function take(
  entries: readonly LibraryEntry[],
  id: string,
): { taken: LibraryEntry | null; rest: LibraryEntry[] } {
  let taken: LibraryEntry | null = null;
  const rest = entries.flatMap((entry): LibraryEntry[] => {
    if (taken) return [entry];
    if (entryId(entry) === id) {
      taken = entry;
      return [];
    }
    if (entry.type !== 'folder') return [entry];
    const inside = take(entry.entries, id);
    if (!inside.taken) return [entry];
    taken = inside.taken;
    return [{ ...entry, entries: inside.rest }];
  });
  return { taken, rest };
}

function withAt<T>(list: readonly T[], index: number, item: T): T[] {
  return [...list.slice(0, index), item, ...list.slice(index)];
}

function insert(
  entries: readonly LibraryEntry[],
  item: LibraryEntry,
  folder: string | null,
  before: string | null,
): LibraryEntry[] | null {
  if (folder === null) {
    const index = before === null ? entries.length : entries.findIndex((e) => entryId(e) === before);
    return index < 0 ? null : withAt(entries, index, item);
  }
  for (const [index, entry] of entries.entries()) {
    if (entry.type !== 'folder') continue;
    const inside = insert(entry.entries, item, entry.id === folder ? null : folder, before);
    if (!inside) continue;
    return [...entries.slice(0, index), { ...entry, entries: inside }, ...entries.slice(index + 1)];
  }
  return null;
}

/**
 * Puts a playlist or a folder into `folder`, or onto the top level for null, in front of `before`
 * or at the end. The same entries again if that is not possible.
 */
export function moveEntry(
  entries: LibraryEntry[],
  id: string,
  folder: string | null,
  before: string | null,
): LibraryEntry[] {
  if (before === id || folder === id) return entries;
  const { taken, rest } = take(entries, id);
  // A folder is not found in what is left when it would go into itself.
  return (taken && insert(rest, taken, folder, before)) ?? entries;
}

/** Without the playlist or the folder. What was in the folder stays where the folder was. */
export function removeEntry(entries: readonly LibraryEntry[], id: string): LibraryEntry[] {
  return entries.flatMap((entry): LibraryEntry[] => {
    if (entryId(entry) === id) return entry.type === 'folder' ? entry.entries : [];
    return entry.type === 'folder' ? [{ ...entry, entries: removeEntry(entry.entries, id) }] : [entry];
  });
}

export function renameEntry(
  entries: readonly LibraryEntry[],
  id: string,
  name: string,
): LibraryEntry[] {
  return entries.map((entry): LibraryEntry => {
    if (entryId(entry) === id) return { ...entry, name };
    return entry.type === 'folder'
      ? { ...entry, entries: renameEntry(entry.entries, id, name) }
      : entry;
  });
}

/** Changes what is known about a playlist, wherever the library shows it. */
export function changePlaylist(
  library: Library,
  uri: string,
  change: (card: PlaylistCard) => Partial<PlaylistCard>,
): Library {
  const inEntries = (entries: readonly LibraryEntry[]): LibraryEntry[] =>
    entries.map((entry) => {
      if (entry.type === 'folder') return { ...entry, entries: inEntries(entry.entries) };
      return entry.uri === uri ? ({ ...entry, ...change(entry) } satisfies LibraryPlaylist) : entry;
    });
  return {
    ...library,
    entries: inEntries(library.entries),
    pins: library.pins.map((pin) => (pin.uri === uri ? { ...pin, ...change(pin) } : pin)),
  };
}

/** Pins a playlist in front of `before`, or below the others. One that is pinned moves there. */
export function pinCard(
  pins: readonly PlaylistCard[],
  card: PlaylistCard,
  before: string | null,
): PlaylistCard[] {
  if (before === card.uri) return [...pins];
  const rest = pins.filter((pin) => pin.uri !== card.uri);
  const index = before === null ? -1 : rest.findIndex((pin) => pin.uri === before);
  return withAt(rest, index < 0 ? rest.length : index, card);
}
