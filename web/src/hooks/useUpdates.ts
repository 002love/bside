import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toPlaybackApiError } from '@/lib/playerApi';
import {
  checkForUpdate,
  fetchUpdateStatus,
  installUpdate,
  saveUpdateSettings,
} from '@/lib/updatesApi';
import type { UpdateSettingsPatch, UpdateStatus } from '@/types/updates';

/** The server first looks 20 seconds after it started, so a fresh page asks again soon. */
const EARLY_LOOKS_MS = [30_000, 90_000];
const LOOK_AGAIN_MS = 30 * 60_000;
const INSTALL_POLL_MS = 500;

export interface UseUpdatesResult {
  /** Null until the server has answered. */
  status: UpdateStatus | null;
  refresh: () => Promise<void>;
  /** Optimistically applies the patch; resolves `false` (and rolls back) when saving fails. */
  update: (patch: UpdateSettingsPatch) => Promise<boolean>;
  /** Hides the notice about the version that is out now. */
  dismiss: () => Promise<boolean>;
  /** Looks for a new version now. Resolves to what went wrong, or null. */
  check: () => Promise<string | null>;
  /** Has the desktop app replace itself. `status.install` tells how that goes. */
  install: () => Promise<void>;
}

function errorMessage(err: unknown): string {
  const { status, message } = toPlaybackApiError(err);
  return status === 0 ? 'bside is not responding.' : message;
}

function useUpdatesCore(): UseUpdatesResult {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const statusRef = useRef<UpdateStatus | null>(null);

  const apply = useCallback((next: UpdateStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const refresh = useCallback(async () => {
    const before = statusRef.current;
    try {
      const next = await fetchUpdateStatus();
      if (before && next.current !== before.current) {
        // Another version answers now, and this page still belongs to the old one.
        window.location.reload();
        return;
      }
      // Something may have been changed here while the answer was on its way.
      if (statusRef.current === before) apply(next);
    } catch (err) {
      // The restart can come so soon after the download that no answer mentions it.
      if (
        before?.install.phase === 'downloading' &&
        statusRef.current === before &&
        toPlaybackApiError(err).status === 0
      ) {
        apply({ ...before, install: { phase: 'installing' } });
      }
    }
  }, [apply]);

  // The desktop app can sit in the tray for days, and a new version can be installed from a
  // terminal: look when someone comes back to the page.
  useEffect(() => {
    const look = () => void refresh();
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [refresh]);

  const phase = status?.install.phase;
  const isInstalling = phase === 'downloading' || phase === 'installing';
  // Switched on again, the server looks at once, so this starts over with the early looks.
  const checkEnabled = status?.check_enabled;
  useEffect(() => {
    let active = true;
    let looks = 0;
    let timer: number | undefined;
    const lookLater = () => {
      const wait = isInstalling ? INSTALL_POLL_MS : (EARLY_LOOKS_MS[looks] ?? LOOK_AGAIN_MS);
      looks += 1;
      timer = window.setTimeout(async () => {
        await refresh();
        if (active) lookLater();
      }, wait);
    };
    lookLater();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isInstalling, checkEnabled, refresh]);

  const update = useCallback(
    async (patch: UpdateSettingsPatch): Promise<boolean> => {
      const previous = statusRef.current;
      if (previous) {
        apply({
          ...previous,
          check_enabled: patch.check_enabled ?? previous.check_enabled,
          dismissed: previous.dismissed || patch.dismissed_version === previous.latest,
        });
      }
      try {
        apply(await saveUpdateSettings(patch));
        return true;
      } catch {
        const latest = statusRef.current;
        if (previous && latest) {
          const { check_enabled, dismissed } = previous;
          apply({ ...latest, check_enabled, dismissed });
        }
        return false;
      }
    },
    [apply],
  );

  const dismiss = useCallback(async () => {
    const version = statusRef.current?.latest;
    return version ? update({ dismissed_version: version }) : false;
  }, [update]);

  const check = useCallback(async () => {
    try {
      apply(await checkForUpdate());
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }, [apply]);

  const install = useCallback(async () => {
    const previous = statusRef.current;
    if (!previous) return;
    apply({ ...previous, install: { phase: 'downloading', progress: null } });
    try {
      apply(await installUpdate());
    } catch (err) {
      if (toPlaybackApiError(err).code === 'nothing_new') {
        apply(previous);
        await refresh();
        return;
      }
      apply({ ...previous, install: { phase: 'failed', error: errorMessage(err) } });
    }
  }, [apply, refresh]);

  return useMemo(
    () => ({ status, refresh, update, dismiss, check, install }),
    [status, refresh, update, dismiss, check, install],
  );
}

const UpdatesContext = createContext<UseUpdatesResult | null>(null);

/** Asks the server about updates once for the whole app, so every place shows the same. */
export function UpdatesProvider({ children }: { children: ReactNode }) {
  return createElement(UpdatesContext.Provider, { value: useUpdatesCore() }, children);
}

export function useUpdates(): UseUpdatesResult {
  const ctx = useContext(UpdatesContext);
  if (!ctx) {
    throw new Error('useUpdates must be used within an UpdatesProvider');
  }
  return ctx;
}
