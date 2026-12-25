import { useSyncExternalStore } from 'react';

/** Something that lies over the app and is there once, however many places open it. */
export interface Opened<T> {
  open: (what: T) => void;
  close: () => void;
  /** What it was opened with, null while it is closed. */
  use: () => T | null;
}

export function createOpened<T>(): Opened<T> {
  let current: T | null = null;
  const listeners = new Set<() => void>();
  const set = (next: T | null) => {
    current = next;
    for (const listener of [...listeners]) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    open: set,
    close: () => set(null),
    use: () => useSyncExternalStore(subscribe, () => current),
  };
}
