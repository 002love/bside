// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UseUpdatesResult } from '@/hooks/useUpdates';
import type { ReleaseNote, UpdateStatus } from '@/types/updates';
import { useAutoWhatsNew } from './useAutoWhatsNew';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const updatesState = vi.hoisted(() => ({
  status: null as UpdateStatus | null,
  notes: {
    releases: [] as ReleaseNote[],
    loading: false,
    loaded: true,
    failed: false,
  },
}));

vi.mock('@/hooks/useUpdates', () => ({
  useUpdates: () => updatesState as unknown as UseUpdatesResult,
}));

const BASE_STATUS: UpdateStatus = {
  current: '0.38.0',
  latest: '0.38.0',
  available: false,
  dismissed: false,
  notes_url: null,
  checked_at_ms: 1_700_000_000_000,
  check_enabled: true,
  check_locked: false,
  method: 'app',
  command: null,
  install: { phase: 'idle' },
  updated_from: '0.37.0',
  updated_at_ms: 1_700_000_000_000,
  has_unseen_notes: true,
  auto_open_notes: true,
  seen_notes_version: null,
};

const FEATURE_RELEASE: ReleaseNote = {
  version: '0.38.0',
  name: 'bside v0.38.0',
  published_at: '2026-12-26T00:00:00Z',
  url: 'https://github.com/002love/bside/releases/tag/v0.38.0',
  body: '## Talk to the DJ\n\n![DJ](https://github.com/user-attachments/assets/pic1)\n\nHello.',
};

let root: Root;
let createdImages: Array<{ onload: (() => void) | null; onerror: (() => void) | null; src: string }>;
let mediaMatches = true;

function Harness({
  canAutoOpen,
  onAutoOpen,
}: {
  canAutoOpen: boolean;
  onAutoOpen: (version: string) => void;
}) {
  useAutoWhatsNew(canAutoOpen, onAutoOpen);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  createdImages = [];
  mediaMatches = true;
  updatesState.status = { ...BASE_STATUS };
  updatesState.notes = {
    releases: [FEATURE_RELEASE],
    loading: false,
    loaded: true,
    failed: false,
  };
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
  vi.stubGlobal('matchMedia', () => ({ matches: mediaMatches }));
  vi.stubGlobal(
    'Image',
    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      referrerPolicy = '';
      complete = false;
      naturalWidth = 0;
      private _src = '';
      constructor() {
        createdImages.push(this);
      }
      get src() {
        return this._src;
      }
      set src(value: string) {
        this._src = value;
      }
    },
  );
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useAutoWhatsNew', () => {
  it('opens automatically once the first picture loads within 5 seconds', async () => {
    const onAutoOpen = vi.fn();
    await act(async () => root.render(<Harness canAutoOpen onAutoOpen={onAutoOpen} />));
    expect(createdImages).toHaveLength(1);
    expect(onAutoOpen).not.toHaveBeenCalled();

    await act(async () => createdImages[0].onload?.());
    expect(onAutoOpen).toHaveBeenCalledWith('0.38.0');
  });

  it('never opens if the person interacts before the picture finishes loading', async () => {
    const onAutoOpen = vi.fn();
    await act(async () => root.render(<Harness canAutoOpen onAutoOpen={onAutoOpen} />));
    window.dispatchEvent(new Event('pointerdown'));
    await act(async () => createdImages[0].onload?.());
    expect(onAutoOpen).not.toHaveBeenCalled();
  });

  it('never opens late after the 5-second budget expires', async () => {
    const onAutoOpen = vi.fn();
    await act(async () => root.render(<Harness canAutoOpen onAutoOpen={onAutoOpen} />));
    await act(async () => vi.advanceTimersByTimeAsync(5_100));
    await act(async () => createdImages[0].onload?.());
    expect(onAutoOpen).not.toHaveBeenCalled();
  });

  it('stays quiet on narrow windows or coarse pointers, and when blocked', async () => {
    const onAutoOpen = vi.fn();
    mediaMatches = false;
    await act(async () => root.render(<Harness canAutoOpen onAutoOpen={onAutoOpen} />));
    expect(createdImages).toHaveLength(0);

    mediaMatches = true;
    await act(async () => root.render(<Harness canAutoOpen={false} onAutoOpen={onAutoOpen} />));
    expect(createdImages).toHaveLength(0);
  });
});
