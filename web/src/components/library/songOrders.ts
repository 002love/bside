import { useSyncExternalStore } from 'react';
import type { Song } from '@/types/library';

/*
 * Playlists that were put into a smart order here. Until somebody saves it, the order is only in this
 * window: the playlist is shown and played like that, and is as it was after the window was closed.
 */

export type NewOrder =
  | { isSaved: false; songs: readonly Song[] }
  /** The playlist has it now. `before` is for whoever wants the old one back. */
  | { isSaved: true; before: readonly string[]; after: readonly string[] };

const orders = new Map<string, NewOrder>();
const listeners = new Set<() => void>();

export function putOrder(uri: string, order: NewOrder | null): void {
  if (order) orders.set(uri, order);
  else orders.delete(uri);
  for (const listener of [...listeners]) listener();
}

/** Forgets all of them, e.g. when another account signs in. */
export function clearSongOrders(): void {
  orders.clear();
  for (const listener of [...listeners]) listener();
}

export const orderOf = (uri: string): NewOrder | null => orders.get(uri) ?? null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useNewOrder = (uri: string): NewOrder | null =>
  useSyncExternalStore(subscribe, () => orderOf(uri));

/** What the player is told about the order. */
export const songsToPlay = (songs: readonly Song[]): string[] =>
  songs.filter((song) => song.playable).map((song) => song.uri);

/** How the songs of a playlist follow each other, if that is not as the playlist has them. */
export function unsavedOrder(uri: string): string[] | undefined {
  const order = orderOf(uri);
  return order && !order.isSaved ? songsToPlay(order.songs) : undefined;
}
