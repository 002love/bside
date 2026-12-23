import { LOCAL_EMBED_ROOT } from '@/lib/embedsApi';
import type { EmbedKind, EmbedSettings, EmbedSettingsPatch } from '@/types/embeds';

/** Who hands a card to people outside. */
export type CardServer = 'nobody' | 'relay' | 'computer';

const SHOW_KEY = {
  'now-playing': 'show_now_playing',
  stats: 'show_stats',
  overlay: 'show_overlay',
} as const satisfies Record<EmbedKind, keyof EmbedSettings>;

const README_KINDS = ['now-playing', 'stats'] as const;

/** Who serves this card now. OBS always loads the overlay from this computer. */
export function cardServer(settings: EmbedSettings, kind: EmbedKind): CardServer {
  if (!settings[SHOW_KEY[kind]]) return 'nobody';
  if (kind !== 'overlay' && settings.relay_enabled) return 'relay';
  return settings.enabled ? 'computer' : 'nobody';
}

/** Who serves the README cards: they share one. */
export function readmeServer(settings: EmbedSettings): CardServer {
  const servers = README_KINDS.map((kind) => cardServer(settings, kind));
  return servers.find((server) => server !== 'nobody') ?? 'nobody';
}

/**
 * Where this bside hands out the card. The address of the page is fine for OBS, which runs where
 * people open bside. For GitHub it would only be a guess, and in most homes a wrong one.
 */
export function servedAt(
  settings: EmbedSettings,
  kind: EmbedKind,
  pageOrigin: string,
): string | null {
  return settings.public_base_url ?? (kind === 'overlay' ? pageOrigin : null);
}

/** What comes before the file name in the address of a card, `null` while nobody else can load it. */
export function cardRoot(
  settings: EmbedSettings,
  kind: EmbedKind,
  relayRoot: string | null,
  pageOrigin: string,
): string | null {
  switch (cardServer(settings, kind)) {
    case 'nobody':
      return null;
    case 'relay':
      return relayRoot;
    case 'computer': {
      const address = servedAt(settings, kind, pageOrigin);
      return address && `${address}${LOCAL_EMBED_ROOT}`;
    }
  }
}

/** The other README card, if someone serves it too: it moves along with this one. */
export function sharedAlong(settings: EmbedSettings, kind: EmbedKind): EmbedKind | null {
  if (kind === 'overlay') return null;
  const other = kind === 'stats' ? 'now-playing' : 'stats';
  return cardServer(settings, other) === 'nobody' ? null : other;
}

/**
 * What to save so that `server` serves this card. The server only knows "README cards go to the
 * relay" and "/embed is open", so both README cards share one, and /embed closes with the last
 * card that needs it.
 */
export function serveCard(
  settings: EmbedSettings,
  kind: EmbedKind,
  server: CardServer,
): EmbedSettingsPatch {
  const next: Record<EmbedKind, CardServer> = {
    'now-playing': cardServer(settings, 'now-playing'),
    stats: cardServer(settings, 'stats'),
    overlay: cardServer(settings, 'overlay'),
  };
  if (kind !== 'overlay' && server !== 'nobody') {
    for (const readme of README_KINDS) {
      if (next[readme] !== 'nobody') next[readme] = server;
    }
  }
  next[kind] = server;
  const servers = Object.values(next);
  return {
    enabled: servers.includes('computer'),
    relay_enabled: servers.includes('relay'),
    show_now_playing: next['now-playing'] !== 'nobody',
    show_stats: next.stats !== 'nobody',
    show_overlay: next.overlay !== 'nobody',
  };
}
