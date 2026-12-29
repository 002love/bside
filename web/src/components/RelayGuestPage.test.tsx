// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JamLinkPage } from '@/components/jam/JamLinkPage';
import { INSTALL_APP_UNIX_COMMAND } from '@/lib/project';
import type { JamLook } from '@/types/jam';
import { RelayGuestPage } from './RelayGuestPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)';
const look = {
  now_ms: 1_000,
  name: "robin's Jam",
  is_jam: true,
  people: [{ id: 0, name: 'robin' }],
  track: {
    uri: 'spotify:track:1',
    name: 'Midnight',
    all_artists: 'Luna',
    cover_url: null,
    duration_ms: 180_000,
  },
  is_playing: true,
  position_ms: 0,
  position_timestamp_ms: 900,
};

let container: HTMLDivElement;
let root: Root;
/** What the page asked the relay for. */
let asked: string[];
const answerLook = vi.fn<() => Promise<unknown>>();
const go = vi.fn<(address: string) => void>();

const button = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].find(
    (el) => el.textContent?.trim() === text,
  );
const click = (text: string) => act(async () => button(text)!.click());
const visit = async (userAgent: string) => {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0, cookieEnabled: true });
  await act(async () => root.render(<RelayGuestPage code="ABCD2345" />));
};
const showDoor = (isAsked = false) =>
  act(async () =>
    root.render(
      <JamLinkPage
        look={{ ...look, status: 'open' } as unknown as JamLook}
        isAsked={isAsked}
        onStay={() => {}}
        go={go}
      />,
    ),
  );

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  vi.useFakeTimers();
  asked = [];
  go.mockReset();
  answerLook.mockReset().mockResolvedValue(look);
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/p/ABCD2345?utm=x');
  // Here nothing leaves the page by itself: jsdom cannot, and says so.
  window.sessionStorage.setItem('bside:jam-opened', `${window.location.origin}/p/ABCD2345`);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify({ message: 'rate limited' }), { status: 403 });
    }
    asked.push(url);
    if (url.endsWith('/look')) return { ok: true, status: 200, json: answerLook };
    return new Promise(() => {});
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the page behind the link of a relay', () => {
  it('shows a computer the way into bside, and joins nothing by that', async () => {
    await visit(MAC);
    expect(container.textContent).toContain('robin’s Jam');
    expect(container.textContent).toContain('Midnight by Luna is playing.');
    const footerLink = container.querySelector('footer a');
    expect(container.querySelector('footer')?.textContent?.trim()).toBe('Runs on bside');
    expect(footerLink?.getAttribute('href')).toBe('https://bside.dentry.rocks');
    expect(footerLink?.getAttribute('target')).toBe('_blank');
    expect(footerLink?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(asked).toEqual(['/p/ABCD2345/look']);

    await click('Install bside');
    // Allow React.lazy chunk for DownloadDialog to resolve.
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(document.body.textContent).toContain('Install in one command');
    expect(document.querySelector('code')?.textContent).toBe(INSTALL_APP_UNIX_COMMAND);
    expect(button('Installed? Open bside')).toBeDefined();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click(),
    );

    await click('Continue in browser');
    expect(asked).toContain('/p/ABCD2345/join');
    // A reload leaves them there.
    asked = [];
    await act(async () => root.unmount());
    root = createRoot(container);
    await visit(MAC);
    expect(asked).toEqual(['/p/ABCD2345/join']);
  });

  it('says so when the Jam ends while somebody is still outside', async () => {
    await visit(MAC);
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return { ok: false, status: 404, json: async () => ({ code: 'room_not_found' }) };
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(container.textContent).toContain('This Jam is over');
    asked = [];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(asked).toEqual([]);
  });

  it('takes phones, parties and relays that cannot tell straight in', async () => {
    await visit(IPHONE);
    expect(asked).toEqual(['/p/ABCD2345/join']);

    const others = [
      () => Promise.resolve({ ...look, is_jam: false }),
      () => Promise.resolve(null),
      () => Promise.reject(new Error('no JSON')),
    ];
    for (const answer of others) {
      answerLook.mockImplementation(answer);
      asked = [];
      await act(async () => root.unmount());
      root = createRoot(container);
      await visit(MAC);
      expect(asked).toEqual(['/p/ABCD2345/look', '/p/ABCD2345/join']);
    }
  });
});

describe('opening bside from the link of a Jam', () => {
  const link = () => `${window.location.origin}/p/ABCD2345`;

  it('happens by itself, but only once', async () => {
    window.sessionStorage.clear();
    await showDoor();
    expect(go).toHaveBeenCalledExactlyOnceWith(`bside://jam?link=${encodeURIComponent(link())}`);
    expect(container.textContent).toContain('Opening bside…');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(container.textContent).toContain('bside didn’t open?');
    await click('Try again');
    expect(go).toHaveBeenCalledTimes(2);

    await act(async () => root.unmount());
    root = createRoot(container);
    await showDoor();
    expect(go).toHaveBeenCalledTimes(2);
    await click('Open bside');
    expect(go).toHaveBeenCalledTimes(3);
  });

  it('waits until somebody looks at the tab', async () => {
    window.sessionStorage.clear();
    const isVisible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await showDoor();
    expect(go).not.toHaveBeenCalled();
    isVisible.mockReturnValue('visible');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(go).toHaveBeenCalledOnce();
    isVisible.mockRestore();
  });

  it('leads to a bside in the browser once its address is known', async () => {
    window.localStorage.setItem('bside:own-dashboard', 'http://nas.local:8787');
    await showDoor(true);
    expect(go).toHaveBeenCalledExactlyOnceWith(
      `http://nas.local:8787/jam?link=${encodeURIComponent(link())}`,
    );
    await click('Opens nas.local:8787. Change');
    await click('Use the desktop app');
    expect(window.localStorage.getItem('bside:own-dashboard')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    await click('Try again');
    expect(go).toHaveBeenLastCalledWith(expect.stringMatching(/^bside:/));
  });

  it('does not remember what is no address', async () => {
    await showDoor();
    await click('I use bside in a browser');
    const input = container.querySelector('input')!;
    expect(input.value).toBe('http://localhost:8787');
    await act(async () => {
      const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
      set!.call(input, 'my bside');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Open');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(window.localStorage.getItem('bside:own-dashboard')).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });
});
