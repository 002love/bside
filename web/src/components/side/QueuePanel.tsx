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
  type ReactNode,
} from 'react';
import { AudioLines, GripVertical, ListMusic, QrCode, X } from 'lucide-react';
import { tell } from '@/components/library/edit/notice';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { SongDragLabel, SongDragLine } from '@/components/library/SongDragLayer';
import { PickIcon, SleepTimerIcon } from '@/components/playerIcons';
import { SleepTimerPopover } from '@/components/SleepTimerPopover';
import { SleepTimerRemaining } from '@/components/SleepTimerRemaining';
import { Caption, EmptyLine, SONG_ROW_PX, Scroller, SongRow } from '@/components/side/parts';
import { playsFrom } from '@/components/side/playsFrom';
import { queueLanding, reorderKeys, useQueueDrag } from '@/components/side/queueDrag';
import { queueParts, type QueuedSong } from '@/components/side/queueParts';
import { QueueRows } from '@/components/side/QueueRows';
import { ThingLink } from '@/components/side/ThingLink';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { GuestAvatar } from '@/components/party/GuestAvatar';
import { UserAvatar } from '@/components/UserAvatar';
import { usePlayerState } from '@/headless';
import type { UseJamResult } from '@/hooks/useJam';
import { useSleepTimer } from '@/hooks/useSleepTimer';
import { useCoverAccent } from '@/lib/extractColor';
import { unsavedOrder } from '@/lib/songOrders';
import { cn } from '@/lib/utils';
import type { PartyHostState, PartyQueueEntry } from '@/types/party';

const NO_REQUESTS: PartyQueueEntry[] = [];
const CONTROLS = 'button, a';
/** What the player said so lately is what it would say again. */
const FRESH_MS = 10_000;

export interface QueuePanelProps {
  jam: UseJamResult;
  party: PartyHostState | null;
  onOpenParty: () => void;
  onOpenJam: () => void;
}

export function QueuePanel({ jam, party, onOpenParty, onOpenJam }: QueuePanelProps) {
  const { snapshot, track, queueNext, context, play, refresh, removeFromQueue, clearQueue, moveInQueue } =
    usePlayerState();
  const palette = useCoverAccent(track?.cover_url, track?.uri || track?.name);
  const { selfUri, open } = useLibraryNav();
  const { avatarMap } = useLibraryPeople();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const jamState = jam.isOn ? jam.state : null;
  const requests = party?.requests ?? NO_REQUESTS;
  const queued = snapshot?.queued ?? 0;

  const known = useRef(snapshot);
  useLayoutEffect(() => {
    known.current = snapshot;
  }, [snapshot]);
  // Runs whenever the tab is shown.
  useEffect(() => {
    const last = known.current;
    if (last?.connected && Math.abs(Date.now() - last.updated_at_ms) < FRESH_MS) return;
    void refresh();
  }, [refresh]);

  const { isShared, songs } = useMemo(
    () => queueParts({ jam: jamState, queueNext, queued, requests, avatarMap, selfUri }),
    [jamState, queueNext, queued, requests, avatarMap, selfUri],
  );

  // Keeps a dragged order on screen immediately while the command is in flight.
  const [order, setOrder] = useState<{
    isShared: boolean;
    keys: string[];
  } | null>(null);
  const inFlightRef = useRef(0);
  const ordered = useMemo(() => {
    if (!order || order.isShared !== isShared) return songs;
    const remaining = new Map(songs.map((song) => [song.key, song]));
    const moved: QueuedSong[] = [];
    for (const key of order.keys) {
      const song = remaining.get(key);
      if (song) moved.push(song);
      remaining.delete(key);
    }
    return [...moved, ...remaining.values()];
  }, [order, isShared, songs]);
  // Smart order owns the preview rows. Only the leading manual songs can move then.
  const draggableSongs = useMemo(() => {
    const preview = ordered.findIndex((song) => song.orderIndex !== undefined);
    return preview < 0 ? ordered : ordered.slice(0, preview);
  }, [ordered]);
  const canReorder = useMemo(
    () => draggableSongs.filter((song) => song.move !== null).length > 1,
    [draggableSongs],
  );
  const canControlJam = !isShared || Boolean(jamState?.can_control);
  const effectiveContext = isShared ? (jamState?.context ?? null) : context;
  const from = useMemo(
    () => (ordered.some((song) => !song.isQueued) ? playsFrom(effectiveContext) : null),
    [ordered, effectiveContext],
  );
  const hasQueued = useMemo(
    () => (isShared ? ordered.some((song) => song.isQueued) : queued > 0),
    [isShared, ordered, queued],
  );
  const previewUri = isShared || snapshot?.shuffle ? undefined : context?.uri;
  const {
    playQueueItem: playJamQueueItem,
    removeSong: removeFromJam,
    moveSong: moveInJam,
    clearQueue: clearJamQueue,
  } = jam;
  const playUpcoming = useCallback(
    (song: QueuedSong, index: number) => {
      const { uri, uid, orderIndex } = song;
      if (isShared) {
        void playJamQueueItem({ index, uri, uid: uid ?? null }).then((ok) => {
          if (!ok) tell(`${song.name} could not be played. Try again.`);
        });
        return;
      }
      const preview = !song.isQueued && previewUri && unsavedOrder(previewUri);
      if (previewUri && preview && preview.includes(uri)) {
        const indexed = orderIndex !== undefined && preview[orderIndex] === uri;
        void play({
          context_uri: previewUri,
          skip_to_uri: uri,
          ...(indexed ? { skip_to_index: orderIndex } : {}),
        });
      } else {
        void play({ queue_item: { index, uri, uid } });
      }
    },
    [isShared, playJamQueueItem, previewUri, play],
  );
  const removeSong = useCallback(
    async ({ uri, name, removal }: QueuedSong) => {
      if (!removal) return;
      if ('queueId' in removal) {
        void removeFromQueue({ queue_id: removal.queueId, track_uri: uri });
      } else if (!(await removeFromJam(removal.jam))) {
        // Why is on the page of the Jam.
        tell(`${name} is still in the queue. Try again.`);
      }
    },
    [removeFromQueue, removeFromJam],
  );
  const clearAdded = useCallback(async () => {
    if (inFlightRef.current === 0) setOrder(null);
    if (isShared) {
      if (!(await clearJamQueue())) {
        tell('Could not clear the queue. Try again.');
      }
      return;
    }
    const res = await clearQueue();
    if (res === null) {
      tell('Could not clear the queue. Try again.');
    }
  }, [isShared, clearJamQueue, clearQueue]);

  const moveSong = useCallback(
    async (song: QueuedSong, toIndex: number, before: QueuedSong | null): Promise<boolean> => {
      if (!song.move || (before && !before.move)) return false;
      const fromIndex = draggableSongs.findIndex((item) => item.key === song.key);
      if (fromIndex < 0) return false;
      const nextKeys = reorderKeys(
        draggableSongs.map((item) => item.key),
        song.key,
        before?.key ?? null,
      );
      inFlightRef.current += 1;
      setOrder({ isShared, keys: nextKeys });
      let ok: boolean;
      try {
        if ('jam' in song.move) {
          const beforeQueueId =
            before?.move && 'jam' in before.move ? (before.move.queueId ?? null) : null;
          ok = await moveInJam({
            track_uri: song.uri,
            queue_id: song.move.queueId ?? null,
            from_index: fromIndex,
            before_queue_id: beforeQueueId,
            before_track_uri: before?.uri ?? null,
            to_index: toIndex,
          });
        } else {
          const beforeFields =
            before?.move && 'queueId' in before.move
              ? { before_queue_id: before.move.queueId, before_track_uri: before.uri }
              : before
                ? { before_track_uri: before.uri }
                : {};
          ok =
            (await moveInQueue({
              ...('queueId' in song.move ? { queue_id: song.move.queueId } : {}),
              track_uri: song.uri,
              from_index: fromIndex,
              ...beforeFields,
              to_index: toIndex,
            })) !== null;
        }
      } finally {
        inFlightRef.current -= 1;
        if (inFlightRef.current === 0) setOrder(null);
      }
      if (!ok) {
        tell(`${song.name} could not be moved. Try again.`);
      }
      return ok;
    },
    [isShared, draggableSongs, moveInQueue, moveInJam],
  );

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const { dragged, listRef, lineRef, labelRef, handlers } = useQueueDrag({
    scrollerRef,
    songs: draggableSongs,
    rowHeight: SONG_ROW_PX,
    onMove: canReorder ? moveSong : undefined,
  });

  const hintId = useId();
  const [said, setSaid] = useState('');
  const focusNext = useRef<{ row: number; control: number } | null>(null);
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    const { row, control } = focusNext.current;
    focusNext.current = null;
    const element = scrollerRef.current?.querySelector<HTMLElement>(`[data-row="${row}"]`);
    if (!element) return;
    if (control < 0) {
      element.focus({ preventScroll: true });
    } else {
      const controls = [...element.querySelectorAll<HTMLElement>(CONTROLS)];
      (controls.at(control) ?? element).focus({ preventScroll: true });
    }
    element.scrollIntoView?.({ block: 'nearest' });
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!canReorder || !by || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const row =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-row]') : null;
    if (!row) return;
    event.preventDefault();
    const index = Number(row.dataset.row);
    const song = draggableSongs[index];
    const place = song && queueLanding(draggableSongs, song.key, by < 0 ? index - 1 : index + 2);
    if (!song || !place) return;
    const controls = [...row.querySelectorAll(CONTROLS)];
    const targetRow = index + by;
    const total = draggableSongs.length;
    focusNext.current = {
      row: targetRow,
      control: controls.findIndex((control) => control === document.activeElement),
    };
    void moveSong(song, place.toIndex, place.before).then((ok) => {
      if (ok) setSaid(`${song.name}, now ${targetRow + 1} of ${total}`);
    });
  };

  return (
    <>
      <Scroller scrollerRef={scrollerRef}>
        {ordered.length === 0 && (
          <EmptyLine>Nothing is up next.</EmptyLine>
        )}
        <div
          data-queue=""
          {...(canReorder ? handlers : undefined)}
          onKeyDown={canReorder ? handleKeyDown : undefined}
          className={cn(dragged && 'cursor-grabbing [&_*]:!cursor-grabbing')}
        >
          {ordered.length > 0 && (
            <Songs
              caption={
                from ? (
                  <>
                    Next from{' '}
                    <ThingLink
                      uri={from.uri}
                      known={{ name: from.name, imageUrl: effectiveContext?.image_url }}
                      onOpen={open}
                      title={from.name}
                      className="hover:text-white focus-visible:text-white"
                    >
                      {from.name}
                    </ThingLink>
                  </>
                ) : (
                  'Next up'
                )
              }
              action={
                hasQueued && canControlJam ? (
                  <button
                    type="button"
                    title="Remove songs added by hand"
                    onClick={() => void clearAdded()}
                    className="tactile-press shrink-0 cursor-pointer transition-opacity in-data-quiet:opacity-0 rounded-[6px] px-1.5 py-0.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
                  >
                    Clear queue
                  </button>
                ) : undefined
              }
              list={
                <QueueRows
                  songs={ordered}
                  listRef={listRef}
                  hintId={canReorder ? hintId : undefined}
                  draggedKey={dragged?.key ?? null}
                  renderRow={(song, index) => (
                    <QueueSong
                      song={song}
                      rowIndex={index}
                      canMove={canReorder && song.move !== null}
                      isDragged={dragged?.key === song.key}
                      onPlay={canControlJam ? playUpcoming : undefined}
                      onRemove={removeSong}
                      onMenu={openTrackMenu}
                    />
                  )}
                >
                  {dragged && <SongDragLine lineRef={lineRef} />}
                </QueueRows>
              }
            />
          )}
        </div>
      </Scroller>

      {canReorder && (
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

      <div className="shrink-0 px-2 pb-2 transition-opacity duration-500 in-data-quiet:opacity-0">
        {(jamState || !party) && (
          <RoomButton icon={AudioLines} onClick={onOpenJam}>
            {jamState ? 'Open the Jam' : 'Listen together in a Jam'}
          </RoomButton>
        )}
        {!jamState && (
          <RoomButton icon={QrCode} onClick={onOpenParty}>
            <span className="flex-1">{party ? 'Party queue' : 'Let guests add songs'}</span>
            {party && (
              <span className="tabular-nums">
                {party.stats.active_guests} {party.stats.active_guests === 1 ? 'guest' : 'guests'}
              </span>
            )}
          </RoomButton>
        )}
        <QueueSleepTimer hasTrack={Boolean(track)} accentColor={palette.accent} />
      </div>
      {contextMenu}
    </>
  );
}

/** Counts down by itself, so that the queue above it is not drawn anew every second. */
const QueueSleepTimer = memo(function QueueSleepTimer({
  hasTrack,
  accentColor,
}: {
  hasTrack: boolean;
  accentColor: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const sleepTimer = useSleepTimer(true, { fetchOnMount: isOpen });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setIsOpen(false), []);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
        className={cn(
          'tactile-press flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2 text-left text-[13px] transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none',
          sleepTimer.active ? 'text-white' : 'text-[var(--ink-secondary)]',
        )}
      >
        <SleepTimerIcon bold={sleepTimer.active} className="h-4 w-4 shrink-0" />
        <span className="flex-1">Sleep timer</span>
        {sleepTimer.active && (
          <span className="tabular-nums" style={{ color: accentColor }}>
            <SleepTimerRemaining sleepTimer={sleepTimer} />
          </span>
        )}
      </button>
      <SleepTimerPopover
        open={isOpen}
        onClose={close}
        anchorRef={buttonRef}
        sideOffset={8}
        sleepTimer={sleepTimer}
        hasTrack={hasTrack}
        accentColor={accentColor}
      />
    </>
  );
});

function Songs({
  caption,
  action,
  list,
}: {
  caption: ReactNode;
  action?: ReactNode;
  list: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="first:-mt-3">
      {action ? (
        <div className="mt-4 mb-1 flex items-center justify-between gap-2 px-2">
          <h3 id={id} className="min-w-0 truncate text-[13px] text-[var(--ink-body)]">
            {caption}
          </h3>
          {action}
        </div>
      ) : (
        <Caption id={id}>{caption}</Caption>
      )}
      {list}
    </section>
  );
}

interface QueueSongProps {
  song: QueuedSong;
  rowIndex: number;
  canMove: boolean;
  isDragged: boolean;
  onPlay?: (song: QueuedSong, index: number) => void;
  onRemove: (song: QueuedSong) => void;
  onMenu: (event: MouseEvent, target: TrackContextMenuTarget) => void;
}

function sameNamedUri(
  a: { uri: string; name: string } | null | undefined,
  b: { uri: string; name: string } | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.uri === b.uri && a.name === b.name;
}

function sameQueueSong(a: QueuedSong, b: QueuedSong): boolean {
  if (a === b) return true;
  if (
    a.key !== b.key ||
    a.isQueued !== b.isQueued ||
    a.uid !== b.uid ||
    a.uri !== b.uri ||
    a.orderIndex !== b.orderIndex ||
    a.name !== b.name ||
    a.artist !== b.artist ||
    a.coverUrl !== b.coverUrl ||
    a.isPick !== b.isPick ||
    !sameNamedUri(a.album, b.album)
  ) {
    return false;
  }
  if (a.move !== b.move) {
    if (!a.move || !b.move) return false;
    const aJam = 'jam' in a.move;
    const bJam = 'jam' in b.move;
    const aQueue = 'queueId' in a.move ? (a.move.queueId ?? null) : null;
    const bQueue = 'queueId' in b.move ? (b.move.queueId ?? null) : null;
    if (aJam !== bJam || aQueue !== bQueue || a.move.index !== b.move.index) return false;
  }
  if (a.addedBy !== b.addedBy) {
    if (!a.addedBy || !b.addedBy) return false;
    if (
      a.addedBy.name !== b.addedBy.name ||
      a.addedBy.imageUrl !== b.addedBy.imageUrl ||
      a.addedBy.isGuest !== b.addedBy.isGuest
    ) {
      return false;
    }
  }
  if (a.removal !== b.removal) {
    if (!a.removal || !b.removal) return false;
    const aJam = 'jam' in a.removal ? a.removal.jam : null;
    const bJam = 'jam' in b.removal ? b.removal.jam : null;
    const aQueue = 'queueId' in a.removal ? a.removal.queueId : null;
    const bQueue = 'queueId' in b.removal ? b.removal.queueId : null;
    if (
      aQueue !== bQueue ||
      (aJam?.id ?? null) !== (bJam?.id ?? null) ||
      (aJam?.queue_id ?? null) !== (bJam?.queue_id ?? null) ||
      (aJam?.track_uri ?? null) !== (bJam?.track_uri ?? null)
    ) {
      return false;
    }
  }
  const aArtists = a.artists;
  const bArtists = b.artists;
  if (aArtists !== bArtists) {
    if (!aArtists || !bArtists || aArtists.length !== bArtists.length) return false;
    for (let i = 0; i < aArtists.length; i++) {
      if (!sameNamedUri(aArtists[i], bArtists[i])) return false;
    }
  }
  return true;
}

/** Drawn anew only when it is another song, not with everything the player reports. */
const QueueSong = memo(
  function QueueSong({
    song,
    rowIndex,
    canMove,
    isDragged,
    onPlay,
    onRemove,
    onMenu,
  }: QueueSongProps) {
    const { uri, name, artist, coverUrl, artists, album, addedBy, isPick, removal } = song;
    const remove = removal ? () => onRemove(song) : undefined;
    const play = onPlay && (() => onPlay(song, rowIndex));
    return (
      <SongRow
        uri={uri}
        name={name}
        artist={artist}
        coverUrl={coverUrl}
        rowIndex={rowIndex}
        canMove={canMove}
        isDragged={isDragged}
        onPlay={play}
        onMenu={(event) =>
          onMenu(event, {
            trackUri: uri,
            trackName: name,
            artistNames: artist,
            coverUrl,
            artists,
            album,
            onPlay: play ?? null,
            onRemoveFromQueue: remove,
          })
        }
        extra={
          <>
            {addedBy && (
              <span className="flex shrink-0" title={addedBy.name}>
                {addedBy.isGuest ? (
                  <GuestAvatar name={addedBy.name} className="size-[22px]" />
                ) : (
                  <UserAvatar
                    name={addedBy.name}
                    imageUrl={addedBy.imageUrl}
                    size="sm"
                    disableCrossfade
                    className="h-[22px] w-[22px]"
                  />
                )}
                <span className="sr-only">Added by {addedBy.name}</span>
              </span>
            )}
            {song.isQueued && (
              <span title="Added by hand" className="shrink-0 text-[var(--ink-secondary)]">
                <ListMusic aria-hidden="true" className="size-4" />
                <span className="sr-only">Added by hand</span>
              </span>
            )}
            {isPick && (
              <span title="Picked by Smart Shuffle" className="shrink-0 text-[var(--ink-muted)]">
                <PickIcon className="h-[18px] w-[18px]" />
                <span className="sr-only">Picked by Smart Shuffle</span>
              </span>
            )}
            {remove && (
              <button
                type="button"
                aria-label={`Remove ${name} from the queue`}
                title="Remove from queue"
                onClick={remove}
                // There under the pointer. Until then its room, with the gap, is for the name.
                className="relative -ml-2 flex w-0 shrink-0 cursor-pointer justify-center text-[var(--ink-secondary)] opacity-0 group-hover:ml-0 group-hover:w-[18px] group-hover:opacity-100 group-focus-within:ml-0 group-focus-within:w-[18px] group-focus-within:opacity-100 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] hover:text-white focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none [@media(hover:none)]:ml-0 [@media(hover:none)]:w-[18px] [@media(hover:none)]:opacity-100"
              >
                <X aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
              </button>
            )}
            {canMove && (
              <span
                data-row-drag=""
                aria-hidden="true"
                title="Drag to reorder"
                // Only there under the pointer. Until then it takes no room, like the cross.
                className="relative z-[1] -ml-2 flex w-0 shrink-0 touch-none cursor-grab justify-center opacity-0 transition-opacity group-hover:ml-0 group-hover:w-4 group-hover:opacity-100 group-focus-within:ml-0 group-focus-within:w-4 group-focus-within:opacity-100 [@media(hover:none)]:ml-0 [@media(hover:none)]:opacity-100 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] group-hover:text-[var(--ink-secondary)] group-focus-within:text-[var(--ink-secondary)] hover:text-white active:cursor-grabbing [@media(hover:none)]:w-6 [@media(hover:none)]:text-[var(--ink-secondary)]"
              >
                <GripVertical className="h-4 w-4 shrink-0" />
              </span>
            )}
          </>
        }
      />
    );
  },
  (before, after) =>
    before.rowIndex === after.rowIndex &&
    before.canMove === after.canMove &&
    before.isDragged === after.isDragged &&
    before.onPlay === after.onPlay &&
    before.onRemove === after.onRemove &&
    before.onMenu === after.onMenu &&
    sameQueueSong(before.song, after.song),
);

function RoomButton({
  icon: Icon,
  onClick,
  children,
}: {
  icon: typeof QrCode;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tactile-press flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2 text-left text-[13px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
    >
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      {children}
    </button>
  );
}
