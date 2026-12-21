import { describe, expect, it } from 'vitest';
import {
  formatRoomCodeDisplay,
  parseSpotifyTrackInput,
  resolvePartyShareUrl,
} from './partyApi';

describe('parseSpotifyTrackInput', () => {
  const id = '4cOdK2wGLETKBW3PvgPWqT';
  const canonical = `spotify:track:${id}`;

  it.each([
    `spotify:track:${id}`,
    `  spotify:track:${id}  `,
    `https://open.spotify.com/track/${id}`,
    `https://open.spotify.com/track/${id}?si=12345`,
    `https://open.spotify.com/intl-de/track/${id}?si=xyz`,
    `https://play.spotify.com/track/${id}`,
    `open.spotify.com/track/${id}`,
  ])('parses valid input %s', (raw) => {
    expect(parseSpotifyTrackInput(raw)).toBe(canonical);
  });

  it.each([
    '',
    'midnight city',
    'spotify:track:short',
    `spotify:album:${id}`,
    `https://open.spotify.com/playlist/${id}`,
    `https://evil.example/track/${id}`,
  ])('returns null for non-track input %s', (raw) => {
    expect(parseSpotifyTrackInput(raw)).toBeNull();
  });
});

describe('formatRoomCodeDisplay', () => {
  it('formats 8-char codes with a hyphen', () => {
    expect(formatRoomCodeDisplay('k7m9p2wx')).toBe('K7M9-P2WX');
    expect(formatRoomCodeDisplay('K7M9-P2WX')).toBe('K7M9-P2WX');
    expect(formatRoomCodeDisplay(null)).toBe('');
  });
});

describe('resolvePartyShareUrl', () => {
  const lanNetwork = {
    bind_host: '0.0.0.0',
    port: 8787,
    is_lan_accessible: true,
    lan_ip: '192.168.1.42',
    suggested_lan_url: 'http://192.168.1.42:8787',
    allowed_hosts: [],
  };

  it('prefers explicit public_url over origin and LAN IP', () => {
    const res = resolvePartyShareUrl(
      'K7M9P2WX',
      'https://jukebox.trycloudflare.com/',
      lanNetwork,
      'http://127.0.0.1:8787',
    );
    expect(res.source).toBe('public_url');
    expect(res.url).toBe('https://jukebox.trycloudflare.com/party/K7M9P2WX');
  });

  it('uses current browser origin when already non-loopback', () => {
    const res = resolvePartyShareUrl(
      'K7M9P2WX',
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
      { ...lanNetwork, bind_host: '127.0.0.1', is_lan_accessible: false },
      'http://127.0.0.1:8787',
    );
    expect(res.source).toBe('localhost_only');
    expect(res.url).toBe('http://127.0.0.1:8787/party/K7M9P2WX');
  });
});
