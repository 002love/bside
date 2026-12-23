import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { GripVertical, Loader2, Plus, Search, X } from 'lucide-react';
import { Reorder, useDragControls } from 'motion/react';
import { CoverArt } from '@/components/CoverArt';
import type { UseJamResult } from '@/hooks/useJam';
import { searchSongs } from '@/lib/jamApi';
import { PartyApiError, parseSpotifyTrackInput } from '@/lib/partyApi';
import { formatDuration } from '@/lib/utils';
import type { JamSong } from '@/types/jam';
import type { PartyTrackChoice } from '@/types/party';

/** More than this only on request. */
const SHOWN_SONGS = 8;
const SEARCH_DELAY_MS = 280;

const ICON_BUTTON =
  'tactile-press inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none';

/** The queue everyone shares, and the search that fills it. */
export function JamQueue({
  jam,
  songs,
  canControl,
}: {
  jam: UseJamResult;
  songs: JamSong[];
  canControl: boolean;
}) {
  const [query, setQuery] = useState('');
  const isSearching = query.trim().length > 0;

  return (
    <section aria-labelledby="jam-queue-heading" className="mt-10 lg:mt-12">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2
          id="jam-queue-heading"
          className="text-[18px] font-semibold tracking-[-0.02em] text-white"
        >
          Next up
        </h2>
        <label className="relative flex w-full items-center sm:w-[320px]">
          <span className="sr-only">Add a song</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 h-4 w-4 text-[var(--ink-secondary)]"
          />
          <input
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setQuery('');
            }}
            placeholder="Add a song"
            className="h-10 w-full appearance-none rounded-[9px] bg-[var(--surface-control)] pr-3 pl-9 text-[14px] text-white outline-none placeholder:text-[var(--ink-secondary)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] max-sm:h-11 max-sm:text-[16px]"
          />
        </label>
      </div>
      {jam.error && (
        <p role="alert" className="mt-4 text-[13px] text-[var(--warning)]">
          {jam.error}
        </p>
      )}
      <div className="mt-4">
        {isSearching ? (
          <Results query={query} jam={jam} onAdded={() => setQuery('')} />
        ) : (
          <Songs jam={jam} songs={songs} canControl={canControl} />
        )}
      </div>
    </section>
  );
}

function Songs({
  jam,
  songs,
  canControl,
}: {
  jam: UseJamResult;
  songs: JamSong[];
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
          className="tactile-press mt-2 h-10 cursor-pointer text-[13px] font-medium text-[var(--ink-secondary)] hover:text-white"
        >
          Show {hidden} more
        </button>
      )}
    </>
  );
}

function SongRow({
  song,
  canMove,
  onRemove,
  onDrop,
  onStep,
}: {
  song: JamSong;
  canMove: boolean;
  onRemove?: () => void;
  onDrop: () => void;
  onStep: (by: number) => void;
}) {
  const drag = useDragControls();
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
      <CoverArt src={song.cover_url} alt={song.name} size="md" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-medium text-white">{song.name}</div>
        <div className="truncate text-[13px] text-[var(--ink-secondary)]">{song.artist_name}</div>
      </div>
      <span className="max-w-[30%] shrink-0 truncate text-[13px] text-[var(--ink-secondary)]">
        {song.is_mine ? 'You' : song.added_by}
      </span>
      <div className="flex shrink-0 items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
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

function Results({
  query,
  jam,
  onAdded,
}: {
  query: string;
  jam: UseJamResult;
  onAdded: () => void;
}) {
  const [found, setFound] = useState<PartyTrackChoice[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const pasted = useMemo(() => parseSpotifyTrackInput(query), [query]);

  useEffect(() => {
    if (pasted) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchSongs(query.trim(), controller.signal)
        .then((songs) => {
          setFound(songs);
          setProblem(null);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setFound([]);
          setProblem(err instanceof PartyApiError ? err.message : 'Search does not work right now.');
        });
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, pasted]);

  const add = async (song: Parameters<UseJamResult['addSong']>[0]) => {
    if (await jam.addSong(song)) onAdded();
  };
  const isBusy = jam.pending === 'add';

  if (pasted) {
    return (
      <button
        type="button"
        disabled={isBusy}
        onClick={() => void add({ uri: pasted })}
        className="tactile-press flex h-12 cursor-pointer items-center gap-3 text-[14px] font-medium text-white disabled:opacity-45"
      >
        <Plus className="h-5 w-5 text-[var(--ink-secondary)]" />
        Add the song from this link
      </button>
    );
  }
  if (!found) {
    return (
      <Loader2
        aria-label="Searching"
        className="my-3 h-5 w-5 animate-spin text-[var(--ink-muted)]"
      />
    );
  }
  if (found.length === 0) {
    return (
      <p className="py-3 text-[14px] text-[var(--ink-secondary)]">
        {problem ?? 'Nothing found. A pasted Spotify link works too.'}
      </p>
    );
  }
  return (
    <ul>
      {found.slice(0, SHOWN_SONGS).map((song) => (
        <li key={song.uri}>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void add(song)}
            aria-label={`Add ${song.name} by ${song.all_artists}`}
            className="group flex w-full cursor-pointer items-center gap-3.5 py-2 text-left focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none disabled:opacity-60"
          >
            <CoverArt src={song.cover_url} alt={song.name} size="md" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium text-white">{song.name}</span>
              <span className="block truncate text-[13px] text-[var(--ink-secondary)]">
                {song.all_artists}
              </span>
            </span>
            {song.duration_ms ? (
              <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                {formatDuration(song.duration_ms)}
              </span>
            ) : null}
            <span className="flex h-10 w-10 items-center justify-center text-[var(--ink-secondary)] group-hover:text-white">
              <Plus aria-hidden="true" className="h-5 w-5" />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
