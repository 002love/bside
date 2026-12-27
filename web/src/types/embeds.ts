export type EmbedTheme = 'dark' | 'light';

export type EmbedStatsDays = 7 | 30 | 90;

/** Look of the README cards. The OBS overlay has only one. */
export type EmbedStyle = 'native' | 'scarf';

/** What the stats card counts. */
export type EmbedStatsMetric = 'plays' | 'time' | 'tracks';

/** How the stats card draws its days. A week always uses rows. */
export type EmbedStatsLayout = 'calendar' | 'bars';

export type ApiTokenSource = 'none' | 'env_or_cli' | 'settings';

export type EmbedKind = 'now-playing' | 'stats' | 'overlay';

export interface EmbedSettings {
  enabled: boolean;
  show_now_playing: boolean;
  show_stats: boolean;
  show_overlay: boolean;
  default_theme: EmbedTheme;
  default_stats_days: number;
  public_base_url: string | null;
  /** Send the cards to a relay. Independent of `enabled`, which opens /embed/* on this server. */
  relay_enabled: boolean;
  /** Replaces the default relay. */
  relay_url: string | null;
}

export interface RelayStatus {
  /** Start of the card URLs, while the relay has a slot for this bside. */
  card_base_url: string | null;
  last_update_ms: number | null;
  error: string | null;
}

export interface EmbedSettingsPatch {
  enabled?: boolean;
  show_now_playing?: boolean;
  show_stats?: boolean;
  show_overlay?: boolean;
  default_theme?: EmbedTheme;
  default_stats_days?: number;
  public_base_url?: string | null;
  relay_enabled?: boolean;
  relay_url?: string | null;
}

export interface EmbedSettingsResponse {
  settings: EmbedSettings;
  demo_mode: boolean;
  api_token_configured: boolean;
  api_token_source: ApiTokenSource;
  api_token_preview: string | null;
  default_relay_url: string | null;
  /** The demo's fallback for Jams only, when no shared relay is configured. */
  demo_jam_relay_url?: string;
  relay: RelayStatus;
}

export interface GeneratedApiTokenResponse extends EmbedSettingsResponse {
  token: string;
}

/** Every style, with the card options it knows how to draw. */
export const EMBED_STYLE_OPTIONS: readonly {
  style: EmbedStyle;
  label: string;
  hasCompact: boolean;
  hasLayout: boolean;
}[] = [
  { style: 'native', label: 'GitHub', hasCompact: true, hasLayout: true },
  { style: 'scarf', label: 'Scarf', hasCompact: false, hasLayout: false },
];

export const STATS_DAY_OPTIONS: readonly { days: EmbedStatsDays; label: string }[] = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
];

export const STATS_METRIC_OPTIONS: readonly { metric: EmbedStatsMetric; label: string }[] = [
  { metric: 'plays', label: 'Plays' },
  { metric: 'time', label: 'Time' },
  { metric: 'tracks', label: 'Tracks' },
];
