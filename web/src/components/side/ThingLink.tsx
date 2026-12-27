import { Fragment, type KeyboardEvent, type ReactNode } from 'react';
import { askAhead } from '@/components/library/askAhead';
import type { Glimpse } from '@/components/library/glimpse';
import { thingKeyOf } from '@/hooks/useAppRouter';
import { cn } from '@/lib/utils';
import type { PlayerNamedUri } from '@/types/player';

/**
 * A name that leads somewhere, or only the name if there is no place for it. Not a button, because
 * one of those in a line of text disappears as a whole when the line is too long.
 */
export function ThingLink({
  uri,
  known,
  onOpen,
  title,
  className,
  children,
}: {
  uri: string | null | undefined;
  /** What its page can begin with. */
  known?: Glimpse;
  onOpen?: (uri: string) => void;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  if (!uri || !onOpen) return <>{children}</>;
  const handleKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    onOpen(uri);
  };
  return (
    <span
      role="link"
      tabIndex={0}
      title={title}
      onPointerDown={(event) => askAhead(uri, event, known)}
      onClick={() => onOpen(uri)}
      onKeyDown={handleKey}
      className={cn(
        'cursor-pointer hover:underline focus-visible:underline focus-visible:outline-none',
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Episodes and files from the computer name things that have no page. */
const withPage = (thing: PlayerNamedUri | null) =>
  thing && thingKeyOf(thing.uri) ? thing.uri : null;

/** The title of a song, which leads to its album. */
export function SongTitleLink({
  track,
  onOpen,
}: {
  track: { name: string; album: PlayerNamedUri | null; cover_url?: string | null };
  onOpen?: (uri: string) => void;
}) {
  const { album, cover_url: imageUrl } = track;
  return (
    <ThingLink
      uri={withPage(album)}
      known={album ? { name: album.name, imageUrl } : undefined}
      onOpen={onOpen}
    >
      {track.name}
    </ThingLink>
  );
}

/** Everybody on a song, each leading to their own page. */
export function ArtistLinks({
  track,
  onOpen,
}: {
  track: { artists: PlayerNamedUri[]; all_artists: string };
  onOpen?: (uri: string) => void;
}) {
  if (!track.artists.some(withPage)) return <>{track.all_artists}</>;
  return (
    <>
      {track.artists.map((artist, index) => (
        <Fragment key={artist.uri || index}>
          {index > 0 && ', '}
          <ThingLink uri={withPage(artist)} known={artist} onOpen={onOpen}>
            {artist.name}
          </ThingLink>
        </Fragment>
      ))}
    </>
  );
}
