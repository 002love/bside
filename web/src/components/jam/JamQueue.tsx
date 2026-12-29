import { useMemo, useState, type KeyboardEvent } from 'react';
import { GripVertical, ListMusic, X } from 'lucide-react';
import { Reorder, useDragControls } from 'motion/react';
import { CoverArt } from '@/components/CoverArt';
import { DjCoverArt } from '@/components/DjCoverArt';
import { AddSong } from '@/components/jam/AddSong';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { useOptionalLibraryNav } from '@/components/library/LibraryNav';
import { PickIcon } from '@/components/playerIcons';
import { AddedBy } from '@/components/room/AddedBy';
import { playsFrom } from '@/components/side/playsFrom';
import { jamSongKeys } from '@/components/side/queueParts';
import { ThingLink } from '@/components/side/ThingLink';
import type { UseJamResult } from '@/hooks/useJam';
import { cn, isDjVoiceClip } from '@/lib/utils';
import type { JamContext, JamPerson, JamSong } from '@/types/jam';

const ICON_BUTTON =
  'tactile-press inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none';

interface IndexedJamSong {
  key: string;
  song: JamSong;
  index: number;
  isQueued: boolean;
  canMove: boolean;
}

/** The queue everyone shares, and the search that fills it. */
export function JamQueue({
  jam,
  songs,
  context = null,
  people,
  ownImageUrl,
  canControl,
}: {
  jam: UseJamResult;
  songs: JamSong[];
  context?: JamContext | null;
  people: JamPerson[];
  ownImageUrl: string | null;
  canControl: boolean;
}) {
  const open = useOptionalLibraryNav()?.open;
  const hasQueued = songs.some((song) => song.is_queued ?? song.id != null);
  const hasUpcoming = songs.some((song) => !(song.is_queued ?? song.id != null));
  const from = hasUpcoming ? playsFrom(context) : null;

  return (
    <section aria-labelledby="jam-queue-heading">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2
          id="jam-queue-heading"
          className="min-w-0 truncate text-[17px] font-semibold tracking-[-0.02em] text-white"
        >
          {from ? (
            <>
              Next from{' '}
              {open && from.uri ? (
                <ThingLink
                  uri={from.uri}
                  known={{ name: from.name, imageUrl: context?.image_url }}
                  onOpen={open}
                  title={from.name}
                  className="text-[var(--ink-secondary)] hover:text-white focus-visible:text-white"
                >
                  {from.name}
                </ThingLink>
              ) : (
                <span className="text-[var(--ink-secondary)]">{from.name}</span>
              )}
            </>
          ) : (
            'Next up'
          )}
          {/* On phones the search covers most of the queue. */}
          {songs.length > 1 && (
            <span className="ml-2 font-normal text-[var(--ink-secondary)] tabular-nums md:hidden">
              {songs.length}
            </span>
          )}
        </h2>
        {canControl && hasQueued && (
          <button
            type="button"
            title="Remove songs added by hand"
            onClick={() => void jam.clearQueue()}
            className="tactile-press shrink-0 cursor-pointer rounded-[6px] px-2 py-1 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none"
          >
            Clear queue
          </button>
        )}
      </div>
      <Songs
        jam={jam}
        songs={songs}
        people={people}
        ownImageUrl={ownImageUrl}
        canControl={canControl}
      />
      {/* Stays in sight under a long queue. */}
      <div className="sticky bottom-0 z-10 -mx-3 bg-[var(--bg-canvas)] px-3 pt-3 pb-5">
        {jam.error && (
          <p role="alert" className="mb-3 text-[13px] text-[var(--warning)]">
            {jam.error}
          </p>
        )}
        <AddSong jam={jam} />
      </div>
    </section>
  );
}

function Songs({
  jam,
  songs,
  people,
  ownImageUrl,
  canControl,
}: {
  jam: UseJamResult;
  songs: JamSong[];
  people: JamPerson[];
  ownImageUrl: string | null;
  canControl: boolean;
}) {
  /** The order somebody is dragging the songs into, until the host's bside has it too. */
  const [order, setOrder] = useState<string[] | null>(null);
  const items = useMemo<IndexedJamSong[]>(() => {
    const keys = jamSongKeys(songs);
    return songs.map((song, index) => ({
      key: keys[index],
      song,
      index,
      isQueued: song.is_queued ?? song.id != null,
      canMove: canControl && !isDjVoiceClip(song.uri),
    }));
  }, [songs, canControl]);
  const byKey = useMemo(() => new Map(items.map((item) => [item.key, item])), [items]);
  const sorted = useMemo(() => {
    if (!order) return items;
    const seen = new Set<string>();
    const placed: IndexedJamSong[] = [];
    for (const key of order) {
      const item = byKey.get(key);
      if (item && !seen.has(key)) {
        placed.push(item);
        seen.add(key);
      }
    }
    for (const item of items) {
      if (!seen.has(item.key)) placed.push(item);
    }
    return placed;
  }, [order, items, byKey]);
  const movableCount = useMemo(() => items.filter((item) => item.canMove).length, [items]);

  const move = async (key: string, nextKeys: string[]) => {
    const moved = byKey.get(key);
    if (!moved || !moved.canMove) return;
    const nextPos = nextKeys.indexOf(key);
    if (nextPos < 0) return;
    const beforeKey = nextKeys[nextPos + 1] ?? null;
    const beforeItem = beforeKey ? (byKey.get(beforeKey) ?? null) : null;
    if (beforeItem && !beforeItem.canMove) {
      setOrder(null);
      return;
    }
    const toIndex = beforeItem ? beforeItem.index : items.length;
    setOrder(nextKeys);
    await jam.moveSong({
      track_uri: moved.song.uri,
      queue_id: moved.song.queue_id ?? null,
      from_index: moved.index,
      before_queue_id: beforeItem?.song.queue_id ?? null,
      before_track_uri: beforeItem?.song.uri ?? null,
      to_index: toIndex,
    });
    setOrder(null);
  };

  const drop = (key: string) => {
    if (order && order.join('\0') !== items.map((item) => item.key).join('\0')) {
      void move(key, order);
    } else {
      setOrder(null);
    }
  };

  const faceOf = (song: JamSong) =>
    song.is_mine
      ? ownImageUrl
      : (people.find((person) => !person.is_you && person.name === song.added_by)?.image_url ??
        null);

  const step = (key: string, by: number) => {
    const keys = sorted.map((item) => item.key);
    const from = keys.indexOf(key);
    const to = from + by;
    if (from < 0 || to < 0 || to >= keys.length) return;
    if (!sorted[to]?.canMove) return;
    keys.splice(from, 1);
    keys.splice(to, 0, key);
    void move(key, keys);
  };

  if (songs.length === 0) {
    return (
      <p className="py-3 text-[14px] text-[var(--ink-secondary)]">
        No songs yet. Whatever anybody adds, everyone hears.
      </p>
    );
  }
  return (
    <Reorder.Group
      as="ul"
      axis="y"
      values={sorted.map((item) => item.key)}
      onReorder={(keys) => setOrder(keys)}
    >
      {sorted.map((item) => {
        const { key, song, index, isQueued } = item;
        const canRemove =
          isQueued &&
          (canControl || song.is_mine) &&
          (song.id != null || Boolean(song.queue_id));
        const canMove = item.canMove && movableCount > 1;
        return (
          <SongRow
            key={key}
            itemKey={key}
            song={song}
            isQueued={isQueued}
            faceUrl={faceOf(song)}
            canMove={canMove}
            onPlay={
              canControl
                ? () =>
                    void jam.playQueueItem({
                      index,
                      uri: song.uri,
                      uid: song.queue_id ?? song.context_uid ?? null,
                    })
                : undefined
            }
            onRemove={
              canRemove
                ? () =>
                    void jam.removeSong({
                      id: song.id,
                      queue_id: song.queue_id ?? null,
                      track_uri: song.uri,
                    })
                : undefined
            }
            onDrop={() => drop(key)}
            onStep={(by) => step(key, by)}
          />
        );
      })}
    </Reorder.Group>
  );
}

function SongRow({
  itemKey,
  song,
  isQueued,
  faceUrl,
  canMove,
  onPlay,
  onRemove,
  onDrop,
  onStep,
}: {
  itemKey: string;
  song: JamSong;
  isQueued: boolean;
  /** The picture of whoever added it. */
  faceUrl: string | null;
  canMove: boolean;
  onPlay?: () => void;
  onRemove?: () => void;
  onDrop: () => void;
  onStep: (by: number) => void;
}) {
  const drag = useDragControls();
  const hasActions = canMove || onRemove !== undefined;
  const handleKey = (event: KeyboardEvent) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    onStep(by);
  };

  const trackContent = (
    <>
      {isDjVoiceClip(song.uri) ? (
        <DjCoverArt simplified className="h-11 w-11 shrink-0 rounded-[4px]" />
      ) : (
        <CoverArt
          src={song.cover_url}
          alt={song.name}
          size="md"
          disableCrossfade
          className="rounded-[4px]"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-medium text-white">{song.name}</div>
        <div className="mt-0.5 truncate text-[14px] text-[var(--ink-secondary)]">
          {song.artist_name}
        </div>
      </div>
    </>
  );

  return (
    <Reorder.Item
      as="li"
      value={itemKey}
      dragListener={false}
      dragControls={drag}
      onDragEnd={onDrop}
      className={cn(
        'group relative -mx-2 flex items-center gap-3.5 rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2',
        onPlay && 'hover:bg-white/[0.045]',
      )}
    >
      {onPlay ? (
        <button
          type="button"
          data-row-play=""
          onClick={onPlay}
          aria-label={`Play ${song.name}`}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 text-left outline-none after:absolute after:inset-0 after:rounded-[8px] focus-visible:after:ring-2 focus-visible:after:ring-white/40 focus-visible:after:ring-inset"
        >
          {trackContent}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3.5">{trackContent}</div>
      )}
      <div className="relative z-[1] flex shrink-0 items-center gap-2.5">
        {song.is_pick && (
          <span title="Picked by Smart Shuffle" className="shrink-0 text-[var(--ink-muted)]">
            <PickIcon className="h-[18px] w-[18px]" />
            <span className="sr-only">Picked by Smart Shuffle</span>
          </span>
        )}
        {/* With a pointer the buttons take the place of who added it, in the same cell, so the
            plus never moves. A finger needs them all the time, next to it. */}
        <div className="grid items-center justify-items-end [@media(hover:none)]:flex [@media(hover:none)]:gap-1">
          {(isQueued || song.added_by) && (
            <div
              className={cn(
                'flex items-center [grid-area:1/1]',
                hasActions &&
                  'transition-opacity [@media(hover:hover)]:group-focus-within:opacity-0 [@media(hover:hover)]:group-hover:opacity-0',
              )}
            >
              {song.added_by ? (
                <AddedBy
                  name={song.added_by}
                  imageUrl={faceUrl}
                  isYou={song.is_mine}
                  className="max-w-none"
                />
              ) : (
                <span title="Added by hand" className="shrink-0 text-[var(--ink-secondary)]">
                  <ListMusic aria-hidden="true" className="size-4" />
                  <span className="sr-only">Added by hand</span>
                </span>
              )}
            </div>
          )}
          {hasActions && (
            <div className="flex items-center opacity-0 transition-opacity [grid-area:1/1] group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
              {onRemove && (
                <button
                  type="button"
                  onClick={onRemove}
                  aria-label={`Remove ${song.name}`}
                  title="Remove"
                  className={ICON_BUTTON}
                >
                  <X className="h-[18px] w-[18px]" />
                </button>
              )}
              {canMove && (
                <button
                  type="button"
                  onPointerDown={(event) => drag.start(event)}
                  onKeyDown={handleKey}
                  aria-label={`Move ${song.name}. Use the arrow keys.`}
                  title="Drag to move"
                  className={`${ICON_BUTTON} touch-none cursor-grab active:cursor-grabbing`}
                >
                  <GripVertical className="h-[18px] w-[18px]" />
                </button>
              )}
            </div>
          )}
        </div>
        <RowSaveButton
          song={{
            uri: song.uri,
            name: song.name,
            artistNames: song.artist_name,
            coverUrl: song.cover_url,
          }}
        />
      </div>
    </Reorder.Item>
  );
}
