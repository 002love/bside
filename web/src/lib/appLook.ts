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

interface Choice {
  look: AppLook;
  /** Somebody has seen both looks on this device and kept one. */
  isMade: boolean;
}

function read(): Choice {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return { look: parseAppLook(saved), isMade: saved !== null };
  } catch {
    // Storage can be blocked: everything works, but only until bside is closed. Nobody wants to be
    // asked again each time.
    return { look: 'panels', isMade: true };
  }
}

let choice: Choice | null = null;
const listeners = new Set<() => void>();

function getChoice(): Choice {
  choice ??= read();
  return choice;
}

function getAppLook(): AppLook {
  return getChoice().look;
}

export function setAppLook(next: AppLook) {
  choice = { look: next, isMade: true };
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // See `read`.
  }
  listeners.forEach((listener) => listener());
}

/** The look that is there now is the one to keep. */
export function keepAppLook() {
  setAppLook(getAppLook());
}

/** Chosen in another tab. */
function handleStorage(event: StorageEvent) {
  // The key is missing when everything was cleared.
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  choice = read();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', handleStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', handleStorage);
  };
}

/** How bside looks on this computer. */
export function useAppLook(): AppLook {
  return useSyncExternalStore(subscribe, getAppLook);
}

/** Whether anybody has chosen a look on this computer, or was never asked. */
export function useIsLookChosen(): boolean {
  return useSyncExternalStore(subscribe, () => getChoice().isMade);
}
