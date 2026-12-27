// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PartyGuestRoom } from '@/types/party';
import { relayPartyGuest, type PartyGuestApi } from './partyGuest';

const YOU = {
  name: 'Sam',
  active_queued: 0,
  cooldown_remaining_secs: 0,
  blocked: false,
  request_ids: [] as number[],
};
const request = (id: number) => ({
  id,
  track_uri: `spotify:track:${id}`,
  track_name: `Song ${id}`,
  artist_name: 'Someone',
  cover_url: null,
  guest_name: 'Sam',
  queued_at_ms: id,
  status: 'pending',
});
const ROOM = { status: 'open', room_name: 'Party', requests: [request(1), request(2)] };

class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    super();
    FakeEventSource.all.push(this);
  }
  static get last() {
    return FakeEventSource.all[FakeEventSource.all.length - 1];
  }
  send(name: string, data: unknown = {}) {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }
  /** The connection is lost, and the browser tries again only if `willRetry`. */
  fail(willRetry: boolean) {
    this.readyState = willRetry ? 0 : FakeEventSource.CLOSED;
    this.onerror?.();
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

const relay = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const respond = (body: unknown, status = 200) =>
  relay.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

function follow(api: PartyGuestApi) {
  const events = { onRoom: vi.fn<(room: PartyGuestRoom) => void>(), onAway: vi.fn(), onClosed: vi.fn() };
  const stop = api.watch(events);
  return { ...events, stop, room: () => events.onRoom.mock.lastCall?.[0] };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  relay.mockReset();
  FakeEventSource.all = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', relay);
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('relayPartyGuest', () => {
  it('joins, then shows the room with the songs that are mine', async () => {
    respond({ you: { ...YOU, request_ids: [2] } });
    const guest = follow(relayPartyGuest('ABCDEFGH'));
    await settle();
    expect(relay.mock.lastCall?.[0]).toBe('/p/ABCDEFGH/join');
    expect(FakeEventSource.last.url).toBe('/p/ABCDEFGH/stream');

    FakeEventSource.last.send('party_room', ROOM);
    expect(guest.room()?.supports_lyrics).toBe(false);
    FakeEventSource.last.send('party_room', { ...ROOM, supports_lyrics: true });
    expect(guest.room()?.supports_lyrics).toBe(true);
    expect(guest.room()?.requests.map((r) => r.is_mine)).toEqual([false, true]);
    FakeEventSource.last.send('party_you', { ...YOU, blocked: true });
    expect(guest.room()?.requests.map((r) => r.is_mine)).toEqual([false, false]);
    expect(guest.room()?.you?.blocked).toBe(true);
  });

  it('keeps names and searches out of addresses, and the name for the next visit', async () => {
    const api = relayPartyGuest('ABCDEFGH');
    respond({ you: YOU });
    await api.rename('Sam');
    respond({ items: [] });
    await api.search('my song', new AbortController().signal);
    respond({ entry: request(3), you: { ...YOU, request_ids: [3] } });
    const added = await api.queue({ uri: 'spotify:track:3' });
    expect(added.is_mine).toBe(true);

    const calls = relay.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))]);
    expect(calls).toEqual([
      ['/p/ABCDEFGH/join', { name: 'Sam' }],
      ['/p/ABCDEFGH/search', { query: 'my song' }],
      ['/p/ABCDEFGH/queue', { track_uri: 'spotify:track:3', guest_name: 'Sam' }],
    ]);
    expect(relayPartyGuest('ABCDEFGH').savedName()).toBe('Sam');
  });

  it('waits while the host is away and comes back by itself', async () => {
    respond({ code: 'host_away', error: 'The host is offline.' }, 503);
    const guest = follow(relayPartyGuest('ABCDEFGH'));
    await settle();
    expect(guest.onAway).toHaveBeenLastCalledWith('The host is offline.');
    expect(guest.onClosed).not.toHaveBeenCalled();

    respond({ you: YOU });
    await vi.advanceTimersByTimeAsync(3_000);
    FakeEventSource.last.send('party_room', ROOM);
    expect(guest.room()?.room_name).toBe('Party');
    FakeEventSource.last.send('party_away');
    expect(guest.onAway).toHaveBeenCalledTimes(2);
  });

  it('lets the browser reconnect and joins again when that is refused', async () => {
    respond({ you: YOU });
    const guest = follow(relayPartyGuest('ABCDEFGH'));
    await settle();
    FakeEventSource.last.fail(true);
    expect(guest.onAway).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay).toHaveBeenCalledOnce();

    respond({ code: 'room_not_found', error: 'Over.' }, 404);
    FakeEventSource.last.fail(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(guest.onClosed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay).toHaveBeenCalledTimes(2);
  });

  it('stops for good when the party is over or the page is left', async () => {
    respond({ you: YOU });
    const guest = follow(relayPartyGuest('ABCDEFGH'));
    await settle();
    FakeEventSource.last.send('party_closed');
    expect(guest.onClosed).toHaveBeenCalledOnce();
    expect(FakeEventSource.last.readyState).toBe(FakeEventSource.CLOSED);

    relay.mockRejectedValue(new TypeError('offline'));
    const left = follow(relayPartyGuest('ABCDEFGH'));
    await settle();
    expect(left.onAway).toHaveBeenCalledOnce();
    left.stop();
    const calls = relay.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay).toHaveBeenCalledTimes(calls);
  });
});
