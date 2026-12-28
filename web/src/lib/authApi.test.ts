import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_REDIRECT_URI, fetchAuthStatus, startSignIn } from './authApi';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('authApi', () => {
  it('returns localListenerActive and forwards restart option from startSignIn', async () => {
    const fetchMock = vi.fn(async () =>
      json({
        auth_url: 'https://accounts.spotify.com/authorize?state=2',
        redirect_uri: 'http://127.0.0.1:8898/login',
        local_listener_active: false,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const link = await startSignIn({ restart: true });
    expect(link).toEqual({
      authUrl: 'https://accounts.spotify.com/authorize?state=2',
      redirectUri: DEFAULT_REDIRECT_URI,
      localListenerActive: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ restart: true }),
      }),
    );
  });

  it('defaults localListenerActive to true when omitted in startSignIn response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ auth_url: 'https://accounts.spotify.com/authorize?state=1' })),
    );

    const link = await startSignIn();
    expect(link.localListenerActive).toBe(true);
    expect(link.redirectUri).toBe(DEFAULT_REDIRECT_URI);
  });

  it('parses lastError and localListenerActive from fetchAuthStatus', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          authenticated: false,
          sign_ins: 0,
          in_progress: false,
          account_profile: null,
          local_listener_active: false,
          last_error: {
            code: 'needs_premium',
            message: 'bside needs Spotify Premium, and this account doesn’t have it.',
          },
        }),
      ),
    );

    const status = await fetchAuthStatus();
    expect(status).toEqual({
      authenticated: false,
      signIns: 0,
      inProgress: false,
      profile: null,
      localListenerActive: false,
      lastError: {
        code: 'needs_premium',
        message: 'bside needs Spotify Premium, and this account doesn’t have it.',
      },
    });
  });

  it('returns null lastError and localListenerActive when absent in status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          authenticated: false,
          sign_ins: 0,
          in_progress: true,
        }),
      ),
    );

    const status = await fetchAuthStatus();
    expect(status.lastError).toBeNull();
    expect(status.localListenerActive).toBeNull();
  });
});
