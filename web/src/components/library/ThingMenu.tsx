import { useState, type ReactNode } from 'react';
import { Copy, ExternalLink, Users } from 'lucide-react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { usePlaylistActions } from '@/components/library/edit/playlistActions';
import {
  DotsButton,
  RoomMenu,
  RoomMenuItem,
  RoomMenuSeparator,
} from '@/components/room/RoomMenu';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import { MenuSheet } from '@/components/ui/MenuSheet';
import { useIsPhone } from '@/hooks/useIsPhone';
import { copyText } from '@/lib/clipboard';
import { spotifyUriToUrl } from '@/lib/utils';
import { LIKED_SONGS_URI, type PlaylistCard } from '@/types/library';

const LIKED_SONGS_URL = 'https://open.spotify.com/collection/tracks';

interface ThingMenuProps {
  uri: string;
  name: string;
  playlist?: PlaylistCard;
  /** Its picture, which fills the box it is put into. */
  art?: ReactNode;
}

/** What else can be done with an artist, an album, a playlist or a person, behind three dots. */
export function ThingMenu({ uri, name, playlist, art }: ThingMenuProps) {
  const entries = useEntries(uri, playlist);
  const isPhone = useIsPhone();
  const [isOpen, setIsOpen] = useState(false);
  const label = `More about ${name}`;
  if (isPhone) {
    return (
      <>
        <DotsButton label={label} isOpen={isOpen} onPress={() => setIsOpen(true)} />
        <MenuSheet
          open={isOpen}
          items={entries}
          subject={{ name, art }}
          onClose={() => setIsOpen(false)}
        />
      </>
    );
  }
  return (
    <RoomMenu label={label}>
      {entries.map((entry) =>
        entry.type === 'divider' ? (
          <RoomMenuSeparator key={entry.id} />
        ) : (
          <RoomMenuItem
            key={entry.id}
            icon={entry.icon}
            isDangerous={entry.destructive}
            disabled={entry.disabled}
            onSelect={entry.onSelect}
          >
            {entry.label}
          </RoomMenuItem>
        ),
      )}
    </RoomMenu>
  );
}

/** Pinning, renaming and so on are the same entries as in the panel on the left. */
function useEntries(uri: string, playlist: PlaylistCard | undefined): ContextMenuEntry[] {
  const { showRebuilt } = useLibraryNav();
  const playlistActions = usePlaylistActions();
  const actions = playlist
    ? playlistActions(playlist).filter((entry) => entry.type === 'item')
    : [];
  const entries: ContextMenuEntry[] = actions.filter((entry) => !entry.destructive);
  if (entries.length > 0) entries.push({ type: 'divider', id: 'after-actions' });
  entries.push(...thingEntries(uri, showRebuilt));
  // Deleting comes last, also after what others have in their menus.
  const deleting = actions.filter((entry) => entry.destructive);
  if (deleting.length > 0) entries.push({ type: 'divider', id: 'before-delete' }, ...deleting);
  return entries;
}

/** What can be done with everything that has a page. */
export function thingEntries(uri: string, showRebuilt: (uri: string) => void): ContextMenuEntry[] {
  const isLiked = uri === LIKED_SONGS_URI;
  const url = isLiked ? LIKED_SONGS_URL : spotifyUriToUrl(uri);
  const isPerson = uri.startsWith('spotify:user:');
  const entries: ContextMenuEntry[] = [];
  // Nobody else can play from one's own Liked Songs, and artists and people have all plays on their page.
  if (!isLiked && !isPerson && !uri.startsWith('spotify:artist:')) {
    entries.push({
      type: 'item',
      id: 'rebuilt',
      label: 'What friends played from it',
      icon: <Users />,
      onSelect: () => showRebuilt(uri),
    });
  }
  if (url) {
    entries.push({
      type: 'item',
      id: 'open-spotify',
      label: isPerson ? 'Open profile in Spotify' : 'Open in Spotify',
      icon: <ExternalLink />,
      onSelect: () => window.open(url, '_blank', 'noopener,noreferrer'),
    });
  }
  if (url && !isLiked) {
    entries.push({
      type: 'item',
      id: 'copy-link',
      label: isPerson ? 'Copy link to profile' : 'Copy link',
      icon: <Copy />,
      onSelect: () => void copyText(url),
    });
  }
  return entries;
}
