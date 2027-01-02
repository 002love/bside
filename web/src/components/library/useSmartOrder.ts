import { useCallback, useEffect, useMemo, useState } from 'react';
import { tell, tellTrouble } from '@/components/library/edit/notice';
import { inOrder } from '@/components/library/songEdits';
import { smartOrder } from '@/components/library/smartOrder';
import { usePlayActions } from '@/components/library/usePlay';
import type { Songs } from '@/components/library/useSongs';
import { playInOrder } from '@/lib/playerApi';
import { finishOrder, orderStart, putOrder, songsToPlay, useNewOrder, type NewOrder } from '@/lib/songOrders';
import type { Song } from '@/types/library';

type Rows = readonly (Song | null)[];

export interface SmartOrder {
  /** The songs as they are shown and played, which is what the playlist has unless this is new. */
  songs: Rows | null;
  /** `new` is only here, `saved` can still be undone. */
  state: 'none' | NewOrder['state'];
  /** Not all songs are there that are to be put into an order. */
  isWaiting: boolean;
  reorder: () => void;
  save: () => void;
  undo: () => void;
}

const idsOf = (songs: Rows): string[] => songs.map((song) => song?.row_id ?? '');
/** What is not loaded yet can be anything. */
const hasOrder = (songs: Rows, rowIds: readonly string[]) =>
  songs.length === rowIds.length &&
  songs.every((song, place) => song === null || (song.row_id ?? '') === rowIds[place]);

/**
 * Per-row keys for an unsaved preview. Uses Spotify's `row_id` when present, falling back to
 * URI + occurrence index so read-only playlists without item ids still keep their smart order.
 */
function previewKeys(songs: Rows): (string | null)[] {
  const seen = new Map<string, number>();
  return songs.map((song) => {
    if (!song) return null;
    if (song.row_id) return `id:${song.row_id}`;
    const copy = seen.get(song.uri) ?? 0;
    seen.set(song.uri, copy + 1);
    return `uri:${song.uri}#${copy}`;
  });
}

function orderPreview(songs: readonly Song[], target: readonly Song[]): readonly Song[] {
  const targetKeys = previewKeys(target);
  const places = new Map<string, number>();
  targetKeys.forEach((key, place) => {
    if (key !== null) places.set(key, place);
  });
  const keys = previewKeys(songs);
  return songs
    .map((song, index) => ({ song, place: places.get(keys[index]!) ?? targetKeys.length }))
    .sort((a, b) => a.place - b.place)
    .map(({ song }) => song);
}

function hasPreviewOrder(songs: Rows, target: readonly Song[]): boolean {
  if (songs.length !== target.length) return false;
  const expected = previewKeys(target);
  const actual = previewKeys(songs);
  return actual.every((key, place) => key === null || key === expected[place]);
}

/** The smart order of a playlist: made here, played like that, and saved only if somebody wants it. */
export function useSmartOrder(uri: string, list: Songs, canSave: boolean): SmartOrder {
  const { isComplete, needAll, arrange } = list;
  const own = list.songs;
  const order = useNewOrder(uri);
  const { isFromNow } = usePlayActions();
  const [isDue, setIsDue] = useState(false);

  /** `null` for the order that the playlist has. */
  const follow = useCallback(
    (songs: readonly Song[] | null, options?: { keepsShuffle: boolean }) => {
      if (!isFromNow(uri) && (songs || !orderStart(uri))) return;
      playInOrder(uri, songs && songsToPlay(songs), options).catch(() =>
        tellTrouble('The player goes on in the order it had.'),
      );
    },
    [isFromNow, uri],
  );

  const unsaved = order && order.state !== 'saved' ? order.songs : null;
  const songs = useMemo(() => {
    if (!unsaved || !own) return own;
    // The rest of the list is on its way, but these were all of them not long ago.
    return isComplete ? orderPreview(own as readonly Song[], unsaved) : unsaved;
  }, [unsaved, own, isComplete]);

  // To take an order back, all songs have to be there.
  const isMissing = (isDue || order !== null) && own !== null && !isComplete;
  useEffect(() => {
    if (isMissing) needAll();
  }, [isMissing, needAll]);

  // Songs came or went meanwhile, or the order was saved after all.
  useEffect(() => {
    if (order?.state !== 'new' || !own || !songs || !isComplete) return;
    if (order.before) {
      const after = idsOf(order.songs);
      if (hasOrder(own, after)) {
        putOrder(uri, { state: 'saved', before: order.before, after });
        return;
      }
    }
    if (hasPreviewOrder(songs, order.songs)) return;
    putOrder(uri, { state: 'new', songs: songs as readonly Song[] });
    follow(songs as readonly Song[], { keepsShuffle: true });
  }, [uri, order, own, songs, isComplete, follow]);

  const makeOrder = useCallback(() => {
    const before = own as readonly Song[];
    const after = smartOrder(before);
    if (after === before) {
      tell('These songs follow each other well already.');
      return;
    }
    putOrder(uri, { state: 'new', songs: after });
    follow(after);
  }, [uri, own, follow]);
  useEffect(() => {
    if (!isDue || !isComplete) return;
    // With thousands of songs it takes a moment, and the page answers the press before that.
    const timer = window.setTimeout(() => {
      setIsDue(false);
      makeOrder();
    });
    return () => window.clearTimeout(timer);
  }, [isDue, isComplete, makeOrder]);

  const save = () => {
    if (!canSave || order?.state !== 'new' || !own || !songs || !isComplete) return;
    const [before, after] = [idsOf(own), idsOf(songs)];
    const pending = { state: 'saving', songs: songs as readonly Song[] } as const;
    putOrder(uri, pending);
    // The player hears of it from the server.
    void arrange(before, after).then((result) => {
      const done: NewOrder = result === 'saved'
        ? { state: 'saved', before, after }
        : { state: 'new', songs: pending.songs, before: result === 'unknown' ? before : undefined };
      if (finishOrder(uri, pending, done) && result === 'saved') tell('Order saved.');
    });
  };
  const undo = () => {
    if (order?.state === 'new') {
      // Discard the preview immediately. If its save reply was lost, keep Undo reorder
      // available in case the next read confirms Spotify actually saved it.
      putOrder(uri, order.before
        ? { state: 'saved', before: order.before, after: idsOf(order.songs) }
        : null);
      follow(null);
    } else if (canSave && order?.state === 'saved' && own && isComplete) {
      const { before } = order;
      const pending = { state: 'undoing', songs: inOrder(own as readonly Song[], before) } as const;
      putOrder(uri, pending);
      void arrange(order.after, before).then((result) =>
        finishOrder(uri, pending, result === 'saved' ? null : order),
      );
    }
  };

  const isGone = order?.state === 'saved' && !(own && hasOrder(own, order.after));
  return {
    songs,
    state: order && !isGone ? order.state : 'none',
    isWaiting: (isDue || unsaved !== null) && !isComplete,
    reorder: () => setIsDue(true),
    save,
    undo,
  };
}
