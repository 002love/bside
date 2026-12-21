import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { AlertCircle, Check, Clock, Link2, Loader2, Plus, Search, Users, X } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { CoverArt } from '@/components/CoverArt';
import { PixelEq } from '@/components/PixelEq';
import { AmbientArtGlow, EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useCoverAccent } from '@/lib/extractColor';
import {
  PartyApiError,
  getGuestPartyRoom,
  isPartyGuestRoomSnapshot,
  joinGuestPartyRoom,
  parseSpotifyTrackInput,
  partyGuestStreamUrl,
  queueGuestPartyTrack,
  searchGuestPartyTracks,
} from '@/lib/partyApi';
import { cn, formatDuration } from '@/lib/utils';
import type {
  PartyGuestRoomSnapshot,
  PublicPartyRequestItem,
  SearchTrackItem,
} from '@/types/party';

const GUEST_ID_STORAGE_KEY = 'bside:party-guest-id';
const GUEST_NAME_STORAGE_KEY = 'bside:party-guest-name';

function loadOrCreateGuestId(): string {
  try {
    const existing = window.localStorage.getItem(GUEST_ID_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{4,64}$/.test(existing)) {
      return existing;
    }
    const bytes = new Uint8Array(12);
    window.crypto.getRandomValues(bytes);
    const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const fresh = `g_${suffix}`;
    window.localStorage.setItem(GUEST_ID_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return `g_${Math.random().toString(36).slice(2, 14)}`;
  }
}

function loadStoredGuestName(): string {
  try {
    return window.localStorage.getItem(GUEST_NAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveStoredGuestName(name: string) {
  try {
    if (name.trim()) {
      window.localStorage.setItem(GUEST_NAME_STORAGE_KEY, name.trim());
    } else {
      window.localStorage.removeItem(GUEST_NAME_STORAGE_KEY);
    }
  } catch {
    // Ignore private-mode storage errors
  }
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

type Toast = { id: number; kind: 'success' | 'error'; message: string };

export interface PartyGuestPageProps {
  code: string;
}

export function PartyGuestPage({ code }: PartyGuestPageProps) {
  const [guestId] = useState<string>(() => loadOrCreateGuestId());
  const [guestName, setGuestName] = useState<string>(() => loadStoredGuestName());
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(() => loadStoredGuestName());
  const [savingName, setSavingName] = useState(false);

  const [room, setRoom] = useState<PartyGuestRoomSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [closedReason, setClosedReason] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchTrackItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [queueingUri, setQueueingUri] = useState<string | null>(null);
  // Songs added from this page in the last few seconds, shown with a check instead of "+".
  const [justAddedUris, setJustAddedUris] = useState<ReadonlySet<string>>(() => new Set());
  const [toast, setToast] = useState<Toast | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const toastTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBarRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((kind: Toast['kind'], message: string) => {
    setToast({ id: Date.now(), kind, message });
    if (toastTimerRef.current != null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), kind === 'error' ? 5_000 : 3_200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    document.title = room ? `${room.room_name} — bside` : 'Party queue — bside';
  }, [room]);

  // Initial fetch + real-time SSE subscription
  const fetchRoom = useCallback(async () => {
    try {
      const snap = await getGuestPartyRoom(code, guestId, guestName || undefined);
      setRoom(snap);
      setClosedReason(null);
      if (snap.you?.cooldown_remaining_secs != null) {
        setCooldownLeft(snap.you.cooldown_remaining_secs);
      }
    } catch (err) {
      if (err instanceof PartyApiError && err.code === 'room_not_found') {
        setClosedReason(err.message);
        setRoom(null);
      }
    } finally {
      setLoading(false);
    }
  }, [code, guestId, guestName]);

  useEffect(() => {
    let active = true;
    let source: EventSource | null = null;
    let pollTimer: number | null = null;

    const clearPoll = () => {
      if (pollTimer != null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPoll = () => {
      if (!active || pollTimer != null) return;
      pollTimer = window.setInterval(() => {
        if (active) void fetchRoom();
      }, 6_000);
    };

    void fetchRoom();

    const handleSnapshot = (raw: string) => {
      if (!active || !raw) return;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isPartyGuestRoomSnapshot(parsed)) {
          setRoom(parsed);
          setClosedReason(null);
          setLoading(false);
          if (parsed.you?.cooldown_remaining_secs != null) {
            setCooldownLeft(parsed.you.cooldown_remaining_secs);
          }
        }
      } catch {
        // Ignore malformed events
      }
    };

    if (typeof EventSource !== 'undefined') {
      try {
        source = new EventSource(partyGuestStreamUrl(code, guestId));
        source.onopen = () => clearPoll();
        source.addEventListener('party_room', (e) =>
          handleSnapshot((e as MessageEvent<string>).data),
        );
        source.addEventListener('party_closed', () => {
          if (!active) return;
          setClosedReason('The host ended the party or made a new link.');
          setRoom(null);
          setLoading(false);
          source?.close();
        });
        source.onerror = () => {
          if (!active) return;
          if (source && source.readyState === EventSource.CLOSED) {
            source.close();
            source = null;
          }
          startPoll();
        };
      } catch {
        startPoll();
      }
    } else {
      startPoll();
    }

    return () => {
      active = false;
      clearPoll();
      source?.close();
    };
  }, [code, guestId, fetchRoom]);

  // Smooth Now Playing progress ticker
  const isPlaying = Boolean(
    room?.player.is_playing && !room.player.is_paused && !room.player.is_buffering,
  );
  useEffect(() => {
    if (!isPlaying) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [isPlaying, room?.player.position_timestamp_ms]);

  // Live 1s countdown for guest cooldown
  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const id = window.setInterval(() => {
      setCooldownLeft((prev) => Math.max(0, prev - 1));
    }, 1_000);
    return () => window.clearInterval(id);
  }, [cooldownLeft > 0]);

  // Debounced search
  const pastedUri = useMemo(() => parseSpotifyTrackInput(query), [query]);
  const searchActive = query.trim().length > 0;

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    const timerId = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const res = await searchGuestPartyTracks(
          code,
          trimmed,
          guestId,
          12,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setSearchResults(res.items);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg =
          err instanceof PartyApiError
            ? err.message
            : 'Search isn’t working right now. A pasted Spotify song link still works.';
        setSearchError(msg);
        setSearchResults([]);
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, pastedUri ? 80 : 280);

    return () => {
      window.clearTimeout(timerId);
      controller.abort();
    };
  }, [query, code, guestId, pastedUri]);

  // When results take over, slide the search bar to the top so they get the whole screen.
  const wasSearchActive = useRef(false);
  useEffect(() => {
    if (searchActive && !wasSearchActive.current) {
      const bar = searchBarRef.current;
      if (bar) {
        const top = bar.getBoundingClientRect().top + window.scrollY;
        if (window.scrollY < top - 1) {
          window.scrollTo({ top, behavior: 'smooth' });
        }
      }
    }
    wasSearchActive.current = searchActive;
  }, [searchActive]);

  const clearSearch = useCallback((blur: boolean) => {
    setQuery('');
    setSearchResults([]);
    setSearchError(null);
    if (blur) {
      searchInputRef.current?.blur();
    } else {
      searchInputRef.current?.focus();
    }
  }, []);

  const handleSaveName = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const cleaned = nameDraft.trim();
      setSavingName(true);
      try {
        const snap = await joinGuestPartyRoom(code, cleaned || undefined, guestId);
        setRoom(snap);
        setGuestName(cleaned);
        saveStoredGuestName(cleaned);
        setEditingName(false);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Couldn’t save your name.');
      } finally {
        setSavingName(false);
      }
    },
    [code, guestId, nameDraft, showToast],
  );

  const handleQueueTrack = useCallback(
    async (
      trackUri: string,
      meta?: {
        name?: string;
        artist_name?: string;
        album_name?: string | null;
        cover_url?: string | null;
        duration_ms?: number | null;
      },
    ) => {
      if (queueingUri) return;
      if (room?.require_name && !guestName.trim()) {
        setNameDraft('');
        setEditingName(true);
        showToast('error', 'Add your name first, so everyone knows who picked the song.');
        return;
      }

      setQueueingUri(trackUri);
      try {
        const res = await queueGuestPartyTrack(
          code,
          {
            track_uri: trackUri,
            guest_name: guestName.trim() || undefined,
            name: meta?.name,
            artist_name: meta?.artist_name,
            album_name: meta?.album_name,
            cover_url: meta?.cover_url,
            duration_ms: meta?.duration_ms,
          },
          guestId,
        );
        const addedUri = res.entry.track_uri;
        setJustAddedUris((prev) => new Set(prev).add(addedUri));
        window.setTimeout(() => {
          setJustAddedUris((prev) => {
            const next = new Set(prev);
            next.delete(addedUri);
            return next;
          });
        }, 15_000);
        if (res.you.cooldown_remaining_secs > 0) {
          setCooldownLeft(res.you.cooldown_remaining_secs);
        }
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                you: res.you,
                requests: [res.entry, ...prev.requests.filter((r) => r.id !== res.entry.id)],
              }
            : prev,
        );
        showToast('success', `Added ${res.entry.track_name}`);
        if (pastedUri && pastedUri === trackUri) {
          setQuery('');
          setSearchResults([]);
        }
      } catch (err) {
        if (err instanceof PartyApiError) {
          if (err.retryAfterSecs && err.retryAfterSecs > 0) {
            setCooldownLeft(err.retryAfterSecs);
          }
          if (err.code === 'name_required') {
            setEditingName(true);
          }
          showToast('error', err.message);
        } else {
          showToast('error', 'Couldn’t add that song right now.');
        }
      } finally {
        setQueueingUri(null);
      }
    },
    [code, guestId, guestName, pastedUri, queueingUri, room?.require_name, showToast],
  );

  const track = room?.player.track ?? null;
  const palette = useCoverAccent(track?.cover_url, track?.uri || code);

  const durationMs =
    room && room.player.duration_ms > 0 ? room.player.duration_ms : track?.duration_ms ?? 0;

  const positionMs = useMemo(() => {
    if (!room) return 0;
    const base = Math.max(0, room.player.position_ms);
    if (isPlaying && room.player.position_timestamp_ms > 0) {
      const speed =
        Number.isFinite(room.player.playback_speed) && room.player.playback_speed > 0
          ? room.player.playback_speed
          : 1;
      const est = base + Math.max(0, nowMs - room.player.position_timestamp_ms) * speed;
      return durationMs > 0 ? Math.min(durationMs, est) : est;
    }
    return durationMs > 0 ? Math.min(durationMs, base) : base;
  }, [room, isPlaying, nowMs, durationMs]);

  const progressPct = durationMs > 0 ? Math.min(100, (positionMs / durationMs) * 100) : 0;

  // Where each song sits in the host's Spotify queue, and who asked for it.
  const queueIndexByUri = useMemo(() => {
    const map = new Map<string, number>();
    room?.player.queue_next.forEach((item, idx) => {
      if (!map.has(item.uri)) map.set(item.uri, idx);
    });
    return map;
  }, [room?.player.queue_next]);

  const pickerByUri = useMemo(() => {
    const map = new Map<string, PublicPartyRequestItem>();
    for (const req of room?.requests ?? []) {
      if (req.status === 'pending' && !map.has(req.track_uri)) map.set(req.track_uri, req);
    }
    return map;
  }, [room?.requests]);

  const mySongs = useMemo(() => {
    const order = { playing: 0, pending: 1, played: 2, dismissed: 3 } as const;
    return (room?.requests ?? [])
      .filter((r) => r.is_mine && r.status !== 'dismissed')
      .sort((a, b) => {
        const byStatus = order[a.status] - order[b.status];
        if (byStatus !== 0) return byStatus;
        if (a.status === 'pending') {
          const ai = queueIndexByUri.get(a.track_uri) ?? Number.MAX_SAFE_INTEGER;
          const bi = queueIndexByUri.get(b.track_uri) ?? Number.MAX_SAFE_INTEGER;
          if (ai !== bi) return ai - bi;
        }
        return b.queued_at_ms - a.queued_at_ms;
      });
  }, [room?.requests, queueIndexByUri]);

  // --- Loading state ------------------------------------------------------------------------
  if (loading && !room && !closedReason) {
    return (
      <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] px-6 text-white">
        <BrandMark size={28} animated />
        <p className="text-[13px] text-[var(--ink-muted)]">Joining the party…</p>
      </div>
    );
  }

  // --- Closed / Not Found state -------------------------------------------------------------
  if (closedReason || !room) {
    return (
      <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-8 text-center text-white">
        <BrandMark size={32} />
        <h1 className="mt-5 font-display text-[26px] font-bold tracking-[-0.035em] text-white">
          This party is over
        </h1>
        <p className="mt-2 max-w-[19rem] text-[14px] leading-relaxed text-[var(--ink-secondary)]">
          {closedReason || 'The link doesn’t work anymore.'} If the host made a new link, scan
          their QR code again.
        </p>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setClosedReason(null);
            void fetchRoom();
          }}
          className="tactile-press mt-7 inline-flex h-11 cursor-pointer items-center rounded-[12px] bg-[var(--surface-raised)] px-5 text-[14px] font-medium text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised-hover)]"
        >
          Try again
        </button>
      </div>
    );
  }

  const isBlocked = Boolean(room.you?.blocked);
  const isPaused = room.status === 'paused';
  const activeCount = room.you?.active_queued ?? 0;
  const maxCount = room.max_tracks_per_guest;
  const remainingSlots = Math.max(0, maxCount - activeCount);
  const canQueueNow = !isBlocked && !isPaused && remainingSlots > 0 && cooldownLeft === 0;
  const displayGuestName = guestName.trim() || room.you?.name || 'Guest';
  const needsName = room.require_name && !guestName.trim();
  const showNameForm = editingName || needsName;
  const upNext = room.player.queue_next.slice(0, 12);

  const songStatus = (req: PublicPartyRequestItem): { label: string; accent?: boolean } => {
    if (req.status === 'playing') return { label: 'Playing now', accent: true };
    if (req.status === 'played') return { label: 'Played' };
    const idx = queueIndexByUri.get(req.track_uri);
    if (idx === 0) return { label: 'Up next', accent: true };
    if (idx != null) return { label: `${ordinal(idx + 1)} in line` };
    return { label: 'In the queue' };
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-[100dvh] w-full bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
        {/* Now playing */}
        <header className="relative overflow-hidden">
          <AmbientArtGlow palette={palette} intensity="vivid" />
          <div className="relative z-10 mx-auto max-w-2xl px-5 pt-[max(env(safe-area-inset-top),18px)] pb-6">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <BrandMark size={18} animated={isPlaying} />
                <span className="truncate text-[15px] font-semibold tracking-[-0.015em] text-white">
                  {room.room_name}
                </span>
              </div>
              <span
                className="inline-flex shrink-0 items-center gap-1.5 text-[13px] text-white/70"
                aria-label={`${room.guest_count} ${room.guest_count === 1 ? 'guest' : 'guests'} here`}
              >
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                {room.guest_count}
              </span>
            </div>

            <div className="mt-6 flex items-center gap-4">
              <CoverArt
                src={track?.cover_url}
                alt={track?.name ?? 'Nothing playing'}
                size="lg"
                className="shadow-[var(--shadow-art)]"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[12.5px] font-medium">
                  {isPlaying ? (
                    <span className="inline-flex items-center gap-1.5" style={{ color: palette.accent }}>
                      <PixelEq active color={palette.accent} className="h-2.5" />
                      Now playing
                    </span>
                  ) : (
                    <span className="text-white/65">{track ? 'Paused' : 'Nothing playing yet'}</span>
                  )}
                </div>
                <h1 className="mt-1 truncate font-display text-[21px] leading-tight font-bold tracking-[-0.03em] text-white">
                  {track ? track.name : 'Pick the first song'}
                </h1>
                <p className="mt-0.5 truncate text-[14px] text-white/70">
                  {track ? track.all_artists : 'Search below and it goes to the queue.'}
                </p>
              </div>
            </div>

            {track && durationMs > 0 && (
              <div className="mt-4 flex items-center gap-3">
                <span className="w-9 font-mono text-[12px] text-white/60">
                  {formatDuration(positionMs)}
                </span>
                <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/[0.16]">
                  <div
                    className="h-full rounded-full transition-[width] duration-500 ease-linear"
                    style={{ width: `${progressPct}%`, backgroundColor: palette.accent }}
                  />
                </div>
                <span className="w-9 text-right font-mono text-[12px] text-white/60">
                  {formatDuration(durationMs)}
                </span>
              </div>
            )}
          </div>
        </header>

        {/* Search, pinned to the top while scrolling */}
        <div
          ref={searchBarRef}
          className="sticky top-0 z-30 border-b border-[var(--hairline)] bg-[var(--bg-canvas)]"
        >
          <div className="mx-auto max-w-2xl px-5 pt-3 pb-3">
            {isBlocked ? (
              <p className="py-2 text-[14px] leading-snug text-[#ffb1b4]">
                The host turned off requests from you. You can still see what&rsquo;s playing.
              </p>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <label className="relative flex min-w-0 flex-1 items-center">
                    <span className="sr-only">Search for a song</span>
                    <Search
                      className="pointer-events-none absolute left-3.5 h-[18px] w-[18px] text-[var(--ink-muted)]"
                      aria-hidden="true"
                    />
                    <input
                      ref={searchInputRef}
                      type="search"
                      inputMode="search"
                      enterKeyHint="search"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onFocus={() => setSearchFocused(true)}
                      onBlur={() => setSearchFocused(false)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') clearSearch(true);
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      disabled={isPaused}
                      placeholder={isPaused ? 'Requests are paused' : 'Search for a song'}
                      className="h-12 w-full appearance-none rounded-[14px] bg-[var(--surface-control)] pr-11 pl-11 text-[16px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] outline-none transition-shadow placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] disabled:opacity-55 [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
                    />
                    {searching ? (
                      <Loader2
                        className="absolute right-3.5 h-4 w-4 animate-spin text-[var(--ink-muted)]"
                        aria-label="Searching"
                      />
                    ) : query ? (
                      <button
                        type="button"
                        onClick={() => clearSearch(false)}
                        className="absolute right-2 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-muted)] hover:text-white"
                        aria-label="Clear search"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    ) : null}
                  </label>
                  <AnimatePresence initial={false}>
                    {(searchFocused || searchActive) && (
                      <motion.button
                        type="button"
                        initial={{ opacity: 0, width: 0 }}
                        animate={{ opacity: 1, width: 'auto' }}
                        exit={{ opacity: 0, width: 0 }}
                        transition={{ duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT }}
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => clearSearch(true)}
                        className="shrink-0 cursor-pointer overflow-hidden px-1 text-[15px] font-medium whitespace-nowrap text-white"
                      >
                        Cancel
                      </motion.button>
                    )}
                  </AnimatePresence>
                </div>

                {!searchActive && (
                  <div className="mt-2.5">
                    {showNameForm ? (
                      <form onSubmit={handleSaveName} className="space-y-2">
                        {needsName && !editingName && (
                          <p className="text-[13px] text-[var(--ink-secondary)]">
                            The host asks for a name, so everyone knows who picked what.
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={nameDraft}
                            onChange={(e) => setNameDraft(e.target.value)}
                            placeholder="Your name"
                            aria-label="Your name"
                            maxLength={32}
                            autoComplete="nickname"
                            autoFocus={editingName}
                            enterKeyHint="done"
                            className="h-10 min-w-0 flex-1 rounded-[11px] bg-[var(--surface-control)] px-3 text-[16px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] outline-none placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)]"
                          />
                          <button
                            type="submit"
                            disabled={savingName || (needsName && !nameDraft.trim())}
                            style={{ backgroundColor: palette.accent, color: 'var(--ink-on-accent)' }}
                            className="tactile-press h-10 shrink-0 cursor-pointer rounded-[11px] px-4 text-[14px] font-semibold disabled:opacity-45"
                          >
                            {savingName ? 'Saving…' : 'Save'}
                          </button>
                          {editingName && !needsName && (
                            <button
                              type="button"
                              onClick={() => setEditingName(false)}
                              className="h-10 shrink-0 cursor-pointer px-1 text-[14px] text-[var(--ink-secondary)] hover:text-white"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </form>
                    ) : (
                      <div className="flex items-center justify-between gap-3 text-[13px]">
                        <button
                          type="button"
                          onClick={() => {
                            setNameDraft(guestName);
                            setEditingName(true);
                          }}
                          className="min-w-0 cursor-pointer truncate text-left text-[var(--ink-secondary)]"
                        >
                          Adding as <span className="font-medium text-white">{displayGuestName}</span>
                          <span className="ml-1.5 text-[var(--ink-muted)] underline decoration-white/20 underline-offset-[3px]">
                            Change
                          </span>
                        </button>
                        <Allowance
                          paused={isPaused}
                          cooldownLeft={cooldownLeft}
                          remaining={remainingSlots}
                          max={maxCount}
                          accent={palette.accent}
                        />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <main className="mx-auto max-w-2xl px-5 pb-28">
          {searchActive && !isBlocked ? (
            <div className="min-h-[calc(100dvh-80px)] pt-2">
              {!canQueueNow && (
                <p className="flex items-center gap-2 py-2 text-[13px] text-[var(--ink-secondary)]">
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  {isPaused
                    ? 'The host paused requests.'
                    : cooldownLeft > 0
                      ? `You can add another song in ${cooldownLeft}s.`
                      : 'You’re out of songs until one of yours plays.'}
                </p>
              )}

              {pastedUri && searchResults.length === 0 && !searching && (
                <TrackRow
                  cover={
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[8px] bg-[var(--surface-raised)] text-[var(--ink-secondary)]">
                      <Link2 className="h-5 w-5" />
                    </span>
                  }
                  title="Spotify song link"
                  subtitle={<span className="font-mono text-[12px]">{pastedUri}</span>}
                  action={
                    <AddButton
                      label="Add the pasted song"
                      accent={palette.accent}
                      busy={queueingUri === pastedUri}
                      added={false}
                      disabled={!canQueueNow || queueingUri !== null}
                      onClick={() => void handleQueueTrack(pastedUri)}
                    />
                  }
                />
              )}

              {searchError && !pastedUri && (
                <p className="py-6 text-[14px] text-[var(--ink-secondary)]">{searchError}</p>
              )}

              {searchResults.map((item) => {
                const justAdded = justAddedUris.has(item.uri);
                return (
                  <TrackRow
                    key={item.uri}
                    cover={<CoverArt src={item.cover_url} alt={item.name} size="md" />}
                    title={item.name}
                    subtitle={item.all_artists || 'Spotify'}
                    meta={
                      item.duration_ms != null && item.duration_ms > 0
                        ? formatDuration(item.duration_ms)
                        : undefined
                    }
                    action={
                      <AddButton
                        label={`Add ${item.name}`}
                        accent={palette.accent}
                        busy={queueingUri === item.uri}
                        added={justAdded}
                        disabled={!canQueueNow || queueingUri !== null || justAdded}
                        onClick={() =>
                          void handleQueueTrack(item.uri, {
                            name: item.name,
                            artist_name: item.all_artists,
                            album_name: item.album_name,
                            cover_url: item.cover_url,
                            duration_ms: item.duration_ms,
                          })
                        }
                      />
                    }
                  />
                );
              })}

              {!searching && !searchError && searchResults.length === 0 && !pastedUri && (
                <p className="py-8 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
                  Nothing found for &ldquo;{query.trim()}&rdquo;. Try the artist&rsquo;s name, or
                  paste a link from Spotify.
                </p>
              )}
            </div>
          ) : (
            <>
              {mySongs.length > 0 && (
                <section className="pt-6" aria-labelledby="party-my-songs">
                  <h2 id="party-my-songs" className="mb-1 text-[17px] font-semibold tracking-[-0.02em] text-white">
                    Your songs
                  </h2>
                  {mySongs.map((req) => {
                    const status = songStatus(req);
                    return (
                      <TrackRow
                        key={req.id}
                        muted={req.status === 'played'}
                        cover={<CoverArt src={req.cover_url} alt={req.track_name} size="md" />}
                        title={req.track_name}
                        subtitle={req.artist_name}
                        action={
                          <span
                            className={cn(
                              'shrink-0 text-[13px]',
                              status.accent ? 'font-semibold' : 'text-[var(--ink-secondary)]',
                            )}
                            style={status.accent ? { color: palette.accent } : undefined}
                          >
                            {status.label}
                          </span>
                        }
                      />
                    );
                  })}
                </section>
              )}

              <section className="pt-6" aria-labelledby="party-up-next">
                <h2 id="party-up-next" className="mb-1 text-[17px] font-semibold tracking-[-0.02em] text-white">
                  Up next
                </h2>
                {upNext.length === 0 ? (
                  <p className="py-4 text-[14px] text-[var(--ink-secondary)]">
                    The queue is empty. Your song could be next.
                  </p>
                ) : (
                  upNext.map((item, idx) => {
                    const picker = pickerByUri.get(item.uri);
                    return (
                      <TrackRow
                        key={`${item.uri}-${idx}`}
                        cover={<CoverArt src={item.cover_url} alt={item.name} size="md" />}
                        title={item.name}
                        subtitle={item.artist_name}
                        action={
                          picker ? (
                            <span
                              className={cn(
                                'max-w-[38%] shrink-0 truncate text-right text-[13px]',
                                picker.is_mine ? 'font-medium text-white' : 'text-[var(--ink-secondary)]',
                              )}
                            >
                              {picker.is_mine ? 'You' : picker.guest_name}
                            </span>
                          ) : null
                        }
                      />
                    );
                  })
                )}
              </section>
            </>
          )}
        </main>

        <ToastView toast={toast} accent={palette.accent} onDismiss={() => setToast(null)} />
      </div>
    </MotionConfig>
  );
}

/* ------------------------------------------------------------------------------------------ */

function Allowance({
  paused,
  cooldownLeft,
  remaining,
  max,
  accent,
}: {
  paused: boolean;
  cooldownLeft: number;
  remaining: number;
  max: number;
  accent: string;
}) {
  if (paused) {
    return <span className="shrink-0 text-[var(--warning)]">Paused by the host</span>;
  }
  if (cooldownLeft > 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--ink-secondary)]">
        <Clock className="h-3.5 w-3.5" />
        <span className="tabular-nums">Next in {cooldownLeft}s</span>
      </span>
    );
  }
  const label =
    remaining === 0 ? 'No songs left' : `${remaining} ${remaining === 1 ? 'song' : 'songs'} left`;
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

function TrackRow({
  cover,
  title,
  subtitle,
  meta,
  action,
  muted = false,
}: {
  cover: ReactNode;
  title: ReactNode;
  subtitle: ReactNode;
  /** Short trailing detail (a duration) that never gets cut off by a long artist list. */
  meta?: string;
  action?: ReactNode;
  muted?: boolean;
}) {
  return (
    <div className={cn('flex min-h-[64px] items-center gap-3.5 py-2', muted && 'opacity-50')}>
      {cover}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-medium tracking-[-0.01em] text-white">{title}</div>
        <div className="mt-0.5 flex min-w-0 text-[13.5px] text-[var(--ink-secondary)]">
          <span className="truncate">{subtitle}</span>
          {meta && <span className="shrink-0 text-[var(--ink-muted)]">&nbsp;· {meta}</span>}
        </div>
      </div>
      {action}
    </div>
  );
}

function AddButton({
  label,
  accent,
  busy,
  added,
  disabled,
  onClick,
}: {
  label: string;
  accent: string;
  busy: boolean;
  added: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={added ? `${label}: added` : label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'tactile-press-icon relative inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[background-color,color,box-shadow,opacity] duration-150',
        added
          ? 'text-[var(--ink-on-accent)]'
          : 'text-white shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.22)] hover:shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.5)] active:shadow-none',
        disabled && !added && !busy && 'opacity-35',
        'disabled:cursor-not-allowed',
      )}
      style={added ? { backgroundColor: accent } : undefined}
    >
      {busy ? (
        <Loader2 className="h-[18px] w-[18px] animate-spin" />
      ) : added ? (
        <Check className="h-[18px] w-[18px]" strokeWidth={2.75} />
      ) : (
        <Plus className="h-5 w-5" strokeWidth={2.25} />
      )}
    </button>
  );
}

function ToastView({
  toast,
  accent,
  onDismiss,
}: {
  toast: Toast | null;
  accent: string;
  onDismiss: () => void;
}) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-[max(env(safe-area-inset-bottom),16px)]"
    >
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{
              opacity: 1,
              y: 0,
              scale: 1,
              transition: { duration: MOTION_DURATION.medium, ease: EASE_SMOOTH_OUT },
            }}
            exit={{
              opacity: 0,
              y: 8,
              transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
            }}
            className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-[14px] bg-[var(--surface-raised)] py-3 pr-2 pl-4 text-[14px] text-white shadow-[var(--shadow-popover)] ring-1 ring-[var(--hairline-strong)]"
          >
            {toast.kind === 'success' ? (
              <Check className="h-4 w-4 shrink-0" style={{ color: accent }} strokeWidth={2.75} />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 text-[var(--danger)]" />
            )}
            <span className="min-w-0 flex-1 leading-snug">{toast.message}</span>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss"
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-muted)] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
