import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { canonicalLiveContextUri } from '@/lib/pageRequests';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

/** What the pages and panels of the library need from the app. They do not know their frame. */
export interface LibraryNav {
  /** The connected account. What it was shown must never be shown to another. */
  selfUri: string | null;
  /** Goes up when it is time to look for news. */
  refreshTick: number;
  /** Goes to an artist, an album, a playlist, Liked Songs or a friend. */
  open: (uri: string) => void;
  /**
   * Shows what friends played from a playlist or an album. `instead` leaves out the page it is
   * called from when going back, for playlists that Spotify does not show.
   */
  showRebuilt: (contextUri: string, options?: { instead: boolean }) => void;
  /** Goes to the library if the page of `uri` is on the screen, because the thing is gone. */
  leave?: (uri: string) => void;
}

/** Changes with every song somebody starts, so only what shows people asks for it. */
export interface LibraryPeople {
  /** Friends playing right now, without the account itself, in a steady order. */
  liveFriends: readonly LiveFriendItem[];
  /** All friends with what they play or played last, without the account itself. */
  friends: readonly LiveFriendItem[];
  /** By address, and by name in lower case. */
  avatarMap: AvatarMap;
  /** Pre-indexed live friends by canonical context URI for O(1) tile face lookup. */
  liveByContext?: ReadonlyMap<string, readonly LiveFriendItem[]>;
  /** Pre-indexed live friends by track URI for O(1) song row face lookup. */
  liveByTrack?: ReadonlyMap<string, readonly LiveFriendItem[]>;
}

const NavContext = createContext<LibraryNav | null>(null);
const PeopleContext = createContext<LibraryPeople | null>(null);

export function LibraryProvider({
  nav,
  people,
  children,
}: {
  nav: LibraryNav;
  people: LibraryPeople;
  children: ReactNode;
}) {
  const indexedPeople = useMemo<LibraryPeople>(() => {
    if (people.liveByContext && people.liveByTrack) return people;
    const liveByContext = new Map<string, LiveFriendItem[]>();
    const liveByTrack = new Map<string, LiveFriendItem[]>();
    for (const friend of people.liveFriends) {
      const ctxUri = canonicalLiveContextUri(friend);
      if (ctxUri) {
        const list = liveByContext.get(ctxUri);
        if (list) list.push(friend);
        else liveByContext.set(ctxUri, [friend]);
      }
      if (friend.track_uri) {
        const list = liveByTrack.get(friend.track_uri);
        if (list) list.push(friend);
        else liveByTrack.set(friend.track_uri, [friend]);
      }
    }
    return { ...people, liveByContext, liveByTrack };
  }, [people]);

  return (
    <NavContext value={nav}>
      <PeopleContext value={indexedPeople}>{children}</PeopleContext>
    </NavContext>
  );
}

/** History and rebuilt lists can also be rendered outside the app frame. */
export function useOptionalLibraryNav(): LibraryNav | null {
  return useContext(NavContext);
}

export function useLibraryNav(): LibraryNav {
  const nav = useOptionalLibraryNav();
  if (!nav) throw new Error('useLibraryNav needs a LibraryProvider');
  return nav;
}

export function useLibraryPeople(): LibraryPeople {
  const people = useContext(PeopleContext);
  if (!people) throw new Error('useLibraryPeople needs a LibraryProvider');
  return people;
}
