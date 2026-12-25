import { Copy, ExternalLink, Users } from 'lucide-react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { usePlaylistActions } from '@/components/library/edit/playlistActions';
import { RoomMenu, RoomMenuItem, RoomMenuSeparator } from '@/components/room/RoomMenu';
import { copyText } from '@/lib/clipboard';
import { spotifyUriToUrl } from '@/lib/utils';
import { LIKED_SONGS_URI, type PlaylistCard } from '@/types/library';

const LIKED_SONGS_URL = 'https://open.spotify.com/collection/tracks';

/** What else can be done with an artist, an album or a playlist, behind three dots. */
export function ThingMenu({
  uri,
  name,
  playlist,
}: {
  uri: string;
  name: string;
  playlist?: PlaylistCard;
}) {
  const { showRebuilt } = useLibraryNav();
  const isLiked = uri === LIKED_SONGS_URI;
  const url = isLiked ? LIKED_SONGS_URL : spotifyUriToUrl(uri);
  // Nobody else can play from one's own Liked Songs, and an artist has all plays on the page.
  const hasRebuilt = !isLiked && !uri.startsWith('spotify:artist:');
  return (
    <RoomMenu label={`More about ${name}`}>
      {playlist && <PlaylistEntries playlist={playlist} />}
      {hasRebuilt && (
        <RoomMenuItem icon={<Users />} onSelect={() => showRebuilt(uri)}>
          What friends played from it
        </RoomMenuItem>
      )}
      {url && (
        <RoomMenuItem
          icon={<ExternalLink />}
          onSelect={() => window.open(url, '_blank', 'noopener,noreferrer')}
        >
          Open in Spotify
        </RoomMenuItem>
      )}
      {url && !isLiked && (
        <RoomMenuItem icon={<Copy />} onSelect={() => void copyText(url)}>
          Copy link
        </RoomMenuItem>
      )}
    </RoomMenu>
  );
}

/** Pinning, renaming and so on: the same entries as in the panel on the left. */
function PlaylistEntries({ playlist }: { playlist: PlaylistCard }) {
  const entries = usePlaylistActions()(playlist);
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((entry) =>
        entry.type === 'divider' ? (
          <RoomMenuSeparator key={entry.id} />
        ) : (
          <RoomMenuItem
            key={entry.id}
            icon={
              entry.accent ? (
                <span className="text-[var(--accent-ember)]">{entry.icon}</span>
              ) : (
                entry.icon
              )
            }
            isDangerous={entry.destructive}
            disabled={entry.disabled}
            onSelect={entry.onSelect}
          >
            {entry.label}
          </RoomMenuItem>
        ),
      )}
      <RoomMenuSeparator />
    </>
  );
}
