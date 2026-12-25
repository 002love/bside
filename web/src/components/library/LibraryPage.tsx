import type { LibraryKey } from '@/hooks/useAppRouter';

/** Everything the account keeps. The title and the switch between its pages are above it. */
export function LibraryPage({ view }: { view: LibraryKey }) {
  return <p className="px-8 text-[14px] text-[var(--ink-secondary)]">{view}</p>;
}

/** The order of the library, chosen at the right end of the title bar. */
export function LibrarySort({ view }: { view: LibraryKey }) {
  void view;
  return null;
}
