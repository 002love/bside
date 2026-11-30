import { describe, expect, it } from 'vitest';
import type { ListenAlongStatus } from '@/types/listenAlong';
import {
  DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS,
  DRIFT_THRESHOLD_PRESETS_MS,
  LATENCY_OFFSET_PRESETS_MS,
  MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
  MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
  formatDriftThresholdSeconds,
  formatLatencyMs,
  formatListenAlongError,
  formatListenAlongStatus,
  formatSessionElapsed,
  formatSignedDrift,
} from './listenAlongUi';

const ALL_STATUSES: ListenAlongStatus[] = [
  'idle',
  'connecting',
  'waiting',
  'syncing',
  'synced',
  'host_paused',
  'diverged',
  'error',
];

describe('settings constants', () => {
  it('keeps drift threshold default and presets inside the allowed range', () => {
    expect(MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS).toBeLessThan(MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS);
    for (const value of [DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS, ...DRIFT_THRESHOLD_PRESETS_MS]) {
      expect(value).toBeGreaterThanOrEqual(MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS);
      expect(value).toBeLessThanOrEqual(MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS);
    }
    expect(DRIFT_THRESHOLD_PRESETS_MS).toContain(DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS);
  });

  it('keeps latency offset default and presets inside the allowed range', () => {
    expect(MIN_LISTEN_ALONG_LATENCY_OFFSET_MS).toBeLessThan(MAX_LISTEN_ALONG_LATENCY_OFFSET_MS);
    for (const value of [DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS, ...LATENCY_OFFSET_PRESETS_MS]) {
      expect(value).toBeGreaterThanOrEqual(MIN_LISTEN_ALONG_LATENCY_OFFSET_MS);
      expect(value).toBeLessThanOrEqual(MAX_LISTEN_ALONG_LATENCY_OFFSET_MS);
    }
    expect(LATENCY_OFFSET_PRESETS_MS).toContain(DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS);
  });

  it('lists presets in ascending order', () => {
    expect([...DRIFT_THRESHOLD_PRESETS_MS]).toEqual([...DRIFT_THRESHOLD_PRESETS_MS].sort((a, b) => a - b));
    expect([...LATENCY_OFFSET_PRESETS_MS]).toEqual([...LATENCY_OFFSET_PRESETS_MS].sort((a, b) => a - b));
  });
});

describe('formatSignedDrift', () => {
  it.each([
    [1200, '+1.2s'],
    [1260, '+1.3s'],
    [-1240, '-1.2s'],
    [-5000, '-5.0s'],
    [0, '0.0s'],
    [61_000, '+61.0s'],
  ])('formats %d ms as %s', (input, expected) => {
    expect(formatSignedDrift(input)).toBe(expected);
  });
});

describe('formatLatencyMs', () => {
  it.each([
    [500, '+500ms'],
    [1, '+1ms'],
    [0, '0ms'],
    [-250, '-250ms'],
  ])('formats %d as %s', (input, expected) => {
    expect(formatLatencyMs(input)).toBe(expected);
  });
});

describe('formatDriftThresholdSeconds', () => {
  it.each([
    [5000, '5s'],
    [60_000, '60s'],
    [0, '0s'],
    [1500, '1.5s'],
    [2200, '2.2s'],
  ])('formats %d ms as %s', (input, expected) => {
    expect(formatDriftThresholdSeconds(input)).toBe(expected);
  });

  it('renders every preset as whole seconds', () => {
    expect(DRIFT_THRESHOLD_PRESETS_MS.map(formatDriftThresholdSeconds)).toEqual([
      '2s',
      '3s',
      '5s',
      '8s',
      '15s',
    ]);
  });
});

describe('formatListenAlongStatus', () => {
  it('returns complete copy for every status', () => {
    for (const status of ALL_STATUSES) {
      const info = formatListenAlongStatus(status, null, null);
      expect(info.label, status).not.toBe('');
      expect(info.shortLabel, status).not.toBe('');
      expect(info.description, status).not.toBe('');
    }
  });

  it.each<[ListenAlongStatus, string, string]>([
    ['connecting', 'Connecting…', 'default'],
    ['syncing', 'Syncing…', 'default'],
    ['waiting', 'Waiting for host', 'default'],
    ['host_paused', 'Host paused', 'default'],
    ['idle', 'Idle', 'default'],
    ['synced', 'Synced', 'accent'],
    ['diverged', 'Out of sync', 'warning'],
    ['error', 'Sync error', 'danger'],
  ])('labels %s as %j with %s tone', (status, label, tone) => {
    const info = formatListenAlongStatus(status, null, null);
    expect(info.label).toBe(label);
    expect(info.tone).toBe(tone);
  });

  it('uses a shorter label while waiting', () => {
    expect(formatListenAlongStatus('waiting', null, null).shortLabel).toBe('Waiting');
  });

  it('falls back to idle copy for an unknown status', () => {
    const unknown = formatListenAlongStatus('bogus' as ListenAlongStatus, 123, 'boom');
    expect(unknown).toEqual(formatListenAlongStatus('idle', null, null));
  });

  describe('synced', () => {
    it('hides drift below 600ms in either direction', () => {
      for (const drift of [0, 599, -599]) {
        const info = formatListenAlongStatus('synced', drift, null);
        expect(info.label).toBe('Synced');
        expect(info.shortLabel).toBe('Synced');
      }
    });

    it('shows signed drift from 600ms', () => {
      expect(formatListenAlongStatus('synced', 600, null)).toMatchObject({
        label: 'Synced · +0.6s',
        shortLabel: 'Synced (+0.6s)',
        tone: 'accent',
      });
      expect(formatListenAlongStatus('synced', -1500, null)).toMatchObject({
        label: 'Synced · -1.5s',
        shortLabel: 'Synced (-1.5s)',
      });
    });
  });

  describe('diverged', () => {
    it('hides drift below 500ms', () => {
      expect(formatListenAlongStatus('diverged', 499, null).label).toBe('Out of sync');
      expect(formatListenAlongStatus('diverged', -499, null).label).toBe('Out of sync');
    });

    it('shows the absolute drift from 500ms but keeps the short label', () => {
      expect(formatListenAlongStatus('diverged', 500, null)).toMatchObject({
        label: 'Out of sync · 0.5s',
        shortLabel: 'Out of sync',
        tone: 'warning',
      });
      expect(formatListenAlongStatus('diverged', -2500, null).label).toBe('Out of sync · 2.5s');
    });
  });

  describe('error', () => {
    it('surfaces the last error as label and description', () => {
      expect(formatListenAlongStatus('error', null, 'Device went away')).toEqual({
        label: 'Device went away',
        shortLabel: 'Sync error',
        tone: 'danger',
        description: 'Device went away',
      });
    });

    it('uses generic copy when there is no (or an empty) error message', () => {
      for (const lastError of [null, '']) {
        expect(formatListenAlongStatus('error', null, lastError)).toMatchObject({
          label: 'Sync error',
          description: 'Unable to sync playback right now.',
        });
      }
    });
  });

  it('ignores drift and lastError for statuses that do not display them', () => {
    expect(formatListenAlongStatus('waiting', 9000, 'ignored').label).toBe('Waiting for host');
    expect(formatListenAlongStatus('host_paused', -9000, 'ignored').label).toBe('Host paused');
  });
});

describe('formatListenAlongError', () => {
  it.each([
    ['no_active_device', /No active Spotify device/],
    ['unauthenticated', /Connect your Spotify account/],
    ['offline', /unavailable in offline mode/],
    ['self_target', /your own account/],
    ['not_active', /No active Listen Along session/],
  ])('maps %s to fixed copy, ignoring the server message', (code, pattern) => {
    const text = formatListenAlongError(code, 'server said something else');
    expect(text).toMatch(pattern);
    expect(text).not.toContain('server said');
  });

  it('prefers the server message for invalid_input', () => {
    expect(formatListenAlongError('invalid_input', 'No such user "zz"')).toBe('No such user "zz"');
    expect(formatListenAlongError('invalid_input')).toMatch(/valid Spotify username/);
    expect(formatListenAlongError('invalid_input', '')).toMatch(/valid Spotify username/);
  });

  it('falls back to the message, then generic copy, for unknown codes', () => {
    expect(formatListenAlongError('command_failed', 'Spotify returned 502')).toBe(
      'Spotify returned 502',
    );
    expect(formatListenAlongError('something_new', null)).toBe('Listen Along command failed.');
    expect(formatListenAlongError(null)).toBe('Listen Along command failed.');
    expect(formatListenAlongError(undefined, 'raw')).toBe('raw');
  });
});

describe('formatSessionElapsed', () => {
  const start = 1_700_000_000_000;

  it('returns null without a valid start time', () => {
    expect(formatSessionElapsed(null, start)).toBeNull();
    expect(formatSessionElapsed(0, start)).toBeNull();
    expect(formatSessionElapsed(-5, start)).toBeNull();
  });

  it('clamps a start time in the future to 0s', () => {
    expect(formatSessionElapsed(start, start - 10_000)).toBe('0s');
  });

  it.each([
    [0, '0s'],
    [999, '0s'],
    [59_999, '59s'],
    [60_000, '1m 00s'],
    [61_000, '1m 01s'],
    [9 * 60_000 + 5_000, '9m 05s'],
    [3_599_000, '59m 59s'],
    [3_600_000, '1h 0m'],
    [3 * 3_600_000 + 5 * 60_000 + 30_000, '3h 5m'],
    [25 * 3_600_000, '25h 0m'],
  ])('formats %d ms elapsed as %s', (elapsed, expected) => {
    expect(formatSessionElapsed(start, start + elapsed)).toBe(expected);
  });
});
