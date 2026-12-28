export type AudioQuality = 'normal' | 'high' | 'very_high' | 'lossless';
export type LoudnessNormalization = 'off' | 'quiet' | 'normal' | 'loud';

export type SoloistPhase =
  | 'unsupported'
  | 'disabled'
  | 'needs_key'
  | 'downloading'
  | 'starting'
  | 'pairing'
  | 'ready'
  | 'error';

export interface StreamInfo {
  tier: string | null;
  source_bit_depth: number | null;
  codec: string | null;
  bitrate_kbps: number | null;
  sample_rate_hz: number | null;
  sample_format: string | null;
  output_format: string | null;
  gain_db: number | null;
  label: string;
  lossless: boolean;
}

export interface Equalizer {
  enabled: boolean;
  /** Tenths of a decibel, from -120 to 120. */
  bands: number[];
}

export interface SoloistSettings {
  equalizer?: Equalizer;
  equalizer_presets?: Record<string, number[]>;
  enabled: boolean;
  device_name: string;
  quality: AudioQuality;
  normalization: LoudnessNormalization;
  audio_device: string | null;
  exclusive: boolean;
  initial_volume: number;
}

export interface SoloistSettingsPatch {
  equalizer?: Equalizer;
  equalizer_presets?: Record<string, number[]>;
  enabled?: boolean;
  device_name?: string;
  quality?: AudioQuality;
  normalization?: LoudnessNormalization;
  audio_device?: string | null;
  exclusive?: boolean;
  initial_volume?: number;
}

export interface SoloistPlaybackSnapshot {
  logged_in: boolean;
  is_active: boolean;
  status: string;
  is_playing: boolean;
  is_paused: boolean;
  is_buffering: boolean;
  track_uri: string | null;
  track_name: string | null;
  artists: string | null;
  cover_url: string | null;
  duration_ms: number;
  position_ms: number;
  position_timestamp_ms: number;
  playback_speed: number;
  volume_percent: number | null;
  shuffle: boolean;
  repeat_mode: 'off' | 'context' | 'track';
  stream: StreamInfo | null;
}

export interface SoloistStateSnapshot {
  available: boolean;
  supported: boolean;
  platform: string;
  demo: boolean;
  has_key: boolean;
  phase: SoloistPhase;
  pairing_mode: 'auto' | 'manual' | null;
  pairing_attempt?: number;
  settings: SoloistSettings;
  eq_status?: 'unsupported' | 'direct' | 'waiting' | 'routed' | 'failed';
  device_id: string | null;
  version: string | null;
  expires_at: number | null;
  days_remaining: number | null;
  update_available: string | null;
  rolled_back: boolean;
  download_received: number;
  download_total: number;
  playback: SoloistPlaybackSnapshot;
  error: string | null;
  error_code: string | null;
}

export interface AudioOutputDevice {
  id: string;
  name: string;
  is_default: boolean;
}

export const SOLOIST_DASHBOARD_URL = 'https://developer.spotify.com/dashboard/soloist';

/** Whether the built-in player can be set up or turned on to play music on this computer. */
export function canOfferBuiltInPlayer(status: SoloistStateSnapshot | null | undefined): boolean {
  if (!status?.available || !status.supported) return false;
  return (
    !status.has_key ||
    status.phase === 'needs_key' ||
    status.phase === 'disabled' ||
    (status.phase === 'pairing' && status.pairing_mode === 'manual') ||
    status.phase === 'error'
  );
}

export function isPlayerStarting(status?: SoloistStateSnapshot | null): boolean {
  return status?.phase === 'starting' || status?.phase === 'downloading' ||
    (status?.phase === 'pairing' && status.pairing_mode !== 'manual');
}

/** Shared by the setup screen and Settings so a fallback never looks like an active retry. */
export function playerSetupProgress(status: SoloistStateSnapshot) {
  const { pairing_attempt: attempt, error_code: code } = status;
  if (status.phase === 'downloading') {
    const { download_total: total, download_received: received } = status;
    return {
      title: 'Downloading the player',
      text: total > 0 ? `${formatBytes(received)} of ${formatBytes(total)}` : 'Downloading Soloist from Spotify…',
    };
  }
  if (status.phase === 'starting') {
    if (code === 'restarting') return { title: 'Restarting the player', text: status.error || 'Trying again automatically.' };
    return status.playback.logged_in
      ? { title: 'Finishing setup', text: 'Signed in. Getting this device ready to play.' }
      : { title: 'Starting the player', text: 'bside will sign in automatically.' };
  }
  if (status.pairing_mode === 'manual') {
    const select = `Open Spotify and choose “${status.settings.device_name}” once in the device list.`;
    const title = 'Finish signing in';
    switch (code) {
      case 'remote_server':
        return { title, text: `Your remote bside server needs an update for automatic sign-in. ${select}`, action: null };
      case 'rate_limited':
        return { title, text: `Spotify paused automatic sign-in after too many requests. ${select}`, action: null };
      case 'declined':
        return { title, text: `Spotify declined automatic sign-in. ${select}`, action: null };
      case 'no_listener':
        return { title: 'Restart the player', text: 'The player isn’t accepting connections yet.', action: 'Restart player' };
      case 'no_session':
        return { title, text: `bside is waiting for your Spotify connection. Check your internet connection and try again. Or open Spotify and choose “${status.settings.device_name}” in the device list.`, action: 'Try again' };
      default:
        return { title, text: `Spotify hasn’t confirmed sign-in. Try again here, or choose “${status.settings.device_name}” once in Spotify’s device list.`, action: 'Try again' };
    }
  }
  const title = 'Signing in to Spotify';
  if (attempt === 0) return { title, text: 'Waiting for your Spotify session and the player to connect automatically.' };
  if (attempt && attempt > 1) return { title, text: `Trying again automatically (attempt ${attempt}). You can keep Spotify closed.` };
  return { title, text: 'bside is connecting the player to your account. You can keep the Spotify app closed.' };
}

/** Keep an empty device list from sending someone back to Spotify during setup. */
export function builtInPlayerHint(status: SoloistStateSnapshot | null): string | null {
  if (!status?.available || !status.supported || !status.has_key || status.demo) return null;
  switch (status.phase) {
    case 'downloading': return 'Downloading the player…';
    case 'starting': return 'Starting the player…';
    case 'pairing': return status.pairing_mode === 'manual' ? 'Finish setup in Settings → Player' : 'Signing in to Spotify…';
    case 'ready': return 'Ready to play in bside';
    default: return null;
  }
}

export function builtInPlayerActionLabel(status: SoloistStateSnapshot): string {
  if (!status.has_key || status.phase === 'needs_key') return 'Set up player';
  if (status.phase === 'disabled') return 'Turn on player';
  if (status.phase === 'error') return status.error_code === 'bad_key' ? 'Check key' : 'Fix playback';
  if (status.phase === 'pairing' && status.pairing_mode === 'manual') return 'Finish setup';
  return 'Player settings';
}

/** Whether music is currently active on another Spotify device rather than the built-in player. */
export function isPlayingElsewhere(
  status: SoloistStateSnapshot,
  activeDeviceId: string | null | undefined,
): boolean {
  if (status.phase !== 'ready' || status.playback.is_active) return false;
  if (!activeDeviceId) return false;
  return activeDeviceId !== status.device_id;
}

export interface QualityOption {
  value: AudioQuality;
  label: string;
  /** What comes out of it at best. */
  spec: string;
  detail: string;
}

export const AUDIO_QUALITY_OPTIONS: readonly QualityOption[] = [
  { value: 'normal', label: 'Normal', spec: '96 kbps', detail: '45 MB an hour' },
  { value: 'high', label: 'High', spec: '160 kbps', detail: '70 MB an hour' },
  { value: 'very_high', label: 'Very high', spec: '320 kbps', detail: '145 MB an hour' },
  {
    value: 'lossless',
    label: 'Lossless',
    spec: 'FLAC, 24-bit / 44.1 kHz',
    detail: 'Up to 750 MB an hour',
  },
];

export const NORMALIZATION_OPTIONS: readonly {
  value: LoudnessNormalization;
  label: string;
  detail: string;
}[] = [
  { value: 'off', label: 'Off', detail: 'Every song as loud as it was made' },
  { value: 'quiet', label: 'Quiet', detail: 'All songs alike, for late at night' },
  { value: 'normal', label: 'Normal', detail: 'All songs alike' },
  { value: 'loud', label: 'Loud', detail: 'All songs alike, for noisy rooms' },
];

export function qualityOption(quality: AudioQuality): QualityOption {
  return AUDIO_QUALITY_OPTIONS.find((opt) => opt.value === quality) ?? AUDIO_QUALITY_OPTIONS[2];
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb.toFixed(mb < 100 ? 1 : 0)} MB`;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const text = await response.text().catch(() => '');
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const msg =
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request failed (HTTP ${response.status})`;
    throw new Error(msg);
  }
  return parsed as T;
}

export function fetchSoloistStatus(signal?: AbortSignal): Promise<SoloistStateSnapshot> {
  return requestJson<SoloistStateSnapshot>('/api/soloist', { signal });
}

export async function fetchSoloistDevices(signal?: AbortSignal): Promise<AudioOutputDevice[]> {
  const res = await requestJson<{ devices: AudioOutputDevice[] }>('/api/soloist/devices', {
    signal,
  });
  return Array.isArray(res.devices) ? res.devices : [];
}

export function updateSoloistSettings(
  patch: SoloistSettingsPatch,
): Promise<SoloistStateSnapshot> {
  return requestJson<SoloistStateSnapshot>('/api/soloist/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function saveSoloistKey(api_key: string, enable = true): Promise<SoloistStateSnapshot> {
  return requestJson<SoloistStateSnapshot>('/api/soloist/key', {
    method: 'POST',
    body: JSON.stringify({ api_key, enable }),
  });
}

export function removeSoloistKey(): Promise<SoloistStateSnapshot> {
  return requestJson<SoloistStateSnapshot>('/api/soloist/key', {
    method: 'DELETE',
  });
}

export function activateSoloist(): Promise<SoloistStateSnapshot> {
  return requestJson<SoloistStateSnapshot>('/api/soloist/activate', {
    method: 'POST',
  });
}

export function rePairSoloist(mode: 'retry' | 'reset' = 'reset'): Promise<SoloistStateSnapshot> {
  const url = mode === 'retry' ? '/api/soloist/repair?retry=true' : '/api/soloist/repair';
  return requestJson<SoloistStateSnapshot>(url, {
    method: 'POST',
  });
}

export function checkSoloistUpdate(): Promise<SoloistStateSnapshot> {
  return requestJson<SoloistStateSnapshot>('/api/soloist/update', {
    method: 'POST',
  });
}

export function openSoloistDashboard(): Promise<{ url: string; opened: boolean }> {
  return requestJson<{ url: string; opened: boolean }>('/api/soloist/open-dashboard', {
    method: 'POST',
  });
}
