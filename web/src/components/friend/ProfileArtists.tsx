import { useState } from 'react';
import { artistUrl, isArtistDetails } from '@/lib/libraryApi';
import { cachedResource } from '@/lib/resourceCache';
import { glimpseOf } from '@/components/library/glimpse';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { PageLink } from '@/components/library/PageLink';
import { UserAvatar } from '@/components/UserAvatar';
import { thingKeyOf } from '@/hooks/useAppRouter';
import type { StatsSummary } from '@/types/api';
import { COVER_GRID_CLASS, SectionHeading, TEXT_BUTTON_CLASS } from './parts';
import type { FriendPerson } from './people';

export function ProfileArtists({
  person,
  stats,
  days,
}: {
  person: FriendPerson;
  stats?: StatsSummary;
  days: number | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const { open } = useLibraryNav();
  const recent = person.profile?.recently_played_artists ?? [];
  const top = stats?.top_artists.map(([name]) => {
    const link = stats.artist_links?.[name];
    const uri = link?.uri ?? recent.find((artist) => artist.name === name)?.uri;
    return { name, uri, cover: link?.cover_url };
  });
  const ranked = !!top?.length;
  const artists = ranked ? top : recent.map(({ name, uri }) => ({ name, uri, cover: null }));
  if (!artists.length) return null;
  return (
    <section>
      <SectionHeading
        title={ranked ? 'Top artists' : 'Recently played artists'}
        detail={ranked && days ? (days === 1 ? 'Last day' : `Last ${days} days`) : undefined}
        action={
          artists.length > 3 && (
            <button
              type="button"
              className={artists.length > 5 ? TEXT_BUTTON_CLASS : `${TEXT_BUTTON_CLASS} @min-[600px]/page:hidden`}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? 'Show less' : `Show all ${artists.length}`}
            </button>
          )
        }
      />
      <ul className={`mt-4 ${COVER_GRID_CLASS} ${expanded ? '' : '@max-[600px]/page:[&>li:nth-child(n+4)]:hidden'}`}>
        {(expanded ? artists : artists.slice(0, 5)).map(({ name, uri, cover }) => {
          const address = uri && thingKeyOf(uri) === 'artist' ? uri : '';
          const image = address
            ? (cachedResource(artistUrl(address), isArtistDetails)?.image_url ??
              glimpseOf(address)?.imageUrl ??
              cover)
            : cover;
          return (
            <li key={uri || name} className="min-w-0 text-center">
              <PageLink uri={address} known={{ name }} onOpen={open}>
                <UserAvatar
                  name={name}
                  imageUrl={image}
                  size="2xl"
                  disableCrossfade
                  className="aspect-square h-auto w-full"
                />
                <span className="mt-2 block truncate text-[14px] font-medium text-white">
                  {name}
                </span>
              </PageLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
