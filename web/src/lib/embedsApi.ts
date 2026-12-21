import { requestPlaybackJson } from '@/lib/playerApi';
import type {
  EmbedKind,
  EmbedSettingsPatch,
  EmbedSettingsResponse,
  EmbedStatsLayout,
  EmbedStatsMetric,
  EmbedTheme,
  GeneratedApiTokenResponse,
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

/** A week and the compact card have only one way to be drawn. */
export function hasLayoutChoice({ kind, days, compact }: EmbedSnippetOptions): boolean {
  return kind === 'stats' && days > 7 && !compact;
}

export function buildEmbedPath(opts: EmbedSnippetOptions): string {
  const params = new URLSearchParams();
  // The cards are transparent, so their theme must not depend on a server default.
  if (opts.kind !== 'overlay' || opts.theme !== 'dark') params.set('theme', opts.theme);
  if (opts.compact) params.set('compact', '1');

  let path: string;
  if (opts.kind === 'now-playing') {
    path = '/embed/now-playing.svg';
  } else if (opts.kind === 'stats') {
    path = '/embed/stats.svg';
    params.set('days', String(opts.days));
    if (opts.metric && opts.metric !== 'plays') params.set('metric', opts.metric);
    if (opts.layout === 'bars' && hasLayoutChoice(opts)) params.set('layout', 'bars');
  } else {
    path = '/embed/overlay';
    if (opts.alignRight) params.set('align', 'right');
    if (opts.hideIdle) params.set('hide_idle', '1');
  }

  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export function buildEmbedUrl(baseUrl: string, opts: EmbedSnippetOptions): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}${buildEmbedPath(opts)}`;
}

/**
 * README snippet that follows the reader's GitHub theme. The cards have no background, so a
 * single image would be unreadable for half of the visitors.
 */
export function buildReadmeSnippet(baseUrl: string, opts: EmbedSnippetOptions): string {
  if (opts.kind === 'overlay') {
    return buildEmbedUrl(baseUrl, opts);
  }
  const url = (theme: EmbedTheme) =>
    buildEmbedUrl(baseUrl, { ...opts, theme }).replaceAll('&', '&amp;');
  const alt =
    opts.kind === 'now-playing'
      ? 'Now playing on Spotify, via bside'
      : `My last ${opts.days} days on Spotify, via bside`;
  return [
    '<picture>',
    `  <source media="(prefers-color-scheme: dark)" srcset="${url('dark')}">`,
    `  <img alt="${alt}" src="${url('light')}">`,
    '</picture>',
  ].join('\n');
}
