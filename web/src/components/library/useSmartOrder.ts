import { useCallback, useEffect, useMemo, useState } from 'react';
import { tell, tellTrouble } from '@/components/library/edit/notice';
import { inOrder } from '@/components/library/songEdits';
import { putOrder, songsToPlay, useNewOrder } from '@/components/library/songOrders';
import { smartOrder } from '@/components/library/smartOrder';
import { usePlay } from '@/components/library/usePlay';
import type { Songs } from '@/components/library/useSongs';
import { playInOrder } from '@/lib/playerApi';
import type { Song } from '@/types/library';

type Rows = readonly (Song | null)[];

export interface SmartOrder {
  /** The songs as they are shown and played, which is what `list` has unless the order is new. */
  songs: Rows | null;
  /** `new` is not in the playlist yet, `saved` can still be undone. */
  state: 'none' | 'new' | 'saved';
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
  songs.every((song, place) => song === null || song.row_id === rowIds[place]);

/** The smart order of a playlist: made here, played like that, and saved only if somebody wants it. */
export function useSmartOrder(uri: string, list: Songs): SmartOrder {
  const { songs: own, isComplete, arrange } = list;
  const order = useNewOrder(uri);
  const { isFrom } = usePlay();
  const isOn = isFrom(uri);
  const [isDue, setIsDue] = useState(false);

  const follow = useCallback(
    (songs: readonly Song[]) => {
      if (!isOn) return;
      playInOrder(uri, songsToPlay(songs)).catch(() =>
        tellTrouble('The player goes on in the order it had.'),
      );
    },
    [isOn, uri],
  );

  const unsaved = order && !order.isSaved ? order.songs : null;
  const songs = useMemo(() => {
    if (!unsaved || !own) return own;
    // The rest of the list is on its way, but these were all of them not long ago.
    return isComplete ? inOrder(own as readonly Song[], idsOf(unsaved)).slice() : unsaved;
  }, [unsaved, own, isComplete]);

  // Songs came or went meanwhile.
  useEffect(() => {
    if (!unsaved || !songs || !isComplete || hasOrder(songs, idsOf(unsaved))) return;
    putOrder(uri, { isSaved: false, songs: songs as readonly Song[] });
    follow(songs as readonly Song[]);
  }, [uri, unsaved, songs, isComplete, follow]);

  const makeOrder = useCallback(() => {
    const before = own as readonly Song[];
    const after = smartOrder(before);
    if (after === before) {
      tell('These songs follow each other well already.');
      return;
    }
    putOrder(uri, { isSaved: false, songs: after });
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
    if (!unsaved || !own || !isComplete || !songs) return;
    const [before, after] = [idsOf(own), idsOf(songs)];
    putOrder(uri, { isSaved: true, before, after });
    void arrange(after).then((isSaved) => {
      if (isSaved) tell('Order saved.');
      else putOrder(uri, { isSaved: false, songs: unsaved });
    });
  };
  const undo = () => {
    putOrder(uri, null);
    if (!own) return;
    if (!order?.isSaved) {
      if (isComplete) follow(own as readonly Song[]);
      return;
    }
    void arrange(order.before).then((isBack) => {
      if (!isBack) putOrder(uri, order);
    });
    if (isComplete) follow(inOrder(own as readonly Song[], order.before));
  };

  const isStillSaved = order?.isSaved === true && own !== null && hasOrder(own, order.after);
  return {
    songs,
    state: unsaved ? 'new' : isStillSaved ? 'saved' : 'none',
    isWaiting: (isDue || unsaved !== null) && !isComplete,
    reorder: () => setIsDue(true),
    save,
    undo,
  };
}
