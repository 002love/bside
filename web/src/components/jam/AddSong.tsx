import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Loader2, Plus, Search } from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { PopoverSurface } from '@/components/ui/popover';
import type { UseJamResult } from '@/hooks/useJam';
import { searchSongs } from '@/lib/jamApi';
import { PartyApiError, parseSpotifyTrackInput } from '@/lib/partyApi';
import { cn, formatDuration } from '@/lib/utils';
import type { PartyTrackChoice } from '@/types/party';

const SEARCH_DELAY_MS = 280;
const SHOWN_RESULTS = 6;
/** What the results need. With less below the field they go above it. */
const RESULTS_HEIGHT = 420;

type AddedSong = Parameters<UseJamResult['addSong']>[0];

/** The search that fills the queue. What it finds floats, so that the field never moves. */
export function AddSong({ jam }: { jam: UseJamResult }) {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [place, setPlace] = useState<{ side: 'top' | 'bottom'; width: number }>({
    side: 'top',
    width: 456,
  });
  const [active, setActive] = useState(0);
  const fieldRef = useRef<HTMLLabelElement>(null);
  const listId = useId();
  const { found, problem, pasted } = useSearch(query);
  const isBusy = jam.pending === 'add';
  const choices: AddedSong[] = pasted ? [{ uri: pasted }] : (found ?? []).slice(0, SHOWN_RESULTS);
  const isShown = isOpen && query.trim() !== '';

  const open = () => {
    const field = fieldRef.current?.getBoundingClientRect();
    if (field && field.width > 0) {
      const below = window.innerHeight - field.bottom;
      const side = below < RESULTS_HEIGHT && field.top > below ? 'top' : 'bottom';
      setPlace({ side, width: field.width });
    }
    setIsOpen(true);
  };
  const add = async (song: AddedSong | undefined) => {
    if (!song || isBusy) return;
    if (await jam.addSong(song)) {
      setQuery('');
      setActive(0);
      setIsOpen(false);
    }
  };
  const handleKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      setQuery('');
      setIsOpen(false);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (isShown) void add(choices[active]);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && choices.length > 0) {
      event.preventDefault();
      const by = event.key === 'ArrowDown' ? 1 : -1;
      setActive((was) => (was + by + choices.length) % choices.length);
    }
  };

  return (
    <>
      <label ref={fieldRef} className="relative flex w-full items-center">
        <span className="sr-only">Add a song</span>
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-[18px] h-[18px] w-[18px] text-[var(--ink-secondary)]"
        />
        <input
          type="search"
          role="combobox"
          aria-expanded={isShown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            isShown && choices.length > 0 ? `${listId}-${active}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          value={query}
          onFocus={open}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            open();
          }}
          onKeyDown={handleKey}
          placeholder="Add a song"
          className="h-11 w-full appearance-none rounded-full bg-[var(--surface-control)] pr-5 pl-12 text-[15px] text-white outline-none placeholder:text-[var(--ink-secondary)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] max-sm:h-12 max-sm:text-[16px]"
        />
      </label>
      <PopoverSurface
        open={isShown}
        onClose={() => setIsOpen(false)}
        anchorRef={fieldRef}
        side={place.side}
        preferredWidth={place.width}
        className="overflow-y-auto p-1.5"
      >
        <ul id={listId} role="listbox" aria-label="Songs to add">
          {choices.map((song, index) => (
            <li
              key={song.uri}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              aria-label={song.name ? `Add ${song.name} by ${song.all_artists}` : undefined}
              // The field keeps the focus, for the next song.
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => setActive(index)}
              onClick={() => void add(song)}
              className={cn(
                'flex min-h-12 cursor-pointer items-center gap-3.5 rounded-[8px] px-2.5 py-1.5 text-left',
                index === active && 'bg-white/[0.07]',
                isBusy && 'opacity-60',
              )}
            >
              {pasted ? (
                <span className="flex-1 pl-1 text-[14px] font-medium text-white">
                  Add the song from this link
                </span>
              ) : (
                <>
                  <CoverArt
                    src={song.cover_url}
                    alt={song.name ?? ''}
                    size="md"
                    className="rounded-[4px]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-white">
                      {song.name}
                    </span>
                    <span className="block truncate text-[13px] text-[var(--ink-secondary)]">
                      {song.all_artists}
                    </span>
                  </span>
                  {song.duration_ms ? (
                    <span className="font-mono text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {formatDuration(song.duration_ms)}
                    </span>
                  ) : null}
                </>
              )}
              <Plus aria-hidden="true" className="h-5 w-5 shrink-0 text-[var(--ink-secondary)]" />
            </li>
          ))}
        </ul>
        {!pasted && !found && (
          <Loader2
            aria-label="Searching"
            className="m-3.5 h-5 w-5 animate-spin text-[var(--ink-muted)]"
          />
        )}
        {!pasted && found?.length === 0 && (
          <p role="status" className="px-3 py-3.5 text-[14px] text-[var(--ink-secondary)]">
            {problem ?? 'Nothing found. A pasted Spotify link works too.'}
          </p>
        )}
      </PopoverSurface>
    </>
  );
}

function useSearch(query: string) {
  const [found, setFound] = useState<PartyTrackChoice[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const text = query.trim();
  const pasted = useMemo(() => parseSpotifyTrackInput(text), [text]);

  useEffect(() => {
    if (pasted || !text) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchSongs(text, controller.signal)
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
  }, [text, pasted]);

  return { found, problem, pasted };
}
