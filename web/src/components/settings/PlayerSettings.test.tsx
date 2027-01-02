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
const mockUsePlayerState = vi.fn<() => { track: null; activeDevice?: { id: string } | null; snapshot?: { active_device_id: string | null } | null }>();

vi.mock('@/hooks/useSoloist', () => ({
  useSoloist: () => mockUseSoloist(),
}));

vi.mock('@/headless', () => ({
  usePlayerState: () => mockUsePlayerState(),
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
    retry: vi.fn().mockResolvedValue(true),
    loadDevices: vi.fn().mockResolvedValue(undefined),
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
  mockUsePlayerState.mockReturnValue({ track: null, activeDevice: null, snapshot: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('PlayerSettings', () => {
  it('distinguishes automatic sign-in from a fallback that needs action', async () => {
    const status = baseSnapshot({ has_key: true, phase: 'pairing', pairing_mode: 'auto', pairing_attempt: 1 });
    mockUseSoloist.mockReturnValue(makeHook({ status }));
    await act(async () => root.render(<PlayerSettings />));
    expect(container.querySelector('[role=progressbar]')?.getAttribute('aria-label')).toBe('Signing in to Spotify');
    expect(container.textContent).toContain('keep the Spotify app closed');
    expect(container.textContent).not.toContain('device list');

    const updateSettings = vi.fn().mockResolvedValue(true);
    mockUseSoloist.mockReturnValue(makeHook({
      updateSettings,
      status: { ...status, pairing_mode: 'manual', error_code: 'no_listener' },
    }));
    await act(async () => root.render(<PlayerSettings />));
    expect(container.querySelector('[role=progressbar]')).toBeNull();
    expect(container.textContent).not.toContain('device list');
    const restart = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Restart player');
    await act(async () => restart!.click());
    expect(updateSettings).toHaveBeenCalledWith({ enabled: true });
  });

  it('sets up playback from the clipboard only when asked and keeps replacement manual', async () => {
    const key = 'spak_' + 'A1b2'.repeat(8);
    const readText = vi.fn().mockResolvedValue(key);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { readText } });
    const saveKey = vi.fn().mockResolvedValue(true);
    mockUseSoloist.mockReturnValue(makeHook({ saveKey }));
    await act(async () => root.render(<PlayerSettings />));
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === label);
    expect(readText).not.toHaveBeenCalled();
    await act(async () => button('Paste & Play')!.click());
    expect(saveKey).toHaveBeenCalledWith(key, true);
    expect(saveKey).toHaveBeenCalledOnce();

    mockUseSoloist.mockReturnValue(makeHook({
      saveKey,
      status: baseSnapshot({ phase: 'ready', has_key: true }),
    }));
    await act(async () => root.render(<PlayerSettings />));
    await act(async () => button('Replace')!.click());
    expect(button('Paste & Play')).toBeUndefined();
    expect(button('Save')?.disabled).toBe(true);
    expect(readText).toHaveBeenCalledOnce();
  });

  it('says how to get a key while there is none, and saves it', async () => {
    const saveKey = vi.fn().mockResolvedValue(true);
    mockUseSoloist.mockReturnValue(makeHook({ saveKey }));

    await act(async () => root.render(<PlayerSettings />));
    await settle();

    expect(container.textContent).toContain('Get your key');
    expect(container.textContent).toContain('Get my Soloist key');

    const input = container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, 'my-test-soloist-key');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Set up'),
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

    expect(container.textContent).toContain('Not on Intel Mac yet');
  });

  const button = (label: string) => {
    const found = [...container.querySelectorAll('button')].find(
      (it) => it.textContent?.trim() === label,
    );
    if (!found) throw new Error(`No button "${label}" in: ${container.textContent}`);
    return found;
  };

  it('repeats what failed, not something else', async () => {
    const retry = vi.fn().mockResolvedValue(true);
    const updateSettings = vi.fn().mockResolvedValue(true);
    const status = baseSnapshot({ has_key: true, phase: 'ready' });
    mockUseSoloist.mockReturnValue(
      makeHook({ status, retry, updateSettings, actionError: 'The music did not move here.' }),
    );
    await act(async () => root.render(<PlayerSettings />));
    await act(async () => button('Try again').click());
    expect(retry).toHaveBeenCalledOnce();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('asks for another key when Spotify does not take this one', async () => {
    const status = baseSnapshot({
      has_key: true,
      phase: 'error',
      error: 'Spotify did not accept the key.',
      error_code: 'bad_key',
    });
    mockUseSoloist.mockReturnValue(makeHook({ status }));
    await act(async () => root.render(<PlayerSettings />));
    await act(async () => button('Replace key').click());
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
  });

  it('never asks a visitor of the demo for a key', async () => {
    const saveKey = vi.fn().mockResolvedValue(true);
    mockUseSoloist.mockReturnValue(makeHook({ status: baseSnapshot({ demo: true }), saveKey }));
    await act(async () => root.render(<PlayerSettings />));
    expect(container.querySelector('input')).toBeNull();
    await act(async () => button('Turn it on').click());
    expect(saveKey).toHaveBeenCalledOnce();
  });

  it('says so when there is no newer version', async () => {
    const status = baseSnapshot({ has_key: true, phase: 'ready', version: '2.1.1' });
    mockUseSoloist.mockReturnValue(makeHook({ status }));
    await act(async () => root.render(<PlayerSettings />));
    await act(async () => button('Look for an update').click());
    await settle();
    expect(button('Up to date')).toBeTruthy();
  });

  it('shows ready state without Play here when nothing is active anywhere', async () => {
    const status = baseSnapshot({
      has_key: true,
      phase: 'ready',
      device_id: 'bside-here',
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
        is_active: false,
        status: 'idle',
      },
    });
    mockUseSoloist.mockReturnValue(makeHook({ status }));
    await act(async () => root.render(<PlayerSettings />));
    await settle();

    expect(container.textContent).toContain('Ready here');
    expect(container.textContent).toContain('On, ready here');
    expect(container.textContent).not.toContain('Play here');
  });

  it('shows Play here only when another Spotify device is active', async () => {
    const activate = vi.fn().mockResolvedValue(true);
    mockUsePlayerState.mockReturnValue({
      track: null,
      activeDevice: { id: 'iphone-device' },
      snapshot: { active_device_id: 'iphone-device' },
    });
    const status = baseSnapshot({
      has_key: true,
      phase: 'ready',
      device_id: 'bside-here',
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
        is_active: false,
        status: 'idle',
      },
    });
    mockUseSoloist.mockReturnValue(makeHook({ status, activate }));
    await act(async () => root.render(<PlayerSettings />));
    await settle();

    expect(container.textContent).toContain('On, the music is elsewhere');
    await act(async () => button('Play here').click());
    expect(activate).toHaveBeenCalledOnce();
  });
});

describe('Equalizer', () => {
  function ready(enabled = true) {
    const status = baseSnapshot({ phase: 'ready', has_key: true, eq_status: 'routed' });
    status.settings.equalizer = { enabled, bands: Array(10).fill(0) };
    return status;
  }

  it('bypasses exclusive output and hides the EQ on unsupported players', async () => {
    const status = ready();
    status.settings.exclusive = true;
    mockUseSoloist.mockReturnValue(makeHook({ status }));
    await act(async () => root.render(<PlayerSettings />));
    expect(container.textContent).toContain('Turn off “Only bside');
    expect(container.querySelector('[aria-label="60 Hz"]')).toBeNull();
    mockUseSoloist.mockReturnValue(makeHook({ status: { ...status, eq_status: 'unsupported' } }));
    await act(async () => root.render(<PlayerSettings />));
    expect(container.textContent).not.toContain('Equalizer');
  });

  it('edits a band with the keyboard, saves a named curve and resets it', async () => {
    const status = ready();
    const updateSettings = vi.fn(async (patch) => {
      Object.assign(status.settings, patch);
      return true;
    });
    mockUseSoloist.mockReturnValue(makeHook({ status, updateSettings }));
    const render = () => act(async () => root.render(<PlayerSettings />));
    await render();
    expect(container.querySelectorAll('[role=slider][aria-orientation=vertical]')).toHaveLength(10);
    const bass = container.querySelector('[aria-label="60 Hz"]')!;
    await act(async () => {
      bass.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    await render();
    expect(bass.getAttribute('aria-valuenow')).toBe('12');
    const click = (text: string) => act(async () => {
      [...container.querySelectorAll('button')].find((b) => b.textContent === text)!.click();
    });
    await click('Save as preset');
    const input = container.querySelector('input[aria-label="Preset name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Car');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Save');
    await render();
    expect(status.settings.equalizer_presets?.Car[0]).toBe(120);
    await click('Reset');
    expect(status.settings.equalizer?.bands).toEqual(Array(10).fill(0));
    expect(status.settings.equalizer_presets?.Car[0]).toBe(120);
  });
});
