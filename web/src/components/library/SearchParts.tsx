import type { ReactNode } from 'react';
import { askAhead } from '@/components/library/askAhead';
import { useEntryMenu } from '@/components/library/edit/folderMenu';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { KeepButton } from '@/components/library/KeepButton';
import { albumDetail, playlistDetail } from '@/components/library/LibraryItems';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { LiveFaces } from '@/components/library/LibraryTileParts';
import type { Glimpse } from '@/components/library/glimpse';
import type { FriendMatch } from '@/components/library/SearchFriends';
import { ThingArt } from '@/components/library/ThingArt';
import { usePlayActions, useSongStatus, useThingStatus } from '@/components/library/usePlay';
import type { Thing } from '@/components/library/useThingEntries';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { UserAvatar } from '@/components/UserAvatar';
import type { SearchHit } from '@/types/library';

/** Some of what was found, with a way to all of it. */
export function SearchSection({
  title,
  onShowAll,
  children,
}: {
  title: string;
  onShowAll?: (() => void) | false;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <div className="mb-2 flex min-h-10 items-center justify-between gap-4">
        <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-white">{title}</h2>
        {onShowAll && (
          <button
            type="button"
            aria-label={`Show all ${title.toLowerCase()}`}
            onClick={onShowAll}
            className="min-h-10 shrink-0 cursor-pointer rounded-[4px] text-[14px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
          >
            Show all
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

function describe(hit: SearchHit): string {
  switch (hit.type) {
    case 'song':
      return `Song, ${hit.artists.map((artist) => artist.name).join(', ')}`;
    case 'artist':
      return 'Artist';
    case 'album':
      return albumDetail(hit, { isMixed: true });
    case 'playlist': {
      const detail = playlistDetail(hit);
      return detail === 'Playlist' ? detail : `Playlist ${detail}`;
    }
  }
}

/** The best match: large, to be opened anywhere on it, with a button that plays it. */
export function SearchBest({ hit }: { hit: SearchHit }) {
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const { menuOf, menu } = useEntryMenu();
  if (hit.type === 'song') {
    return (
      <>
        <div
          onContextMenu={(event) =>
            openTrackMenu(event, {
              trackUri: hit.uri,
              trackName: hit.name,
              coverUrl: hit.cover_url,
              artists: hit.artists,
              album: hit.album,
              isSaved: hit.is_saved,
            })
          }
        >
          <Best hit={hit} thing={null} />
        </div>
        {contextMenu}
      </>
    );
  }
  const thing: Thing = {
    uri: hit.uri,
    name: hit.name,
    detail: describe(hit),
    imageUrl: hit.type === 'album' ? hit.cover_url : hit.image_url,
    artists: hit.type === 'album' ? hit.artists : undefined,
    playlist: hit.type === 'playlist' ? hit : undefined,
  };
  return (
    <>
      <div {...menuOf(() => thing)}>
        <Best hit={hit} thing={thing} />
      </div>
      {menu}
    </>
  );
}

function Best({ hit, thing }: { hit: SearchHit; thing: Thing | null }) {
  const { open } = useLibraryNav();
  const { playThing, playSong } = usePlayActions();
  const isASong = hit.type === 'song';
  const songStatus = useSongStatus(isASong ? hit.uri : null);
  const thingStatus = useThingStatus(isASong ? null : hit.uri);
  const page = isASong ? (hit.album?.uri ?? '') : hit.uri;
  const imageUrl =
    hit.type === 'song' || hit.type === 'album' ? hit.cover_url : hit.image_url;
  const known: Glimpse = {
    name: isASong ? (hit.album?.name ?? '') : hit.name,
    imageUrl,
    artists: hit.type === 'album' ? hit.artists : undefined,
  };
  const isPlayingThis = (isASong ? songStatus : thingStatus) === 'playing';
  const Icon = isPlayingThis ? PauseIcon : PlayIcon;
  const name = 'text-[22px] leading-7 font-bold tracking-[-0.03em] text-white @4xl:text-[28px] @4xl:leading-9';
  return (
    <div className="relative flex items-center gap-5 @4xl:block">
      <span className="relative block shrink-0">
        <ThingArt
          kind={isASong ? 'album' : hit.type}
          imageUrl={imageUrl}
          className="h-[124px] w-[124px] @4xl:h-[196px] @4xl:w-[196px]"
        />
        {!(hit.type === 'playlist' && hit.is_blend) && (
          <LiveFaces uri={hit.uri} className="absolute right-2.5 bottom-2.5" />
        )}
      </span>
      <div className="min-w-0 flex-1 @4xl:mt-4">
        {page ? (
          <button
            type="button"
            onPointerDown={(event) => askAhead(page, event, known)}
            onClick={() => open(page)}
            // The whole match opens, below the button that plays it.
            className={`${name} line-clamp-2 max-w-full cursor-pointer text-left after:absolute after:inset-0 after:rounded-[4px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-white/50`}
          >
            {hit.name}
          </button>
        ) : (
          <p className={`${name} line-clamp-2`}>{hit.name}</p>
        )}
        <p className="mt-1 truncate text-[14px] text-[var(--ink-secondary)]">{describe(hit)}</p>
        <div className="mt-3 flex items-center gap-4 @4xl:mt-4">
          <button
            type="button"
            aria-label={`${isPlayingThis ? 'Pause' : 'Play'} ${hit.name}`}
            onClick={() => (isASong ? playSong(hit.uri, null) : playThing(hit.uri))}
            className="tactile-press relative inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-white pr-5 pl-4 text-[14px] font-semibold text-[#09090b] hover:bg-[var(--accent-cta-hover)] focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none"
          >
            <Icon className="h-[18px] w-[18px]" />
            {isPlayingThis ? 'Pause' : 'Play'}
          </button>
          {isASong && (
            <SaveButton
              song={{
                uri: hit.uri,
                name: hit.name,
                artistNames: hit.artists.map((artist) => artist.name).join(', '),
                coverUrl: hit.cover_url,
              }}
              isSaved={hit.is_saved}
              className="[&_svg]:h-6 [&_svg]:w-6"
            />
          )}
          {thing && (
            // Above the match as a whole, which opens. As far away as the plus of a song.
            <span className="relative -ml-2.5">
              <KeepButton thing={thing} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** Friends with what they play now, or what they played last. */
export function SearchPeople({ people }: { people: readonly FriendMatch[] }) {
  const { open } = useLibraryNav();
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-x-6">
      {people.map(({ uri, name, imageUrl, live }) => (
        <li key={uri} className="min-w-0">
          <button
            type="button"
            onClick={() => open(uri)}
            className="-mx-2.5 flex h-16 w-[calc(100%+20px)] cursor-pointer items-center gap-3.5 rounded-[8px] px-2.5 text-left hover:bg-white/[0.055] focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
          >
            <UserAvatar
              name={name}
              imageUrl={imageUrl}
              size="lg"
              isLive={live?.playing}
              ringColor={live?.playing ? 'var(--accent-ember)' : undefined}
              disableCrossfade
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className="truncate text-[14px] leading-5 text-white">{name}</span>
                {live?.playing && (
                  <span className="shrink-0 text-[13px] text-[var(--accent-ember)]">
                    playing now
                  </span>
                )}
              </span>
              {live?.track_name && (
                <span className="block truncate text-[13px] leading-5 text-[var(--ink-secondary)]">
                  {live.playing ? '' : 'Last played '}
                  {live.track_name}, {live.all_artists}
                </span>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Where songs will be. */
export function EmptySongs({ count }: { count: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex h-14 items-center gap-4">
          <div className="h-10 w-10 shrink-0 rounded-[4px] bg-[#1b1b21]" />
          <div className="min-w-0 flex-1">
            <div className="h-2.5 w-2/5 rounded-full bg-[#1b1b21]" />
            <div className="mt-2.5 h-2.5 w-1/4 rounded-full bg-[#131317]" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyBest() {
  return (
    <div aria-hidden="true" className="flex items-center gap-5 @4xl:block">
      <div className="h-[124px] w-[124px] shrink-0 rounded-[4px] bg-[#131317] @4xl:h-[196px] @4xl:w-[196px]" />
      <div className="min-w-0 flex-1">
        <div className="h-5 w-40 max-w-full rounded-full bg-[#1b1b21] @4xl:mt-6" />
        <div className="mt-4 h-2.5 w-20 rounded-full bg-[#131317]" />
      </div>
    </div>
  );
}
