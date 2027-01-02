import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { tellProblem } from '@/components/library/edit/notice';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useLibraryRefreshTick } from '@/components/library/libraryContexts';
import { playlistLengths } from '@/components/library/playlistLength';
import type { SongEdit } from '@/components/library/songEdits';
import { createPartLoader, partsOf, type PartLoader } from '@/components/library/songParts';
import {
  dropEdit,
  finishEdit,
  NO_READINGS,
  putEdit,
  readFirst,
  readPart,
  songsOf,
  untunedParts,
  type Readings,
} from '@/components/library/songReadings';
import type { Answer } from '@/components/library/useAnswer';
import { useAsking } from '@/components/library/useAsking';
import { isSongList, libraryErrorOf, playlistSongsUrl } from '@/lib/libraryApi';
import { arrangeSongs, moveSong, removeSong } from '@/lib/libraryEdits';
import {
  cachedResource,
  fetchResource,
  forgetResource,
  loadResource,
  restoredTimes,
  subscribeResources,
  touchedTimes,
} from '@/lib/resourceCache';
import { showLikedSongs } from '@/lib/savedSongs';
import { LIKED_SONGS_URI, type LibraryErrorCode, type Song } from '@/types/library';

type EditResult = 'saved' | 'refused' | 'unknown';

export interface Songs extends Pick<Answer<unknown>, 'isLoading' | 'error' | 'retry'> {
  /** As long as the list is, `null` for what is not loaded. `null` before the first answer. */
  songs: readonly (Song | null)[] | null;
  isComplete: boolean;
  durationMs: number | null;
  /** Loads the songs from `start` up to `end`, unless they are there. */
  need: (start: number, end: number) => void;
  needAll: () => void;
  /** Takes one row out of the playlist. Shows at once, and says so itself if it is refused. */
  remove: (song: Song) => void;
  /**
   * Puts a row in front of another one, or to the end. With `mayGoOn` the same row may move on in a
   * moment, and Spotify only hears where it ends up.
   */
  move: (rowId: string, beforeRowId: string | null, mayGoOn: boolean) => void;
  /** Puts all rows into this order. Shows at once, and says so itself if it is refused. */
  arrange: (expected: readonly string[], rowIds: readonly string[]) => Promise<EditResult>;
}

interface Held extends Readings {
  owner: string;
  /** Which answers of an earlier visit it could begin with. */
  restored: number;
  error: LibraryErrorCode | null;
}

/** What was read on an earlier visit. It may be old, so it counts as read before every change. */
const EARLIER = -1;

function begin(owner: string, url: string): Held {
  const first = cachedResource(url, isSongList);
  const readings = first ? readFirst(NO_READINGS, first, EARLIER) : NO_READINGS;
  return { ...readings, owner, restored: restoredTimes(), error: null };
}

/** By then the server asks Spotify again for a tempo and key that did not come. */
const TUNINGS_LATER_MS = 20_000;

/** After so long without another key, a row has arrived. */
const ARRIVED_MS = 450;

/** A row that is moved with the keyboard, until it has arrived. */
interface Underway {
  id: number;
  rowId: string;
  timer: number;
  /** Tells Spotify where it is now. */
  arrive: () => void;
}

let lastEdit = 0;

/**
 * The songs of a playlist or of Liked Songs. The first part is kept current; the others are loaded
 * as they are needed, and again when the list was changed.
 */
export function useSongs(uri: string): Songs {
  const { selfUri } = useLibraryNav();
  const refreshTick = useLibraryRefreshTick();
  const url = playlistSongsUrl(uri, 0);
  const owner = `${selfUri ?? ''} ${uri}`;
  const touched = useSyncExternalStore(subscribeResources, () => touchedTimes(url));
  const restored = useSyncExternalStore(subscribeResources, restoredTimes);
  const [attempt, setAttempt] = useState(0);

  const [latest, setHeld] = useState(() => begin(owner, url));
  let held = latest;
  if (held.owner !== owner || (held.restored !== restored && !held.shown)) {
    held = begin(owner, url);
    setHeld(held);
  }
  const update = useCallback(
    (change: (held: Readings) => Partial<Held>) =>
      setHeld((prev) => (prev.owner === owner ? { ...prev, ...change(prev) } : prev)),
    [owner],
  );

  const ask = useCallback(
    (signal: AbortSignal) =>
      loadResource(url, isSongList, signal).then(
        (first) => {
          if (signal.aborted) return;
          update((state) => ({ ...readFirst(state, first, touched), error: null }));
        },
        (err: unknown) => {
          if (signal.aborted) return;
          const error = libraryErrorOf(err);
          // What was deleted does not stay on the page.
          const isGone = error === 'not_found';
          if (isGone) forgetResource(url);
          update((state) =>
            isGone ? { ...NO_READINGS, error } : { error: state.shown ? null : error },
          );
        },
      ),
    // Another attempt asks the same anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [url, update, touched, attempt],
  );
  useAsking(ask, refreshTick);

  // Where the parts start that somebody wanted to see, the last wish at the end.
  const wanted = useRef<{ owner: string; offsets: Set<number> }>({ owner, offsets: new Set() });
  const loader = useRef<PartLoader | null>(null);
  const reading = held.next ?? held.shown;
  const readingId = reading?.id ?? null;
  useEffect(() => {
    if (readingId === null) return;
    const own = createPartLoader({
      load: (offset, signal) => fetchResource(playlistSongsUrl(uri, offset), isSongList, signal),
      onPart: (offset, songs) => update((state) => readPart(state, readingId, offset, songs)),
    });
    loader.current = own;
    return () => own.stop();
  }, [readingId, update, uri]);

  const loadWanted = useCallback(() => {
    if (!reading || wanted.current.owner !== owner) return;
    const isMissing = (offset: number) =>
      offset < reading.first.total && !reading.parts.has(offset);
    // The newest wish first: that is where the reader is now.
    loader.current?.want([...wanted.current.offsets].filter(isMissing).reverse());
  }, [reading, owner]);
  useEffect(loadWanted, [loadWanted]);

  // Once for the same parts: there are songs that Spotify knows nothing about.
  const untuned = useMemo(() => (reading ? untunedParts(reading).join() : ''), [reading]);
  useEffect(() => {
    if (untuned === '') return;
    const readAgain = () => loader.current?.want(untuned.split(',').map(Number));
    const timer = window.setTimeout(readAgain, TUNINGS_LATER_MS);
    return () => window.clearTimeout(timer);
  }, [untuned, readingId]);

  const songs = useMemo(
    () => songsOf({ shown: held.shown, next: null, edits: held.edits }),
    [held.shown, held.edits],
  );
  const isCurrent = held.shown?.touched === touched;
  useLayoutEffect(() => {
    if (uri === LIKED_SONGS_URI && songs) return showLikedSongs(songs, isCurrent);
  }, [uri, songs, isCurrent]);

  const total = held.shown?.first.total ?? 0;
  const shift = held.edits.length;
  const need = useCallback(
    (start: number, end: number) => {
      if (wanted.current.owner !== owner) wanted.current = { owner, offsets: new Set() };
      // Every change that is only shown can have moved a row by one.
      const offsets = partsOf(start - shift, end + shift, total).filter((offset) => offset > 0);
      for (const offset of offsets.reverse()) {
        wanted.current.offsets.delete(offset);
        wanted.current.offsets.add(offset);
      }
      loadWanted();
    },
    [owner, total, shift, loadWanted],
  );
  const needAll = useCallback(() => need(0, total), [need, total]);

  const send = useCallback(
    (id: number, change: Promise<void>): Promise<EditResult> =>
      change.then(
        () => {
          update((state) => finishEdit(state, id, touchedTimes(url)));
          return 'saved';
        },
        (err: unknown) => {
          update((state) => dropEdit(state, id));
          tellProblem(err);
          return libraryErrorOf(err) === 'invalid_input' ? 'refused' : 'unknown';
        },
      ),
    [update, url],
  );
  const underway = useRef<Underway | null>(null);
  useEffect(() => () => underway.current?.arrive(), [owner]);

  const remove = useCallback(
    (song: Song) => {
      underway.current?.arrive();
      const id = (lastEdit += 1);
      const edit: SongEdit = { kind: 'remove', songUri: song.uri, rowId: song.row_id };
      update((state) => putEdit(state, id, edit));
      void send(id, removeSong(uri, song.uri, song.row_id));
    },
    [update, send, uri],
  );
  const move = useCallback(
    (rowId: string, beforeRowId: string | null, mayGoOn: boolean) => {
      if (underway.current?.rowId !== rowId) underway.current?.arrive();
      window.clearTimeout(underway.current?.timer);
      const id = underway.current?.id ?? (lastEdit += 1);
      update((state) => putEdit(state, id, { kind: 'move', rowId, beforeRowId }));
      const arrive = () => {
        window.clearTimeout(underway.current?.timer);
        underway.current = null;
        void send(id, moveSong(uri, rowId, beforeRowId));
      };
      if (mayGoOn) {
        const timer = window.setTimeout(arrive, ARRIVED_MS);
        underway.current = { id, rowId, arrive, timer };
      } else arrive();
    },
    [update, send, uri],
  );
  const arrange = useCallback(
    (expected: readonly string[], rowIds: readonly string[]) => {
      underway.current?.arrive();
      const id = (lastEdit += 1);
      update((state) => putEdit(state, id, { kind: 'arrange', rowIds }));
      return send(id, arrangeSongs(uri, expected, rowIds));
    },
    [update, send, uri],
  );
  const retry = useCallback(() => {
    update(() => ({ error: null }));
    setAttempt((n) => n + 1);
  }, [update]);

  const isComplete =
    held.shown !== null &&
    !partsOf(0, total, total).some((offset) => offset > 0 && !held.shown?.parts.has(offset));
  const durationMs = useMemo(() => {
    if (!isComplete || !songs) return null;
    let ms = 0;
    for (const song of songs) {
      if (!song || !(song.duration_ms > 0)) return null;
      ms += song.duration_ms;
    }
    return ms;
  }, [isComplete, songs]);
  useEffect(() => {
    if (!held.shown || !isCurrent || shift || !isComplete) return;
    if (durationMs === null) playlistLengths.delete(held.shown.first);
    else playlistLengths.set(held.shown.first, { ms: durationMs, touched });
  }, [held.shown, isCurrent, shift, isComplete, durationMs, touched]);

  return {
    songs,
    isComplete,
    durationMs,
    need,
    needAll,
    remove,
    move,
    arrange,
    isLoading: held.shown === null && held.error === null,
    error: held.error,
    retry,
  };
}
