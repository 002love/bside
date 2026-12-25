import { useMemo, useState, type KeyboardEvent } from 'react';
import { GripVertical, X } from 'lucide-react';
import { Reorder, useDragControls } from 'motion/react';
import { CoverArt } from '@/components/CoverArt';
import { AddSong } from '@/components/jam/AddSong';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { AddedBy } from '@/components/room/AddedBy';
import type { UseJamResult } from '@/hooks/useJam';
import { cn } from '@/lib/utils';
import type { JamPerson, JamSong } from '@/types/jam';

/** More than this only on request. */
const SHOWN_SONGS = 8;

const ICON_BUTTON =
  'tactile-press inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none';

/** The queue everyone shares, and the search that fills it. */
export function JamQueue({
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
  return (
    <section aria-labelledby="jam-queue-heading">
      <h2
        id="jam-queue-heading"
        className="mb-2 text-[17px] font-semibold tracking-[-0.02em] text-white"
      >
        Next up
        {/* On phones the search covers most of the queue. */}
        {songs.length > 1 && (
          <span className="ml-2 font-normal text-[var(--ink-secondary)] tabular-nums md:hidden">
            {songs.length}
          </span>
        )}
      </h2>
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
  const [showsAll, setShowsAll] = useState(false);
  /** The order somebody is dragging the songs into, until the host's bside has it too. */
  const [order, setOrder] = useState<number[] | null>(null);
  const byId = useMemo(() => new Map(songs.map((song) => [song.id, song])), [songs]);
  const sorted = order
    ? [
        ...order.flatMap((id) => byId.get(id) ?? []),
        ...songs.filter((song) => !order.includes(song.id)),
      ]
    : songs;
  const shown = showsAll ? sorted : sorted.slice(0, SHOWN_SONGS);
  const hidden = sorted.length - shown.length;

  const move = async (id: number, next: number[]) => {
    const before = next[next.indexOf(id) + 1] ?? null;
    setOrder(next);
    await jam.moveSong(id, before);
    setOrder(null);
  };
  const drop = (id: number) => {
    if (order && order.join() !== songs.map((song) => song.id).join()) void move(id, order);
    else setOrder(null);
  };
  const faceOf = (song: JamSong) =>
    song.is_mine
      ? ownImageUrl
      : (people.find((person) => !person.is_you && person.name === song.added_by)?.image_url ??
        null);
  const step = (id: number, by: number) => {
    const ids = sorted.map((song) => song.id);
    const from = ids.indexOf(id);
    const to = from + by;
    if (to < 0 || to >= ids.length) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    void move(id, ids);
  };

  if (songs.length === 0) {
    return (
      <p className="py-3 text-[14px] text-[var(--ink-secondary)]">
        No songs yet. Whatever anybody adds, everyone hears.
      </p>
    );
  }
  return (
    <>
      <Reorder.Group
        as="ul"
        axis="y"
        values={shown.map((song) => song.id)}
        onReorder={(ids) => setOrder([...ids, ...sorted.slice(shown.length).map((s) => s.id)])}
      >
        {shown.map((song) => (
          <SongRow
            key={song.id}
            song={song}
            faceUrl={faceOf(song)}
            canMove={canControl && songs.length > 1}
            onRemove={
              canControl || song.is_mine ? () => void jam.removeSong(song.id) : undefined
            }
            onDrop={() => drop(song.id)}
            onStep={(by) => step(song.id, by)}
          />
        ))}
      </Reorder.Group>
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setShowsAll(true)}
          className="tactile-press mt-2 h-10 cursor-pointer text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white"
        >
          Show {hidden} more
        </button>
      )}
    </>
  );
}

function SongRow({
  song,
  faceUrl,
  canMove,
  onRemove,
  onDrop,
  onStep,
}: {
  song: JamSong;
  /** The picture of whoever added it. */
  faceUrl: string | null;
  canMove: boolean;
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

  return (
    <Reorder.Item
      as="li"
      value={song.id}
      dragListener={false}
      dragControls={drag}
      onDragEnd={onDrop}
      className="group relative flex items-center gap-3.5 bg-[var(--bg-canvas)] py-2"
    >
      <CoverArt
        src={song.cover_url}
        alt={song.name}
        size="md"
        disableCrossfade
        className="rounded-[4px]"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-medium text-white">{song.name}</div>
        <div className="mt-0.5 truncate text-[14px] text-[var(--ink-secondary)]">
          {song.artist_name}
        </div>
      </div>
      <RowSaveButton
        song={{
          uri: song.uri,
          name: song.name,
          artistNames: song.artist_name,
          coverUrl: song.cover_url,
        }}
      />
      <AddedBy
        name={song.added_by}
        imageUrl={faceUrl}
        isYou={song.is_mine}
        className={cn(
          'transition-opacity',
          hasActions &&
            '[@media(hover:hover)]:group-focus-within:opacity-0 [@media(hover:hover)]:group-hover:opacity-0',
        )}
      />
      {/* With a pointer they take the place of the name. A finger needs them all the time. */}
      <div className="absolute inset-y-0 -right-2.5 flex shrink-0 items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:-mr-2.5 [@media(hover:none)]:-ml-2 [@media(hover:none)]:opacity-100">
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
    </Reorder.Item>
  );
}
