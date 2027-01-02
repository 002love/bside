// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { askNewFolder, question } from './dialogs';
import { EditLayer } from './EditLayer';
import { hideNotice, tell } from './notice';
// Read before the test, which then only waits for what it holds back.
import '@/components/dj/MoodEditor';
import './FolderChoice';
import './PlaylistDialogs';
import './SongPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const file = vi.hoisted(() => {
  let arrive!: () => void;
  const arrives = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { wasAsked: false, arrives, arrive };
});
vi.mock('./EditDialogs', async (importOriginal) => {
  file.wasAsked = true;
  const real = await importOriginal<object>();
  await file.arrives;
  return real;
});
vi.mock('@/headless', () => ({ usePlayerState: () => ({}) }));

const nothing = () => {};
let root: Root;
let box: HTMLDivElement;

beforeEach(async () => {
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: null, open: nothing, showRebuilt: nothing }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <EditLayer />
      </LibraryProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => {
    question.close();
    hideNotice();
    root.unmount();
  });
  box.remove();
});

it('says what happened without the file of the windows, and opens one as soon as that is there', async () => {
  await act(async () => tell('Added to Night'));
  expect(box.textContent).toContain('Added to Night');
  expect(file.wasAsked).toBe(false);

  await act(async () => askNewFolder());
  expect(file.wasAsked).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  await act(async () => file.arrive());
  await vi.waitFor(
    () =>
      act(async () =>
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('New folder'),
      ),
    4000,
  );
});
