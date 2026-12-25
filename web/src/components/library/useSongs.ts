import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import {
  createPartLoader,
  joinParts,
  orderMark,
  partsOf,
  type PartLoader,
} from '@/components/library/songParts';
import { useAnswer, type Answer } from '@/components/library/useAnswer';
import { isSongList, playlistSongsUrl } from '@/lib/libraryApi';
import { fetchResource } from '@/lib/resourceCache';
import type { Song } from '@/types/library';

export interface Songs extends Pick<Answer<unknown>, 'isLoading' | 'error' | 'retry'> {
  /** As long as the list is, `null` for what is not loaded. `null` before the first answer. */
  songs: readonly (Song | null)[] | null;
  isComplete: boolean;
  /** Loads the songs from `start` up to `end`, unless they are there. */
  need: (start: number, end: number) => void;
  needAll: () => void;
}

interface Part {
  songs: Song[];
  /** The order the list had when the part was loaded. */
  mark: string | null;
}

interface Loaded {
  owner: string;
  parts: ReadonlyMap<number, Part>;
}

const NOTHING: ReadonlyMap<number, Part> = new Map();

/**
 * The songs of a playlist or of Liked Songs. The first part is kept current; the others are loaded
 * as they are needed, and again when the first one shows that the order has changed.
 */
export function useSongs(uri: string): Songs {
  const { selfUri } = useLibraryNav();
  const first = useAnswer(playlistSongsUrl(uri, 0), isSongList);
  const owner = `${selfUri ?? ''} ${uri}`;
  const [loaded, setLoaded] = useState<Loaded>({ owner, parts: NOTHING });
  const parts = loaded.owner === owner ? loaded.parts : NOTHING;
  const loader = useRef<PartLoader | null>(null);

  const mark = useMemo(() => (first.data ? orderMark(first.data) : null), [first.data]);
  const currentMark = useRef(mark);
  useEffect(() => {
    currentMark.current = mark;
  }, [mark]);

  useEffect(() => {
    const own = createPartLoader({
      load: (offset, signal) => fetchResource(playlistSongsUrl(uri, offset), isSongList, signal),
      onPart: (offset, songs) =>
        setLoaded((prev) => ({
          owner,
          parts: new Map(prev.owner === owner ? prev.parts : NOTHING).set(offset, {
            songs,
            mark: currentMark.current,
          }),
        })),
    });
    loader.current = own;
    return () => own.stop();
  }, [owner, uri]);

  const total = first.data?.total ?? 0;
  useEffect(() => {
    if (mark === null) return;
    const old = [...parts].filter(([offset, part]) => part.mark !== mark && offset < total);
    if (old.length > 0) loader.current?.want(old.map(([offset]) => offset));
  }, [mark, parts, total]);

  const songs = useMemo(() => {
    if (!first.data) return null;
    const known = new Map<number, readonly Song[]>();
    for (const [offset, part] of parts) known.set(offset, part.songs);
    return joinParts(known.set(0, first.data.items), first.data.total);
  }, [first.data, parts]);

  const need = useCallback(
    (start: number, end: number) =>
      loader.current?.want(
        partsOf(start, end, total).filter((offset) => offset > 0 && !parts.has(offset)),
      ),
    [parts, total],
  );
  const needAll = useCallback(() => need(0, total), [need, total]);

  return {
    songs,
    isComplete: songs !== null && !partsOf(0, total, total).some((o) => o > 0 && !parts.has(o)),
    need,
    needAll,
    isLoading: first.isLoading,
    error: first.error,
    retry: first.retry,
  };
}
