import { Activity, useState, type ReactNode } from 'react';
import { LibraryRefreshTickProvider } from '@/components/library/LibraryNav';

/**
 * A page that stays while another one is shown, to be back at once. What changes all the time, like
 * the songs of friends and when to look for news, comes in `now`, which is null while the page is
 * hidden: it keeps the last one then, draws nothing and asks for nothing. Shown again, it starts
 * with what is there by now.
 */
export function KeptTab<T extends { refreshTick: number }>({
  now,
  children,
}: {
  /** Never null the first time. */
  now: T | null;
  children: (now: T) => ReactNode;
}) {
  const [last, setLast] = useState(now);
  if (now !== null && now !== last) setLast(now);
  const shown = now ?? last;
  return (
    <Activity mode={now === null ? 'hidden' : 'visible'}>
      {shown && (
        <LibraryRefreshTickProvider value={shown.refreshTick}>
          {children(shown)}
        </LibraryRefreshTickProvider>
      )}
    </Activity>
  );
}
