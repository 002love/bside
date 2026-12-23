import { describe, expect, it } from 'vitest';
import type { GuestsVia, PartyHostState, PartyNetworkInfo, PartyRelayStatus } from '@/types/party';
import { parseSpotifyTrackInput, partyLink } from './partyApi';

describe('parseSpotifyTrackInput', () => {
  const id = '4cOdK2wGLETKBW3PvgPWqT';

  it('accepts a track URI or link as guests paste it', () => {
    for (const raw of [
      `  spotify:track:${id}  `,
      `https://open.spotify.com/track/${id}?si=12345`,
      `https://open.spotify.com/intl-de/track/${id}?si=xyz`,
      `open.spotify.com/track/${id}`,
    ]) {
      expect(parseSpotifyTrackInput(raw), raw).toBe(`spotify:track:${id}`);
    }
  });

  it('leaves search text and links to anything else alone', () => {
    for (const raw of [
      '',
      'midnight city',
      'spotify:track:short',
      `spotify:album:${id}`,
      `https://open.spotify.com/playlist/${id}`,
      `https://evil.example/track/${id}`,
    ]) {
      expect(parseSpotifyTrackInput(raw), raw).toBeNull();
    }
  });
});

describe('partyLink', () => {
  const LAN = 'http://192.168.1.42:8787';
  const network = {
    runs_as: 'program',
    bind_host: '0.0.0.0',
    port: 8787,
    is_lan_accessible: true,
    lan_ip: '192.168.1.42',
    suggested_lan_url: LAN,
    allowed_hosts: [],
  } satisfies PartyNetworkInfo;
  const container = {
    ...network,
    runs_as: 'container',
    lan_ip: null,
    suggested_lan_url: null,
  } satisfies PartyNetworkInfo;
  const relay: PartyRelayStatus = {
    server: 'https://relay.example',
    state: 'online',
    url: 'https://relay.example/p/ABCDEFGH',
    message: null,
  };
  const link = (
    guests_via: GuestsVia,
    origin: string,
    party: Partial<Pick<PartyHostState, 'relay' | 'network' | 'own_address'>> = {},
  ) => {
    const { url, via, reach } = partyLink(
      {
        code: 'K7M9P2WX',
        settings: { guests_via } as PartyHostState['settings'],
        relay,
        network,
        own_address: null,
        ...party,
      },
      origin,
    );
    return [url.replace('/party/K7M9P2WX', ''), via, reach];
  };

  it('goes where the host wants, wherever the page is open', () => {
    const own_address = 'https://jukebox.example.com/';
    for (const origin of ['http://127.0.0.1:8787', LAN, 'https://bside.tail1.ts.net']) {
      expect(link('relay', origin, { own_address })).toEqual([relay.url, 'relay', 'internet']);
      expect(link('own_address', origin, { own_address })).toEqual([
        'https://jukebox.example.com',
        'own_address',
        'internet',
      ]);
    }
  });

  it('keeps the relay link while bside reconnects, and is local while there is none', () => {
    expect(link('relay', LAN, { relay: { ...relay, state: 'reconnecting' } })[0]).toBe(relay.url);
    expect(link('relay', LAN, { relay: { ...relay, state: 'unavailable', url: null } })).toEqual([
      LAN,
      'local',
      'network',
    ]);
  });

  it('does not take the relay when the own address is missing', () => {
    expect(link('own_address', LAN)).toEqual([LAN, 'local', 'network']);
  });

  it('is the address of the page if guests on the network can open that', () => {
    for (const origin of [LAN, 'http://homeserver.local:8787', 'https://bside.example.com']) {
      expect(link('local', origin, { network: container })[0], origin).toBe(origin);
    }
  });

  it('is the address on the network if the page is open here or in the tailnet', () => {
    for (const origin of ['http://localhost:8787', 'https://bside.tail1.ts.net']) {
      expect(link('local', origin), origin).toEqual([LAN, 'local', 'network']);
    }
  });

  it('admits that guests cannot open it when bside knows no better address', () => {
    const unknown = { network: container };
    expect(link('local', 'http://127.0.0.1:8787', unknown)[2]).toBe('computer');
    expect(link('local', 'https://bside.tail1.ts.net', unknown)[2]).toBe('tailnet');
    const onlyHere = { network: { ...network, is_lan_accessible: false } };
    expect(link('local', 'http://127.0.0.1:8787', onlyHere)[2]).toBe('computer');
  });
});
