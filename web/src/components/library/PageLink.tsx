import type { MouseEvent, ReactNode } from 'react';
import { askAhead } from '@/components/library/askAhead';
import type { Glimpse } from '@/components/library/glimpse';
import { buildUrl, thingKeyOf } from '@/hooks/useAppRouter';

/** The address of the page about `uri`: an artist, an album, a playlist or a friend. */
function addressOf(uri: string): string {
  const key = thingKeyOf(uri);
  return buildUrl({
    activeTab: key ?? 'profiles',
    thingUri: key ? uri : null,
    focusedFriendUri: key ? null : uri,
    focusedContextUri: null,
    jamLink: null,
    searchText: '',
  });
}

/** A name in a text or a row that leads to its page. Plain text if it has none. */
export function PageLink({
  uri,
  known,
  children,
  onOpen,
}: {
  uri: string;
  /** What its page can begin with. */
  known?: Glimpse;
  children: ReactNode;
  onOpen: (uri: string) => void;
}) {
  if (uri === '') return children;
  const handleClick = (event: MouseEvent) => {
    // With a key held down it goes to another tab, as links do.
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onOpen(uri);
  };
  return (
    <a
      href={addressOf(uri)}
      draggable={false}
      onPointerDown={(event) => askAhead(uri, event, known)}
      onClick={handleClick}
      className="rounded-[2px] hover:text-white hover:underline focus-visible:text-white focus-visible:underline focus-visible:outline-none"
    >
      {children}
    </a>
  );
}
