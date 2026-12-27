import { useSyncExternalStore } from 'react';
import type { Song } from '@/types/library';

/*
 * Playlists that were put into a smart order here. Until somebody saves it, the order is only in this
 * window: the playlist shows and plays like that, and is as it was after the window was closed.
 */

export type NewOrder =
  | { state: 'new' | 'saving'; songs: readonly Song[] }
  /** The playlist has it now. `before` is for whoever wants the old one back. */
  | { state: 'saved'; before: readonly string[]; after: readonly string[] }
  /** The old order is on its way back into the playlist. */
  | { state: 'undoing'; songs: readonly Song[] };

const orders = new Map<string, NewOrder>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

export function putOrder(uri: string, order: NewOrder | null): void {
  if (order) orders.set(uri, order);
  else orders.delete(uri);
  notify();
}

/** Forgets all of them, e.g. when another account signs in. */
export function clearSongOrders(): void {
  orders.clear();
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useNewOrder = (uri: string): NewOrder | null =>
  useSyncExternalStore(subscribe, () => orders.get(uri) ?? null);

/** What the player is told about an order. */
export const songsToPlay = (songs: readonly Song[]): string[] =>
  songs.filter((song) => song.playable).map((song) => song.uri);

/** How the songs of a playlist follow each other here, if the playlist does not have it like that. */
export function unsavedOrder(uri: string): string[] | null {
  const order = orders.get(uri);
  return order && order.state !== 'saved' ? songsToPlay(order.songs) : null;
}
