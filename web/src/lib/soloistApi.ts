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

export interface SoloistSettings {
  enabled: boolean;
  device_name: string;
  quality: AudioQuality;
  normalization: LoudnessNormalization;
  audio_device: string | null;
  exclusive: boolean;
  initial_volume: number;
}

export interface SoloistSettingsPatch {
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
  settings: SoloistSettings;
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

export const SOLOIST_STREAM_URL = '/api/soloist/stream';
export const SOLOIST_DASHBOARD_URL = 'https://developer.spotify.com/dashboard/soloist';

export interface QualityOption {
  value: AudioQuality;
  label: string;
  shortSpec: string;
  bitrateLabel: string;
  trafficPerHour: string;
  rank: number;
}

export const AUDIO_QUALITY_OPTIONS: readonly QualityOption[] = [
  {
    value: 'normal',
    label: 'Normal',
    shortSpec: '96 kbps',
    bitrateLabel: 'Vorbis 96 kbps',
    trafficPerHour: '~45 MB/hr',
    rank: 1,
  },
  {
    value: 'high',
    label: 'High',
    shortSpec: '160 kbps',
    bitrateLabel: 'Vorbis 160 kbps',
    trafficPerHour: '~70 MB/hr',
    rank: 2,
  },
  {
    value: 'very_high',
    label: 'Very high',
    shortSpec: '320 kbps',
    bitrateLabel: 'Vorbis 320 kbps',
    trafficPerHour: '~145 MB/hr',
    rank: 3,
  },
  {
    value: 'lossless',
    label: 'Lossless',
    shortSpec: 'FLAC',
    bitrateLabel: 'FLAC up to 24-bit / 44.1 kHz',
    trafficPerHour: '~450–750 MB/hr',
    rank: 4,
  },
];

export const NORMALIZATION_OPTIONS: readonly {
  value: LoudnessNormalization;
  label: string;
  detail: string;
}[] = [
  { value: 'off', label: 'Off', detail: 'Original mastering dynamics' },
  { value: 'quiet', label: 'Quiet', detail: 'Balanced for late-night listening (-19 dB)' },
  { value: 'normal', label: 'Normal', detail: 'Even volume across tracks (-14 dB)' },
  { value: 'loud', label: 'Loud', detail: 'Boosted for noisy rooms (-11 dB)' },
];

export function qualityOption(quality: AudioQuality): QualityOption {
  return AUDIO_QUALITY_OPTIONS.find((opt) => opt.value === quality) ?? AUDIO_QUALITY_OPTIONS[2];
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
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

export function rePairSoloist(): Promise<SoloistStateSnapshot> {
  return requestJson<SoloistStateSnapshot>('/api/soloist/repair', {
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
