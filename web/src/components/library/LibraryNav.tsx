import { createContext, use, useContext, useMemo, type ReactNode } from 'react';
import { canonicalLiveContextUri } from '@/lib/pageRequests';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

/** What the pages and panels of the library need from the app. They do not know their frame. */
export interface LibraryNav {
  /** The connected account. What it was shown must never be shown to another. */
  selfUri: string | null;
  /**
   * Goes up when it is time to look for news.
   * Optional here for backwards compatibility; prefer the separate `refreshTick` prop on
   * `LibraryProvider` and `useLibraryRefreshTick()` so navigation consumers stay stable.
   */
  refreshTick?: number;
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
  /** Pre-indexed live friends by lowercase album name for O(1) album listener lookup. */
  liveByAlbumName?: ReadonlyMap<string, readonly LiveFriendItem[]>;
}

/** With everybody indexed, as the provider hands it out. */
type IndexedPeople = Required<LibraryPeople>;

const NavContext = createContext<LibraryNav | null>(null);
const RefreshTickContext = createContext<number | null>(null);
const PeopleContext = createContext<IndexedPeople | null>(null);
const AvatarMapContext = createContext<AvatarMap | null>(null);

export function LibraryProvider({
  nav,
  refreshTick,
  people,
  avatarMap,
  children,
}: {
  nav: LibraryNav;
  refreshTick?: number;
  people: LibraryPeople;
  avatarMap?: AvatarMap;
  children: ReactNode;
}) {
  const effectiveRefreshTick = refreshTick ?? nav.refreshTick ?? 0;
  const effectiveAvatarMap = avatarMap ?? people.avatarMap;

  const indexedPeople = useMemo<IndexedPeople>(() => {
    if (people.liveByContext && people.liveByTrack && people.liveByAlbumName) {
      return people as IndexedPeople;
    }
    const liveByContext = new Map<string, LiveFriendItem[]>();
    const liveByTrack = new Map<string, LiveFriendItem[]>();
    const liveByAlbumName = new Map<string, LiveFriendItem[]>();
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
      if (friend.album_name) {
        const albumKey = friend.album_name.toLowerCase();
        const list = liveByAlbumName.get(albumKey);
        if (list) list.push(friend);
        else liveByAlbumName.set(albumKey, [friend]);
      }
    }
    return { ...people, liveByContext, liveByTrack, liveByAlbumName };
  }, [people]);

  return (
    <NavContext value={nav}>
      <RefreshTickContext value={effectiveRefreshTick}>
        <AvatarMapContext value={effectiveAvatarMap}>
          <PeopleContext value={indexedPeople}>{children}</PeopleContext>
        </AvatarMapContext>
      </RefreshTickContext>
    </NavContext>
  );
}

/** Overrides the refresh tick for a subtree (e.g. freezing hidden `<Activity>` tabs). */
export function LibraryRefreshTickProvider({
  value,
  children,
}: {
  value: number;
  children: ReactNode;
}) {
  return <RefreshTickContext value={value}>{children}</RefreshTickContext>;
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

export function useOptionalLibraryRefreshTick(): number | null {
  return useContext(RefreshTickContext);
}

export function useLibraryRefreshTick(): number {
  const tick = useOptionalLibraryRefreshTick();
  if (tick === null) throw new Error('useLibraryRefreshTick needs a LibraryProvider');
  return tick;
}

export function useOptionalAvatarMap(): AvatarMap | null {
  return useContext(AvatarMapContext);
}

export function useAvatarMap(): AvatarMap {
  const map = useOptionalAvatarMap();
  if (!map) throw new Error('useAvatarMap needs a LibraryProvider');
  return map;
}

const NOBODY: readonly LiveFriendItem[] = [];

/** Who plays right now, for a page that has to know it only in rare cases. Otherwise nobody. */
export function useLiveFriendsIf(isAsked: boolean): readonly LiveFriendItem[] {
  // Not asked, it is not drawn again with every song somebody starts.
  return isAsked ? (use(PeopleContext)?.liveFriends ?? NOBODY) : NOBODY;
}

export function useLibraryPeople(): IndexedPeople {
  const people = useContext(PeopleContext);
  if (!people) throw new Error('useLibraryPeople needs a LibraryProvider');
  return people;
}
