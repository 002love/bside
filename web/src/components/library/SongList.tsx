import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { Clock3, Ellipsis } from 'lucide-react';
import { BlendFaces, BlendFacesSheet } from '@/components/library/blend/BlendFaces';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { FaceStack } from '@/components/library/Faces';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { songFaces } from '@/components/library/peopleNow';
import { PageLink } from '@/components/library/PageLink';
import { SongDragLabel, SongDragLine } from '@/components/library/SongDragLayer';
import { useSongDrag } from '@/components/library/songDrag';
import { landing } from '@/components/library/songEdits';
import { tuningInWords } from '@/components/library/songParts';
import { ThingArt } from '@/components/library/ThingArt';
import { usePlayActions, useSongStatus } from '@/components/library/usePlay';
import { addedAgo, songLength, spotifyPlays } from '@/components/library/words';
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
   * `blend`: the same, but instead of friends and dates the people whose song it is.
   * `radio`: cover, title and artists, album, friends, length, under a header line.
   * `album`: number, title and artists, friends, plays, length, under a header line.
   * `short`: cover, title, friends, plays, length. For the popular songs of an artist and for
   * search, where `hasArtists` adds the artists and leaves out the numbers and plays.
   */
  layout: 'playlist' | 'blend' | 'radio' | 'album' | 'short';
  hasArtists?: boolean;
  /** Spotify knows the tempo or key of songs in the whole list, also of ones not shown now. */
  hasTuning?: boolean;
  /** The songs are in the order of their tempo or key, so both are there in every width. */
  isByTuning?: boolean;
  /** Rows from `start` up to `end` came near the screen, and some of them are not loaded. */
  onNeed?: (start: number, end: number) => void;
  /** Takes the row of a song out. Only in a playlist the account may change. */
  onRemove?: (song: Song) => void;
  /**
   * Puts a row in front of another one, or to the end. Only in a playlist the account may change,
   * and in its own order. `mayGoOn` says that another key may follow.
   */
  onMove?: (rowId: string, beforeRowId: string | null, mayGoOn: boolean) => void;
}

/** What search shows is no order, so its rows have no numbers. */
type RowKind = 'playlist' | 'blend' | 'radio' | 'album' | 'ranked' | 'found';

/** Tempo and key: not there, there if the list is wide, or what the order is about. */
type Tuning = 'none' | 'aside' | 'main';

/** The columns, which follow the width of the list. The last two are the check and the length. */
const COLUMNS = {
  playlist: cn(
    'grid-cols-[minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[480px]/songs:grid-cols-[24px_minmax(0,1fr)_64px_20px_44px] @min-[480px]/songs:gap-4 @min-[480px]/songs:px-3 @min-[480px]/songs:mx-0',
    '@min-[640px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_64px_20px_44px]',
    '@min-[820px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_84px_108px_20px_44px]',
  ),
  blend: cn(
    'grid-cols-[minmax(0,1fr)_auto_20px_40px] gap-3 px-2 -mx-2',
    '@min-[480px]/songs:grid-cols-[24px_minmax(0,1fr)_84px_20px_44px] @min-[480px]/songs:gap-4 @min-[480px]/songs:px-3 @min-[480px]/songs:mx-0',
    '@min-[640px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_84px_20px_44px]',
    '@min-[820px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_120px_20px_44px]',
  ),
  radio: cn(
    'grid-cols-[minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[480px]/songs:grid-cols-[24px_minmax(0,1fr)_64px_20px_44px] @min-[480px]/songs:gap-4 @min-[480px]/songs:px-3 @min-[480px]/songs:mx-0',
    '@min-[640px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_64px_20px_44px]',
  ),
  /** By tempo or key. The narrowest ones leave out everything else. */
  tuned: cn(
    'grid-cols-[minmax(0,1fr)_72px_20px_40px] gap-3 px-2 -mx-2',
    '@min-[480px]/songs:grid-cols-[24px_minmax(0,1fr)_84px_72px_20px_44px] @min-[480px]/songs:gap-4 @min-[480px]/songs:px-3 @min-[480px]/songs:mx-0',
    '@min-[640px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_84px_72px_20px_44px]',
  ),
  album: cn(
    'grid-cols-[24px_minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[24px_minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:mx-0',
  ),
  albumPlays: cn(
    'grid-cols-[24px_minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[24px_minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:mx-0',
    '@min-[500px]/songs:grid-cols-[24px_minmax(0,1fr)_64px_104px_20px_44px]',
  ),
  ranked: cn(
    'grid-cols-[20px_minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[20px_minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:-mx-3',
  ),
  rankedPlays: cn(
    'grid-cols-[20px_minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[20px_minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:-mx-3',
    '@min-[500px]/songs:grid-cols-[20px_minmax(0,1fr)_64px_104px_20px_44px]',
  ),
  found: cn(
    'grid-cols-[minmax(0,1fr)_20px_40px] gap-3 px-2 -mx-2',
    '@min-[420px]/songs:grid-cols-[minmax(0,1fr)_64px_20px_44px] @min-[420px]/songs:gap-4 @min-[420px]/songs:px-3 @min-[420px]/songs:-mx-3',
  ),
};

/** The columns of a wide list, with tempo and key before the last two. */
const WIDE_TUNED = {
  playlist:
    '@min-[960px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_84px_108px_72px_20px_44px]',
  blend: '@min-[960px]/songs:grid-cols-[24px_minmax(0,1.5fr)_minmax(0,1fr)_120px_72px_20px_44px]',
};

const columnsOf = (kind: RowKind, hasPlays: boolean, tuning: Tuning): string => {
  if (tuning !== 'none' && (kind === 'playlist' || kind === 'blend')) {
    return cn(tuning === 'main' ? COLUMNS.tuned : COLUMNS[kind], WIDE_TUNED[kind]);
  }
  if (hasPlays && kind === 'album') return COLUMNS.albumPlays;
  if (hasPlays && kind === 'ranked') return COLUMNS.rankedPlays;
  return COLUMNS[kind];
};

/** Narrow lists leave these out, in this order: tempo and key, added, album, plays, friends, number. */
const TUNING = {
  none: 'hidden',
  aside: 'hidden @min-[960px]/songs:grid',
  main: 'grid',
} satisfies Record<Tuning, string>;
const ADDED = {
  none: 'hidden @min-[820px]/songs:block',
  aside: 'hidden @min-[820px]/songs:block',
  main: 'hidden @min-[960px]/songs:block',
} satisfies Record<Tuning, string>;
const ALBUM = 'hidden @min-[640px]/songs:block';
const PLAYS = 'hidden @min-[500px]/songs:block';
const FRIENDS = {
  playlist: 'hidden @min-[480px]/songs:flex',
  blend: 'hidden',
  radio: 'hidden @min-[480px]/songs:flex',
  album: 'hidden @min-[420px]/songs:flex',
  ranked: 'hidden @min-[420px]/songs:flex',
  found: 'hidden @min-[420px]/songs:flex',
} satisfies Record<RowKind, string>;
const NUMBER = {
  playlist: 'hidden @min-[480px]/songs:flex',
  blend: 'hidden @min-[480px]/songs:flex',
  radio: 'hidden @min-[480px]/songs:flex',
  album: 'flex',
  ranked: 'flex',
  found: 'hidden',
} satisfies Record<RowKind, string>;
/** Without a number, the cover is where one starts the song and sees that it plays. */
const COVER_SIGN = {
  playlist: 'flex @min-[480px]/songs:hidden',
  blend: 'flex @min-[480px]/songs:hidden',
  radio: 'flex @min-[480px]/songs:hidden',
  album: 'hidden',
  ranked: 'hidden',
  found: 'flex',
} satisfies Record<RowKind, string>;

const ROW_HEIGHT = { playlist: 56, blend: 56, radio: 56, album: 56, short: 58 } satisfies Record<
  SongListProps['layout'],
  number
>;

const addedAtFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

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

const hasAlbum = (kind: RowKind) => kind === 'playlist' || kind === 'blend' || kind === 'radio';

const canPlaySong = (song: Song) => song.playable && song.uri !== '';
const nameOf = (song: Song) => song.name || 'This song is gone';

const CONTROLS = 'button, a';

const rowOf = (target: EventTarget) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-row]') : null;

/** Puts the focus into a row after the list has changed, for those who use the keyboard. */
function useFocusNext(
  rowsRef: RefObject<HTMLDivElement | null>,
): (row: number, control: number) => void {
  const next = useRef<{ row: number; control: number } | null>(null);
  useLayoutEffect(() => {
    if (!next.current) return;
    const { row, control } = next.current;
    next.current = null;
    const element = rowsRef.current?.querySelector<HTMLElement>(`[data-row="${row}"]`);
    const controls = [...(element?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])];
    controls.at(control)?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: 'nearest' });
  });
  return useCallback((row, control) => {
    next.current = { row, control };
  }, []);
}

/** Alt and an arrow move the row the focus is in, and the focus goes along. */
function useMoveKeys(
  songs: SongListProps['songs'],
  onMove: SongListProps['onMove'],
  focusNext: (row: number, control: number) => void,
): { onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void; said: string } {
  const [said, setSaid] = useState('');

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!onMove || !by || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = rowOf(event.target);
    if (!row) return;
    event.preventDefault();
    const from = Number(row.dataset.row);
    const song = songs[from];
    const place = song?.row_id && landing(songs, song.row_id, by < 0 ? from - 1 : from + 2);
    if (!song?.row_id || !place) return;
    onMove(song.row_id, place.before, true);
    setSaid(`${nameOf(song)}, now ${from + by + 1} of ${songs.length}`);
    const controls = [...row.querySelectorAll(CONTROLS)];
    focusNext(from + by, controls.findIndex((control) => control === document.activeElement));
  };
  return { onKeyDown, said };
}

/** Songs to play. Holds thousands of them, and scrolls with the page it is on. */
export const SongList = memo(function SongList({
  songs,
  contextUri,
  layout,
  hasArtists = false,
  hasTuning = false,
  isByTuning = false,
  onNeed,
  onRemove,
  onMove,
}: SongListProps) {
  const { open, selfUri } = useLibraryNav();
  const { canControl, isSongNow, playSong } = usePlayActions();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const [blendedSong, setBlendedSong] = useState<Song | null>(null);
  const onWait = useWaitingRows(onNeed);
  const [now] = useState(Date.now);
  const kind: RowKind = layout !== 'short' ? layout : hasArtists ? 'found' : 'ranked';
  const hasPlays = useMemo(
    () =>
      (kind === 'album' || kind === 'ranked') &&
      songs.some((song) => song !== null && song.spotify_plays !== null && song.spotify_plays > 0),
    [kind, songs],
  );
  const tuning: Tuning = !hasTuning ? 'none' : isByTuning ? 'main' : 'aside';
  const rowHeight = ROW_HEIGHT[layout];
  const { dragged, rowsRef, onPointerDown, lineRef, labelRef } = useSongDrag({
    songs,
    rowHeight,
    onMove: useMemo(
      () => onMove && ((rowId, beforeRowId) => onMove(rowId, beforeRowId, false)),
      [onMove],
    ),
  });
  const focusNext = useFocusNext(rowsRef);
  const { onKeyDown, said } = useMoveKeys(songs, onMove, focusNext);
  const hintId = useId();

  const count = songs.length;
  // The same song can be in a playlist twice, so a row is known by its own id or by its place.
  const places = useMemo(() => Array.from({ length: count }, (_, index) => index), [count]);

  const handlePlay = useCallback(
    (song: Song) => playSong(song.uri, contextUri),
    [playSong, contextUri],
  );
  const handleMenu = useCallback(
    (event: MouseEvent, song: Song) => {
      const row = Number(rowOf(event.currentTarget)?.dataset.row);
      const isByKey = event.type === 'click' && event.detail === 0;
      const remove = () => {
        onRemove?.(song);
        // The next song has come up to this place, and its dots are where the focus was.
        if (isByKey) focusNext(Math.min(row, count - 2), -1);
      };
      openTrackMenu(event, {
        trackUri: canPlaySong(song) ? song.uri : null,
        trackName: song.name,
        coverUrl: song.cover_url,
        // Nobody has to be led to the page they are on.
        artists: song.artists.filter((artist) => artist.uri !== contextUri),
        album: song.album?.uri === contextUri ? null : song.album,
        onPlay: canControl || isSongNow(song.uri) ? () => playSong(song.uri, contextUri) : null,
        isSaved: song.is_saved,
        onRemoveFromPlaylist: onRemove && remove,
      });
    },
    [openTrackMenu, playSong, canControl, isSongNow, contextUri, onRemove, focusNext, count],
  );

  return (
    <div className="@container/songs">
      {layout !== 'short' && <HeaderLine kind={kind} hasPlays={hasPlays} tuning={tuning} />}
      <div
        role="list"
        aria-describedby={onMove && hintId}
        className={cn(layout !== 'short' && 'pt-1.5')}
      >
        <div
          ref={rowsRef}
          onPointerDown={onMove && onPointerDown}
          onKeyDown={onMove && onKeyDown}
          // The browser would start to drag the cover as a picture.
          onDragStart={onMove && ((event) => event.preventDefault())}
          className={cn('relative', dragged && 'cursor-grabbing')}
        >
          <VirtualList
            items={places}
            rowHeight={rowHeight}
            getKey={(index) => {
              const rowId = songs[index]?.row_id;
              return rowId ? `row ${rowId}` : index;
            }}
            renderRow={(index) => {
              const song = songs[index] ?? null;
              if (!song) {
                return (
                  <WaitingRow
                    kind={kind}
                    hasPlays={hasPlays}
                    tuning={tuning}
                    index={index}
                    onWait={onWait}
                  />
                );
              }
              return (
                <SongRow
                  song={song}
                  index={index}
                  kind={kind}
                  hasPlays={hasPlays}
                  tuning={tuning}
                  now={now}
                  canRemove={onRemove !== undefined}
                  canMove={onMove !== undefined && song.row_id !== null}
                  isDragged={dragged !== null && song.row_id === dragged.rowId}
                  onPlay={handlePlay}
                  onMenu={handleMenu}
                  onOpen={open}
                  onInspectBlend={kind === 'blend' ? setBlendedSong : undefined}
                  selfUri={selfUri}
                />
              );
            }}
          />
          {dragged && <SongDragLine lineRef={lineRef} />}
        </div>
      </div>
      {onMove && (
        <>
          <p id={hintId} hidden>
            Alt and the up or down arrow move a song.
          </p>
          <p role="status" className="sr-only">
            {said}
          </p>
        </>
      )}
      {dragged && <SongDragLabel name={dragged.name} labelRef={labelRef} />}
      {kind === 'blend' && (
        <BlendFacesSheet song={blendedSong} onClose={() => setBlendedSong(null)} />
      )}
      {contextMenu}
    </div>
  );
});

function HeaderLine({
  kind,
  hasPlays,
  tuning,
}: {
  kind: RowKind;
  hasPlays: boolean;
  tuning: Tuning;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'grid h-9 items-center border-b border-white/[0.075] text-[13px] text-[var(--ink-secondary)]',
        columnsOf(kind, hasPlays, tuning),
      )}
    >
      <span className={cn('justify-center', NUMBER[kind])}>#</span>
      <span>Title</span>
      {hasAlbum(kind) && <span className={ALBUM}>Album</span>}
      {kind === 'blend' ? (
        <span
          className={cn(
            tuning === 'main'
              ? 'hidden @min-[480px]/songs:block'
              : 'invisible @min-[480px]/songs:visible',
          )}
        >
          Added by
        </span>
      ) : (
        <span className={FRIENDS[kind]}>Friends</span>
      )}
      {hasPlays && <span className={cn('text-right', PLAYS)}>Plays</span>}
      {kind === 'playlist' && <span className={ADDED[tuning]}>Added</span>}
      {tuning !== 'none' && (
        <span className={cn(TUNING_CELL, TUNING[tuning])}>
          <span className="text-right">BPM</span>
          <span>Key</span>
        </span>
      )}
      <span />
      {/* Without a pointer there are dots below it instead of lengths. */}
      <Clock3 className="ml-auto h-4 w-4 [@media(hover:none)]:hidden" />
    </div>
  );
}

/** The place of a song that is not loaded. */
function WaitingRow({
  kind,
  hasPlays,
  tuning,
  index,
  onWait,
}: {
  kind: RowKind;
  hasPlays: boolean;
  tuning: Tuning;
  index: number;
  onWait: (index: number) => () => void;
}) {
  useEffect(() => onWait(index), [index, onWait]);
  return (
    <div
      aria-hidden="true"
      className={cn('grid h-full items-center', columnsOf(kind, hasPlays, tuning))}
    >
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
  hasPlays: boolean;
  tuning: Tuning;
  now: number;
  /** It can be taken out of the playlist, so there is a menu even if it cannot be played. */
  canRemove: boolean;
  canMove: boolean;
  isDragged: boolean;
  onPlay: (song: Song) => void;
  onMenu: (event: MouseEvent, song: Song) => void;
  onOpen: (uri: string) => void;
  onInspectBlend?: (song: Song) => void;
  selfUri: string | null;
}

const SongRow = memo(function SongRow({
  song,
  index,
  kind,
  hasPlays,
  tuning,
  now,
  canRemove,
  canMove,
  isDragged,
  onPlay,
  onMenu,
  onOpen,
  onInspectBlend,
  selfUri,
}: SongRowProps) {
  // Asked for here and not by the list, so that a new song draws two rows and not all of them.
  const status = useSongStatus(song.uri);
  const isCurrent = status !== 'none';
  const isOn = status === 'playing';
  const canPlay = canPlaySong(song);
  const hasMenu = canPlay || canRemove;
  const name = nameOf(song);
  const isOwnControl = (event: MouseEvent) =>
    event.target instanceof Element && event.target.closest(CONTROLS) !== null;
  const sign = isOn ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />;
  const playLabel = `${isOn ? 'Pause' : 'Play'} ${name}`;

  return (
    <div
      role="listitem"
      data-row={index}
      aria-keyshortcuts={canMove ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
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
      onContextMenu={hasMenu ? (event) => onMenu(event, song) : undefined}
      className={cn(
        'group/song grid h-full items-center rounded-[8px] text-[14px] select-none',
        columnsOf(kind, hasPlays, tuning),
        hasMenu
          ? 'has-[:focus-visible]:bg-white/[0.07] hover:bg-white/[0.07]'
          : 'cursor-default opacity-40',
        // The way to its menu stays as clear as everywhere else.
        hasMenu && !canPlay && '[&>:not(:last-child)]:opacity-40',
        canMove && 'scroll-my-3',
        isDragged && 'opacity-40',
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
            <ThingArt kind="album" imageUrl={song.cover_url} isSmall isStill className="h-10 w-10" />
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

      {hasAlbum(kind) && (
        <span className={cn('truncate text-[var(--ink-secondary)]', ALBUM)}>
          {song.album && (
            <PageLink
              uri={song.album.uri}
              known={{ name: song.album.name, imageUrl: song.cover_url }}
              onOpen={onOpen}
            >
              {song.album.name}
            </PageLink>
          )}
        </span>
      )}

      {kind === 'blend' ? (
        <span
          className={cn(
            'min-w-0 justify-end @min-[480px]/songs:justify-start',
            tuning === 'main' ? 'hidden @min-[480px]/songs:flex' : 'flex',
          )}
        >
          <BlendFaces
            people={song.blended_for ?? []}
            onInspect={onInspectBlend ? () => onInspectBlend(song) : undefined}
          />
        </span>
      ) : (
        <span
          className={cn(
            'min-w-0',
            FRIENDS[kind],
            (kind === 'ranked' || kind === 'found') && 'justify-end',
          )}
        >
          <SongFaces song={song} />
        </span>
      )}

      {hasPlays && (
        <span
          className={cn(
            'truncate text-right text-[13px] text-[var(--ink-secondary)] tabular-nums',
            PLAYS,
          )}
        >
          {song.spotify_plays !== null &&
            song.spotify_plays > 0 &&
            spotifyPlays(song.spotify_plays)}
        </span>
      )}

      {kind === 'playlist' && (
        <span className={cn('min-w-0 text-[13px] text-[var(--ink-secondary)]', ADDED[tuning])}>
          {song.added_at_ms !== null && (
            <span className="block truncate" title={addedAtFormat.format(song.added_at_ms)}>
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

      {tuning !== 'none' && (
        <span
          className={cn(
            'text-[13px] text-[var(--ink-secondary)] tabular-nums',
            TUNING_CELL,
            TUNING[tuning],
          )}
        >
          <span className="sr-only">{tuningInWords(song)}</span>
          <span aria-hidden="true" className="text-right">
            {song.bpm}
          </span>
          {song.key && (
            <span
              aria-hidden="true"
              title={song.key.name}
              style={{ color: song.key.color }}
            >
              {song.key.camelot}
            </span>
          )}
        </span>
      )}

      <span className="flex justify-center">
        {(canPlay || song.is_saved) && (
          <SaveButton
            song={{
              uri: song.uri,
              name,
              artistNames: song.artists.map((artist) => artist.name).join(', '),
              coverUrl: song.cover_url,
            }}
            isSaved={song.is_saved}
            isInPlaylist={canRemove}
            plusClassName={PLUS}
          />
        )}
      </span>

      <span className="relative flex h-full items-center justify-end text-[13px] text-[var(--ink-secondary)] tabular-nums">
        <span
          className={cn(
            hasMenu && !canPlay && 'opacity-40',
            hasMenu && [HIDDEN_BY_POINTER, '[@media(hover:none)]:opacity-0'],
          )}
        >
          {song.duration_ms > 0 && songLength(song.duration_ms)}
        </span>
        {hasMenu && (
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

const TUNING_CELL = 'grid-cols-[28px_minmax(0,1fr)] gap-3';
/** Numbers and lengths make room for the controls while the pointer or the focus is on the row. */
const HIDDEN_BY_POINTER = 'group-focus-within/song:opacity-0 group-hover/song:opacity-0';
/** Where nothing points, it is always there. */
const PLUS =
  'opacity-0 group-focus-within/song:opacity-100 group-hover/song:opacity-100 [@media(hover:none)]:opacity-100';
const SHOWN_BY_POINTER =
  'flex cursor-pointer items-center opacity-0 group-focus-within/song:opacity-100 group-hover/song:opacity-100 focus-visible:outline-none';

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
          <PageLink uri={artist.uri} known={artist} onOpen={onOpen}>
            {artist.name}
          </PageLink>
        </span>
      ))}
    </span>
  );
}

const NO_LIVE_FOR_SONG: readonly import('@/types/api').LiveFriendItem[] = [];

/** Asks for the friends on its own: they change with every song somebody starts, the row does not. */
const SongFaces = memo(function SongFaces({ song }: { song: Song }) {
  const { liveFriends, liveByTrack, avatarMap } = useLibraryPeople();
  const liveForSong = liveByTrack ? (liveByTrack.get(song.uri) ?? NO_LIVE_FOR_SONG) : liveFriends;
  return <FaceStack faces={songFaces(song.uri, song.listeners, liveForSong, avatarMap)} />;
});
