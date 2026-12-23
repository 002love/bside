import { describe, expect, it } from 'vitest';
import type { EmbedSettings } from '@/types/embeds';
import { cardRoot, cardServer, readmeServer, serveCard, sharedAlong, type CardServer } from './cardSharing';

/** A fresh bside: every card is allowed, but nothing is open. */
const FRESH: EmbedSettings = {
  enabled: false,
  show_now_playing: true,
  show_stats: true,
  show_overlay: true,
  default_theme: 'dark',
  default_stats_days: 30,
  public_base_url: null,
  relay_enabled: false,
  relay_url: null,
};

const after = (
  settings: EmbedSettings,
  kind: Parameters<typeof serveCard>[1],
  server: CardServer,
): EmbedSettings => ({ ...settings, ...serveCard(settings, kind, server) });

const servers = (settings: EmbedSettings) =>
  (['now-playing', 'stats', 'overlay'] as const).map((kind) => cardServer(settings, kind));

describe('serveCard', () => {
  it('opens only the card that was picked', () => {
    expect(servers(FRESH)).toEqual(['nobody', 'nobody', 'nobody']);
    expect(servers(after(FRESH, 'stats', 'relay'))).toEqual(['nobody', 'relay', 'nobody']);
    expect(servers(after(FRESH, 'overlay', 'computer'))).toEqual(['nobody', 'nobody', 'computer']);
  });

  it('keeps the overlay on this computer while the README cards use the relay', () => {
    const both = after(after(FRESH, 'overlay', 'computer'), 'stats', 'relay');
    expect(both).toMatchObject({ enabled: true, relay_enabled: true });
    expect(servers(both)).toEqual(['nobody', 'relay', 'computer']);
  });

  it('moves the other README card along, and says so before', () => {
    const local = after(after(FRESH, 'stats', 'computer'), 'now-playing', 'computer');
    expect(sharedAlong(local, 'stats')).toBe('now-playing');
    expect(sharedAlong(after(FRESH, 'stats', 'computer'), 'stats')).toBeNull();
    expect(servers(after(local, 'stats', 'relay'))).toEqual(['relay', 'relay', 'nobody']);
  });

  it('closes everything with the last card', () => {
    const one = after(FRESH, 'stats', 'computer');
    expect(after(one, 'stats', 'nobody')).toMatchObject({ enabled: false, relay_enabled: false });
    const relay = after(FRESH, 'now-playing', 'relay');
    expect(after(relay, 'now-playing', 'nobody')).toMatchObject({ relay_enabled: false });
  });

  it('shows what the old switches were set to', () => {
    expect(servers({ ...FRESH, enabled: true, relay_enabled: true, show_stats: false })).toEqual([
      'relay',
      'nobody',
      'computer',
    ]);
  });
});

describe('readmeServer', () => {
  it('is who serves any of the README cards, whatever OBS does', () => {
    expect(readmeServer(FRESH)).toBe('nobody');
    expect(readmeServer(after(FRESH, 'overlay', 'computer'))).toBe('nobody');
    expect(readmeServer(after(FRESH, 'stats', 'relay'))).toBe('relay');
    expect(readmeServer(after(FRESH, 'now-playing', 'computer'))).toBe('computer');
  });
});

describe('cardRoot', () => {
  const PAGE = 'http://192.168.1.5:8787';
  const RELAY = 'https://relay.example.com/cards/k3j9x2m4p7qa';
  const root = (settings: EmbedSettings, kind: Parameters<typeof cardRoot>[1]) =>
    cardRoot(settings, kind, RELAY, PAGE);

  it('never takes the address of the page for what GitHub loads', () => {
    const own = after(FRESH, 'stats', 'computer');
    expect(root(own, 'stats')).toBeNull();
    expect(root({ ...own, public_base_url: 'https://bside.example.com' }, 'stats')).toBe(
      'https://bside.example.com/embed',
    );
  });

  it('gives OBS the address of the page unless the owner entered another', () => {
    const own = after(FRESH, 'overlay', 'computer');
    expect(root(own, 'overlay')).toBe('http://192.168.1.5:8787/embed');
    expect(root({ ...own, public_base_url: 'https://bside.example.com' }, 'overlay')).toBe(
      'https://bside.example.com/embed',
    );
  });

  it('is on the relay for README cards that go there, and nowhere for hidden ones', () => {
    const relayed = after(FRESH, 'stats', 'relay');
    expect(root(relayed, 'stats')).toBe(RELAY);
    expect(root(relayed, 'now-playing')).toBeNull();
  });
});
