// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMatches } from './useMatches';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function createMockMatchMedia(initial = false) {
  let matches = initial;
  const listeners = new Set<() => void>();
  const addEventListener = vi.fn((type: string, cb: () => void) => {
    if (type === 'change') listeners.add(cb);
  });
  const removeEventListener = vi.fn((type: string, cb: () => void) => {
    if (type === 'change') listeners.delete(cb);
  });
  const matchMedia = vi.fn((query: string) => ({
    media: query,
    get matches() {
      return matches;
    },
    addEventListener,
    removeEventListener,
  }));
  const setMatches = (next: boolean) => {
    matches = next;
    for (const listener of [...listeners]) listener();
  };
  return { matchMedia, addEventListener, removeEventListener, setMatches };
}

describe('useMatches', () => {
  it('does not re-query matchMedia or re-attach listeners across re-renders', async () => {
    const mock = createMockMatchMedia(false);
    vi.stubGlobal('matchMedia', mock.matchMedia);

    function Probe({ tick }: { tick: number }) {
      const matched = useMatches('(max-width: 639px)');
      return <span data-tick={tick}>{matched ? 'yes' : 'no'}</span>;
    }

    await act(async () => root.render(<Probe tick={1} />));
    expect(container.textContent).toBe('no');
    expect(mock.matchMedia).toHaveBeenCalledTimes(1);
    expect(mock.addEventListener).toHaveBeenCalledTimes(1);
    expect(mock.removeEventListener).toHaveBeenCalledTimes(0);

    await act(async () => root.render(<Probe tick={2} />));
    await act(async () => root.render(<Probe tick={3} />));
    await act(async () => root.render(<Probe tick={4} />));

    expect(mock.matchMedia).toHaveBeenCalledTimes(1);
    expect(mock.addEventListener).toHaveBeenCalledTimes(1);
    expect(mock.removeEventListener).toHaveBeenCalledTimes(0);

    await act(async () => mock.setMatches(true));
    expect(container.textContent).toBe('yes');
    expect(mock.addEventListener).toHaveBeenCalledTimes(1);
    expect(mock.removeEventListener).toHaveBeenCalledTimes(0);

    await act(async () => root.unmount());
    expect(mock.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it('shares a single MediaQueryList listener across multiple callers of the same query', async () => {
    const mock = createMockMatchMedia(false);
    vi.stubGlobal('matchMedia', mock.matchMedia);

    function Caller({ id }: { id: string }) {
      const matched = useMatches('(max-width: 639px)');
      return <span>{`${id}:${matched}`}</span>;
    }

    await act(async () =>
      root.render(
        <>
          <Caller id="a" />
          <Caller id="b" />
        </>,
      ),
    );
    expect(container.textContent).toBe('a:falseb:false');
    expect(mock.matchMedia).toHaveBeenCalledTimes(1);
    expect(mock.addEventListener).toHaveBeenCalledTimes(1);

    await act(async () => mock.setMatches(true));
    expect(container.textContent).toBe('a:trueb:true');

    // Unmounting one caller keeps the shared listener attached.
    await act(async () => root.render(<Caller id="a" />));
    expect(mock.removeEventListener).toHaveBeenCalledTimes(0);

    // Unmounting the last caller detaches it.
    await act(async () => root.unmount());
    expect(mock.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it('invalidates the cache when window.matchMedia is re-stubbed between tests', async () => {
    const first = createMockMatchMedia(false);
    vi.stubGlobal('matchMedia', first.matchMedia);

    function Probe() {
      return <span>{String(useMatches('(max-width: 639px)'))}</span>;
    }

    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('false');

    const second = createMockMatchMedia(true);
    vi.stubGlobal('matchMedia', second.matchMedia);

    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('true');
    expect(second.matchMedia).toHaveBeenCalledTimes(1);
  });
});
