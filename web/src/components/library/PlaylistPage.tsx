import { useEffect, useMemo, useRef, useState } from 'react';
import { BlendLine } from '@/components/library/blend/BlendLine';
import { BlendTaste } from '@/components/library/blend/BlendTaste';
import { glimpsePlaylist } from '@/components/library/glimpse';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { FansSection, SongFansLine } from '@/components/library/FansSection';
import { fansOf, type Fan } from '@/components/library/peopleNow';
import { MixButton } from '@/components/library/MixButton';
import { PageLink } from '@/components/library/PageLink';
import { Problem } from '@/components/library/Section';
import { SmartOrderButtons } from '@/components/library/SmartOrderButtons';
import { SongFilter } from '@/components/library/SongFilter';
import { SongList } from '@/components/library/SongList';
import { SongOrderMenu } from '@/components/library/SongOrderMenu';
import { findSongs, sortSongs, type SongOrder } from '@/components/library/songParts';
import { useStage } from '@/components/library/stage';
import { ThingArt } from '@/components/library/ThingArt';
import {
  EmptyArt,
  RowsSkeleton,
  ThingPage,
  ThingTop,
  ThingTopSkeleton,
} from '@/components/library/ThingTop';
import { useAnswer } from '@/components/library/useAnswer';
import { usePlay } from '@/components/library/usePlay';
import { useSmartOrder } from '@/components/library/useSmartOrder';
import { useSongs } from '@/components/library/useSongs';
import {
  addedAgo,
  playCount,
  playingNow,
  songCount,
  totalLength,
} from '@/components/library/words';
import { UserAvatar } from '@/components/UserAvatar';
import {
  blendUrl,
  isBlend as isBlendAnswer,
  isPlaylistDetails,
  isSongList,
  playlistSongsUrl,
  playlistUrl,
} from '@/lib/libraryApi';
import { contextsUrl, isContextList } from '@/lib/pageRequests';
import { DEFAULT_STALE_TIME_MS, prefetchResource } from '@/lib/resourceCache';
import { cn } from '@/lib/utils';
import {
  LIKED_SONGS_URI,
  type Collaborator,
  type PlaylistDetails,
  type Song,
} from '@/types/library';

const NO_SONGS: readonly (Song | null)[] = [];
const NO_FANS: readonly Fan[] = [];
const NOTHING_FOUND = 'No song here is called like that.';

/** The page of a playlist, and of Liked Songs. Scrolls inside the frame it is put into. */
export function PlaylistPage({ uri }: { uri: string }) {
  const { showRebuilt } = useLibraryNav();
  const { data, error, retry } = useAnswer(playlistUrl(uri), isPlaylistDetails);

  // What Spotify does not show can still be known from what friends played.
  const isHidden = error === 'not_found' && uri !== LIKED_SONGS_URI;
  const played = useAnswer(isHidden ? contextsUrl(null, null) : null, isContextList);
  const { liveFriends } = useLibraryPeople();
  const isRebuilt =
    isHidden &&
    (played.data?.some((context) => context.context_uri === uri) ||
      liveFriends.some((friend) => friend.context_uri === uri));
  const sentAway = useRef<string | null>(null);
  useEffect(() => {
    if (!isRebuilt || sentAway.current === uri) return;
    sentAway.current = uri;
    showRebuilt(uri, { instead: true });
  }, [isRebuilt, uri, showRebuilt]);

  const isKnown = data !== null || error !== null;
  const glimpse = useMemo(() => (isKnown ? null : glimpsePlaylist(uri)), [isKnown, uri]);
  const playlist = data ?? glimpse;
  // Otherwise they would only be asked for once it is known what the playlist is called.
  const isBlank = playlist === null && error === null;
  useEffect(() => {
    if (isBlank) {
      void prefetchResource(playlistSongsUrl(uri, 0), isSongList, DEFAULT_STALE_TIME_MS);
    }
  }, [isBlank, uri]);

  // The order and what is looked for belong to one playlist.
  if (playlist) return <Playlist key={uri} playlist={playlist} isGlimpse={!data} />;
  return (
    <ThingPage>
      {error && !isRebuilt && !played.isLoading ? (
        <Problem error={error} thing="playlist" onRetry={retry} className="pt-6" />
      ) : (
        <ThingTopSkeleton songs={8} />
      )}
    </ThingPage>
  );
}

/** `isGlimpse`: only what the library or the link here said is known so far. */
function Playlist({ playlist, isGlimpse }: { playlist: PlaylistDetails; isGlimpse: boolean }) {
  const { selfUri, open } = useLibraryNav();
  const { liveFriends, avatarMap } = useLibraryPeople();
  const isStage = useStage();
  const { uri, name, owner, people } = playlist;
  const isLiked = uri === LIKED_SONGS_URI;
  const isBlend = playlist.is_blend === true;
  const isMixed = playlist.is_mixed === true;
  const canEdit = playlist.can_edit && !isLiked;
  const list = useSongs(uri);
  const [order, setOrder] = useState<SongOrder>('own');
  const [typed, setTyped] = useState('');
  const isFinding = typed.trim() !== '';
  const effectiveOrder: SongOrder =
    !isMixed && (order === 'tempo' || order === 'key') ? 'own' : order;
  if (effectiveOrder !== order) setOrder(effectiveOrder);
  // The page is there without it, and says more as soon as it comes.
  const { data: blend } = useAnswer(isBlend ? blendUrl(uri) : null, isBlendAnswer);
  const { isFrom, isPlaying, playThing } = usePlay();
  const [now] = useState(Date.now);

  const { isComplete, need, needAll } = list;
  const smart = useSmartOrder(uri, list, canEdit);
  const isSmart = smart.state === 'new' || smart.state === 'saving';
  const isWaiting = ((effectiveOrder !== 'own' || isFinding) && !isComplete) || smart.isWaiting;
  useEffect(() => {
    if (isWaiting) {
      needAll();
    } else if (!isComplete && list.songs) {
      // Read one page at a time for the duration, leaving capacity for scrolling.
      const missing = list.songs.indexOf(null);
      if (missing >= 0) need(missing, missing + 1);
    }
  }, [isWaiting, isComplete, list.songs, need, needAll]);
  const ordered = useMemo(
    () =>
      smart.songs && isComplete && effectiveOrder !== 'own'
        ? sortSongs(smart.songs as readonly Song[], effectiveOrder)
        : smart.songs,
    [smart.songs, isComplete, effectiveOrder],
  );
  // What is there already shows at once, the rest as it comes.
  const songs = useMemo(
    () => (ordered && isFinding ? findSongs(ordered, typed) : ordered),
    [ordered, isFinding, typed],
  );
  const hasTuning = useMemo(
    () => isMixed && (list.songs?.some((song) => song?.bpm || song?.key) ?? false),
    [isMixed, list.songs],
  );

  // A blend is about the people in it. Friends who play it as well have nothing to do with it.
  const fans = useMemo(
    () =>
      isBlend ? NO_FANS : fansOf({ kind: 'playlist', uri }, people.friends, liveFriends),
    [isBlend, uri, people, liveFriends],
  );
  const rimPeople = useMemo<readonly Fan[]>(() => {
    if (!isBlend) return fans;
    return (blend?.people ?? []).map((person) => {
      const live =
        liveFriends.find((friend) => friend.user_uri === person.uri && friend.context_uri === uri) ??
        null;
      return {
        uri: person.uri,
        name: person.uri === selfUri ? 'you' : person.name,
        imageUrl: person.image_url ?? avatarMap[person.uri]?.imageUrl ?? null,
        plays: 0,
        topSong: null,
        live,
      };
    });
  }, [isBlend, fans, blend, liveFriends, uri, selfUri, avatarMap]);
  const maker = owner ?? (selfUri && isLiked ? { uri: selfUri, name: '' } : null);
  const makerFace = maker ? avatarMap[maker.uri] : undefined;
  const collaborators = playlist.collaborators ?? [];
  const collaboratorCount = Math.max(playlist.collaborator_count ?? 0, collaborators.length);

  const total = list.songs?.length ?? playlist.total_songs;
  const length = list.durationMs ?? 0;
  const facts = [total !== null && songCount(total), length > 0 && totalLength(length)];
  const isCounted = facts.some(Boolean);
  const afterMaker = isCounted ? ', ' : '. ';
  const isPlayedNow = playingNow(
    fans.filter((fan) => fan.live).map((fan) => fan.name),
    'playlist',
  );
  const updatedAt = isBlend ? list.songs?.[0]?.added_at_ms : null;
  const sentences = [
    updatedAt && `Updated ${addedAgo(updatedAt, now)}.`,
    playlist.is_own && !playlist.is_public && !playlist.is_shared && 'Only you can see it.',
    playlist.is_shared &&
      (collaboratorCount > 1
        ? `${collaboratorCount} people add songs.`
        : 'Several people add songs.'),
    isPlayedNow ??
      (!playlist.is_own && !isBlend && people.own && `You have ${playCount(people.own.plays)} from it.`),
  ];

  return (
    <ThingPage>
      <ThingTop
        thing={{
          uri,
          name,
          playlist,
          imageUrl: playlist.image_url,
          isKept: isGlimpse ? undefined : playlist.is_saved,
          isPage: true,
        }}
        front={
          isGlimpse && !isLiked && !playlist.image_url ? (
            <EmptyArt />
          ) : (
            <ThingArt
              kind={isLiked ? 'liked' : 'playlist'}
              imageUrl={playlist.image_url}
              className="h-full w-full"
            />
          )
        }
        label={
          isBlend ? (
            <ThingArt kind="playlist" imageUrl={playlist.image_url} className="h-full w-full" />
          ) : isGlimpse && !makerFace?.imageUrl ? null : (
            <UserAvatar
              name={maker?.name || makerFace?.name || 'bside'}
              imageUrl={playlist.owner_image_url ?? makerFace?.imageUrl ?? null}
              size="xl"
              className="h-full w-full"
            />
          )
        }
        fans={rimPeople}
        rimLabel={isBlend ? 'In this blend' : undefined}
        showRimMore={isBlend}
        canPlay={total !== 0}
        isGlimpse={isGlimpse}
        line={
          <>
            {isBlend && (
              <>
                <BlendLine people={blend?.people ?? []} />
                {afterMaker}
              </>
            )}
            {!isBlend && playlist.is_shared && collaborators.length > 0 && (
              <>
                <CollaboratorsLine people={collaborators} total={collaboratorCount} />
                {afterMaker}
              </>
            )}
            {!isBlend && (!playlist.is_shared || collaborators.length === 0) && !playlist.is_own && owner && (
              <>
                by{' '}
                <span className="text-white">
                  <PageLink uri={owner.uri} onOpen={open}>
                    {owner.name}
                  </PageLink>
                </span>
                {afterMaker}
              </>
            )}
            {isCounted && `${facts.filter(Boolean).join(', ')}. `}
            {sentences.filter(Boolean).join(' ')}
          </>
        }
        lead={
          blend && (
            <BlendTaste
              blend={blend}
              onPlay={() => {
                // The same press on the page would pause it.
                if (!isPlaying || !isFrom(uri)) playThing(uri);
              }}
            />
          )
        }
        end={
          total !== 0 && (
            <div className="group/end relative flex items-center gap-x-3">
              {isWaiting && (
                // Below the field, which has little room as it is.
                <span
                  role="status"
                  className="animate-fade-up absolute top-full right-0 text-[13px] whitespace-nowrap text-[var(--ink-muted)] [animation-delay:400ms]"
                >
                  Loading all songs
                </span>
              )}
              <SongFilter label={`Find in ${name}`} text={typed} onChange={setTyped} />
              <span role="status" className="sr-only">
                {isFinding &&
                  !isWaiting &&
                  songs &&
                  (songs.length > 0 ? songCount(songs.length) : NOTHING_FOUND)}
              </span>
              {typeof playlist.is_mixed === 'boolean' && (
                <MixButton playlist={playlist} isMixed={playlist.is_mixed} />
              )}
              <SmartOrderButtons
                order={smart}
                canReorder={hasTuning}
                canSave={canEdit}
                onShow={() => setOrder('own')}
              />
              <SongOrderMenu
                order={effectiveOrder}
                isLiked={isLiked}
                isBlend={isBlend}
                isSmart={isSmart}
                hasTuning={hasTuning}
                onChange={setOrder}
              />
            </div>
          )
        }
        people={
          isStage &&
          !isBlend &&
          (fans.length > 0 ? (
            <FansSection fans={fans} few={3} />
          ) : (
            // Friends who play the playlist itself would take its place.
            !isGlimpse && <SongFansLine songs={list.songs ?? NO_SONGS} />
          ))
        }
        className="mt-6"
      >
        {songs === null ? (
          list.error ? (
            <Problem error={list.error} thing="playlist" onRetry={list.retry} />
          ) : (
            <RowsSkeleton count={8} className="mt-12" />
          )
        ) : songs.length === 0 && isFinding ? (
          <p aria-hidden="true" className="text-[14px] text-[var(--ink-secondary)]">
            {!isWaiting && NOTHING_FOUND}
          </p>
        ) : songs.length === 0 ? (
          <p className="text-[14px] text-[var(--ink-secondary)]">
            {isLiked
              ? 'Songs you like are kept here.'
              : canEdit
                ? 'Nothing here yet. Press the plus next to a song, then the check, and choose this playlist.'
                : 'This playlist is empty.'}
          </p>
        ) : (
          <div className={cn('min-w-0', isStage && '-mx-3')}>
            <SongList
              songs={songs}
              contextUri={uri}
              layout={isBlend ? 'blend' : 'playlist'}
              hasTuning={hasTuning}
              isByTuning={effectiveOrder === 'tempo' || effectiveOrder === 'key'}
              onNeed={list.need}
              onRemove={canEdit ? list.remove : undefined}
              onMove={
                canEdit && effectiveOrder === 'own' && !isFinding && !isSmart ? list.move : undefined
              }
            />
          </div>
        )}
      </ThingTop>
    </ThingPage>
  );
}

/** Who adds songs to a shared playlist, as in `by you, kiki and 2 others`. */
function CollaboratorsLine({
  people,
  total,
}: {
  people: readonly Collaborator[];
  total: number;
}) {
  const { open, selfUri } = useLibraryNav();
  const shown = total > 3 ? people.slice(0, 2) : people.slice(0, 3);
  const others = Math.max(0, total - shown.length);
  return (
    <>
      by{' '}
      {shown.map((person, index) => (
        <span key={person.uri}>
          {index > 0 && (others === 0 && index === shown.length - 1 ? ' and ' : ', ')}
          <span className="text-white">
            <PageLink uri={person.uri} onOpen={open}>
              {person.uri === selfUri ? 'you' : person.name}
            </PageLink>
          </span>
        </span>
      ))}
      {others > 0 && ` and ${others} ${others === 1 ? 'other' : 'others'}`}
    </>
  );
}
