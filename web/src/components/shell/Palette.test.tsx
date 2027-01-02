// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { whatIsOnTop } from '@/lib/onTop';
import { createPart, type Part } from '@/lib/part';
import { clearResourceCache } from '@/lib/resourceCache';
import { CommandPalette, type CommandPaletteProps } from './CommandPalette';
import { Palette } from './Palette';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Each test controls its own download, even when another test has already opened the palette.
let part: Part<CommandPaletteProps>;
let arrive: () => void;
vi.mock('./laterParts', () => ({
  get commandPalette() {
    return part;
  },
}));
vi.mock('@/headless', () => ({
  usePlayerState: () => ({ devices: [] }),
  useListenAlongState: () => ({ toggle: () => {} }),
}));

const nothing = () => {};
const onClose = vi.fn();
let root: Root;
let box: HTMLDivElement;
let button: HTMLButtonElement;
const input = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
/** Types at the cursor, as a keyboard does, into whatever has the focus. */
const type = (letters: string) =>
  act(async () => {
    const field = document.activeElement as HTMLInputElement;
    const at = field.selectionStart!;
    const value = field.value.slice(0, at) + letters + field.value.slice(at);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.setSelectionRange(at + letters.length, at + letters.length);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (key: string) =>
  act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });
const open = () =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: null, open: nothing, showRebuilt: nothing }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <Palette
          onClose={onClose}
          onNavigate={nothing}
          onSearch={nothing}
          onSettings={nothing}
          onFolder={nothing}
          onJam={nothing}
          onParty={nothing}
          inJam={false}
          inParty={false}
          onLyrics={nothing}
          onFullscreen={nothing}
          canMove
          look={null}
        />
      </LibraryProvider>,
    ),
  );

beforeEach(() => {
  const file = new Promise<typeof CommandPalette>((resolve) => {
    arrive = () => resolve(CommandPalette);
  });
  part = createPart(() => file);
  onClose.mockClear();
  vi.stubGlobal('fetch', async () => Response.json({}, { status: 503 }));
  box = document.createElement('div');
  button = document.createElement('button');
  document.body.append(button, box);
  button.focus();
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  button.remove();
  clearResourceCache();
  vi.unstubAllGlobals();
});

it('closes with Escape while its file is on the way, and gives the focus back', async () => {
  await open();
  expect(document.activeElement).toBe(input());
  await press('Escape');
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(button);
});

it('takes every letter from the first press on, and goes on with them once its file is there', async () => {
  await open();
  expect(whatIsOnTop()).not.toBeNull();
  expect(document.activeElement).toBe(input());
  await type('set');
  expect(document.querySelector('[role="option"]')).toBeNull();

  await act(async () => arrive());
  expect(document.querySelector('[role="option"]')).not.toBeNull();
  expect(input().value).toBe('set');
  expect(document.activeElement).toBe(input());
  await type('tings');
  expect(input().value).toBe('settings');
  expect(document.querySelector('[role="option"]')?.textContent).toContain('Settings');

  await press('Escape');
  expect(onClose).toHaveBeenCalledOnce();
});

it('is whole in its first picture after preloading, and remembers where the focus was', async () => {
  part.preload();
  await act(async () => arrive());
  await open();
  expect(document.querySelector('[role="option"]')).not.toBeNull();
  expect(document.activeElement).toBe(input());
  await act(async () => root.render(null));
  await vi.waitFor(() => expect(document.activeElement).toBe(button));
});
