import { SideScroll } from '@/components/dj/SideScroll';
import { Section } from '@/components/library/Section';
import { Tile, type TileProps } from '@/components/library/Tile';
import { useAnswer } from '@/components/library/useAnswer';
import { DISCOVERY_URL, isDiscovery } from '@/lib/libraryApi';

function Shelf({ title, tiles }: { title: string; tiles: TileProps[] }) {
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
}

/** Spotify may have either row, both or neither for this account. */
export function DiscoveryShelves() {
  const { data } = useAnswer(DISCOVERY_URL, isDiscovery);
  if (!data) return null;
  return (
    <>
      <Shelf
        title="Made for you"
        tiles={data.made_for_you.map((playlist) => ({
          kind: 'playlist',
          uri: playlist.uri,
          name: playlist.name,
          imageUrl: playlist.image_url,
          playlist,
        }))}
      />
      <Shelf
        title="New releases"
        tiles={data.new_releases.map((album) => ({
          kind: 'album',
          uri: album.uri,
          name: album.name,
          imageUrl: album.cover_url,
          artists: album.artists,
          detail: album.artists.map((artist) => artist.name).join(', '),
        }))}
      />
    </>
  );
}
