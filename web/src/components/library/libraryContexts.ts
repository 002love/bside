import { createContext, use, useContext } from 'react';
import type { LibraryNav, LibraryPeople } from '@/components/library/LibraryNav';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

/** With everybody indexed, as the provider hands it out. */
export type IndexedPeople = Required<LibraryPeople>;

/** One for each pace: whoever asks for one of them is not drawn again with the others. */
export const NavContext = createContext<LibraryNav | null>(null);
export const RefreshTickContext = createContext<number | null>(null);
export const PeopleContext = createContext<IndexedPeople | null>(null);
export const AvatarMapContext = createContext<AvatarMap | null>(null);

export function useOptionalLibraryRefreshTick(): number | null {
  return useContext(RefreshTickContext);
}

/** `given`, or otherwise that of the app. With the first one the app's does not draw anything again. */
export function useRefreshTickOr(given: number | undefined): number {
  return given ?? use(RefreshTickContext) ?? 0;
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
