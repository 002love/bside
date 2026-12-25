import { useCallback, useEffect, useState } from 'react';
import { isAlbumList, libraryErrorOf, releasesUrl } from '@/lib/libraryApi';
import { fetchResource } from '@/lib/resourceCache';
import type { AlbumCard, LibraryErrorCode, ListPart, ReleaseGroup } from '@/types/library';

export interface Releases {
  /** What the page came with, until there is more than that. */
  albums: readonly AlbumCard[];
  error: LibraryErrorCode | null;
  retry: () => void;
}

/** Everything of one kind an artist released, a part after the other, once `isWanted`. */
export function useReleases(
  artistUri: string,
  group: ReleaseGroup,
  first: ListPart<AlbumCard>,
  isWanted: boolean,
): Releases {
  const [loaded, setLoaded] = useState<readonly AlbumCard[]>([]);
  // Where to go on. `null` when all of it is there.
  const [offset, setOffset] = useState<number | null>(0);
  const [error, setError] = useState<LibraryErrorCode | null>(null);

  const isLoading = isWanted && error === null && first.total > first.items.length;
  useEffect(() => {
    if (!isLoading || offset === null) return;
    const controller = new AbortController();
    fetchResource(releasesUrl(artistUri, group, offset), isAlbumList, controller.signal)
      .then((part) => {
        if (controller.signal.aborted) return;
        // New releases can move the others on, and then one comes twice.
        setLoaded((prev) => {
          const known = new Set(prev.map((album) => album.uri));
          return [...prev, ...part.items.filter((album) => !known.has(album.uri))];
        });
        const next = offset + part.items.length;
        setOffset(part.items.length === 0 || next >= part.total ? null : next);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(libraryErrorOf(err));
      });
    return () => controller.abort();
  }, [artistUri, group, offset, isLoading]);

  const retry = useCallback(() => setError(null), []);
  return { albums: loaded.length > first.items.length ? loaded : first.items, error, retry };
}
