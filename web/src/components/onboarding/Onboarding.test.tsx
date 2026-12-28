// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoloistProvider } from '@/hooks/useSoloist';
import { Onboarding, type OnboardingProps } from './Onboarding';
import type { LiveSnapshot } from '@/types/api';

// Motion keeps the `requestAnimationFrame` it finds on import, so the clock is replaced before that.
vi.hoisted(() => vi.useFakeTimers());

vi.mock('@/headless', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/headless')>()),
  usePlayerState: () => ({ track: null, isPlaying: false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AUTH_URL = 'https://accounts.spotify.com/authorize?state=1';
const ROBIN = { user_uri: 'me', username: 'id31', display_name: 'robin', image_url: null };

let container: HTMLDivElement;
let root: Root;
let authenticated: boolean;
let inProgress: boolean;
let signIns: number;
let localListenerActive: boolean;
let lastError: { code: string; message: string } | null;
let completeReply: { status: number; body: unknown };
let requests: { url: string; body: unknown }[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const live = (friends: unknown[]) =>
  ({ connected: true, status: 'live', account_uri: 'me', friends }) as unknown as LiveSnapshot;

const props: OnboardingProps = {
  open: true,
  snapshot: null,
  hasArchive: false,
  onConnected: () => {},
  onClose: () => {},
};

const render = (patch: Partial<OnboardingProps> = {}) =>
  act(async () => root.render(<Onboarding {...props} {...patch} />));

/** Lets polling, requests and step changes run. React only renders between the slices. */
const settle = async (ms = 1200) => {
  for (let slice = 0; slice < 10; slice += 1) {
    await act(async () => vi.advanceTimersByTimeAsync(ms / 10));
  }
};

const text = () => document.querySelector('[role="dialog"]')?.textContent ?? '';
const control = (label: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('button, a')].find(
    (el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label,
  );
  if (!found) throw new Error(`No control "${label}" in: ${text()}`);
  return found;
};
const click = async (label: string) => {
  await act(async () => control(label).click());
  await settle(600);
};

async function paste(value: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { getData: () => value } });
  await act(async () => document.querySelector('input')!.dispatchEvent(event));
  await settle(600);
}

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  authenticated = false;
  inProgress = false;
  signIns = 0;
  localListenerActive = true;
  lastError = null;
  completeReply = { status: 200, body: { ok: true, authenticated: true } };
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/soloist') {
        return json({ available: true, supported: true, demo: false, has_key: false, phase: 'disabled' });
      }
      if (url === '/api/auth/login') {
        inProgress = true;
        lastError = null;
        return json({
          auth_url: AUTH_URL,
          redirect_uri: 'http://127.0.0.1:8898/login',
          local_listener_active: localListenerActive,
        });
      }
      if (url === '/api/auth/status') {
        return json({
          authenticated,
          sign_ins: signIns,
          in_progress: inProgress,
          account_profile: authenticated ? ROBIN : null,
          local_listener_active: inProgress ? localListenerActive : undefined,
          last_error: lastError,
        });
      }
      if (url === '/api/auth/complete') {
        authenticated = completeReply.status === 200;
        return json(completeReply.body, completeReply.status);
      }
      return json({});
    }),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  // jsdom can't follow links to other sites.
  document.addEventListener('click', preventNavigation);
});

const preventNavigation = (event: Event) => {
  if ((event.target as Element).closest('a')) event.preventDefault();
};

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.removeEventListener('click', preventNavigation);
});

describe('Onboarding', () => {
  it('goes from the welcome to the app when Spotify sends the browser back', async () => {
    const onConnected = vi.fn();
    const onClose = vi.fn();
    await render({ onConnected, onClose });
    await settle(100);
    expect(text()).toContain('See what your friends are playing');
    expect(control('Continue with Spotify').getAttribute('href')).toBe(AUTH_URL);

    await click('Continue with Spotify');
    expect(text()).toContain('Now press Agree on Spotify');
    expect(onConnected).not.toHaveBeenCalled();

    authenticated = true;
    await settle(2000);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Hi, robin');
    expect(text()).toContain('Looking for your friends');

    await render({
      onConnected,
      onClose,
      hasArchive: true,
      snapshot: live([{ user_uri: 'a', user_name: 'Ana', track_name: 'Song', playing: true }]),
    });
    await settle();
    expect(text()).toContain('We found 1 friend');

    // Recording started meanwhile; that must not turn a first run into a plain sign-in.
    await click('Continue');
    expect(text()).toContain('Good to know');
    expect(text()).toContain('Keep bside running');
    await click('Open bside');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('introduces playback before the look and keeps the remaining steps after skipping', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await act(async () => root.render(
      <SoloistProvider><Onboarding {...props} snapshot={live([])} /></SoloistProvider>,
    ));
    await settle();
    expect(text()).toContain('with the Spotify app closed');
    authenticated = true;
    await settle(2000);
    await click('Continue');
    expect(text()).toContain('Play music right in bside');
    await click('Maybe later');
    expect(text()).toContain('How should bside look?');
    await click('Continue');
    expect(text()).toContain('Good to know');
    expect(text()).not.toContain('Set up player');
    const stored = JSON.parse(localStorage.getItem('bside:playback-offered') ?? 'null');
    expect(stored).toMatchObject({ count: 1 });
    expect(typeof stored.nextAt).toBe('number');
    expect(stored.nextAt).toBeGreaterThan(Date.now());
    vi.unstubAllGlobals();
  });

  it('lets people with a wide window choose how bside looks', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await render({ snapshot: live([]) });
    await settle();
    authenticated = true;
    await settle(2000);
    await click('Continue');
    expect(text()).toContain('How should bside look?');
    const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios().map((radio) => radio.checked)).toEqual([true, false]);

    await act(async () => radios()[1].click());
    expect(radios().map((radio) => radio.checked)).toEqual([false, true]);
    expect(window.localStorage.getItem('bside:look')).toBe('record');
    await click('Continue');
    expect(text()).toContain('Good to know');
    vi.unstubAllGlobals();
  });

  it('sends a pasted address at once and shows why it was refused', async () => {
    await render();
    await settle(100);
    await click('Continue with Spotify');
    await click('Finish it here');

    completeReply = { status: 400, body: { error: 'That address belongs to an earlier sign-in.' } };
    await paste('http://127.0.0.1:8898/login?code=old');
    expect(text()).toContain('That address belongs to an earlier sign-in.');

    completeReply = { status: 200, body: { ok: true, authenticated: true } };
    await paste('http://127.0.0.1:8898/login?code=new');
    expect(requests.filter((r) => r.url === '/api/auth/complete').map((r) => r.body)).toEqual([
      { input: 'http://127.0.0.1:8898/login?code=old' },
      { input: 'http://127.0.0.1:8898/login?code=new' },
    ]);
    await settle();
    expect(text()).toContain('Hi, robin');
  });

  it('waits for a new sign-in where somebody was signed in before', async () => {
    authenticated = true;
    signIns = 1;
    const onConnected = vi.fn();
    await render({ onConnected });
    await settle(3000);
    expect(onConnected).not.toHaveBeenCalled();
    signIns = 2;
    await settle(2000);
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it('explains how friends appear when there are none', async () => {
    await render({ snapshot: live([]) });
    await settle();
    authenticated = true;
    await settle(2000);
    expect(text()).toContain('Follow them on Spotify');
    expect(text()).toContain('Ask them to share what they play');
  });

  it('can be put off only when there are recorded plays to go back to', async () => {
    const onClose = vi.fn();
    await render({ onClose });
    await settle(100);
    expect(() => control('Not now')).toThrow();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).not.toHaveBeenCalled();

    await render({ onClose, hasArchive: true });
    expect(text()).toContain('Back to your friends');
    await click('Not now');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('replaces a link that stopped working, and cancels an unfinished sign-in', async () => {
    await render();
    await settle(100);
    const logins = () => requests.filter((r) => r.url === '/api/auth/login').length;
    await settle(5000);
    expect(logins()).toBe(1);
    inProgress = false;
    await settle(5000);
    expect(logins()).toBe(2);

    await render({ open: false });
    await settle(1000);
    expect(requests.some((r) => r.url === '/api/auth/cancel')).toBe(true);
  });

  it('stops waiting on a needs_premium OAuth callback error and retries with restart: true', async () => {
    const popup = {
      opener: window as Window | null,
      closed: false,
      location: { href: '' },
      close: vi.fn(),
    };
    const openSpy = vi
      .spyOn(window, 'open')
      .mockReturnValue(popup as unknown as Window);
    await render();
    await settle(100);
    await click('Continue with Spotify');
    expect(text()).toContain('Waiting for Spotify');

    inProgress = false;
    lastError = {
      code: 'needs_premium',
      message: 'bside needs Spotify Premium, and this account doesn’t have it.',
    };
    await settle(3000);

    expect(text()).not.toContain('Waiting for Spotify');
    expect(text()).toContain('bside needs Spotify Premium');
    expect(requests.filter((r) => r.url === '/api/auth/login')).toHaveLength(1);

    await click('Try another account');
    expect(requests.filter((r) => r.url === '/api/auth/login').map((r) => r.body)).toEqual([
      { restart: false },
      { restart: true },
    ]);
    expect(openSpy).toHaveBeenCalledWith('about:blank', '_blank');
    expect(popup.opener).toBeNull();
    expect(popup.location.href).toBe(AUTH_URL);
    expect(text()).toContain('Waiting for Spotify');
    openSpy.mockRestore();
  });

  it('stops waiting on access_denied and generic OAuth callback errors', async () => {
    await render();
    await settle(100);
    await click('Continue with Spotify');

    inProgress = false;
    lastError = {
      code: 'access_denied',
      message: 'Sign-in was canceled on Spotify.',
    };
    await settle(2000);
    expect(text()).not.toContain('Waiting for Spotify');
    expect(text()).toContain('Sign-in was canceled');
    expect(control('Try again')).toBeTruthy();

    lastError = {
      code: 'oauth_failed',
      message: 'Token exchange failed: invalid_grant',
    };
    await settle(2000);
    expect(text()).toContain('Token exchange failed: invalid_grant');
    expect(control('Try again')).toBeTruthy();
  });

  it('routes directly to PasteStep when local_listener_active is false', async () => {
    localListenerActive = false;
    await render();
    await settle(100);

    await click('Continue with Spotify');
    expect(text()).not.toContain('Waiting for Spotify');
    expect(text()).toContain('Agree, then paste the address');
    expect(text()).toContain('local sign-in port');

    await click('Back');
    expect(text()).toContain('See what your friends are playing');

    await click('Continue with Spotify');
    await paste('http://127.0.0.1:8898/login?code=manual123');
    await settle();
    expect(text()).toContain('Hi, robin');
  });
});
