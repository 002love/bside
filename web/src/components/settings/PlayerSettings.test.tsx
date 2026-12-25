// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerSettings } from '@/components/settings/PlayerSettings';
import type { UseSoloistResult } from '@/hooks/useSoloist';
import type { SoloistStateSnapshot } from '@/lib/soloistApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockUseSoloist = vi.fn<() => UseSoloistResult>();

vi.mock('@/hooks/useSoloist', () => ({
  useSoloist: () => mockUseSoloist(),
}));

vi.mock('@/headless', () => ({
  usePlayerState: () => ({
    track: null,
  }),
}));

function baseSnapshot(overrides: Partial<SoloistStateSnapshot> = {}): SoloistStateSnapshot {
  return {
    available: true,
    supported: true,
    platform: 'Apple Silicon Mac',
    demo: false,
    has_key: false,
    phase: 'disabled',
    pairing_mode: null,
    settings: {
      enabled: false,
      device_name: 'bside (MacBook)',
      quality: 'very_high',
      normalization: 'normal',
      audio_device: null,
      exclusive: false,
      initial_volume: 50,
    },
    device_id: null,
    version: null,
    expires_at: null,
    days_remaining: null,
    update_available: null,
    rolled_back: false,
    download_received: 0,
    download_total: 0,
    playback: {
      logged_in: false,
      is_active: false,
      status: 'idle',
      is_playing: false,
      is_paused: false,
      is_buffering: false,
      track_uri: null,
      track_name: null,
      artists: null,
      cover_url: null,
      duration_ms: 0,
      position_ms: 0,
      position_timestamp_ms: 0,
      playback_speed: 1,
      volume_percent: null,
      shuffle: false,
      repeat_mode: 'off',
      stream: null,
    },
    error: null,
    error_code: null,
    ...overrides,
  };
}

function makeHook(overrides: Partial<UseSoloistResult> = {}): UseSoloistResult {
  return {
    status: baseSnapshot(),
    devices: [{ id: 'BuiltInSpeakerDevice', name: 'MacBook Speakers', is_default: true }],
    devicesLoading: false,
    busy: false,
    actionError: null,
    clearActionError: vi.fn(),
    refreshDevices: vi.fn().mockResolvedValue(undefined),
    updateSettings: vi.fn().mockResolvedValue(true),
    saveKey: vi.fn().mockResolvedValue(true),
    removeKey: vi.fn().mockResolvedValue(true),
    activate: vi.fn().mockResolvedValue(true),
    rePair: vi.fn().mockResolvedValue(true),
    checkUpdate: vi.fn().mockResolvedValue(true),
    openDashboard: vi.fn().mockResolvedValue(undefined),
    watch: () => () => undefined,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 15)));

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('PlayerSettings', () => {
  it('shows 3-step onboarding when no Soloist key is saved yet and submits key', async () => {
    const saveKey = vi.fn().mockResolvedValue(true);
    mockUseSoloist.mockReturnValue(makeHook({ saveKey }));

    await act(async () => root.render(<PlayerSettings />));
    await settle();

    expect(container.textContent).toContain('1. Create your personal key');
    expect(container.textContent).toContain('Open Spotify Soloist page');

    const input = container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, 'my-test-soloist-key');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Connect player'),
    );
    expect(submitBtn).toBeTruthy();
    await act(async () => submitBtn!.click());
    await settle();

    expect(saveKey).toHaveBeenCalledWith('my-test-soloist-key', true);
  });

  it('shows live stream readout and quality controls when ready', async () => {
    const updateSettings = vi.fn().mockResolvedValue(true);
    mockUseSoloist.mockReturnValue(
      makeHook({
        updateSettings,
        status: baseSnapshot({
          has_key: true,
          phase: 'ready',
          version: '2.1.1',
          days_remaining: 88,
          settings: {
            enabled: true,
            device_name: 'bside (MacBook)',
            quality: 'very_high',
            normalization: 'normal',
            audio_device: null,
            exclusive: false,
            initial_volume: 50,
          },
          playback: {
            ...baseSnapshot().playback,
            logged_in: true,
            is_active: true,
            is_playing: true,
            status: 'playing',
            stream: {
              tier: 'lossless',
              source_bit_depth: 24,
              codec: 'FLAC',
              bitrate_kbps: 1411,
              sample_rate_hz: 44100,
              sample_format: null,
              output_format: null,
              gain_db: null,
              label: 'FLAC 24-bit / 44.1 kHz',
              lossless: true,
            },
          },
        }),
      }),
    );

    await act(async () => root.render(<PlayerSettings />));
    await settle();

    expect(container.textContent).toContain('Playing here');
    expect(container.textContent).toContain('FLAC 24-bit / 44.1 kHz');

    const losslessBtn = [...container.querySelectorAll('button[role="radio"]')].find(
      (b) => b.textContent?.trim() === 'Lossless',
    ) as HTMLButtonElement | undefined;
    expect(losslessBtn).toBeTruthy();
    await act(async () => losslessBtn!.click());
    await settle();

    expect(updateSettings).toHaveBeenCalledWith({ quality: 'lossless' });
  });

  it('explains platform limitation cleanly on unsupported architectures', async () => {
    mockUseSoloist.mockReturnValue(
      makeHook({
        status: baseSnapshot({
          supported: false,
          platform: 'Intel Mac',
          phase: 'unsupported',
        }),
      }),
    );

    await act(async () => root.render(<PlayerSettings />));
    await settle();

    expect(container.textContent).toContain('Not available on Intel Mac');
  });
});
