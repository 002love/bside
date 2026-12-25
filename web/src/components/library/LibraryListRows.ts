import { entryItems, type LibraryItem } from '@/components/library/LibraryItems';
import type { PlaylistCard } from '@/types/library';

/** Something in the library as a row of the list on phones. */
export interface ListRow {
  /** Where it is in the list. A playlist can be in several folders. */
  key: string;
  item: LibraryItem | { type: 'liked' } | { type: 'dj' };
  /** How many folders it is in. */
  depth: number;
  isPinned: boolean;
  /** Only for folders. */
  isOpen?: boolean;
}

/**
 * The library from top to bottom, as a phone shows it: there is no panel beside the page, so the
 * list has the pins on top and folders that open in place. `sort` puts one level in order.
 */
export function listRows({
  items,
  pins,
  openFolders,
  hasLiked,
  sort,
}: {
  items: readonly LibraryItem[];
  pins: readonly PlaylistCard[];
  openFolders: ReadonlySet<string>;
  /** With Liked Songs and the DJ. */
  hasLiked: boolean;
  sort: (items: readonly LibraryItem[]) => LibraryItem[];
}): ListRow[] {
  const rowsOf = (level: readonly LibraryItem[], parentKey: string, depth: number): ListRow[] =>
    sort(level).flatMap((item): ListRow[] => {
      const key = `${parentKey}/${item.key}`;
      if (item.type !== 'folder') return [{ key, item, depth, isPinned: false }];
      const isOpen = openFolders.has(item.folder.id);
      const row: ListRow = { key, item, depth, isPinned: false, isOpen };
      return isOpen ? [row, ...rowsOf(entryItems(item.folder.entries), key, depth + 1)] : [row];
    });
  const onTop = new Set(pins.map(({ uri }) => uri));
  const pinned = entryItems(pins.map((card) => ({ ...card, type: 'playlist' })));
  return [
    ...(hasLiked
      ? (['liked', 'dj'] as const).map((type) => ({
          key: type,
          item: { type },
          depth: 0,
          isPinned: false,
        }))
      : []),
    ...pinned.map((item) => ({ key: `pin/${item.key}`, item, depth: 0, isPinned: true })),
    ...rowsOf(
      items.filter(({ key }) => !onTop.has(key)),
      '',
      0,
    ),
  ];
}
