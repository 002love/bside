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
import { AudioLines, QrCode, X } from 'lucide-react';
import { tell } from '@/components/library/edit/notice';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { SongDragLabel, SongDragLine } from '@/components/library/SongDragLayer';
import { PickIcon } from '@/components/playerIcons';
import { Caption, EmptyLine, SONG_ROW_PX, Scroller, SongRow } from '@/components/side/parts';
import { playsFrom } from '@/components/side/playsFrom';
import { queueLanding, reorderKeys, useQueueDrag } from '@/components/side/queueDrag';
import { queueParts, type QueuedSong } from '@/components/side/queueParts';
import { ThingLink } from '@/components/side/ThingLink';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { GuestAvatar } from '@/components/party/GuestAvatar';
import { UserAvatar } from '@/components/UserAvatar';
import { usePlayerState } from '@/headless';
import type { UseJamResult } from '@/hooks/useJam';
import { unsavedOrder } from '@/lib/songOrders';
import { cn, isDjContext } from '@/lib/utils';
import type { PartyHostState, PartyQueueEntry } from '@/types/party';

const NO_REQUESTS: PartyQueueEntry[] = [];
const CONTROLS = 'button, a';

export interface QueuePanelProps {
  jam: UseJamResult;
  party: PartyHostState | null;
  onOpenParty: () => void;
  onOpenJam: () => void;
}

export function QueuePanel({ jam, party, onOpenParty, onOpenJam }: QueuePanelProps) {
  const { snapshot, queueNext, context, play, refresh, removeFromQueue, moveInQueue } =
    usePlayerState();
  const { selfUri, open } = useLibraryNav();
  const { avatarMap } = useLibraryPeople();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const jamState = jam.isOn ? jam.state : null;
  const requests = party?.requests ?? NO_REQUESTS;
  const queued = snapshot?.queued ?? 0;

  // Runs whenever the tab is shown.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const { isShared, added, next } = useMemo(
    () => queueParts({ jam: jamState, queueNext, queued, requests, avatarMap, selfUri }),
    [jamState, queueNext, queued, requests, avatarMap, selfUri],
  );

  // Keeps a dragged order on screen immediately while the command is in flight.
  const [order, setOrder] = useState<{ isShared: boolean; keys: string[] } | null>(null);
  const inFlightRef = useRef(0);
  const activeOrder = order && order.isShared === isShared ? order.keys : null;
  const orderedAdded = useMemo(() => {
    if (!activeOrder) return added;
    const byKey = new Map(added.map((song) => [song.key, song]));
    const seen = new Set(activeOrder);
    return [
      ...activeOrder.flatMap((key) => {
        const found = byKey.get(key);
        return found ? [found] : [];
      }),
      ...added.filter((song) => !seen.has(song.key)),
    ];
  }, [activeOrder, added]);

  const canReorder = useMemo(
    () => orderedAdded.filter((song) => song.move !== null).length > 1,
    [orderedAdded],
  );

  const from = playsFrom(context);
  // The DJ stays on and goes on after the song.
  const djUri = isDjContext(context?.context_type, context?.uri) ? context?.uri : undefined;
  const playSong = useCallback(
    (uri: string) => void play(djUri ? { context_uri: djUri, skip_to_uri: uri } : { track_uri: uri }),
    [play, djUri],
  );
  const previewUri = snapshot?.shuffle ? undefined : context?.uri;
  const playUpcoming = useCallback(
    (uri: string, index?: number) => {
      const order = previewUri && unsavedOrder(previewUri);
      if (previewUri && order && order.includes(uri)) {
        const indexed = index !== undefined && order[index] === uri;
        void play({
          context_uri: previewUri,
          skip_to_uri: uri,
          ...(indexed ? { skip_to_index: index } : {}),
        });
      } else {
        playSong(uri);
      }
    },
    [previewUri, play, playSong],
  );
  const { removeSong: removeFromJam, moveSong: moveInJam } = jam;
  const removeSong = useCallback(
    async ({ uri, name, removal }: QueuedSong) => {
      if (!removal) return;
      if ('queueId' in removal) {
        void removeFromQueue({ queue_id: removal.queueId, track_uri: uri });
      } else if (!(await removeFromJam(removal.jamId))) {
        // Why is on the page of the Jam.
        tell(`${name} is still in the queue. Try again.`);
      }
    },
    [removeFromQueue, removeFromJam],
  );

  const moveSong = useCallback(
    async (song: QueuedSong, before: QueuedSong | null) => {
      if (!song.move) return;
      if (before && !before.move) return;
      const nextKeys = reorderKeys(
        orderedAdded.map((item) => item.key),
        song.key,
        before?.key ?? null,
      );
      inFlightRef.current += 1;
      setOrder({ isShared, keys: nextKeys });
      let ok: boolean;
      try {
        if ('queueId' in song.move) {
          const beforeQueue =
            before?.move && 'queueId' in before.move
              ? { before_queue_id: before.move.queueId, before_track_uri: before.uri }
              : {};
          ok =
            (await moveInQueue({
              queue_id: song.move.queueId,
              track_uri: song.uri,
              ...beforeQueue,
            })) !== null;
        } else {
          const beforeJamId = before?.move && 'jamId' in before.move ? before.move.jamId : null;
          ok = await moveInJam(song.move.jamId, beforeJamId);
        }
      } finally {
        inFlightRef.current -= 1;
        if (inFlightRef.current === 0) setOrder(null);
      }
      if (!ok) {
        tell(`${song.name} could not be moved. Try again.`);
      }
    },
    [isShared, orderedAdded, moveInQueue, moveInJam],
  );

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const { dragged, listRef, lineRef, labelRef, handlers } = useQueueDrag({
    scrollerRef,
    songs: orderedAdded,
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
    const element = listRef.current?.querySelector<HTMLElement>(`[data-row="${row}"]`);
    if (!element) return;
    if (control < 0) {
      element.focus({ preventScroll: true });
    } else {
      const controls = [...element.querySelectorAll<HTMLElement>(CONTROLS)];
      (controls.at(control) ?? element).focus({ preventScroll: true });
    }
    element.scrollIntoView?.({ block: 'nearest' });
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!canReorder || !by || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const row =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-row]') : null;
    if (!row) return;
    event.preventDefault();
    const index = Number(row.dataset.row);
    const song = orderedAdded[index];
    const place = song && queueLanding(orderedAdded, song.key, by < 0 ? index - 1 : index + 2);
    if (!song || !place) return;
    const controls = [...row.querySelectorAll(CONTROLS)];
    focusNext.current = {
      row: index + by,
      control: controls.findIndex((control) => control === document.activeElement),
    };
    setSaid(`${song.name}, now ${index + by + 1} of ${orderedAdded.length}`);
    void moveSong(song, place.before);
  };

  const renderSongs = (list: QueuedSong[], reorderable: boolean, onPlay: QueueSongProps['onPlay']) =>
    list.map((song, index) => (
      <li key={song.key}>
        <QueueSong
          song={song}
          rowIndex={reorderable ? index : undefined}
          canMove={reorderable && song.move !== null}
          isDragged={reorderable && dragged !== null && dragged.key === song.key}
          // In a Jam the next song is the same for everyone.
          onPlay={isShared ? undefined : onPlay}
          onRemove={removeSong}
          onMenu={openTrackMenu}
        />
      </li>
    ));

  return (
    <>
      <Scroller scrollerRef={scrollerRef}>
        {orderedAdded.length === 0 && next.length === 0 && (
          <EmptyLine>Nothing is up next.</EmptyLine>
        )}
        {orderedAdded.length > 0 && (
          <Songs
            caption={isShared ? 'Next up' : 'Added by hand'}
            list={
              <ol
                ref={listRef}
                aria-describedby={canReorder ? hintId : undefined}
                {...(canReorder ? handlers : undefined)}
                onKeyDown={canReorder ? handleKeyDown : undefined}
                className={cn('relative', dragged && 'cursor-grabbing')}
              >
                {renderSongs(orderedAdded, canReorder, playSong)}
                {dragged && <SongDragLine lineRef={lineRef} />}
              </ol>
            }
          />
        )}
        {next.length > 0 && (
          <Songs
            caption={
              from ? (
                <>
                  Next from{' '}
                  <ThingLink
                    uri={from.uri}
                    known={{ name: from.name, imageUrl: context?.image_url }}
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
            list={<ol>{renderSongs(next, false, playUpcoming)}</ol>}
          />
        )}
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
      </div>
      {contextMenu}
    </>
  );
}

function Songs({ caption, list }: { caption: ReactNode; list: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="first:-mt-3">
      <Caption id={id}>{caption}</Caption>
      {list}
    </section>
  );
}

interface QueueSongProps {
  song: QueuedSong;
  rowIndex?: number;
  canMove: boolean;
  isDragged: boolean;
  onPlay?: (uri: string, index?: number) => void;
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
    const aJam = 'jamId' in a.removal ? a.removal.jamId : null;
    const bJam = 'jamId' in b.removal ? b.removal.jamId : null;
    const aQueue = 'queueId' in a.removal ? a.removal.queueId : null;
    const bQueue = 'queueId' in b.removal ? b.removal.queueId : null;
    if (aJam !== bJam || aQueue !== bQueue) return false;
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
    const play = onPlay && (() => onPlay(uri, song.orderIndex));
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
