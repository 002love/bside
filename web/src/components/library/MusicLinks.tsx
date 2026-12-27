import { useOptionalLibraryNav } from '@/components/library/LibraryNav';
import { PageLink } from '@/components/library/PageLink';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { thingKeyOf } from '@/hooks/useAppRouter';
import type { NamedUri } from '@/types/api';

/** Like the player, a song title goes to the album. Older records only know the song. */
interface TrackLinkProps {
  track: {
    track_uri?: string | null;
    track_name?: string | null;
    album_uri?: string | null;
    album_name?: string | null;
    artist_name?: string | null;
    artist_uri?: string | null;
    cover_url?: string | null;
    artists?: readonly NamedUri[];
  };
  className?: string;
}

export function TrackLink({ track, className }: TrackLinkProps) {
  const open = useOptionalLibraryNav()?.open;
  const { track_name: name, album_uri: album, track_uri: uri } = track;
  if (open && album && thingKeyOf(album) === 'album') {
    return (
      <span className={className}>
        <PageLink
          uri={album}
          onOpen={open}
          known={
            track.album_name ? { name: track.album_name, imageUrl: track.cover_url } : undefined
          }
        >
          {name}
        </PageLink>
      </span>
    );
  }
  if (!uri) return <span className={className}>{name}</span>;
  return <TrackMenuButton track={track} className={className} />;
}

function TrackMenuButton({ track, className }: TrackLinkProps) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const { track_name: name, track_uri: uri } = track;
  return (
    <>
      <button
        type="button"
        className={className}
        title={`More about ${name}`}
        aria-haspopup="menu"
        onClick={(event) =>
          openTrackMenu(event, {
            trackUri: uri,
            trackName: name,
            coverUrl: track.cover_url,
            artistNames: track.artist_name,
            artists:
              track.artists ??
              (track.artist_uri && track.artist_name
                ? [{ uri: track.artist_uri, name: track.artist_name }]
                : []),
          })
        }
      >
        {name}
      </button>
      {contextMenu}
    </>
  );
}

/** History has only the first artist's address. Keep the remaining credits intact. */
export function ArtistCredit({
  name,
  uri,
  all,
}: {
  name: string;
  uri?: string | null;
  all?: string | null;
}) {
  const open = useOptionalLibraryNav()?.open;
  if (!open || !uri || thingKeyOf(uri) !== 'artist' || (all && !all.startsWith(name)))
    return all || name;
  return (
    <>
      <PageLink uri={uri} known={{ name }} onOpen={open}>
        {name}
      </PageLink>
      {all?.slice(name.length)}
    </>
  );
}
