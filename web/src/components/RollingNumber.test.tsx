// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RollingNumber } from '@/components/RollingNumber';
import { BehindFullscreenProvider } from '@/hooks/behindFullscreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const observedAnimated = vi.hoisted(() => [] as boolean[]);
vi.mock('@number-flow/react', () => ({
  default: ({ value, animated }: { value: number; animated?: boolean }) => {
    observedAnimated.push(Boolean(animated));
    return <span data-animated={String(Boolean(animated))}>{value}</span>;
  },
  NumberFlowGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('motion/react', () => ({
  useReducedMotion: () => false,
}));

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  observedAnimated.length = 0;
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

describe('RollingNumber', () => {
  it('disables NumberFlow animation while covered behind fullscreen', async () => {
    await act(async () =>
      root.render(
        <BehindFullscreenProvider value={false}>
          <RollingNumber value={42} />
        </BehindFullscreenProvider>,
      ),
    );
    expect(box.querySelector('[data-animated]')?.getAttribute('data-animated')).toBe('true');

    await act(async () =>
      root.render(
        <BehindFullscreenProvider value={true}>
          <RollingNumber value={43} />
        </BehindFullscreenProvider>,
      ),
    );
    expect(box.querySelector('[data-animated]')?.getAttribute('data-animated')).toBe('false');
  });
});
