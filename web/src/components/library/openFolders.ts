import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'bside:open-folders';

/**
 * Stands for the moods of the DJ, which are like in a folder. They can be seen until somebody puts
 * them away, so it is among the open ones while they are not.
 */
export const MOODS_AWAY = 'dj:moods-away';

export function readOpenFolders(saved: string | null): Set<string> {
  try {
    const ids: unknown = JSON.parse(saved ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/** The panel on the left and the list on phones show the same folders open. */
let open: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

function getOpen(): ReadonlySet<string> {
  if (open === null) {
    try {
      open = readOpenFolders(window.localStorage.getItem(STORAGE_KEY));
    } catch {
      open = new Set();
    }
  }
  return open;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens or closes a folder, or turns it into the other. */
export function setFolderOpen(id: string, isOpen: boolean = !getOpen().has(id)): void {
  const next = new Set(getOpen());
  if (isOpen) next.add(id);
  else next.delete(id);
  open = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
  } catch {
    // Ignore storage errors (private mode / restricted webviews).
  }
  for (const listener of [...listeners]) listener();
}

/** The folders that are open. Remembered on this computer. */
export const useOpenFolders = (): ReadonlySet<string> => useSyncExternalStore(subscribe, getOpen);
