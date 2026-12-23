import { requestPlaybackJson } from '@/lib/playerApi';
import { REPO_URL } from '@/lib/project';
import {
  EMBED_STYLE_OPTIONS,
  type EmbedKind,
  type EmbedSettingsPatch,
  type EmbedSettingsResponse,
  type EmbedStatsLayout,
  type EmbedStatsMetric,
  type EmbedStyle,
  type EmbedTheme,
  type GeneratedApiTokenResponse,
} from '@/types/embeds';

const SETTINGS_URL = '/api/embeds/settings';
const TOKEN_URL = '/api/embeds/api-token';

export function fetchEmbedSettings(): Promise<EmbedSettingsResponse> {
  return requestPlaybackJson<EmbedSettingsResponse>(SETTINGS_URL);
}

export function updateEmbedSettings(patch: EmbedSettingsPatch): Promise<EmbedSettingsResponse> {
  return requestPlaybackJson<EmbedSettingsResponse>(SETTINGS_URL, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function generateApiToken(): Promise<GeneratedApiTokenResponse> {
  return requestPlaybackJson<GeneratedApiTokenResponse>(TOKEN_URL, {
    method: 'POST',
  });
}

export function revokeApiToken(): Promise<EmbedSettingsResponse> {
  return requestPlaybackJson<EmbedSettingsResponse>(TOKEN_URL, {
    method: 'DELETE',
  });
}

export interface EmbedSnippetOptions {
  kind: EmbedKind;
  style?: EmbedStyle;
  theme: EmbedTheme;
  compact: boolean;
  days: number;
  metric?: EmbedStatsMetric;
  layout?: EmbedStatsLayout;
  alignRight?: boolean;
  hideIdle?: boolean;
}

export function normalizeBaseUrl(raw: string | null | undefined, fallbackOrigin: string): string {
  const cleaned = raw?.trim().replace(/\/+$/, '');
  if (cleaned && /^https?:\/\/\S+$/i.test(cleaned)) {
    return cleaned;
  }
  return fallbackOrigin.replace(/\/+$/, '');
}

/** What the server accepts too: the write key travels along, so only this computer may skip TLS. */
export function isRelayUrl(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const { protocol, hostname, username, password, search, hash } = new URL(raw);
  const isLocal = hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname);
  return (
    (protocol === 'https:' || (protocol === 'http:' && isLocal)) &&
    !username &&
    !password &&
    !search &&
    !hash
  );
}

function styleOf({ style = 'native' }: EmbedSnippetOptions) {
  return EMBED_STYLE_OPTIONS.find((o) => o.style === style) ?? EMBED_STYLE_OPTIONS[0];
}

export function hasCompactChoice(opts: EmbedSnippetOptions): boolean {
  return opts.kind === 'overlay' || styleOf(opts).hasCompact;
}

/** A week and the compact card have only one way to be drawn. */
export function hasLayoutChoice(opts: EmbedSnippetOptions): boolean {
  return opts.kind === 'stats' && styleOf(opts).hasLayout && opts.days > 7 && !opts.compact;
}

/** Where this server has its embeds. */
export const LOCAL_EMBED_ROOT = '/embed';
/** The same cards, but only for the dashboard, and also while nobody else may see them. */
export const PREVIEW_ROOT = '/api/embeds/preview';

/**
 * `root` is what comes before the card's file name: `/embed` here, `https://my.host/embed` for a
 * bside behind a proxy, or the card URL a relay gave us.
 */
export function buildEmbedUrl(root: string, opts: EmbedSnippetOptions): string {
  const params = new URLSearchParams();
  // The cards are transparent, so their theme must not depend on a server default.
  if (opts.kind !== 'overlay' || opts.theme !== 'dark') params.set('theme', opts.theme);
  if (opts.kind !== 'overlay' && opts.style && opts.style !== 'native') {
    params.set('style', opts.style);
  }
  if (opts.compact && hasCompactChoice(opts)) params.set('compact', '1');

  let file: string;
  if (opts.kind === 'now-playing') {
    file = 'now-playing.svg';
  } else if (opts.kind === 'stats') {
    file = 'stats.svg';
    params.set('days', String(opts.days));
    if (opts.metric && opts.metric !== 'plays') params.set('metric', opts.metric);
    if (opts.layout === 'bars' && hasLayoutChoice(opts)) params.set('layout', 'bars');
  } else {
    file = 'overlay';
    if (opts.alignRight) params.set('align', 'right');
    if (opts.hideIdle) params.set('hide_idle', '1');
  }

  const query = params.toString();
  const url = `${root.replace(/\/+$/, '')}/${file}`;
  return query ? `${url}?${query}` : url;
}

/** What a click on a README card opens: the track of the moment, or the project. */
function buildCardLink(root: string, kind: EmbedKind): string {
  return kind === 'now-playing' ? `${root.replace(/\/+$/, '')}/now-playing` : REPO_URL;
}

/**
 * README snippet that follows the reader's GitHub theme. The cards have no background, so a
 * single image would be unreadable for half of the visitors.
 *
 * There must be no empty line between the tags: GitHub would take the image out of the link.
 */
export function buildReadmeSnippet(root: string, opts: EmbedSnippetOptions): string {
  if (opts.kind === 'overlay') {
    return buildEmbedUrl(root, opts);
  }
  const url = (theme: EmbedTheme) =>
    buildEmbedUrl(root, { ...opts, theme }).replaceAll('&', '&amp;');
  const alt =
    opts.kind === 'now-playing'
      ? 'Now playing on Spotify, via bside'
      : `My last ${opts.days} days on Spotify, via bside`;
  return [
    `<a href="${buildCardLink(root, opts.kind)}">`,
    '  <picture>',
    `    <source media="(prefers-color-scheme: dark)" srcset="${url('dark')}">`,
    `    <img alt="${alt}" src="${url('light')}">`,
    '  </picture>',
    '</a>',
  ].join('\n');
}
