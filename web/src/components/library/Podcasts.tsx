import { useRef, useState } from 'react';
import { DotsButton } from '@/components/room/RoomMenu';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { AmbientArtGlow } from '@/components/ui/motion';
import { useLongPress } from '@/hooks/useLongPress';
import { useCoverAccent } from '@/lib/extractColor';
import { isPodcasts, podcastUrl } from '@/lib/libraryApi';
import type { Episode, Podcasts, Show } from '@/types/library';
import { CoverLabel } from './CoverLabel';
import { useEntryMenu } from './edit/folderMenu';
import { KeepButton } from './KeepButton';
import { useLibraryNav } from './LibraryNav';
import { LibraryNotice } from './LibraryNotice';
import { Section } from './Section';
import { ThingArt } from './ThingArt';
import { ThingPage, ThingTop, ThingTopSkeleton } from './ThingTop';
import { useAnswer, type Answer } from './useAnswer';
import { usePlayActions, useSongStatus, useThingStatus } from './usePlay';
import type { Thing } from './useThingEntries';
import { releaseDay, totalLength } from './words';

function Row({ item, from }: { item: Show | Episode; from?: Show }) {
  const { open } = useLibraryNav();
  const { canControl, playSong } = usePlayActions();
  const { menu, openAt, isOpen, openNextTo } = useEntryMenu();
  const { uri, name, image_url: imageUrl } = item;
  const episode = 'duration_ms' in item ? { ...item, show: item.show ?? from ?? null } : undefined;
  const show = episode?.show;
  const songStatus = useSongStatus(episode ? uri : null);
  const thingStatus = useThingStatus(episode ? null : uri);
  const status = episode ? songStatus : thingStatus;
  const current = status !== 'none';
  const playing = status === 'playing';
  const { accent } = useCoverAccent(imageUrl, uri);
  const thing: Thing = {
    uri,
    name,
    imageUrl,
    isKept: item.is_saved,
    episode,
    detail: 'publisher' in item ? item.publisher : show?.name,
  };
  const dots = useRef<HTMLButtonElement>(null);
  const hold = useLongPress((place) => openAt(place, thing));
  const [expanded, setExpanded] = useState(false);
  const play = () => {
    if (episode) playSong(uri, show?.uri ?? null, episode.resume_ms);
    else open(uri);
  };
  const disabled = episode && (!episode.playable || (!canControl && !current));
  const Icon = playing ? PauseIcon : PlayIcon;
  const progress = episode && episode.duration_ms > 0 ? episode.resume_ms / episode.duration_ms : 0;
  return (
    <>
      <article
        {...hold}
        className="-mx-2 flex items-center gap-3 rounded-md px-2 py-3 hover:bg-white/[0.055] @xl:gap-4"
      >
        <button
          type="button"
          onClick={play}
          disabled={disabled}
          aria-label={episode ? (playing ? 'Pause ' : 'Play ') + name : 'Open ' + name}
          className="tactile-press relative size-14 shrink-0 cursor-pointer overflow-hidden rounded-md disabled:opacity-50 @xl:size-20"
        >
          <ThingArt kind="album" imageUrl={imageUrl} className="size-full" />
          {episode && (
            <span className="absolute inset-0 grid place-items-center bg-black/45 text-white hover:bg-black/60">
              <Icon className="size-6" />
            </span>
          )}
        </button>
        <div className="min-w-0 flex-1 text-[13px] leading-5 text-[var(--ink-secondary)]">
          <button
            type="button"
            onClick={play}
            disabled={disabled}
            className="block min-h-10 cursor-pointer text-left text-[15px] leading-5 font-semibold text-white hover:underline disabled:opacity-60 @xl:min-h-0"
            style={current ? { color: accent } : undefined}
          >
            {name}
          </button>
          {'publisher' in item && <p className="truncate">{item.publisher}</p>}
          {episode && (
            <>
              {!from && show && (
                <button
                  type="button"
                  onClick={() => open(show.uri)}
                  className="block min-h-10 max-w-full cursor-pointer truncate text-left hover:underline @xl:min-h-0"
                >
                  {show.name}
                </button>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-x-2 tabular-nums">
                <span>
                  {[releaseDay(episode.release_date), totalLength(episode.duration_ms)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {!episode.playable ? (
                  <span>Unavailable</span>
                ) : episode.played ? (
                  <span>Played</span>
                ) : (
                  progress > 0 && (
                    <span className="inline-flex items-center gap-2">
                      <span className="h-1 w-16 overflow-hidden rounded-full bg-white/15">
                        <span
                          className="block h-full"
                          style={{
                            width: progress * 100 + '%',
                            backgroundColor: accent,
                            boxShadow: '0 0 6px ' + accent,
                          }}
                        />
                      </span>
                      {totalLength(episode.duration_ms - episode.resume_ms)} left
                    </span>
                  )
                )}
              </div>
              {episode.description && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                  className="mt-1 block min-h-10 w-full cursor-pointer text-left [overflow-wrap:anywhere] hover:text-white"
                >
                  <span className={expanded ? '' : 'line-clamp-2'}>{episode.description}</span>
                </button>
              )}
            </>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-center @md:flex-row">
          <KeepButton thing={thing} />
          <DotsButton
            ref={dots}
            label={'More about ' + name}
            isOpen={isOpen}
            onPress={() => dots.current && openNextTo(dots.current, thing)}
          />
        </div>
      </article>
      {menu}
    </>
  );
}

function Waiting({ answer }: { answer: Answer<Podcasts> }) {
  return answer.error ? (
    <LibraryNotice
      error={answer.error}
      retryAfterSecs={answer.retryAfterSecs}
      onRetry={answer.retry}
    />
  ) : (
    <LibraryNotice>Loading podcasts…</LibraryNotice>
  );
}

function Rows({ page, url, from }: { page: Podcasts; url: string; from?: Show }) {
  const [more, setMore] = useState(false);
  const next = useAnswer(
    more && page.next_offset !== null ? url + '&offset=' + page.next_offset : null,
    isPodcasts,
  );
  return (
    <div className="@container">
      {!from && page.shows.map((show) => <Row key={show.uri} item={show} />)}
      {page.episodes.map((ep) => (
        <Row key={ep.uri} item={ep} from={from} />
      ))}
      {page.next_offset !== null &&
        (more ? (
          next.data ? (
            <Rows page={next.data} url={url} from={from} />
          ) : (
            <Waiting answer={next} />
          )
        ) : (
          <button
            type="button"
            onClick={() => setMore(true)}
            className="h-11 cursor-pointer text-sm font-medium hover:underline"
          >
            Show more
          </button>
        ))}
    </div>
  );
}

function Saved({ list }: { list: 'shows' | 'episodes' }) {
  const url = podcastUrl(list);
  const answer = useAnswer(url, isPodcasts);
  const shows = list === 'shows';
  return (
    <Section title={shows ? 'Shows you follow' : 'Your episodes'}>
      {!answer.data ? (
        <Waiting answer={answer} />
      ) : answer.data[list].length || answer.data.next_offset ? (
        <Rows page={answer.data} url={url} />
      ) : (
        <LibraryNotice>
          {shows
            ? 'Follow a show in Search to find it here.'
            : 'Save an episode with the plus to listen later.'}
        </LibraryNotice>
      )}
    </Section>
  );
}

export function PodcastsPage() {
  return (
    <div className="@container/page">
      <div className="grid gap-8 px-5 pt-2 pb-10 @xl/page:px-8 @5xl/page:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <Saved list="shows" />
        <Saved list="episodes" />
      </div>
    </div>
  );
}

export function PodcastResults({
  text,
  answer,
  page: inlinePage,
  preview,
}: {
  text: string;
  answer?: Answer<Podcasts>;
  page?: Podcasts;
  preview?: boolean;
}) {
  const page = inlinePage ?? answer?.data ?? null;
  if (!page) return answer ? <Waiting answer={answer} /> : null;
  if (!page.shows.length && !page.episodes.length && !page.next_offset)
    return <LibraryNotice>No podcasts found for “{text}”.</LibraryNotice>;
  const shown = preview
    ? { shows: page.shows.slice(0, 2), episodes: page.episodes.slice(0, 3), next_offset: null }
    : page;
  return <Rows key={text} page={shown} url={podcastUrl('search', text)} />;
}

export function ShowPage({ uri }: { uri: string }) {
  const url = podcastUrl('show', uri);
  const answer = useAnswer(url, isPodcasts);
  const show = answer.data?.shows[0];
  const palette = useCoverAccent(show?.image_url, uri);
  if (!show || !answer.data) {
    return (
      <ThingPage>
        {answer.error ? <Waiting answer={answer} /> : <ThingTopSkeleton songs={6} />}
      </ThingPage>
    );
  }
  return (
    <div className="relative isolate">
      <AmbientArtGlow
        palette={palette}
        intensity="vivid"
        className="glow-from-below-bar -z-10 h-[520px] max-h-full"
      />
      <ThingPage>
        <ThingTop
          thing={{
            uri,
            name: show.name,
            imageUrl: show.image_url,
            isKept: show.is_saved,
            isPage: true,
          }}
          front={<ThingArt kind="album" imageUrl={show.image_url} className="size-full" />}
          label={<CoverLabel imageUrl={show.image_url} />}
          line={show.publisher}
          lead={
            <p className="mt-3 text-[14px] leading-6 text-pretty [overflow-wrap:anywhere] text-white">
              {show.description}
            </p>
          }
          canPlay={answer.data.episodes.some((ep) => ep.playable)}
        >
          <Section title="Episodes">
            {!answer.data.episodes.length && !answer.data.next_offset && (
              <LibraryNotice>This show has no episodes yet.</LibraryNotice>
            )}
            <Rows page={answer.data} url={url} from={show} />
          </Section>
        </ThingTop>
      </ThingPage>
    </div>
  );
}
