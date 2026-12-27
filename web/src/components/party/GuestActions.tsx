import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Clock, Loader2, Pencil, Plus, Search, X } from 'lucide-react';
import { GuestRowPlaceholders, GuestTrackRow } from '@/components/party/GuestTrackRow';
import { GuestAvatar } from '@/components/party/GuestAvatar';
import { fitAboveKeyboard } from '@/components/party/fitAboveKeyboard';
import { FIELD, INPUT, PRIMARY } from '@/components/party/guestStyles';
import { PartyApiError, parseSpotifyTrackInput } from '@/lib/partyApi';
import type { PartyGuestApi, PartyWish } from '@/lib/partyGuest';
import { cn, formatDuration } from '@/lib/utils';
import type { PartyGuestRoom, PartyTrackChoice } from '@/types/party';

const ICON_BUTTON =
  'tactile-press-icon inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white disabled:cursor-default disabled:opacity-40';

export function GuestActions({
  api,
  room,
  accent,
  awayReason,
  cooldownLeft,
  onCooldown,
  onAdded,
  lyrics,
  arriving = false,
}: {
  api: PartyGuestApi;
  room: PartyGuestRoom;
  accent: string;
  awayReason: string | null;
  cooldownLeft: number;
  onCooldown: (seconds: number) => void;
  onAdded: () => void;
  lyrics: ReactNode;
  /** The greeting is still up, and the guest's own circle with it. */
  arriving?: boolean;
}) {
  const [mode, setMode] = useState<'add' | 'rename' | null>(null);
  const [name, setName] = useState(() => api.savedName());
  const [draft, setDraft] = useState(name);
  const [nameRequired, setNameRequired] = useState(false);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const busy = saving || adding !== null;
  const requiresName = room.require_name || nameRequired;
  const needsName = nameRequired || (requiresName && !name.trim());
  const naming = mode === 'rename' || needsName;
  const max = room.max_tracks_per_guest;
  const remaining = Math.max(0, max - (room.you?.active_queued ?? 0));
  const paused = room.status === 'paused';
  const unavailable = awayReason !== null || paused;
  const canAdd = !unavailable && remaining > 0 && cooldownLeft === 0;
  const { found, problem, pasted, loading } = useGuestSearch(
    api,
    mode === 'add' && !naming && !unavailable ? query.trim() : '',
  );

  useEffect(() => {
    if (!added) return;
    const timer = window.setTimeout(() => setAdded(null), 3200);
    return () => window.clearTimeout(timer);
  }, [added]);

  const close = () => {
    setMode(null);
    setError(null);
    setQuery('');
  };

  const saveName = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = draft.trim();
    if (busy || awayReason !== null || (requiresName && !cleaned)) return;
    setSaving(true);
    setError(null);
    try {
      await api.rename(cleaned);
      setName(cleaned);
      setNameRequired(false);
      if (mode === 'rename') close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save your name.');
    } finally {
      setSaving(false);
    }
  };

  const add = async (track: PartyWish) => {
    if (!canAdd || busy || naming) return;
    setAdding(track.uri);
    setError(null);
    try {
      const entry = await api.queue(track);
      setAdded(entry.track_name);
      close();
      onAdded();
    } catch (err) {
      if (err instanceof PartyApiError && err.retryAfterSecs && err.retryAfterSecs > 0) {
        onCooldown(err.retryAfterSecs);
      } else if (err instanceof PartyApiError && err.code === 'name_required') {
        setNameRequired(true);
      } else {
        setError(err instanceof PartyApiError ? err.message : 'Couldn’t add that song right now.');
      }
    } finally {
      setAdding(null);
    }
  };

  const notice = awayReason
    ? `${awayReason} This page keeps trying.`
    : paused
      ? 'The host paused requests.'
      : null;

  const addButton = (track: PartyWish) => (
    <button
      type="button"
      aria-label={track.name ? `Add ${track.name}` : 'Add the pasted song'}
      disabled={!canAdd || busy}
      onClick={() => void add(track)}
      className={cn(
        ICON_BUTTON,
        'bg-[var(--surface-raised)] text-white hover:bg-[var(--surface-raised-hover)]',
      )}
    >
      {adding === track.uri ? (
        <Loader2 className="size-5 animate-spin" />
      ) : (
        <Plus className="size-5" />
      )}
    </button>
  );

  return (
    <Dialog.Root
      open={mode !== null}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <div className="flex items-center gap-3">
        {notice ? (
          <p role="status" className="text-[15px] text-[var(--warning)]">
            {notice}
          </p>
        ) : (
          <button
            type="button"
            className={cn(PRIMARY, 'min-w-0 flex-1 px-3')}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setDraft(name);
              setAdded(null);
              setMode('add');
            }}
          >
            <Plus className="size-5" aria-hidden="true" style={{ color: accent }} />
            Add a song
          </button>
        )}

        {lyrics}
      </div>
      <div className="mt-1 flex min-h-11 items-center justify-between gap-3 text-[14px] text-[var(--ink-secondary)]">
        <button
          type="button"
          aria-label="Change your name"
          title="Change your name"
          className="flex h-11 min-w-0 max-w-[50%] cursor-pointer items-center gap-2 hover:text-white"
          disabled={awayReason !== null}
          onClick={(event) => {
            opener.current = event.currentTarget;
            setDraft(name);
            setMode('rename');
          }}
        >
          {name && (
            // Out of sight until the greeting's face has landed on it.
            <span data-guest-me className={cn('rounded-full', arriving && 'opacity-0')}>
              <GuestAvatar name={name} className="size-6" />
            </span>
          )}
          <span className="truncate">{name || room.you?.name || 'Guest'}</span>
          <Pencil aria-hidden="true" className="size-3.5 shrink-0" />
        </button>
        {added && (
          <span
            role="status"
            className="animate-fade-up flex min-w-0 items-center gap-1.5 text-white"
          >
            <Check aria-hidden="true" className="size-4 shrink-0" style={{ color: accent }} />
            <span className="truncate">Added {added}</span>
          </span>
        )}
        {!added && !room.jam && !unavailable && (
          <Allowance cooldownLeft={cooldownLeft} remaining={remaining} max={max} accent={accent} />
        )}
      </div>

      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 animate-[bsideFadeIn_200ms_ease-out] bg-black/70" />
        <Dialog.Content
          ref={fitAboveKeyboard}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            opener.current?.focus({ preventScroll: true });
          }}
          className={cn(
            'group animate-sheet-in edge-x edge-b fixed inset-x-0 top-[var(--guest-top,0px)] z-50 mx-auto flex h-[var(--guest-height,100dvh)] w-full flex-col overflow-y-auto overscroll-contain bg-[var(--bg-canvas)] text-white outline-none sm:top-[calc(var(--guest-top,0px)+var(--guest-height,100dvh)/2)] sm:h-[min(42rem,var(--guest-height,100dvh)*0.9)] sm:has-[form]:h-auto sm:has-[form]:max-h-[var(--guest-height,100dvh)] sm:-translate-y-1/2 sm:max-w-lg sm:rounded-[22px] sm:bg-[var(--surface-overlay)] sm:shadow-[var(--shadow-modal)] sm:ring-1 sm:ring-[var(--hairline-strong)]',
            !naming &&
              'data-compact:sm:top-[var(--guest-top,0px)] data-compact:sm:h-[var(--guest-height,100dvh)] data-compact:sm:translate-y-0 data-compact:sm:rounded-none',
          )}
        >
          <div
            className={cn(
              'sticky top-0 z-10 shrink-0 bg-inherit px-5 pt-[max(12px,env(safe-area-inset-top))] pb-3 group-data-compact:static',
              !naming &&
                'group-data-compact:grid group-data-compact:grid-cols-[minmax(0,1fr)_auto] group-data-compact:items-center group-data-compact:gap-x-4 group-data-compact:pt-2 group-data-compact:pb-2',
            )}
          >
            <div
              className={cn(
                'mb-3 flex items-center justify-between gap-2',
                !naming && 'group-data-compact:order-2 group-data-compact:mb-0',
              )}
            >
              <Dialog.Title
                className={cn(
                  'font-display text-[24px] font-bold',
                  !naming && 'group-data-compact:sr-only',
                )}
              >
                {naming ? 'Your name' : 'Add a song'}
              </Dialog.Title>
              <Dialog.Close aria-label="Close" disabled={busy} className={cn(ICON_BUTTON, '-mr-2')}>
                <X className="size-6" />
              </Dialog.Close>
            </div>

            {!naming && (
              <div className={cn(FIELD, 'group-data-compact:order-1')}>
                <Search
                  aria-hidden="true"
                  className="size-[18px] shrink-0 text-[var(--ink-body)]"
                />
                <input
                  ref={search}
                  autoFocus
                  aria-label="Search for a song"
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                      event.currentTarget.blur();
                  }}
                  disabled={unavailable}
                  placeholder="Song, artist or Spotify link"
                  className={INPUT}
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery('');
                      setError(null);
                      search.current?.focus();
                    }}
                    className={ICON_BUTTON}
                  >
                    <X className="size-5" />
                  </button>
                )}
              </div>
            )}

            {notice && (
              <p
                role="status"
                className="order-3 col-span-2 mt-3 text-[14px] text-[var(--warning)]"
              >
                {notice}
              </p>
            )}
            {error ? (
              <p
                role="alert"
                className="order-3 col-span-2 mt-3 text-[14px] break-words text-[#ffb1b4]"
              >
                {error}
              </p>
            ) : (
              !naming &&
              !canAdd &&
              !notice && (
                <p className="order-3 col-span-2 mt-3 text-[14px] text-[var(--ink-secondary)]">
                  {remaining === 0
                    ? 'You can add another song when one of yours plays.'
                    : `You can add another song in ${cooldownLeft}s.`}
                </p>
              )
            )}
          </div>

          {naming ? (
            <form onSubmit={saveName} className="px-5 pb-6">
              <p className="mb-5 text-[15px] leading-relaxed text-[var(--ink-secondary)]">
                {needsName
                  ? 'The host asks for your name before you add a song.'
                  : 'Everyone will see this name next to your songs.'}
              </p>
              <label className={cn(FIELD, 'px-5')}>
                {draft.trim() && <GuestAvatar name={draft} className="-ml-3 size-9" />}
                <input
                  autoFocus
                  type="text"
                  aria-label="Your name"
                  placeholder="Your name"
                  maxLength={32}
                  autoComplete="nickname"
                  enterKeyHint="done"
                  value={draft}
                  readOnly={saving}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setError(null);
                  }}
                  className={INPUT}
                />
              </label>
              <button
                type="submit"
                disabled={saving || awayReason !== null || (requiresName && !draft.trim())}
                className={cn(PRIMARY, 'mt-4')}
              >
                {saving ? 'Saving…' : mode === 'add' ? 'Continue' : 'Save name'}
              </button>
            </form>
          ) : (
            !unavailable && (
              <div className="px-5 pb-6">
                {!query.trim() ? (
                  <p className="pt-2 text-[15px] leading-relaxed text-[var(--ink-secondary)]">
                    Tap + next to a song to add it to the queue.
                  </p>
                ) : loading && found.length === 0 ? (
                  <div role="status" className="animate-pulse motion-reduce:animate-none">
                    <span className="sr-only">Searching…</span>
                    <GuestRowPlaceholders count={pasted ? 1 : 5} />
                  </div>
                ) : pasted && found.length === 0 ? (
                  <GuestTrackRow
                    isLink
                    title="Spotify song link"
                    subtitle="Add this song to the queue"
                    action={addButton({ uri: pasted })}
                  />
                ) : found.length > 0 ? (
                  <div
                    aria-busy={loading}
                    className={cn('transition-opacity duration-200', loading && 'opacity-60')}
                  >
                    {found.map((item, place) => (
                      <GuestTrackRow
                        key={item.uri}
                        place={place}
                        coverUrl={item.cover_url}
                        title={item.name}
                        subtitle={item.all_artists || 'Spotify'}
                        meta={item.duration_ms ? formatDuration(item.duration_ms) : undefined}
                        action={addButton(item)}
                      />
                    ))}
                  </div>
                ) : (
                  <p
                    role="status"
                    className="pt-2 text-[15px] leading-relaxed text-[var(--ink-secondary)]"
                  >
                    {problem ?? 'No songs found. Try the artist’s name or a Spotify link.'}
                  </p>
                )}
              </div>
            )
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// What is found belongs to the text in the field, including while the debounce timer is running.
function useGuestSearch(api: PartyGuestApi, query: string) {
  const [result, setResult] = useState<{
    query: string;
    items: PartyTrackChoice[];
    error?: string;
  } | null>(null);
  const pasted = parseSpotifyTrackInput(query);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(
      async () => {
        try {
          const items = await api.search(query, controller.signal);
          if (!controller.signal.aborted) setResult({ query, items });
        } catch (err) {
          if (controller.signal.aborted) return;
          const error =
            err instanceof PartyApiError
              ? err.message
              : 'Search isn’t working right now. A Spotify song link still works.';
          setResult({ query, items: [], error });
        }
      },
      // A thumb types slower than keys do, and each pause costs the host a Spotify search.
      pasted ? 80 : 450,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, query, pasted]);

  const current = result?.query === query ? result : null;
  // While a word grows or is taken back, its matches stay instead of blinking. A pasted link is
  // about one song only, so nothing else may stand under it.
  const earlier =
    !pasted && result && (query.startsWith(result.query) || result.query.startsWith(query))
      ? result.items
      : [];
  return { found: current?.items ?? earlier, problem: current?.error, pasted, loading: !current };
}

function Allowance({
  cooldownLeft,
  remaining,
  max,
  accent,
}: {
  cooldownLeft: number;
  remaining: number;
  max: number;
  accent: string;
}) {
  if (cooldownLeft > 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--ink-secondary)]">
        <Clock className="h-3.5 w-3.5" />
        <span className="tabular-nums">Next in {cooldownLeft}s</span>
      </span>
    );
  }
  const label =
    remaining === 0
      ? 'Queue limit reached'
      : `${remaining} ${remaining === 1 ? 'song' : 'songs'} left`;
  return (
    <span className="inline-flex shrink-0 items-center gap-2 text-[var(--ink-secondary)]">
      {max <= 6 && (
        <span className="flex items-center gap-1" aria-hidden="true">
          {Array.from({ length: max }, (_, i) => (
            <span
              key={i}
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: i < remaining ? accent : 'rgba(255,255,255,0.18)' }}
            />
          ))}
        </span>
      )}
      {label}
    </span>
  );
}
