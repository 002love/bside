import { memo, useMemo } from 'react';
import { SideScroll } from '@/components/dj/SideScroll';
import { Section } from '@/components/library/Section';
import { Tile, type TileProps } from '@/components/library/Tile';
import { useAnswer } from '@/components/library/useAnswer';
import { DISCOVERY_URL, isDiscovery } from '@/lib/libraryApi';

const Shelf = memo(function Shelf({ title, tiles }: { title: string; tiles: TileProps[] }) {
  if (tiles.length === 0) return null;
  return (
    <Section title={title}>
      <SideScroll label={title} className="-mx-1 -my-1 gap-4 p-1 @2xl/page:gap-6">
        {tiles.map((tile) => (
          <li key={tile.uri} className="w-[clamp(124px,35cqw,156px)] shrink-0 @4xl/page:w-44">
            <Tile {...tile} />
          </li>
        ))}
      </SideScroll>
    </Section>
  );
});

/** Spotify may have either row, both or neither for this account. */
export const DiscoveryShelves = memo(function DiscoveryShelves() {
  const { data } = useAnswer(DISCOVERY_URL, isDiscovery);
  const playlists = useMemo(
    () =>
      data?.made_for_you.map<TileProps>((playlist) => ({
        kind: 'playlist',
        uri: playlist.uri,
        name: playlist.name,
        imageUrl: playlist.image_url,
        playlist,
      })),
    [data],
  );
  const albums = useMemo(
    () =>
      data?.new_releases.map<TileProps>((album) => ({
        kind: 'album',
        uri: album.uri,
        name: album.name,
        imageUrl: album.cover_url,
        artists: album.artists,
        detail: album.artists.map((artist) => artist.name).join(', '),
      })),
    [data],
  );
  return (
    <>
      {playlists && <Shelf title="Made for you" tiles={playlists} />}
      {albums && <Shelf title="New releases" tiles={albums} />}
    </>
  );
});
