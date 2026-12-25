import { useSyncExternalStore } from 'react';
import type { LibraryItem } from '@/components/library/LibraryItems';
import { allPlaylists, libraryUri } from '@/lib/libraryApi';
import type { ContextSummary } from '@/types/api';

export type LibraryOrder = 'played' | 'added' | 'name' | 'own';

export const LIBRARY_ORDERS: readonly { value: LibraryOrder; label: string }[] = [
  { value: 'played', label: 'Last played' },
  { value: 'added', label: 'Recently added' },
  { value: 'name', label: 'Name' },
  { value: 'own', label: 'Your order' },
];

/** When something was played last, by its address in the library. */
export type PlayedAt = ReadonlyMap<string, number>;

export function playedAtOf(contexts: readonly ContextSummary[], selfUri: string | null): PlayedAt {
  const playedAt = new Map<string, number>();
  for (const context of contexts) {
    if (!context.context_uri) continue;
    const uri = libraryUri(context.context_uri, selfUri);
    playedAt.set(uri, Math.max(playedAt.get(uri) ?? 0, context.last_seen_ms));
  }
  return playedAt;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** A folder counts as played or added when the last of its playlists was. An empty one is on top. */
function timeOf(item: LibraryItem, order: 'played' | 'added', playedAt: PlayedAt): number {
  if (item.type === 'folder') {
    const playlists = allPlaylists(item.folder.entries);
    // Just made, and nobody would find it at the end.
    if (playlists.length === 0) return Infinity;
    const times = playlists.map((playlist) =>
      order === 'played' ? playedAt.get(playlist.uri) : playlist.added_at_ms,
    );
    return Math.max(0, ...times.map((time) => time ?? 0));
  }
  return (order === 'played' ? playedAt.get(item.key) : item.addedAtMs) ?? 0;
}

/** `items` come as the library has them. What the chosen order knows nothing about stays so, at the end. */
export function inOrder(
  items: readonly LibraryItem[],
  order: LibraryOrder,
  playedAt: PlayedAt,
): LibraryItem[] {
  if (order === 'own') return [...items];
  if (order === 'name') return [...items].sort((a, b) => names.compare(a.name, b.name));
  return items
    .map((item) => ({ item, time: timeOf(item, order, playedAt) }))
    .sort((a, b) => (a.time === b.time ? 0 : b.time - a.time))
    .map(({ item }) => item);
}

const STORAGE_KEY = 'bside:library-order';

export function readLibraryOrder(saved: string | null): LibraryOrder {
  // Its name from before the arrangement was bside's own.
  if (saved === 'spotify') return 'own';
  return LIBRARY_ORDERS.find(({ value }) => value === saved)?.value ?? 'played';
}

/** The choice stands in the title bar and the tiles below it, so both listen to one place. */
let current: LibraryOrder | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getOrder(): LibraryOrder {
  if (current === null) {
    try {
      current = readLibraryOrder(window.localStorage.getItem(STORAGE_KEY));
    } catch {
      current = readLibraryOrder(null);
    }
  }
  return current;
}

export function setLibraryOrder(order: LibraryOrder): void {
  current = order;
  try {
    window.localStorage.setItem(STORAGE_KEY, order);
  } catch {
    // Ignore storage errors (private mode / restricted webviews).
  }
  for (const listener of listeners) listener();
}

/** The order of the library. Remembered on this computer. */
export const useLibraryOrder = (): LibraryOrder => useSyncExternalStore(subscribe, getOrder);
