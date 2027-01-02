// @vitest-environment jsdom
import { act, memo } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { useAnswer } from '@/components/library/useAnswer';
import { KeptTab } from '@/components/shell/KeptTab';
import { clearResourceCache, RESOURCE_CACHE_LIMIT, putResource } from '@/lib/resourceCache';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const isAnything = (value: unknown): value is { time: number } => value !== null;
const nav = { selfUri: 'spotify:user:me', open: () => {}, showRebuilt: () => {} };
const people = { liveFriends: [], friends: [], avatarMap: {} };

/** What the page was drawn with, each time. */
let drawn: string[];
let asked: string[];
/** How often each was answered. */
let times: Map<string, number>;

/** Asks with the tick of the app, as small things in the tabs do. */
function Inside() {
  return useAnswer('/api/inside', isAnything).data?.time;
}

/** Asks with the tick it is given, as the tabs do. */
const Page = memo(function Page({ refreshTick, song }: { refreshTick: number; song: string }) {
  const own = useScopedResource({ owner: 'all', url: '/api/own', refreshTick, isValid: isAnything });
  drawn.push(`${song} ${refreshTick}`);
  return (
    <p>
      {song}, {refreshTick}, {own.data?.time}, <Inside />
    </p>
  );
});

let root: Root;
let box: HTMLDivElement;
const show = (isShown: boolean, refreshTick: number, song: string) =>
  act(async () =>
    root.render(
      <LibraryProvider nav={nav} refreshTick={refreshTick} people={people}>
        <KeptTab now={isShown ? { refreshTick, song } : null}>{(now) => <Page {...now} />}</KeptTab>
      </LibraryProvider>,
    ),
  );
const page = () => box.querySelector('p')!;
const isHidden = () => page().style.display === 'none';

beforeEach(() => {
  drawn = [];
  asked = [];
  times = new Map();
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    times.set(url, (times.get(url) ?? 0) + 1);
    return Response.json({ time: times.get(url) });
  });
  box = document.createElement('div');
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  clearResourceCache();
  vi.unstubAllGlobals();
});

it('leaves a page alone while it is hidden, and shows it with the news at once', async () => {
  await show(true, 0, 'first');
  expect(page().textContent).toBe('first, 0, 1, 1');
  expect(asked.sort()).toEqual(['/api/inside', '/api/own']);

  await show(false, 0, 'first');
  expect(isHidden()).toBe(true);
  drawn = [];
  asked = [];
  await show(false, 1, 'second');
  await show(false, 2, 'third');
  expect(drawn).toEqual([]);
  expect(asked).toEqual([]);

  await show(true, 2, 'third');
  expect(isHidden()).toBe(false);
  // Never with what it had before.
  expect(drawn.every((words) => words === 'third 2')).toBe(true);
  // The ticks it missed are worth one question each, and not one for every tick.
  expect(asked.sort()).toEqual(['/api/inside', '/api/own']);
  expect(page().textContent).toBe('third, 2, 2, 2');
});

it('does not ask again for what is fresh when nothing happened meanwhile', async () => {
  await show(true, 0, 'first');
  await show(false, 0, 'first');
  asked = [];
  await show(true, 0, 'first');
  expect(asked.filter((url) => url === '/api/own')).toEqual([]);
  expect(page().textContent).toMatch(/^first, 0, 1, /);
});

it('asks again after a question it was hidden too early for', async () => {
  await show(true, 0, 'first');
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return new Promise<Response>((resolve) => (answer = resolve));
  });
  asked = [];
  await show(true, 1, 'first');
  expect(asked).toContain('/api/own');
  await show(false, 1, 'first');
  answer(Response.json({ time: 50 }));
  asked = [];
  await show(true, 1, 'first');
  expect(asked).toContain('/api/own');
});

it('keeps what it shows if the answer had to make room for others meanwhile', async () => {
  await show(true, 0, 'first');
  await show(false, 0, 'first');
  await show(true, 0, 'first');
  for (let index = 0; index <= RESOURCE_CACHE_LIMIT; index += 1) putResource(`/api/other/${index}`, {});
  await show(true, 0, 'second');
  expect(page().textContent).toMatch(/^second, 0, 1, /);
});
