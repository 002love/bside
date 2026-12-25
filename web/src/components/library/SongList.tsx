import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { Clock3, Ellipsis } from 'lucide-react';
import { FaceStack } from '@/components/library/Faces';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { songFaces } from '@/components/library/peopleNow';
import { PageLink } from '@/components/library/PageLink';
import { ThingArt } from '@/components/library/ThingArt';
import { usePlay } from '@/components/library/usePlay';
import { addedAgo, songLength } from '@/components/library/words';
import { PixelEq } from '@/components/PixelEq';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { VirtualList } from '@/components/ui/VirtualList';
import { cn } from '@/lib/utils';
import type { NamedUri, Song } from '@/types/library';

export interface SongListProps {
  /** `null` for a song that is not loaded yet. Its row is there already. */
  songs: readonly (Song | null)[];
  /** What goes on after a song: the album, the playlist, the artist. `null` plays the song alone. */
  contextUri: string | null;
  /**
   * What the rows say.
   * `playlist`: cover, title and artists, album, friends, added, length, under a header line.
   * `album`: number, title and artists, friends, length, under a header line.
   * `short`: cover, title, friends, length. For the popular songs of an artist and for search,
   * where `hasArtists` adds the artists.
   */
  layout: 'playlist' | 'album' | 'short';
  hasArtists?: boolean;
  /** Rows from `start` up to `end` came near the screen, and some of them are not loaded. */
  onNeed?: (start: number, end: number) => void;
}

/** What search shows is no order, so its rows have no numbers. */
type RowKind = 'playlist' | 'album' | 'ranked' | 'found';

/** The columns, which follow the width of the list. The last two are the check and the length. */
const COLUMNS = {
  playlist: cn(
    'grid-cols-[minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[480px]/songs:grid-cols-[24px_minmax(0,1fr)_64px_20px_44px] @min-[480px]/songs:gap-4 @min-[480px]/songs:px-3 @min-[480px]/songs:mx-0',
    '@min-[640px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_64px_20px_44px]',
    '@min-[820px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_84px_108px_20px_44px]',
  ),
  album: cn(
    'grid-cols-[24px_minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[24px_minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:mx-0',
  ),
  ranked: cn(
    'grid-cols-[20px_minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[20px_minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:-mx-3',
  ),
  found: cn(
    'grid-cols-[minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:-mx-3',
  ),
} satisfies Record<RowKind, string>;

/** Narrow lists leave these out, in this order: added, album, friends, number. */
const ADDED = 'hidden @min-[820px]/songs:block';
const ALBUM = 'hidden @min-[640px]/songs:block';
const FRIENDS = {
  playlist: 'hidden @min-[480px]/songs:flex',
  album: 'hidden @min-[420px]/songs:flex',
  ranked: 'hidden @min-[420px]/songs:flex',
  found: 'hidden @min-[420px]/songs:flex',
} satisfies Record<RowKind, string>;
const NUMBER = {
  playlist: 'hidden @min-[480px]/songs:flex',
  album: 'flex',
  ranked: 'flex',
  found: 'hidden',
} satisfies Record<RowKind, string>;
/** Without a number, the cover is where one starts the song and sees that it plays. */
const COVER_SIGN = {
  playlist: 'flex @min-[480px]/songs:hidden',
  album: 'hidden',
  ranked: 'hidden',
  found: 'flex',
} satisfies Record<RowKind, string>;

const ROW_HEIGHT = { playlist: 56, album: 56, short: 58 } satisfies Record<
  SongListProps['layout'],
  number
>;

/** Lets go of rows that only flew past, so that scrolling far loads just the place one stops at. */
const SETTLE_MS = 90;

/** Collects rows without a song while they are near the screen and asks for all of them at once. */
function useWaitingRows(onNeed: SongListProps['onNeed']): (index: number) => () => void {
  const rows = useRef<Set<number>>(new Set());
  const timer = useRef<number | null>(null);
  const ask = useRef(onNeed);
  useEffect(() => {
    ask.current = onNeed;
  }, [onNeed]);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );
  return useCallback((index) => {
    const waiting = rows.current;
    waiting.add(index);
    timer.current ??= window.setTimeout(() => {
      timer.current = null;
      if (waiting.size > 0) ask.current?.(Math.min(...waiting), Math.max(...waiting) + 1);
    }, SETTLE_MS);
    return () => waiting.delete(index);
  }, []);
}

/** Songs to play. Holds thousands of them, and scrolls with the page it is on. */
export function SongList({ songs, contextUri, layout, hasArtists = false, onNeed }: SongListProps) {
  const { open, selfUri } = useLibraryNav();
  const { isPlaying, isSong, playSong } = usePlay();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const onWait = useWaitingRows(onNeed);
  const [now] = useState(Date.now);
  const kind: RowKind = layout !== 'short' ? layout : hasArtists ? 'found' : 'ranked';

  const count = songs.length;
  // The same song can be in a playlist twice, so a row is known by its place.
  const places = useMemo(() => Array.from({ length: count }, (_, index) => index), [count]);

  const handlePlay = useCallback(
    (song: Song) => playSong(song.uri, contextUri),
    [playSong, contextUri],
  );
  const handleMenu = useCallback(
    (event: MouseEvent, song: Song) =>
      openTrackMenu(event, {
        trackUri: song.uri,
        trackName: song.name,
        // Nobody has to be led to the page they are on.
        artists: song.artists.filter((artist) => artist.uri !== contextUri),
        album: song.album?.uri === contextUri ? null : song.album,
        onPlay: () => playSong(song.uri, contextUri),
      }),
    [openTrackMenu, playSong, contextUri],
  );

  return (
    <div className="@container/songs">
      {layout !== 'short' && <HeaderLine kind={kind} />}
      <div role="list" className={cn(layout !== 'short' && 'pt-1.5')}>
        <VirtualList
          items={places}
          rowHeight={ROW_HEIGHT[layout]}
          getKey={(index) => index}
          renderRow={(index) => {
            const song = songs[index] ?? null;
            if (!song) return <WaitingRow kind={kind} index={index} onWait={onWait} />;
            const isCurrent = isSong(song.uri);
            return (
              <SongRow
                song={song}
                index={index}
                kind={kind}
                now={now}
                isCurrent={isCurrent}
                isOn={isCurrent && isPlaying}
                onPlay={handlePlay}
                onMenu={handleMenu}
                onOpen={open}
                selfUri={selfUri}
              />
            );
          }}
        />
      </div>
      {contextMenu}
    </div>
  );
}

function HeaderLine({ kind }: { kind: RowKind }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'grid h-9 items-center border-b border-white/[0.075] text-[13px] text-[var(--ink-secondary)]',
        COLUMNS[kind],
      )}
    >
      <span className={cn('justify-center', NUMBER[kind])}>#</span>
      <span>Title</span>
      {kind === 'playlist' && <span className={ALBUM}>Album</span>}
      <span className={FRIENDS[kind]}>Friends</span>
      {kind === 'playlist' && <span className={ADDED}>Added</span>}
      <span />
      <Clock3 className="ml-auto h-4 w-4" />
    </div>
  );
}

/** The place of a song that is not loaded. */
function WaitingRow({
  kind,
  index,
  onWait,
}: {
  kind: RowKind;
  index: number;
  onWait: (index: number) => () => void;
}) {
  useEffect(() => onWait(index), [index, onWait]);
  return (
    <div aria-hidden="true" className={cn('grid h-full items-center', COLUMNS[kind])}>
      <span
        className={cn(
          'justify-center text-[14px] text-[var(--ink-muted)] tabular-nums',
          NUMBER[kind],
        )}
      >
        {index + 1}
      </span>
      <span className="flex items-center gap-3">
        {kind !== 'album' && <span className="h-10 w-10 rounded-[4px] bg-white/[0.05]" />}
        <span
          className={cn('h-3.5 rounded-[4px] bg-white/[0.05]', index % 3 === 0 ? 'w-40' : 'w-28')}
        />
      </span>
    </div>
  );
}

interface SongRowProps {
  song: Song;
  index: number;
  kind: RowKind;
  now: number;
  /** In the player, playing or not. */
  isCurrent: boolean;
  isOn: boolean;
  onPlay: (song: Song) => void;
  onMenu: (event: MouseEvent, song: Song) => void;
  onOpen: (uri: string) => void;
  selfUri: string | null;
}

const SongRow = memo(function SongRow({
  song,
  index,
  kind,
  now,
  isCurrent,
  isOn,
  onPlay,
  onMenu,
  onOpen,
  selfUri,
}: SongRowProps) {
  const canPlay = song.playable && song.uri !== '';
  const name = song.name || 'This song is gone';
  const isOwnControl = (event: MouseEvent) =>
    event.target instanceof Element && event.target.closest('button, a') !== null;
  const sign = isOn ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />;
  const playLabel = `${isOn ? 'Pause' : 'Play'} ${name}`;

  return (
    <div
      role="listitem"
      aria-current={isCurrent || undefined}
      title={canPlay ? undefined : 'Spotify does not play this song'}
      onDoubleClick={canPlay ? (event) => !isOwnControl(event) && onPlay(song) : undefined}
      onClick={
        canPlay
          ? (event) => {
              // A finger has no pointer that shows the play sign, so one tap is enough.
              const isTouch = window.matchMedia?.('(hover: none)').matches;
              if (isTouch && !isOwnControl(event)) onPlay(song);
            }
          : undefined
      }
      onContextMenu={canPlay ? (event) => onMenu(event, song) : undefined}
      className={cn(
        'group/song grid h-full items-center rounded-[8px] text-[14px] select-none',
        COLUMNS[kind],
        canPlay
          ? 'has-[:focus-visible]:bg-white/[0.07] hover:bg-white/[0.07]'
          : 'cursor-default opacity-40',
      )}
    >
      <span
        className={cn(
          'relative h-full items-center justify-center text-[var(--ink-secondary)] tabular-nums',
          NUMBER[kind],
        )}
      >
        <span className={cn('flex', canPlay && HIDDEN_BY_POINTER)}>
          {isCurrent ? <PixelEq active={isOn} /> : index + 1}
        </span>
        {canPlay && (
          <button
            type="button"
            aria-label={playLabel}
            onClick={() => onPlay(song)}
            className={cn('absolute inset-0 justify-center text-white', SHOWN_BY_POINTER)}
          >
            {sign}
          </button>
        )}
      </span>

      <span className="flex min-w-0 items-center gap-3">
        {kind !== 'album' && (
          <span className="relative shrink-0">
            <ThingArt kind="album" imageUrl={song.cover_url} className="h-10 w-10" />
            {canPlay && (
              <span className={cn('absolute inset-0', COVER_SIGN[kind])}>
                {isCurrent && (
                  <span
                    className={cn(
                      'absolute inset-0 flex items-center justify-center rounded-[4px] bg-black/60',
                      HIDDEN_BY_POINTER,
                    )}
                  >
                    <PixelEq active={isOn} />
                  </span>
                )}
                <button
                  type="button"
                  aria-label={playLabel}
                  onClick={() => onPlay(song)}
                  className={cn(
                    'absolute inset-0 justify-center rounded-[4px] bg-black/60 text-white',
                    SHOWN_BY_POINTER,
                  )}
                >
                  {sign}
                </button>
              </span>
            )}
          </span>
        )}
        <span className="min-w-0">
          <span
            className={cn('block truncate', isCurrent ? 'text-[var(--accent-ember)]' : 'text-white')}
          >
            {name}
          </span>
          {kind !== 'ranked' && <Artists artists={song.artists} onOpen={onOpen} />}
        </span>
      </span>

      {kind === 'playlist' && (
        <span className={cn('truncate text-[var(--ink-secondary)]', ALBUM)}>
          {song.album && (
            <PageLink uri={song.album.uri} onOpen={onOpen}>
              {song.album.name}
            </PageLink>
          )}
        </span>
      )}

      <span
        className={cn(
          'min-w-0',
          FRIENDS[kind],
          (kind === 'ranked' || kind === 'found') && 'justify-end',
        )}
      >
        <SongFaces song={song} />
      </span>

      {kind === 'playlist' && (
        <span className={cn('min-w-0 text-[13px] text-[var(--ink-secondary)]', ADDED)}>
          {song.added_at_ms !== null && (
            <span className="block truncate" title={new Date(song.added_at_ms).toLocaleString()}>
              {addedAgo(song.added_at_ms, now)}
            </span>
          )}
          {song.added_by && song.added_by.name !== '' && (
            <span className="block truncate">
              by{' '}
              <PageLink uri={song.added_by.uri} onOpen={onOpen}>
                {song.added_by.uri === selfUri ? 'you' : song.added_by.name}
              </PageLink>
            </span>
          )}
        </span>
      )}

      <span className="flex justify-center">{song.is_saved && <SavedCheck />}</span>

      <span className="relative flex h-full items-center justify-end font-mono text-[13px] text-[var(--ink-secondary)]">
        <span className={cn(canPlay && [HIDDEN_BY_POINTER, '[@media(hover:none)]:opacity-0'])}>
          {song.duration_ms > 0 && songLength(song.duration_ms)}
        </span>
        {canPlay && (
          <button
            type="button"
            aria-label={`More about ${name}`}
            aria-haspopup="menu"
            onClick={(event) => onMenu(event, song)}
            className={cn(
              'absolute inset-0 justify-end text-[var(--ink-secondary)] hover:text-white focus-visible:text-white [@media(hover:none)]:opacity-100',
              SHOWN_BY_POINTER,
            )}
          >
            <Ellipsis aria-hidden="true" className="h-5 w-5" />
          </button>
        )}
      </span>
    </div>
  );
});

/** Numbers and lengths make room for the controls while the pointer or the focus is on the row. */
const HIDDEN_BY_POINTER = 'group-has-[:focus-visible]/song:opacity-0 group-hover/song:opacity-0';
const SHOWN_BY_POINTER =
  'flex cursor-pointer items-center opacity-0 group-has-[:focus-visible]/song:opacity-100 group-hover/song:opacity-100 focus-visible:outline-none';

function Artists({
  artists,
  onOpen,
}: {
  artists: readonly NamedUri[];
  onOpen: (uri: string) => void;
}) {
  if (artists.length === 0) return null;
  return (
    <span className="block truncate text-[13px] text-[var(--ink-secondary)]">
      {artists.map((artist, index) => (
        <span key={artist.uri || artist.name}>
          {index > 0 && ', '}
          <PageLink uri={artist.uri} onOpen={onOpen}>
            {artist.name}
          </PageLink>
        </span>
      ))}
    </span>
  );
}

/** Asks for the friends on its own: they change with every song somebody starts, the row does not. */
function SongFaces({ song }: { song: Song }) {
  const { liveFriends, avatarMap } = useLibraryPeople();
  return <FaceStack faces={songFaces(song.uri, song.listeners, liveFriends, avatarMap)} />;
}

/** In Liked Songs. The color is that of the page, or of the player where the page has none. */
function SavedCheck() {
  return (
    <svg
      viewBox="0 0 24 24"
      role="img"
      aria-label="In Liked Songs"
      className="h-[18px] w-[18px] shrink-0 text-[var(--thing-accent,var(--accent-ember))]"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10.5" fill="currentColor" />
      <path d="m7.6 12.4 3 3 5.8-6.4" stroke="#0b0b0e" strokeWidth="2.4" />
    </svg>
  );
}
