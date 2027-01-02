// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { moodRequest, newMood } from '@/components/dj/moodRequest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { whatIsOnTop } from '@/lib/onTop';
import { createPart, type Part } from '@/lib/part';
import { askNewFolder, question } from './dialogs';
import { EditDialogs } from './EditDialogs';
import { EditLayer } from './EditLayer';
import { askFolder, folderChoice } from './folderRequest';
import { hideNotice, tell } from './notice';
import { closePicker, openPicker } from './picker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Keep each test's download independent of the order the dialogs were opened in.
let part: Part<unknown>;
let arrive: () => void;
const load = vi.fn<() => Promise<typeof EditDialogs>>();
vi.mock('@/components/shell/laterParts', () => ({
  get editDialogs() {
    return part;
  },
}));
vi.mock('@/headless', () => ({ usePlayerState: () => ({}) }));

const nothing = () => {};
let root: Root;
let box: HTMLDivElement;
let opener: HTMLButtonElement;
const press = (key: string, options?: KeyboardEventInit) =>
  act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
    );
  });

beforeEach(async () => {
  const file = new Promise<typeof EditDialogs>((resolve) => {
    arrive = () => resolve(EditDialogs);
  });
  load.mockReset().mockReturnValue(file);
  part = createPart(load);
  box = document.createElement('div');
  opener = document.createElement('button');
  document.body.append(box, opener);
  opener.focus();
  root = createRoot(box);
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: null, open: nothing, showRebuilt: nothing }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <StrictMode>
          <EditLayer />
        </StrictMode>
      </LibraryProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => {
    closePicker();
    folderChoice.close();
    question.close();
    moodRequest.close();
    hideNotice();
    root.unmount();
  });
  box.remove();
  opener.remove();
});

it('keeps shortcuts out while waiting and focuses the requested dialog when it arrives', async () => {
  await act(async () => tell('Added to Night'));
  expect(box.textContent).toContain('Added to Night');
  expect(load).not.toHaveBeenCalled();

  await act(async () => askNewFolder());
  expect(load).toHaveBeenCalledOnce();
  // The shell only opens the command palette if nothing is on top.
  expect(whatIsOnTop()?.getAttribute('aria-busy')).toBe('true');
  await press('k', { metaKey: true });
  await press('Escape', { isComposing: true });
  expect(document.activeElement).toBe(opener);

  await act(async () => arrive());
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(whatIsOnTop()?.textContent).toContain('New folder');
  expect(document.activeElement).toBe(whatIsOnTop()?.querySelector('input'));
});

it.each([
  ['question', askNewFolder],
  ['playlist picker', () => openPicker({ songUri: 'spotify:track:1', songName: 'Air', anchor: opener })],
  ['folder choice', () => askFolder({ item: 'a', name: 'Air' })],
  ['mood editor', () => newMood('Quiet')],
] as const)('cancels the pending %s without reopening or taking focus later', async (_, open) => {
  await act(async () => open());
  expect(whatIsOnTop()).not.toBeNull();
  await press('Escape');
  expect(whatIsOnTop()).toBeNull();
  expect(document.activeElement).toBe(opener);

  const next = document.createElement('input');
  box.append(next);
  next.focus();
  await act(async () => arrive());
  expect(whatIsOnTop()).toBeNull();
  expect(document.activeElement).toBe(next);
});

it('lets a press outside cancel the pending request', async () => {
  await act(async () => askNewFolder());
  await act(async () => (whatIsOnTop() as HTMLElement).click());
  await act(async () => arrive());
  expect(whatIsOnTop()).toBeNull();
});

it('opens a preloaded dialog immediately and leaves Escape and focus return to it', async () => {
  part.preload();
  await act(async () => arrive());
  await act(async () => askNewFolder());
  expect(whatIsOnTop()?.textContent).toContain('New folder');
  expect(document.activeElement).toBe(whatIsOnTop()?.querySelector('input'));
  await press('Escape');
  await vi.waitFor(() => expect(whatIsOnTop()).toBeNull());
  expect(document.activeElement).toBe(opener);
});
