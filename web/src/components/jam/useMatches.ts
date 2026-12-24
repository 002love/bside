import { useSyncExternalStore } from 'react';

/** Whether a media query matches, kept up to date. */
export function useMatches(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener?.('change', onChange);
      return () => list?.removeEventListener?.('change', onChange);
    },
    () => window.matchMedia?.(query)?.matches ?? false,
  );
}
