import { describe, expect, it } from 'vitest';
import type { PartyRelayStatus } from '@/types/party';
import { parseSpotifyTrackInput, resolvePartyShareUrl } from './partyApi';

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

describe('resolvePartyShareUrl', () => {
  const relay: PartyRelayStatus = {
    server: 'https://relay.example',
    state: 'online',
    url: 'https://relay.example/p/ABCDEFGH',
    message: null,
  };
  const lanNetwork = {
    bind_host: '0.0.0.0',
    port: 8787,
    is_lan_accessible: true,
    lan_ip: '192.168.1.42',
    suggested_lan_url: 'http://192.168.1.42:8787',
    allowed_hosts: [],
  };

  it('prefers explicit public_url over everything else', () => {
    const res = resolvePartyShareUrl(
      'K7M9P2WX',
      'https://jukebox.trycloudflare.com/',
      relay,
      lanNetwork,
      'http://127.0.0.1:8787',
    );
    expect(res.source).toBe('public_url');
    expect(res.url).toBe('https://jukebox.trycloudflare.com/party/K7M9P2WX');
  });

  it('uses the relay link, whose code is not the local one, also while reconnecting', () => {
    for (const state of ['online', 'reconnecting'] as const) {
      const res = resolvePartyShareUrl(
        'K7M9P2WX',
        null,
        { ...relay, state },
        lanNetwork,
        'https://bside.tailnet.ts.net',
      );
      expect(res.source).toBe('relay');
      expect(res.url).toBe('https://relay.example/p/ABCDEFGH');
    }
  });

  it('uses current browser origin when already non-loopback', () => {
    const res = resolvePartyShareUrl(
      'K7M9P2WX',
      null,
      null,
      lanNetwork,
      'https://bside.tailnet.ts.net',
    );
    expect(res.source).toBe('origin');
    expect(res.url).toBe('https://bside.tailnet.ts.net/party/K7M9P2WX');
  });

  it('suggests LAN URL when browser is on localhost and server is bound to 0.0.0.0', () => {
    const res = resolvePartyShareUrl(
      'K7M9P2WX',
      null,
      null,
      lanNetwork,
      'http://127.0.0.1:8787',
    );
    expect(res.source).toBe('lan');
    expect(res.url).toBe('http://192.168.1.42:8787/party/K7M9P2WX');
  });

  it('flags localhost_only when bound to 127.0.0.1 with no public_url', () => {
    const res = resolvePartyShareUrl(
      'K7M9P2WX',
      null,
      { ...relay, state: 'unavailable', url: null },
      { ...lanNetwork, bind_host: '127.0.0.1', is_lan_accessible: false },
      'http://127.0.0.1:8787',
    );
    expect(res.source).toBe('localhost_only');
    expect(res.url).toBe('http://127.0.0.1:8787/party/K7M9P2WX');
  });
});
