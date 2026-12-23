/** The optional password of this bside. The session is a cookie that only the server can read. */
export interface PasswordStatus {
  /** `false` in the desktop app and the demo, which have no password. */
  available: boolean;
  enabled: boolean;
  /** Whether this browser may use the dashboard. */
  unlocked: boolean;
}

export const NO_PASSWORD: PasswordStatus = { available: false, enabled: false, unlocked: true };
export const MIN_PASSWORD_LENGTH = 8;

const LOCKED_EVENT = 'bside:locked';

export async function fetchPasswordStatus(): Promise<PasswordStatus> {
  const res = await fetch('/api/password');
  if (!res.ok) throw new Error(`Password status failed (${res.status})`);
  const data = (await res.json()) as Partial<PasswordStatus>;
  return {
    available: data.available === true,
    enabled: data.enabled === true,
    unlocked: data.unlocked !== false,
  };
}

async function send(method: 'POST' | 'PUT', url: string, body?: unknown): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error('bside is not responding.');
  }
  if (res.ok) return;
  const payload = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new Error(payload?.error || 'That did not work. Try again.');
}

export function unlockDashboard(password: string): Promise<void> {
  return send('POST', '/api/password/unlock', { password });
}

/** Sets or replaces the password; `null` removes it. Every other browser is signed out. */
export function changePassword(current: string, password: string | null): Promise<void> {
  return send('PUT', '/api/password', { current, password });
}

export function lockDashboard(): Promise<void> {
  return send('POST', '/api/password/lock');
}

/** Brings up the lock screen if `res` was refused because the password is missing or changed. */
export async function reportIfLocked(res: Response): Promise<void> {
  if (res.status !== 401) return;
  const payload = (await res.json().catch(() => null)) as { code?: string } | null;
  if (payload?.code === 'password_required') window.dispatchEvent(new Event(LOCKED_EVENT));
}

export function onLocked(listener: () => void): () => void {
  window.addEventListener(LOCKED_EVENT, listener);
  return () => window.removeEventListener(LOCKED_EVENT, listener);
}
