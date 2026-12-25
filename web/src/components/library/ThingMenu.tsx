import { Copy, ExternalLink, Users } from 'lucide-react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { RoomMenu, RoomMenuItem } from '@/components/room/RoomMenu';
import { copyText } from '@/lib/clipboard';
import { spotifyUriToUrl } from '@/lib/utils';
import { LIKED_SONGS_URI } from '@/types/library';

const LIKED_SONGS_URL = 'https://open.spotify.com/collection/tracks';

/** What else can be done with an artist, an album or a playlist, behind three dots. */
export function ThingMenu({ uri, name }: { uri: string; name: string }) {
  const { showRebuilt } = useLibraryNav();
  const isLiked = uri === LIKED_SONGS_URI;
  const url = isLiked ? LIKED_SONGS_URL : spotifyUriToUrl(uri);
  // Nobody else can play from one's own Liked Songs, and an artist has all plays on the page.
  const hasRebuilt = !isLiked && !uri.startsWith('spotify:artist:');
  return (
    <RoomMenu label={`More about ${name}`}>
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
