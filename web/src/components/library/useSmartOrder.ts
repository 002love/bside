import { useCallback, useEffect, useMemo, useState } from 'react';
import { tell, tellTrouble } from '@/components/library/edit/notice';
import { inOrder } from '@/components/library/songEdits';
import { smartOrder } from '@/components/library/smartOrder';
import { usePlay } from '@/components/library/usePlay';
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

/** The smart order of a playlist: made here, played like that, and saved only if somebody wants it. */
export function useSmartOrder(uri: string, list: Songs): SmartOrder {
  const { isComplete, needAll, arrange } = list;
  const own = list.songs;
  const order = useNewOrder(uri);
  const { isFrom } = usePlay();
  const isOn = isFrom(uri);
  const [isDue, setIsDue] = useState(false);

  /** `null` for the order that the playlist has. */
  const follow = useCallback(
    (songs: readonly Song[] | null, options?: { keepsShuffle: boolean }) => {
      if (!isOn && (songs || !orderStart(uri))) return;
      playInOrder(uri, songs && songsToPlay(songs), options).catch(() =>
        tellTrouble('The player goes on in the order it had.'),
      );
    },
    [isOn, uri],
  );

  const unsaved = order && order.state !== 'saved' ? order.songs : null;
  const songs = useMemo(() => {
    if (!unsaved || !own) return own;
    // The rest of the list is on its way, but these were all of them not long ago.
    return isComplete ? inOrder(own as readonly Song[], idsOf(unsaved)) : unsaved;
  }, [unsaved, own, isComplete]);

  // To take an order back, all songs have to be there.
  const isMissing = (isDue || order !== null) && own !== null && !isComplete;
  useEffect(() => {
    if (isMissing) needAll();
  }, [isMissing, needAll]);

  // Songs came or went meanwhile, or the order was saved after all.
  useEffect(() => {
    if (order?.state !== 'new' || !own || !songs || !isComplete) return;
    const after = idsOf(order.songs);
    if (order.before && hasOrder(own, after)) {
      putOrder(uri, { state: 'saved', before: order.before, after });
      return;
    }
    if (hasOrder(songs, after)) return;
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
    if (order?.state !== 'new' || !own || !songs || !isComplete) return;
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
    } else if (order?.state === 'saved' && own && isComplete) {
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
