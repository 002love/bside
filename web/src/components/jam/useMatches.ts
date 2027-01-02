import { useSyncExternalStore } from 'react';

interface QueryStore {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => boolean;
}

const NOOP_SUBSCRIBE = () => () => {};
const FALSE_SNAPSHOT = () => false;

const EMPTY_STORE: QueryStore = {
  subscribe: NOOP_SUBSCRIBE,
  getSnapshot: FALSE_SNAPSHOT,
};

let cachedMatchMedia: typeof window.matchMedia | undefined;
const stores = new Map<string, QueryStore>();

function getStore(query: string): QueryStore {
  const matchMedia = typeof window !== 'undefined' ? window.matchMedia : undefined;
  if (matchMedia !== cachedMatchMedia) {
    stores.clear();
    cachedMatchMedia = matchMedia;
  }
  if (typeof matchMedia !== 'function') return EMPTY_STORE;

  let store = stores.get(query);
  if (!store) {
    const list = window.matchMedia(query);
    if (!list) return EMPTY_STORE;
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const listener of listeners) listener();
    };
    store = {
      subscribe: (onChange) => {
        if (listeners.size === 0) {
          list.addEventListener?.('change', notify);
        }
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
          if (listeners.size === 0) {
            list.removeEventListener?.('change', notify);
          }
        };
      },
      getSnapshot: () => list.matches,
    };
    stores.set(query, store);
  }
  return store;
}

/** Whether a media query matches, kept up to date. */
export function useMatches(query: string): boolean {
  const store = getStore(query);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, FALSE_SNAPSHOT);
}
