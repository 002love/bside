// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutsSettings } from '@/components/settings/ShortcutsSettings';
import { SettingsSaveContext } from '@/components/settings/shared';
import { useHotkeys } from '@/hooks/useHotkeys';
import { EMPTY_HOTKEY_BINDINGS, type HotkeysStatus } from '@/lib/hotkeysApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let status: HotkeysStatus;
let recordingCalls: boolean[];
let saves: Promise<boolean>[];
let rejectNextSave: string | null;

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/hotkeys') {
    if (init?.method === 'PUT') {
      if (rejectNextSave) {
        const message = rejectNextSave;
        rejectNextSave = null;
        return new Response(JSON.stringify({ error: message }), { status: 409 });
      }
      const body = JSON.parse(String(init.body));
      status = { ...status, bindings: body.bindings };
    }
    return new Response(JSON.stringify(status));
  }
  if (url === '/api/hotkeys/recording') {
    const body = JSON.parse(String(init?.body ?? '{}'));
    recordingCalls.push(Boolean(body.active));
    return new Response(JSON.stringify(status));
  }
  return new Response('{}', { status: 404 });
}

function Harness() {
  const hotkeys = useHotkeys();
  return <ShortcutsSettings hotkeys={hotkeys} />;
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const openShortcuts = async () => {
  await act(async () =>
    root.render(
      <SettingsSaveContext.Provider value={{ track: (save) => void saves.push(save) }}>
        <Harness />
      </SettingsSaveContext.Provider>,
    ),
  );
  await settle();
};

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  status = {
    available: true,
    platform: 'macos',
    platform_note: null,
    bindings: { ...EMPTY_HOTKEY_BINDINGS },
    errors: {},
  };
  recordingCalls = [];
  saves = [];
  rejectNextSave = null;
  vi.stubGlobal('fetch', vi.fn(answer));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('ShortcutsSettings', () => {
  it('records, saves, and clears a global shortcut while suspending active hooks', async () => {
    await openShortcuts();
    const recordBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Set shortcut for Play / Pause"]',
    );
    expect(recordBtn).not.toBeNull();

    await act(async () => recordBtn!.click());
    await settle();
    expect(recordingCalls).toEqual([true]);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyP',
          key: 'p',
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await settle();

    expect(status.bindings.play_pause).toBe('Super+Shift+P');
    expect(await saves[0]).toBe(true);
    expect(container.textContent).toContain('⌘');
    expect(container.textContent).toContain('⇧');

    const clearBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear shortcut for Play / Pause"]',
    );
    expect(clearBtn).not.toBeNull();
    await act(async () => clearBtn!.click());
    await settle();
    expect(status.bindings.play_pause).toBeNull();
  });

  it('surfaces conflict errors and Wayland platform notices', async () => {
    status.platform = 'linux';
    status.platform_note = 'On Wayland, your compositor may block global shortcuts.';
    status.errors = { toggle_like: 'Already in use by another app or the system.' };
    status.bindings.toggle_like = 'Ctrl+Shift+L';
    rejectNextSave = 'Ctrl+Shift+L is already used by Like / Unlike current song.';

    await openShortcuts();
    expect(container.textContent).toContain('On Wayland');
    expect(container.textContent).toContain('Already in use by another app');

    const recordBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Set shortcut for Play / Pause"]',
    );
    await act(async () => recordBtn!.click());
    await settle();
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyL',
          key: 'l',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await settle();

    expect(await saves[0]).toBe(false);
    expect(container.textContent).toContain('already used by Like / Unlike current song');
  });

  it('renders nothing when desktop hotkeys are unavailable', async () => {
    status.available = false;
    await openShortcuts();
    expect(container.textContent).toBe('');
  });
});
