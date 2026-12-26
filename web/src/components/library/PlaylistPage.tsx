import { useEffect, useMemo, useRef, useState } from 'react';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { FansSection, SongFansLine } from '@/components/library/FansSection';
import { fansOf } from '@/components/library/peopleNow';
import { PageLink } from '@/components/library/PageLink';
import { Problem } from '@/components/library/Section';
import { SongList } from '@/components/library/SongList';
import { SongOrderMenu } from '@/components/library/SongOrderMenu';
import { sortSongs, type SongOrder } from '@/components/library/songParts';
import { useStage } from '@/components/library/stage';
import { ThingArt } from '@/components/library/ThingArt';
import {
  RowsSkeleton,
  ThingPage,
  ThingTop,
  ThingTopSkeleton,
} from '@/components/library/ThingTop';
import { useAnswer } from '@/components/library/useAnswer';
import { useSongs } from '@/components/library/useSongs';
import { playCount, playingNow, songCount, totalLength } from '@/components/library/words';
import { UserAvatar } from '@/components/UserAvatar';
import { isPlaylistDetails, playlistUrl } from '@/lib/libraryApi';
import { contextsUrl, isContextList } from '@/lib/pageRequests';
import { cn } from '@/lib/utils';
import { DJ_URI, LIKED_SONGS_URI, type PlaylistDetails, type Song } from '@/types/library';

const NO_SONGS: readonly (Song | null)[] = [];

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

  if (data) return <Playlist playlist={data} />;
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

function Playlist({ playlist }: { playlist: PlaylistDetails }) {
  const { selfUri, open } = useLibraryNav();
  const { liveFriends, avatarMap } = useLibraryPeople();
  const isStage = useStage();
  const { uri, name, owner, people } = playlist;
  const isLiked = uri === LIKED_SONGS_URI;
  const isDj = uri === DJ_URI;
  const canEdit = playlist.can_edit && !isLiked && !isDj;
  const list = useSongs(uri);
  const [order, setOrder] = useState<SongOrder>('own');

  const { isComplete, needAll } = list;
  const isSorting = order !== 'own' && !isComplete;
  useEffect(() => {
    if (isSorting) needAll();
  }, [isSorting, needAll]);
  const songs = useMemo(
    () =>
      list.songs && isComplete && order !== 'own'
        ? sortSongs(list.songs as readonly Song[], order)
        : list.songs,
    [list.songs, isComplete, order],
  );

  const fans = useMemo(
    () => fansOf({ kind: 'playlist', uri }, people.friends, liveFriends),
    [uri, people, liveFriends],
  );
  const maker = owner ?? (selfUri && isLiked ? { uri: selfUri, name: '' } : null);
  const makerFace = maker ? avatarMap[maker.uri] : undefined;

  const total = list.songs?.length ?? playlist.total_songs;
  const length = useMemo(
    () => (isComplete ? (list.songs ?? []).reduce((sum, song) => sum + (song?.duration_ms ?? 0), 0) : 0),
    [isComplete, list.songs],
  );
  const facts = [total !== null && songCount(total), length > 0 && totalLength(length)];
  const isPlayedNow = playingNow(
    fans.filter((fan) => fan.live).map((fan) => fan.name),
    'playlist',
  );
  const sentences = [
    playlist.is_own && !playlist.is_public && !playlist.is_shared && 'Only you can see it.',
    playlist.is_shared && 'Several people add songs.',
    isPlayedNow ??
      (!playlist.is_own && people.own && `You have ${playCount(people.own.plays)} from it.`),
  ];

  return (
    <ThingPage>
      <ThingTop
        thing={{
          uri,
          name,
          playlist,
          imageUrl: playlist.image_url,
          isKept: playlist.is_saved,
          isPage: true,
        }}
        front={
          <ThingArt
            kind={isDj ? 'dj' : isLiked ? 'liked' : 'playlist'}
            imageUrl={playlist.image_url}
            className="h-full w-full"
          />
        }
        label={
          <UserAvatar
            name={maker?.name || makerFace?.name || 'bside'}
            imageUrl={playlist.owner_image_url ?? makerFace?.imageUrl ?? null}
            size="xl"
            className="h-full w-full"
          />
        }
        fans={fans}
        canPlay={isDj || total !== 0}
        line={
          <>
            {!playlist.is_own && owner && (
              <>
                by{' '}
                <span className="text-white">
                  <PageLink uri={owner.uri} onOpen={open}>
                    {owner.name}
                  </PageLink>
                </span>
                {', '}
              </>
            )}
            {!isDj && `${facts.filter(Boolean).join(', ')}. `}
            {sentences.filter(Boolean).join(' ')}
          </>
        }
        end={
          total !== 0 && (
            <SongOrderMenu
              order={order}
              isLiked={isLiked}
              isWaiting={isSorting}
              onChange={setOrder}
            />
          )
        }
        people={
          isStage &&
          (fans.length > 0 ? (
            <FansSection fans={fans} few={3} />
          ) : (
            <SongFansLine songs={list.songs ?? NO_SONGS} />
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
        ) : songs.length === 0 ? (
          <p className="text-[14px] text-[var(--ink-secondary)]">
            {isDj
              ? 'Press play, and the DJ picks the songs.'
              : isLiked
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
              layout="playlist"
              onNeed={list.need}
              onRemove={canEdit ? list.remove : undefined}
              onMove={canEdit && order === 'own' ? list.move : undefined}
            />
          </div>
        )}
      </ThingTop>
    </ThingPage>
  );
}
