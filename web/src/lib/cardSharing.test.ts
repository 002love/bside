import { describe, expect, it } from 'vitest';
import type { EmbedSettings } from '@/types/embeds';
import { cardServer, serveCard, sharedAlong, type CardServer } from './cardSharing';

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
