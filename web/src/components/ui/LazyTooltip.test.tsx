// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InfoTooltip } from '@/components/InfoTooltip';
import { BlendFaces } from '@/components/library/blend/BlendFaces';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const built = vi.hoisted(() => ({ count: 0 }));
vi.mock('@radix-ui/react-tooltip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@radix-ui/react-tooltip')>();
  return {
    ...actual,
    Root: (props: Parameters<typeof actual.Root>[0]) => {
      built.count += 1;
      return <actual.Root {...props} />;
    },
  };
});

let host: HTMLDivElement;
let root: Root;

const show = (children: ReactNode) =>
  act(() => root.render(<TooltipProvider>{children}</TooltipProvider>));
const button = () => host.querySelector('button')!;
const tooltip = () => document.querySelector('[role="tooltip"]');
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
/** All that a browser sends at once is sent before anything is drawn. */
const send = (...types: string[]) =>
  act(() => {
    for (const type of types) {
      if (type === 'focus') button().focus();
      else if (type === 'blur') button().blur();
      else {
        const [name, pointerType = 'mouse'] = type.split(':');
        // React hears of entering and leaving through these two.
        const real = { pointerenter: 'pointerover', pointerleave: 'pointerout' }[name] ?? name;
        button().dispatchEvent(
          new PointerEvent(real, { bubbles: true, pointerType, relatedTarget: document.body }),
        );
      }
    }
  });

beforeEach(() => {
  vi.useFakeTimers();
  built.count = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** The tooltip as it was before, to compare with. */
function Plain() {
  return (
    <Tooltip delayDuration={180}>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center cursor-help decoration-dotted underline-offset-2">
          <button type="button">Queue</button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">Add to queue</TooltipContent>
    </Tooltip>
  );
}
const Lazy = () => (
  <InfoTooltip content="Add to queue" side="bottom">
    <button type="button">Queue</button>
  </InfoTooltip>
);
const KINDS = [
  ['plain', Plain],
  ['lazy', Lazy],
] as const;

it('builds nothing until somebody points at it, and keeps the element then', () => {
  show(<Lazy />);
  const before = button();
  expect(built.count).toBe(0);
  send('pointerenter:touch');
  expect(built.count).toBe(0);
  send('pointerenter');
  expect(built.count).toBeGreaterThan(0);
  expect(button()).toBe(before);
});

it('looks the same on the page and in the tooltip as a plain one', () => {
  const nodeOf = (html: string) => {
    const node = document.createElement('div');
    node.innerHTML = html.replace(/radix-_r_\w+_/g, 'id');
    return node;
  };
  const [plain, lazy] = KINDS.map(([name, Kind]) => {
    show(<Kind key={name} />);
    const closed = host.innerHTML;
    send('pointerenter', 'pointermove');
    wait(180);
    const seen = [closed, host.innerHTML, tooltip()!.outerHTML].map(nodeOf);
    // Closed properly, or the next one opens without its delay.
    send('click');
    wait(1_000);
    return seen;
  });
  plain.forEach((node, index) => {
    expect(node.isEqualNode(lazy[index]), `${node.innerHTML}\n${lazy[index].innerHTML}`).toBe(true);
  });
});

it('builds the reasons of a blend only for the faces somebody points at', () => {
  const person = { uri: 'spotify:user:zoe', name: 'Zoë', image_url: null, because: 'added' } as const;
  show(
    <LibraryProvider
      nav={{ selfUri: null, refreshTick: 0, open: () => {}, showRebuilt: () => {} }}
      people={{ friends: [], liveFriends: [], avatarMap: {} }}
    >
      <BlendFaces people={[person]} />
    </LibraryProvider>,
  );
  expect(built.count).toBe(0);
  send('pointerenter', 'pointermove');
  wait(700);
  expect(tooltip()?.textContent).toContain('Zoë');
  expect(tooltip()?.className).toContain('px-3 py-2');
});

describe.each(KINDS)('%s: the first time', (_, Kind) => {
  beforeEach(() => show(<Kind />));

  it('opens after the delay, and closes again when the pointer leaves', () => {
    send('pointerenter', 'pointermove');
    wait(179);
    expect(tooltip()).toBeNull();
    wait(1);
    expect(tooltip()?.textContent).toBe('Add to queue');
    expect(host.querySelector('[aria-describedby]')?.getAttribute('data-state')).toBe('delayed-open');
    send('click');
    wait(0);
    expect(tooltip()).toBeNull();
    expect(host.querySelector('[aria-describedby]')).toBeNull();
  });

  it('stays closed when the pointer only passes', () => {
    send('pointerenter', 'pointermove', 'pointerleave');
    wait(1_000);
    expect(tooltip()).toBeNull();
  });

  it('opens at once on focus and closes when the focus goes', () => {
    send('focus');
    expect(tooltip()?.textContent).toBe('Add to queue');
    send('blur');
    expect(tooltip()).toBeNull();
  });

  it('does not open from the focus that a press brings', () => {
    send('pointerdown', 'focus');
    wait(1_000);
    expect(tooltip()).toBeNull();
  });

  it('does not open from a finger that moves', () => {
    send('pointerenter:touch', 'pointermove:touch');
    wait(1_000);
    expect(tooltip()).toBeNull();
  });
});
