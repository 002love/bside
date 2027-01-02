import { useMemo } from 'react';
import { useLibraryPeople } from '@/components/library/LibraryNav';
import { fansOf, type Fan, type Playable } from '@/components/library/peopleNow';
import { useSteadyList } from '@/hooks/useSteady';
import type { Listener } from '@/types/library';

/** What a page is about, and the friends known to listen to it. Has to stay the same object. */
export interface Audience {
  thing: Playable;
  listeners: readonly Listener[];
}

const NO_FANS: readonly Fan[] = [];
const uriOf = (fan: Fan) => fan.uri;

/**
 * Friends who listen to what a page is about. Draws again with every song a friend starts, so only
 * the parts of a page that show them ask for it, and never the page itself.
 */
export function useFans(audience: Audience | null): readonly Fan[] {
  const { liveFriends } = useLibraryPeople();
  const fans = useMemo(
    () => (audience ? fansOf(audience.thing, audience.listeners, liveFriends) : NO_FANS),
    [audience, liveFriends],
  );
  return useSteadyList(fans, uriOf);
}
