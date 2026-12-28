import type { AccountProfile } from '@/types/api';

/** Where Spotify sends the browser after approval, on the machine that runs bside. */
export const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:8898/login';

export interface SignInLink {
  authUrl: string | null;
  redirectUri: string;
  /** Whether bside could bind the local OAuth callback port (127.0.0.1:8898). */
  localListenerActive: boolean;
}

export type AuthFlowErrorCode = 'needs_premium' | 'access_denied' | 'oauth_failed' | (string & {});

export interface AuthFlowError {
  code: AuthFlowErrorCode;
  message: string;
}

export interface AuthStatus {
  authenticated: boolean;
  /** Goes up with each finished sign-in. Tells a new one from the account that was there before. */
  signIns: number;
  /** The server still waits for the last sign-in link to be used. */
  inProgress: boolean;
  profile: AccountProfile | null;
  /** Present while a sign-in link is active on the server. */
  localListenerActive: boolean | null;
  /** Structured error from the last local OAuth callback attempt, if it failed. */
  lastError: AuthFlowError | null;
}

async function postJson(url: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
}

async function errorText(res: Response, fallback: string): Promise<string> {
  const payload = (await res.json().catch(() => null)) as { error?: string } | null;
  return payload?.error || fallback;
}

/** Gets the Spotify sign-in link. A link that is still good is reused unless `restart` is set. */
export async function startSignIn(options?: { restart?: boolean }): Promise<SignInLink> {
  const res = await postJson('/api/auth/login', { restart: Boolean(options?.restart) });
  if (!res.ok) {
    throw new Error(await errorText(res, 'bside could not prepare the Spotify sign-in.'));
  }
  const data = (await res.json()) as {
    auth_url?: string | null;
    redirect_uri?: string | null;
    local_listener_active?: boolean;
  };
  return {
    authUrl: data.auth_url ?? null,
    redirectUri: data.redirect_uri ?? DEFAULT_REDIRECT_URI,
    localListenerActive: data.local_listener_active ?? true,
  };
}

export async function fetchAuthStatus(): Promise<AuthStatus> {
  const res = await fetch('/api/auth/status');
  if (!res.ok) throw new Error(`Sign-in status failed (${res.status})`);
  const data = (await res.json()) as {
    authenticated?: boolean;
    sign_ins?: number;
    in_progress?: boolean;
    account_profile?: AccountProfile | null;
    local_listener_active?: boolean | null;
    last_error?: { code?: string; message?: string } | null;
  };
  const lastError: AuthFlowError | null =
    data.last_error && typeof data.last_error.message === 'string'
      ? {
          code: data.last_error.code ?? 'oauth_failed',
          message: data.last_error.message,
        }
      : null;
  return {
    authenticated: Boolean(data.authenticated),
    signIns: data.sign_ins ?? 0,
    inProgress: Boolean(data.in_progress),
    profile: data.account_profile ?? null,
    localListenerActive:
      typeof data.local_listener_active === 'boolean' ? data.local_listener_active : null,
    lastError,
  };
}

/** Finishes a sign-in by hand, with the address Spotify sent the browser to (or an access token). */
export async function completeSignIn(input: string): Promise<void> {
  const res = await postJson('/api/auth/complete', { input });
  if (!res.ok) {
    throw new Error(await errorText(res, 'Spotify did not accept that address. Try again.'));
  }
  const data = (await res.json().catch(() => null)) as { authenticated?: boolean } | null;
  if (!data?.authenticated) throw new Error('Spotify did not accept that address. Try again.');
}

export async function cancelSignIn(): Promise<void> {
  try {
    await postJson('/api/auth/cancel');
  } catch {
    // The unfinished sign-in expires on its own.
  }
}

/** Drops the server's cached Spotify credentials. Resolves `true` once the server confirms. */
export async function signOutOfSpotify(): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/logout', { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

export function spotifyProfileUrl(username: string): string {
  return `https://open.spotify.com/user/${encodeURIComponent(username)}`;
}
