// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSpotifySignIn, type SpotifySignIn } from './useSpotifySignIn';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function Harness({
  onConnected,
  onValue,
}: {
  onConnected: () => void;
  onValue: (value: SpotifySignIn) => void;
}) {
  const value = useSpotifySignIn(onConnected);
  useEffect(() => {
    onValue(value);
  }, [onValue, value]);
  return null;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const settle = async (ms = 1200) => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => vi.advanceTimersByTimeAsync(ms / 6));
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useSpotifySignIn', () => {
  it('surfaces lastError from polling without silently reloading the link, and clears it on restartSignIn', async () => {
    let latest!: SpotifySignIn;
    const loginCalls: unknown[] = [];
    let inProgress = false;
    let lastError: { code: string; message: string } | null = null;
    let linkSeq = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/auth/login') {
          const body = init?.body ? JSON.parse(String(init.body)) : undefined;
          loginCalls.push(body);
          linkSeq += 1;
          inProgress = true;
          lastError = null;
          return json({
            auth_url: `https://accounts.spotify.com/authorize?state=${linkSeq}`,
            redirect_uri: 'http://127.0.0.1:8898/login',
            local_listener_active: true,
          });
        }
        if (url === '/api/auth/status') {
          return json({
            authenticated: false,
            sign_ins: 0,
            in_progress: inProgress,
            local_listener_active: inProgress ? true : undefined,
            last_error: lastError,
          });
        }
        return json({ ok: true });
      }),
    );

    await act(async () =>
      root.render(
        <Harness
          onConnected={vi.fn()}
          onValue={(v) => {
            latest = v;
          }}
        />,
      ),
    );
    await settle(200);
    expect(loginCalls).toEqual([{ restart: false }]);
    expect(latest.localListenerActive).toBe(true);
    expect(latest.lastError).toBeNull();

    // Callback fails on the server: in_progress drops and last_error is reported.
    inProgress = false;
    lastError = {
      code: 'needs_premium',
      message: 'bside needs Spotify Premium.',
    };
    await settle(4000);

    expect(latest.lastError).toEqual(lastError);
    // Polling must NOT silently request a fresh login link while an error is shown.
    expect(loginCalls).toHaveLength(1);

    // Explicit restart clears the error and requests a new link with restart: true.
    let nextLink: Awaited<ReturnType<SpotifySignIn['restartSignIn']>> = null;
    await act(async () => {
      nextLink = await latest.restartSignIn();
    });
    expect(loginCalls).toEqual([{ restart: false }, { restart: true }]);
    expect(nextLink).toEqual({
      authUrl: 'https://accounts.spotify.com/authorize?state=2',
      redirectUri: 'http://127.0.0.1:8898/login',
      localListenerActive: true,
    });
    expect(latest.lastError).toBeNull();
    expect(latest.authUrl).toBe('https://accounts.spotify.com/authorize?state=2');
  });

  it('propagates localListenerActive: false from login and status', async () => {
    let latest!: SpotifySignIn;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/auth/login') {
          return json({
            auth_url: 'https://accounts.spotify.com/authorize?state=1',
            redirect_uri: 'http://127.0.0.1:8898/login',
            local_listener_active: false,
          });
        }
        if (url === '/api/auth/status') {
          return json({
            authenticated: false,
            sign_ins: 0,
            in_progress: true,
            local_listener_active: false,
          });
        }
        return json({ ok: true });
      }),
    );

    await act(async () =>
      root.render(
        <Harness
          onConnected={vi.fn()}
          onValue={(v) => {
            latest = v;
          }}
        />,
      ),
    );
    await settle(200);
    expect(latest.localListenerActive).toBe(false);
  });
});
