import { createContext, useContext, type ReactNode } from 'react';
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
  return (
    <NavContext value={nav}>
      <PeopleContext value={people}>{children}</PeopleContext>
    </NavContext>
  );
}

export function useLibraryNav(): LibraryNav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error('useLibraryNav needs a LibraryProvider');
  return nav;
}

export function useLibraryPeople(): LibraryPeople {
  const people = useContext(PeopleContext);
  if (!people) throw new Error('useLibraryPeople needs a LibraryProvider');
  return people;
}
