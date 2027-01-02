// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import type { PanelRow } from '@/components/shell/leftPanel';
import { TreeRow } from '@/components/shell/TreeRow';
import { TooltipProvider } from '@/components/ui/tooltip';

vi.mock('@/headless', () => ({ usePlayerState: () => ({}) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DELAY_MS = 180;
const onPress = vi.fn();
const nothing = () => {};
const rowOf = (name: string): PanelRow => ({
  key: name,
  kind: 'playlist',
  uri: `spotify:playlist:${name}`,
  name,
  detail: '3 songs',
  imageUrl: null,
  depth: 0,
  isPinned: false,
  isOpen: false,
  toggle: null,
  folderId: null,
  card: null,
  mood: null,
}) as unknown as PanelRow;
const GOLDEN = rowOf('golden');
const BRAT = rowOf('brat');

let root: Root;
let box: HTMLDivElement;
const show = (marked: string | null = null) =>
  act(async () =>
    root.render(
      <TooltipProvider delayDuration={DELAY_MS}>
        <LibraryProvider
          nav={{ selfUri: 'me', open: nothing, showRebuilt: nothing }}
          people={{ liveFriends: [], friends: [], avatarMap: {} }}
        >
          {[GOLDEN, BRAT].map((row) => (
            <TreeRow
              key={row.key}
              row={row}
              id={row.key}
              isStrip
              isOnScreen={false}
              isMarked={marked === row.key}
              hasMenu={false}
              source="ask"
              canPlay
              isHeld={false}
              takesIn={false}
              onPress={onPress}
              onPlay={nothing}
              onToggle={nothing}
              onMenu={nothing}
            />
          ))}
        </LibraryProvider>
      </TooltipProvider>,
    ),
  );
const item = (name: string) => box.querySelector<HTMLElement>(`#${name}`)!;
/** The pointer comes onto the row or leaves it, and then rests. */
const point = (type: 'pointerover' | 'pointerout', name: string, more: PointerEventInit = {}) =>
  act(async () => {
    const target = item(name).lastElementChild!;
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerType: 'mouse', relatedTarget: document.body, ...more }),
    );
  });
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const tip = () => document.querySelector<HTMLElement>('.t-rx-tooltip');

beforeEach(() => {
  vi.useFakeTimers();
  onPress.mockClear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the name beside a cover in the strip', () => {
  it('is not prepared for rows nobody has pointed at', async () => {
    await show();
    expect(box.querySelectorAll('[data-state]')).toHaveLength(0);
    await point('pointerover', 'golden');
    expect(item('golden').querySelectorAll('[data-state]')).toHaveLength(1);
    expect(item('brat').querySelectorAll('[data-state]')).toHaveLength(0);
  });

  it('comes with the very first pointer, after the usual wait, and the row stays as it is', async () => {
    await show();
    const row = item('golden');
    await point('pointerover', 'golden');
    await wait(DELAY_MS - 20);
    expect(tip()).toBeNull();
    await wait(20);
    expect(item('golden')).toBe(row);
    expect(tip()!.dataset).toMatchObject({ state: 'delayed-open', side: 'right' });
    expect(tip()!.className).toContain('bg-[#16161b]');
    expect(tip()!.className).toContain('text-[13px]');
    expect(tip()!.firstChild!.textContent).toBe('golden');
    expect(tip()!.querySelector('span')!.textContent).toBe('3 songs');
    expect(row.getAttribute('aria-describedby')).toBe(tip()!.id);
  });

  it('does not come for a pointer that only passed, or for a finger', async () => {
    await show();
    await act(async () => {
      for (const type of ['pointerover', 'pointerout']) {
        item('golden').firstElementChild!.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }),
        );
      }
    });
    await point('pointerover', 'brat', { pointerType: 'touch' });
    await wait(1000);
    expect(tip()).toBeNull();
  });

  it('is there at once where the keys are', async () => {
    await show('brat');
    expect(tip()!.dataset.state).toBe('instant-open');
    expect(tip()!.firstChild!.textContent).toBe('brat');
    await show();
    expect(item('brat').hasAttribute('aria-describedby')).toBe(false);
  });

  it('opens the page when the cover is pressed, and not when the name is', async () => {
    await show('golden');
    await act(async () => tip()!.click());
    expect(onPress).not.toHaveBeenCalled();
    await act(async () => (item('golden').lastElementChild as HTMLElement).click());
    expect(onPress).toHaveBeenCalledExactlyOnceWith(GOLDEN);
  });
});
