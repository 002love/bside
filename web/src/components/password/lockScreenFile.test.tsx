// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { reportIfLocked } from '@/lib/passwordApi';
import { PasswordGate } from './PasswordGate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The file of the lock screen, which is on its way until the test loses it. */
const file = vi.hoisted(() => {
  let lose!: (err: Error) => void;
  const arrives = new Promise<never>((_, reject) => {
    lose = reject;
  });
  return { wasAsked: false, arrives, lose };
});
vi.mock('@/components/password/LockScreen', async () => {
  file.wasAsked = true;
  return file.arrives;
});

let isUnlocked = true;
let root: Root;
let box: HTMLDivElement;
const settle = () => act(async () => new Promise((done) => setTimeout(done, 120)));

beforeEach(() => {
  vi.stubGlobal('fetch', async (url: string) =>
    url === '/api/password'
      ? Response.json({ available: true, enabled: false, unlocked: isUnlocked })
      : Response.json({}),
  );
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

it('takes the dashboard away at once, and says so when the lock screen cannot be loaded', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await act(async () =>
    root.render(
      <ErrorBoundary variant="root">
        <PasswordGate>the dashboard</PasswordGate>
      </ErrorBoundary>,
    ),
  );
  await settle();
  expect(box.textContent).toBe('the dashboard');
  expect(file.wasAsked).toBe(false);

  isUnlocked = false;
  await act(async () => reportIfLocked(Response.json({ code: 'password_required' }, { status: 401 })));
  await settle();
  expect(file.wasAsked).toBe(true);
  expect(box.textContent).toBe('');

  await act(async () => file.lose(new TypeError('Importing a module script failed.')));
  await settle();
  expect(box.textContent).not.toContain('the dashboard');
  expect(box.querySelector('button')?.textContent).toBe('Reload');
});
