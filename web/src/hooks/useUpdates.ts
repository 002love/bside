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
import { pickPostUpdateRelease } from '@/lib/releaseNotes';
import {
  checkForUpdate,
  fetchUpdateNotes,
  fetchUpdateStatus,
  installUpdate,
  saveUpdateSettings,
} from '@/lib/updatesApi';
import type { ReleaseNote, UpdateSettingsPatch, UpdateStatus } from '@/types/updates';

/** The server first looks 20 seconds after it started, so a fresh page asks again soon. */
const EARLY_LOOKS_MS = [30_000, 90_000];
const LOOK_AGAIN_MS = 30 * 60_000;
const INSTALL_POLL_MS = 500;

export interface ReleaseNotesState {
  releases: readonly ReleaseNote[];
  loading: boolean;
  loaded: boolean;
  failed: boolean;
}

export interface UseUpdatesResult {
  /** Null until the server has answered. */
  status: UpdateStatus | null;
  /** Published release notes fetched from `/api/update/notes`. */
  notes: ReleaseNotesState;
  /**
   * Version to show in the quiet "New in X.Y.Z" line, or null when no post-update notice should
   * appear (either nothing new, already seen/hidden, or notes are not available yet).
   */
  quietNotesVersion: string | null;
  refresh: () => Promise<void>;
  /** Optimistically applies the patch; resolves `false` (and rolls back) when saving fails. */
  update: (patch: UpdateSettingsPatch) => Promise<boolean>;
  /** Hides the notice about the version that is out now. */
  dismiss: () => Promise<boolean>;
  /** Marks release notes for the running version as seen/hidden. */
  markNotesSeen: (version?: string) => Promise<boolean>;
  /** Fetches release notes from the server. */
  loadNotes: (options?: { passive?: boolean; force?: boolean }) => Promise<void>;
  /** Looks for a new version now. Resolves to what went wrong, or null. */
  check: () => Promise<string | null>;
  /** Has the desktop app replace itself. `status.install` tells how that goes. */
  install: () => Promise<void>;
}

const EMPTY_NOTES: ReleaseNotesState = {
  releases: [],
  loading: false,
  loaded: false,
  failed: false,
};

function errorMessage(err: unknown): string {
  const { status, message } = toPlaybackApiError(err);
  return status === 0 ? 'bside is not responding.' : message;
}

function useUpdatesCore(): UseUpdatesResult {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [notes, setNotes] = useState<ReleaseNotesState>(EMPTY_NOTES);
  const statusRef = useRef<UpdateStatus | null>(null);
  const notesInflightRef = useRef<Promise<void> | null>(null);
  const notesSeqRef = useRef(0);
  const passiveFetchedForRef = useRef<string | null>(null);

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

  const loadNotes = useCallback(async (options?: { passive?: boolean; force?: boolean }) => {
    const passive = options?.passive ?? false;
    const force = options?.force ?? false;
    if (notesInflightRef.current && !force) {
      return notesInflightRef.current;
    }
    const seq = ++notesSeqRef.current;
    setNotes((prev) => ({ ...prev, loading: true, ...(force ? { failed: false } : {}) }));
    const run = (async () => {
      try {
        const res = await fetchUpdateNotes({ passive, force });
        if (notesSeqRef.current !== seq) return;
        setNotes({
          releases: res.releases,
          loading: false,
          loaded: true,
          failed: res.failed,
        });
      } catch {
        if (notesSeqRef.current !== seq) return;
        setNotes((prev) => ({
          ...prev,
          loading: false,
          loaded: true,
          failed: true,
        }));
      } finally {
        if (notesSeqRef.current === seq) {
          notesInflightRef.current = null;
        }
      }
    })();
    notesInflightRef.current = run;
    return run;
  }, []);

  // After an update, fetch release notes passively once (only when automatic checks are enabled).
  const currentVersion = status?.current;
  const updatedFrom = status?.updated_from;
  const hasUnseenNotes = Boolean(status?.has_unseen_notes);
  const checkLocked = Boolean(status?.check_locked);
  useEffect(() => {
    if (!currentVersion || !hasUnseenNotes || checkLocked || !checkEnabled) return;
    if (passiveFetchedForRef.current === currentVersion) return;
    passiveFetchedForRef.current = currentVersion;
    void loadNotes({ passive: true });
  }, [currentVersion, hasUnseenNotes, checkLocked, checkEnabled, loadNotes]);

  const quietNotesVersion = useMemo(() => {
    if (!currentVersion || checkLocked || !hasUnseenNotes) return null;
    // Automatic checks are off: GitHub is asked only after a press, so show the quiet line now.
    if (!checkEnabled) return currentVersion;
    const match = pickPostUpdateRelease(notes.releases, currentVersion, updatedFrom);
    return match ? match.release.version : null;
  }, [currentVersion, checkLocked, hasUnseenNotes, checkEnabled, updatedFrom, notes.releases]);

  const update = useCallback(
    async (patch: UpdateSettingsPatch): Promise<boolean> => {
      const previous = statusRef.current;
      if (previous) {
        const markedSeen = Boolean(
          patch.seen_notes_version && patch.seen_notes_version === previous.current,
        );
        apply({
          ...previous,
          check_enabled: patch.check_enabled ?? previous.check_enabled,
          dismissed: previous.dismissed || patch.dismissed_version === previous.latest,
          seen_notes_version: patch.seen_notes_version ?? previous.seen_notes_version,
          has_unseen_notes: markedSeen ? false : previous.has_unseen_notes,
          auto_open_notes: markedSeen ? false : previous.auto_open_notes,
        });
      }
      try {
        apply(await saveUpdateSettings(patch));
        return true;
      } catch {
        const latest = statusRef.current;
        if (previous && latest) {
          const {
            check_enabled,
            dismissed,
            seen_notes_version,
            has_unseen_notes,
            auto_open_notes,
          } = previous;
          apply({
            ...latest,
            check_enabled,
            dismissed,
            seen_notes_version,
            has_unseen_notes,
            auto_open_notes,
          });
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

  const markNotesSeen = useCallback(
    async (version?: string) => {
      const target = version ?? statusRef.current?.current;
      return target ? update({ seen_notes_version: target }) : false;
    },
    [update],
  );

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
    () => ({
      status,
      notes,
      quietNotesVersion,
      refresh,
      update,
      dismiss,
      markNotesSeen,
      loadNotes,
      check,
      install,
    }),
    [
      status,
      notes,
      quietNotesVersion,
      refresh,
      update,
      dismiss,
      markNotesSeen,
      loadNotes,
      check,
      install,
    ],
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
