import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useAnswer } from '@/components/library/useAnswer';
import { isSearchResults, libraryErrorOf, retryAfterOf, searchUrl } from '@/lib/libraryApi';
import { cachedResource, fetchResource } from '@/lib/resourceCache';
import type { LibraryErrorCode, ListPart, SearchKind, SearchResults } from '@/types/library';

/** What the words above the results choose. Friends are known here, Spotify is not asked for them. */
export type SearchView = SearchKind | 'friends' | 'podcasts';
export type ResultList = Exclude<SearchKind, 'all'>;

/** Whoever types on gets one answer for the word and not one for every letter. */
const SETTLE_MS = 250;
/** Of each kind while searching for everything, and at once of a kind alone. */
const FEW = 10;
const MANY = 50;
/** Spotify finds nothing beyond this. */
const LAST_OFFSET = 1000 - MANY;

/** `text` a moment after its last letter. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  // An empty field is empty at once, and the next search does not start with the last results.
  if (text === '' && settled !== '') setSettled('');
  useEffect(() => {
    if (text === settled) return;
    const timer = window.setTimeout(() => setSettled(text), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [text, settled]);
  return text === '' ? '' : settled;
}

interface Shown {
  account: string | null;
  text: string;
  kind: SearchKind;
  results: SearchResults;
}

export interface SearchAnswer {
  /** What Spotify was asked for. A moment behind what is typed. */
  text: string;
  /** The results to show. They are of an earlier text while the ones for `text` are on their way. */
  results: SearchResults | null;
  /** What `results` were found for. */
  resultsText: string;
  /** `results` are the ones for `text`, and all of what was asked for. */
  isCurrent: boolean;
  error: LibraryErrorCode | null;
  retryAfterSecs?: number;
  retry: () => void;
}

/** Searches for what is typed. The results of one text stay until the ones of the next are there. */
export function useSearch(typed: string, view: SearchView): SearchAnswer {
  const { selfUri } = useLibraryNav();
  const text = useSettled(typed.trim().replace(/\s+/g, ' '));
  const kind = view === 'friends' || view === 'podcasts' ? null : view;
  const url =
    text === '' || kind === null ? null : searchUrl(text, kind, 0, kind === 'all' ? FEW : MANY);
  const answer = useAnswer(url, isSearchResults);

  const [shown, setShown] = useState<Shown | null>(null);
  if (text === '') {
    if (shown) setShown(null);
  } else if (
    kind !== null &&
    answer.data &&
    (shown?.results !== answer.data || shown.text !== text || shown.kind !== kind)
  ) {
    setShown({ account: selfUri, text, kind, results: answer.data });
  }

  // Everything has the first few of each kind, so it can stand in for one of them.
  const canStay = shown?.account === selfUri && (shown.kind === kind || shown.kind === 'all');
  const everything =
    text === '' ? null : cachedResource(searchUrl(text, 'all', 0, FEW), isSearchResults);
  const forText = answer.data ?? (kind === 'all' ? null : everything);
  const results = forText ?? (canStay ? shown.results : null);
  return {
    text,
    results: answer.error === null ? results : null,
    resultsText: forText || !canStay ? text : shown.text,
    isCurrent: answer.data !== null,
    error: answer.error,
    retryAfterSecs: answer.retryAfterSecs,
    retry: answer.retry,
  };
}

interface Parts<T> {
  key: string;
  parts: ListPart<T>[];
  hasFailed: boolean;
  error?: LibraryErrorCode;
  retryAfterSecs?: number;
}

export interface MoreResults<T> {
  items: T[];
  /** There is more, and nobody is waiting for it to be tried again. */
  canLoad: boolean;
  load: () => void;
  hasFailed: boolean;
  error?: LibraryErrorCode;
  retryAfterSecs?: number;
}

/** Everything of one kind, part by part. `first` is the part that `useSearch` has. */
export function useMoreResults<K extends ResultList>(
  text: string,
  kind: K,
  first: SearchResults[K],
  isCurrent: boolean,
): MoreResults<SearchResults[K]['items'][number]> {
  type Item = SearchResults[K]['items'][number];
  const { selfUri } = useLibraryNav();
  const key = `${selfUri ?? ''} ${kind} ${text}`;
  const [known, setKnown] = useState<Parts<Item>>({ key, parts: [], hasFailed: false });
  const [wanted, setWanted] = useState<string | null>(null);
  const own = known.key === key ? known : null;
  const parts = useMemo(() => own?.parts ?? [], [own]);
  const hasFailed = own?.hasFailed ?? false;
  const error = own?.error;
  const retryAfterSecs = own?.retryAfterSecs;

  const offset = (parts.length + 1) * MANY;
  const lastPart = parts.at(-1) ?? first;
  const hasMore =
    isCurrent && lastPart.items.length > 0 && offset < lastPart.total && offset <= LAST_OFFSET;
  const url = hasMore ? searchUrl(text, kind, offset, MANY) : null;

  const isWanted = url !== null && wanted === `${key} ${url}`;
  useEffect(() => {
    if (!isWanted || url === null) return;
    const controller = new AbortController();
    const change = (next: (parts: ListPart<Item>[]) => Omit<Parts<Item>, 'key'>) => {
      if (controller.signal.aborted) return;
      setWanted(null);
      setKnown((prev) => ({ key, ...next(prev.key === key ? prev.parts : []) }));
    };
    fetchResource(url, isSearchResults, controller.signal)
      .then((results) => {
        const part = results[kind] as ListPart<Item>;
        change((prev) => ({ parts: [...prev, part], hasFailed: false }));
      })
      .catch((err: unknown) => {
        const code = libraryErrorOf(err);
        const retryAfter = code === 'busy' ? retryAfterOf(err) : undefined;
        change((prev) => ({
          parts: prev,
          hasFailed: true,
          error: code,
          retryAfterSecs: retryAfter,
        }));
      });
    return () => controller.abort();
  }, [isWanted, url, key, kind]);

  const load = useCallback(() => {
    if (url === null) return;
    setKnown((prev) =>
      prev.key === key && prev.hasFailed
        ? { key, parts: prev.parts, hasFailed: false }
        : prev,
    );
    setWanted(`${key} ${url}`);
  }, [key, url]);

  const items = useMemo(() => {
    // Spotify repeats itself from one part to the next.
    const byUri = new Map<string, Item>();
    for (const item of [first, ...parts].flatMap((part) => part.items as Item[])) {
      if (!byUri.has(item.uri)) byUri.set(item.uri, item);
    }
    return [...byUri.values()];
  }, [first, parts]);

  return {
    items,
    canLoad: hasMore && !isWanted && !hasFailed,
    load,
    hasFailed,
    error,
    retryAfterSecs,
  };
}
