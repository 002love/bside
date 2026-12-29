import { describe, expect, it } from 'vitest';
import {
  browserInvitation,
  desktopInvitation,
  isJamLink,
  isSameJam,
  jamLinkProtocol,
  relayOf,
} from './jamLink';

const LINK = 'https://relay.example/p/ABCD2345';
const SPOTIFY_SOCIAL = 'https://open.spotify.com/socialsession/2A3b4C5d6E7f';
const SPOTIFY_INTL_SOCIAL = 'https://open.spotify.com/intl-de/socialsession/2A3b4C5d6E7f?si=xyz';
const SPOTIFY_JAM = 'https://open.spotify.com/jam/2A3b4C5d6E7f';
const SPOTIFY_INTL_JAM = 'https://open.spotify.com/intl-pt-br/jam/2A3b4C5d6E7f/?si=abc';
const SPOTIFY_URI = 'spotify:socialsession:2A3b4C5d6E7f';
const SPOTIFY_SHORT = 'https://spotify.link/abc123XYZ';
const SPOTIFY_APP_LINK = 'https://spotify.app.link/abc123XYZ?si=1';

describe('links to a Jam', () => {
  it('are told apart from everything else people paste', () => {
    for (const link of [
      LINK,
      ` ${LINK}\n`,
      `${LINK}/?utm=x#top`,
      'http://10.0.0.5:8790/p/abcd-2345',
      'https://example.com/bside/p/ABCD2345',
    ]) {
      expect(isJamLink(link), link).toBe(true);
      expect(jamLinkProtocol(link), link).toBe('bside');
    }
    for (const link of [
      SPOTIFY_SOCIAL,
      ` ${SPOTIFY_SOCIAL}\n`,
      SPOTIFY_INTL_SOCIAL,
      SPOTIFY_JAM,
      SPOTIFY_INTL_JAM,
      SPOTIFY_URI,
      SPOTIFY_SHORT,
      SPOTIFY_APP_LINK,
    ]) {
      expect(isJamLink(link), link).toBe(true);
      expect(jamLinkProtocol(link), link).toBe('spotify');
    }
    for (const text of [
      '',
      'ABCD2345',
      'relay.example/p/ABCD2345',
      'https://relay.example/party/ABCD2345',
      'https://relay.example/p/assets/x.js',
      'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
      'https://open.spotify.com/socialsession/',
      'https://open.spotify.com/jam/',
      'https://open.spotify.com/socialsession/a/b',
      'https://spotify.link/',
      'https://spotify.app.link/',
      'spotify:socialsession:',
      'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
      'javascript:alert(1)//p/ABCD2345',
    ]) {
      expect(isJamLink(text), text).toBe(false);
      expect(jamLinkProtocol(text), text).toBeNull();
    }
  });

  it('lead to the same Jam however they are written', () => {
    expect(isSameJam(LINK, 'https://RELAY.example/p/abcd2345/?x=1')).toBe(true);
    expect(isSameJam(LINK, 'https://relay.example/p/ABCD2346')).toBe(false);
    expect(isSameJam(LINK, 'https://other.example/p/ABCD2345')).toBe(false);
    expect(isSameJam(SPOTIFY_SOCIAL, SPOTIFY_INTL_SOCIAL)).toBe(true);
    expect(isSameJam(SPOTIFY_SOCIAL, SPOTIFY_JAM)).toBe(true);
    expect(isSameJam(SPOTIFY_SOCIAL, SPOTIFY_INTL_JAM)).toBe(true);
    expect(isSameJam(SPOTIFY_SOCIAL, SPOTIFY_URI)).toBe(true);
    expect(isSameJam(SPOTIFY_SHORT, 'https://SPOTIFY.LINK/abc123XYZ/?si=99')).toBe(true);
    expect(isSameJam(SPOTIFY_APP_LINK, 'https://spotify.app.link/abc123XYZ')).toBe(true);
    expect(isSameJam(SPOTIFY_SOCIAL, 'https://open.spotify.com/socialsession/other')).toBe(false);
    expect(isSameJam(LINK, SPOTIFY_SOCIAL)).toBe(false);
    expect(isSameJam(null, LINK)).toBe(false);
    expect(isSameJam('nonsense', 'nonsense')).toBe(false);
  });

  it('name the server they go through', () => {
    expect(relayOf(LINK)).toBe('relay.example');
    expect(relayOf('http://10.0.0.5:8790/p/ABCD2345')).toBe('10.0.0.5:8790');
  });
});

describe('invitations', () => {
  it('open the desktop app', () => {
    const url = new URL(desktopInvitation(`${LINK}?a=1&b=2`));
    expect(url.protocol).toBe('bside:');
    expect(url.searchParams.get('link')).toBe(`${LINK}?a=1&b=2`);
  });

  it('open a bside in the browser, whatever people type as its address', () => {
    const at = (origin: string) => `${origin}/jam?link=${encodeURIComponent(LINK)}`;
    expect(browserInvitation('localhost:8787', LINK)).toBe(at('http://localhost:8787'));
    expect(browserInvitation(' nas.local:8787/live ', LINK)).toBe(at('http://nas.local:8787'));
    expect(browserInvitation('https://bside.example', LINK)).toBe(at('https://bside.example'));
    expect(browserInvitation('', LINK)).toBeNull();
    expect(browserInvitation('not an address', LINK)).toBeNull();
    expect(browserInvitation('javascript:alert(1)', LINK)).toBeNull();
  });
});
