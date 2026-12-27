import type { TrackLyrics } from '@/types/player';
import { PartyApiError, requestJson } from '@/lib/partyApi';
import type {
  GuestQueueResponse,
  GuestSearchResponse,
  PartyGuestRequest,
  PartyGuestRoom,
  PartyGuestRoomSnapshot,
  PartyTrackChoice,
} from '@/types/party';

export interface GuestLyricsResponse {
  lyrics: TrackLyrics;
  /** Time on the clock used for position_timestamp_ms when the reply went out. */
  now_ms: number;
}

export function guestPositionMs(player: PartyGuestRoom['player'], now: number): number {
  const running = player.is_playing && !player.is_paused && !player.is_buffering;
  const speed =
    player.playback_speed > 0 && Number.isFinite(player.playback_speed) ? player.playback_speed : 1;
  const elapsed =
    running && player.position_timestamp_ms > 0
      ? Math.max(0, now - player.position_timestamp_ms) * speed
      : 0;
  const position = Math.max(0, player.position_ms) + elapsed;
  const duration = player.duration_ms || player.track?.duration_ms || 0;
  return duration > 0 ? Math.min(duration, position) : position;
}

/**
 * How the guest page talks to the party. There are two ways in: straight to the host's bside, and
 * through a relay when the guest is somewhere else.
 */
export interface PartyGuestApi {
  /** The name this guest gave the last time. */
  savedName: () => string;
  /** Reports what happens in the room until the returned function is called. */
  watch: (events: PartyGuestEvents) => () => void;
  lyrics: (signal: AbortSignal) => Promise<GuestLyricsResponse>;
  rename: (name: string) => Promise<void>;
  search: (query: string, signal: AbortSignal) => Promise<PartyTrackChoice[]>;
  queue: (track: PartyWish) => Promise<PartyGuestRequest>;
  /** Steers the host's music. `trackUri` is the song the guest had in front of them. */
  control: (what: GuestCommand, trackUri: string, positionMs: number) => Promise<void>;
}

export type GuestCommand = 'pause' | 'resume' | 'next' | 'previous' | 'seek';

export interface PartyGuestEvents {
  onRoom: (room: PartyGuestRoom) => void;
  /** The party cannot be reached right now. `onRoom` follows once it can. */
  onAway: (reason: string) => void;
  /** The link does not work anymore. */
  onClosed: () => void;
}

/** A track to add. Only the URI is known when a guest pastes a link. */
export type PartyWish = Pick<PartyTrackChoice, 'uri'> & Partial<PartyTrackChoice>;

const NO_CONNECTION = 'No connection to the party.';
const SEARCH_LIMIT = 12;

function readStorage(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStorage(key: string, value: string) {
  try {
    if (value) {
      window.localStorage.setItem(key, value);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Private mode: the page works without it.
  }
}

function postJson(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function wishPayload(track: PartyWish, guestName: string) {
  return {
    track_uri: track.uri,
    guest_name: guestName || undefined,
    name: track.name,
    artist_name: track.all_artists,
    cover_url: track.cover_url,
    duration_ms: track.duration_ms,
  };
}

function withRequest<R extends { id: number }>(requests: R[], added: R): R[] {
  return [added, ...requests.filter((request) => request.id !== added.id)];
}

// --- Straight to the host's bside ----------------------------------------------------------------

const GUEST_ID_KEY = 'bside:party-guest-id';
const GUEST_NAME_KEY = 'bside:party-guest-name';
const POLL_MS = 6_000;

function loadOrCreateGuestId(): string {
  const existing = readStorage(GUEST_ID_KEY);
  if (/^[A-Za-z0-9_-]{4,64}$/.test(existing)) return existing;
  const bytes = window.crypto.getRandomValues(new Uint8Array(12));
  const fresh = `g_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  writeStorage(GUEST_ID_KEY, fresh);
  return fresh;
}

function isPartyGuestRoomSnapshot(value: unknown): value is PartyGuestRoomSnapshot {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.code === 'string' &&
    typeof obj.status === 'string' &&
    typeof obj.room_name === 'string' &&
    typeof obj.player === 'object' &&
    Array.isArray(obj.requests)
  );
}

export function directPartyGuest(code: string): PartyGuestApi {
  const base = `/api/party/room/${encodeURIComponent(code)}`;
  const guestId = loadOrCreateGuestId();
  let name = readStorage(GUEST_NAME_KEY);
  let room: PartyGuestRoomSnapshot | null = null;
  let events: PartyGuestEvents | null = null;

  const request = <T,>(path: string, init: RequestInit = {}) =>
    requestJson<T>(`${base}${path}`, {
      ...init,
      headers: { ...init.headers, 'X-Party-Guest-Id': guestId },
    });

  const show = (next: PartyGuestRoomSnapshot) => {
    room = next;
    events?.onRoom(next);
  };

  return {
    savedName: () => name,

    watch(handlers) {
      events = handlers;
      const isActive = () => events === handlers;
      let source: EventSource | null = null;
      let pollTimer: number | undefined;

      const fetchRoom = async () => {
        try {
          const query = name ? `?${new URLSearchParams({ name })}` : '';
          const next = await request<PartyGuestRoomSnapshot>(query);
          if (isActive()) show(next);
        } catch (err) {
          if (!isActive()) return;
          if (err instanceof PartyApiError && err.code === 'room_not_found') {
            handlers.onClosed();
          } else {
            handlers.onAway(NO_CONNECTION);
          }
        }
      };
      const stopPolling = () => {
        window.clearInterval(pollTimer);
        pollTimer = undefined;
      };

      void fetchRoom();
      source = new EventSource(`${base}/stream?${new URLSearchParams({ guest_id: guestId })}`);
      source.onopen = stopPolling;
      source.addEventListener('party_room', (event: MessageEvent<string>) => {
        const next: unknown = JSON.parse(event.data);
        if (isPartyGuestRoomSnapshot(next)) show(next);
      });
      source.addEventListener('party_closed', () => {
        source?.close();
        stopPolling();
        handlers.onClosed();
      });
      source.onerror = () => {
        pollTimer ??= window.setInterval(() => void fetchRoom(), POLL_MS);
      };

      return () => {
        if (isActive()) events = null;
        stopPolling();
        source?.close();
      };
    },

    async rename(next) {
      const joined = await request<PartyGuestRoomSnapshot>('/join', postJson({ name: next }));
      name = next;
      writeStorage(GUEST_NAME_KEY, next);
      show(joined);
    },

    lyrics: (signal) => request<GuestLyricsResponse>('/lyrics', { signal }),

    async search(query, signal) {
      const params = new URLSearchParams({ q: query, limit: String(SEARCH_LIMIT) });
      const found = await request<GuestSearchResponse>(`/search?${params}`, { signal });
      return found.items;
    },

    async queue(track) {
      const payload = wishPayload(track, name);
      const { entry, you } = await request<GuestQueueResponse>('/queue', postJson(payload));
      if (room) show({ ...room, you, requests: withRequest(room.requests, entry) });
      return entry;
    },

    async control(what, trackUri, positionMs) {
      const body = { what, track_uri: trackUri, position_ms: positionMs };
      await request('/control', postJson(body));
    },
  };
}

// --- Through a relay -----------------------------------------------------------------------------

/** Not the direct page's key: on the shared relay's domain that one belongs to the demo. */
const RELAY_NAME_KEY = 'bside:relay-guest-name';
const MIN_RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;

/** The relay sends one room to everyone, and separately to each guest what only they see. */
type RelayRequest = Omit<PartyGuestRequest, 'is_mine'>;
type RelayRoom = Omit<PartyGuestRoom, 'requests' | 'you'> & { requests: RelayRequest[] };
type RelayYou = NonNullable<PartyGuestRoom['you']> & { request_ids: number[] };

export function relayPartyGuest(code: string): PartyGuestApi {
  const base = `/p/${encodeURIComponent(code)}`;
  let name = readStorage(RELAY_NAME_KEY);
  let room: RelayRoom | null = null;
  let you: RelayYou | null = null;
  let events: PartyGuestEvents | null = null;

  const post = <T,>(action: string, body: unknown, signal?: AbortSignal) =>
    requestJson<T>(`${base}/${action}`, { ...postJson(body), signal });

  const show = () => {
    if (!room || !you) return;
    const mine = new Set(you.request_ids);
    const requests = room.requests.map((r) => ({ ...r, is_mine: mine.has(r.id) }));
    events?.onRoom({ ...room, supports_lyrics: !!room.supports_lyrics, requests, you });
  };

  /** The guest's id is in a cookie, which the relay sets here. */
  const join = async () => {
    ({ you } = await post<{ you: RelayYou }>('join', { name: name || undefined }));
  };

  return {
    savedName: () => name,

    watch(handlers) {
      events = handlers;
      let source: EventSource | null = null;
      let retryTimer: number | undefined;
      let retryMs = MIN_RETRY_MS;
      let isDone = false;

      const stop = () => {
        isDone = true;
        window.clearTimeout(retryTimer);
        source?.close();
        document.removeEventListener('visibilitychange', retryNow);
        window.removeEventListener('online', retryNow);
        if (events === handlers) events = null;
      };
      const close = () => {
        stop();
        handlers.onClosed();
      };

      const listen = () => {
        source = new EventSource(`${base}/stream`);
        source.addEventListener('party_room', (event: MessageEvent<string>) => {
          retryMs = MIN_RETRY_MS;
          room = JSON.parse(event.data) as RelayRoom;
          show();
        });
        source.addEventListener('party_you', (event: MessageEvent<string>) => {
          you = JSON.parse(event.data) as RelayYou;
          show();
        });
        source.addEventListener('party_away', () => {
          handlers.onAway('The host’s bside is offline right now.');
        });
        source.addEventListener('party_closed', close);
        source.onerror = () => {
          if (isDone) return;
          handlers.onAway(NO_CONNECTION);
          // After a lost connection the browser tries again by itself. It gives up when the relay
          // refuses, and only `join` can tell why.
          if (source?.readyState === EventSource.CLOSED) retryLater();
        };
      };

      const connect = async () => {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
        source?.close();
        source = null;
        try {
          if (!navigator.cookieEnabled) {
            throw new PartyApiError('This page needs cookies to join the party.', 'not_joined', 401);
          }
          await join();
          if (!isDone) listen();
        } catch (err) {
          if (isDone) return;
          if (err instanceof PartyApiError && err.code === 'room_not_found') {
            close();
          } else {
            const isKnown = err instanceof PartyApiError && err.status > 0;
            handlers.onAway(isKnown ? err.message : NO_CONNECTION);
            retryLater(isKnown ? err.retryAfterSecs : undefined);
          }
        }
      };
      const retryLater = (waitSecs = 0) => {
        // Not all at once: everyone loses the connection in the same moment.
        const wait = Math.max(waitSecs * 1_000, retryMs) * (1 + Math.random() / 2);
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        window.clearTimeout(retryTimer);
        retryTimer = window.setTimeout(() => void connect(), wait);
      };
      /** Phones pause pages in the background, so look again as soon as somebody does. */
      const retryNow = () => {
        if (retryTimer !== undefined && document.visibilityState === 'visible') void connect();
      };

      document.addEventListener('visibilitychange', retryNow);
      window.addEventListener('online', retryNow);
      void connect();
      return stop;
    },

    async rename(next) {
      const previous = name;
      name = next;
      try {
        await join();
      } catch (err) {
        name = previous;
        throw err;
      }
      writeStorage(RELAY_NAME_KEY, next);
      show();
    },

    lyrics: (signal) => post<GuestLyricsResponse>('lyrics', {}, signal),

    async search(query, signal) {
      const found = await post<{ items: PartyTrackChoice[] }>('search', { query }, signal);
      return found.items;
    },

    async queue(track) {
      const queued = await post<{ entry: RelayRequest; you: RelayYou }>(
        'queue',
        wishPayload(track, name),
      );
      you = queued.you;
      if (room) room = { ...room, requests: withRequest(room.requests, queued.entry) };
      show();
      return { ...queued.entry, is_mine: true };
    },

    async control(what, trackUri, positionMs) {
      await post('act', { do: 'control', what, track_uri: trackUri, position_ms: positionMs });
    },
  };
}
