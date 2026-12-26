import { useCallback, type MouseEvent, type ReactNode } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { placesOfFriend } from '@/lib/songPlaces';
import type { LiveFriendItem } from '@/types/api';

/** The menu for the song a friend plays or played last. Put `menu` anywhere on the page. */
export function useFriendMenu(): {
  onMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
  menu: ReactNode;
} {
  const { open } = useLibraryNav();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const onMenu = useCallback(
    (event: MouseEvent, friend: LiveFriendItem) => {
      openTrackMenu(event, {
        trackUri: friend.track_uri,
        trackName: friend.track_name,
        artistNames: friend.all_artists,
        coverUrl: friend.cover_url,
        spotifyUrl: friend.spotify_url,
        userUri: friend.user_uri,
        userName: friend.user_name,
        isSelf: false,
        ...placesOfFriend(friend),
        contextUri: friend.context_uri,
        contextType: friend.context_type,
        contextLabel: friend.context_name,
        onOpenFriend: open,
        onSelectPlaylist: open,
      });
    },
    [openTrackMenu, open],
  );
  return { onMenu, menu: contextMenu };
}
