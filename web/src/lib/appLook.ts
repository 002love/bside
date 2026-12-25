import { useSyncExternalStore } from 'react';

/**
 * `panels`: the library on the left, the queue on the right and the page in between. `record`: the
 * page has the whole window, with a record half as wide on it.
 */
export type AppLook = 'panels' | 'record';

/** Narrower windows look like a phone, whatever was chosen. */
export const DESKTOP = '(min-width: 1024px)';

const STORAGE_KEY = 'bside:look';

export function parseAppLook(saved: string | null): AppLook {
  return saved === 'record' ? 'record' : 'panels';
}

function read(): AppLook {
  try {
    return parseAppLook(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage can be blocked: everything works, but only until bside is closed.
    return 'panels';
  }
}

let look: AppLook | null = null;
const listeners = new Set<() => void>();

function getAppLook(): AppLook {
  look ??= read();
  return look;
}

export function setAppLook(next: AppLook) {
  look = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // See `read`.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How bside looks on this computer. */
export function useAppLook(): AppLook {
  return useSyncExternalStore(subscribe, getAppLook);
}
