import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  activateSoloist,
  checkSoloistUpdate,
  fetchSoloistDevices,
  fetchSoloistStatus,
  isPlayerStarting,
  openSoloistDashboard,
  rePairSoloist,
  removeSoloistKey,
  saveSoloistKey,
  updateSoloistSettings,
  type AudioOutputDevice,
  type SoloistSettingsPatch,
  type SoloistStateSnapshot,
} from '@/lib/soloistApi';
import { wordsOf } from '@/lib/noAnswer';

export interface UseSoloistResult {
  status: SoloistStateSnapshot | null;
  devices: AudioOutputDevice[];
  devicesLoading: boolean;
  busy: boolean;
  actionError: string | null;
  clearActionError: () => void;
  /** Does what `actionError` is about once more. */
  retry: () => Promise<boolean>;
  /** Lazily loads output devices once when a UI that needs them opens. */
  loadDevices: () => Promise<void>;
  refreshDevices: () => Promise<void>;
  updateSettings: (patch: SoloistSettingsPatch) => Promise<boolean>;
  saveKey: (apiKey: string, enable?: boolean) => Promise<boolean>;
  removeKey: () => Promise<boolean>;
  activate: () => Promise<boolean>;
  rePair: (mode?: 'retry' | 'reset') => Promise<boolean>;
  checkUpdate: () => Promise<boolean>;
  openDashboard: () => Promise<void>;
  /** Keeps `status` up to date until the returned function is called. */
  watch: () => () => void;
}

/**
 * While somebody looks. A stream would be one of only six connections a page has to its server,
 * and with the others and a Jam none would be left for anything else.
 */
const LOOK_AGAIN_MS = 1_000;

const SoloistContext = createContext<UseSoloistResult | null>(null);

export function SoloistProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SoloistStateSnapshot | null>(null);
  const [devices, setDevices] = useState<AudioOutputDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const failedRef = useRef<(() => Promise<SoloistStateSnapshot>) | null>(null);
  const inflightRef = useRef(0);
  const seqRef = useRef(0);
  const lastStatusJsonRef = useRef<string | null>(null);
  const hasFetchedStatusRef = useRef(false);
  const devicesLoadedRef = useRef(false);
  const devicesPromiseRef = useRef<Promise<void> | null>(null);

  const commitStatus = useCallback((next: SoloistStateSnapshot) => {
    const serialized = JSON.stringify(next);
    if (serialized === lastStatusJsonRef.current) return;
    lastStatusJsonRef.current = serialized;
    setStatus(next);
  }, []);

  /** Counts what the page changed. An answer from before that is out of date. */
  const changesRef = useRef(0);
  const [watchers, setWatchers] = useState(0);

  const watch = useCallback(() => {
    setWatchers((count) => count + 1);
    return () => setWatchers((count) => count - 1);
  }, []);

  // Once at the start, to know whether there is a player at all.
  // The key form can be closed while Soloist is still starting. Finish watching that
  // transition so the dock doesn't keep an outdated status until Devices is opened.
  const starting = isPlayerStarting(status);
  // A full sign-in can finish between two ordinary polls.
  const pollMs = status?.available === false ? 0
    : watchers > 0 && status?.supported && starting ? 250
    : watchers > 0 || starting ? LOOK_AGAIN_MS
    : status?.phase === 'pairing' ? 5_000 // A late session can still complete manual setup.
    : 0;
  useEffect(() => {
    // When polling turns off (e.g. 1000ms -> 0 on closing Devices/Settings), avoid firing a
    // redundant status request if we already performed the initial fetch.
    if (pollMs === 0 && hasFetchedStatusRef.current) return;

    const controller = new AbortController();
    let timer: number | undefined;
    let latestRunId = 0;

    const clearTimer = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };

    const look = async () => {
      if (
        pollMs > 0 &&
        hasFetchedStatusRef.current &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      const runId = ++latestRunId;
      clearTimer();
      const changes = changesRef.current;
      try {
        const next = await fetchSoloistStatus(controller.signal);
        if (!controller.signal.aborted && runId === latestRunId) {
          hasFetchedStatusRef.current = true;
          if (changes === changesRef.current) commitStatus(next);
        }
      } catch {
        // An older server, or bside is on its way out.
        if (!controller.signal.aborted) hasFetchedStatusRef.current = true;
      }
      if (
        runId === latestRunId &&
        pollMs &&
        !controller.signal.aborted &&
        (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      ) {
        clearTimer();
        timer = window.setTimeout(look, pollMs);
      }
    };

    const handleVisibility = () => {
      if (controller.signal.aborted || !pollMs) return;
      if (document.visibilityState === 'hidden') {
        latestRunId += 1;
        clearTimer();
      } else {
        clearTimer();
        void look();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    if (
      !hasFetchedStatusRef.current ||
      typeof document === 'undefined' ||
      document.visibilityState !== 'hidden'
    ) {
      void look();
    }

    return () => {
      latestRunId += 1;
      controller.abort();
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [pollMs, commitStatus]);

  const refreshDevices = useCallback(async () => {
    setDevicesLoading(true);
    const request = (async () => {
      try {
        const list = await fetchSoloistDevices();
        devicesLoadedRef.current = true;
        setDevices(list);
      } catch {
        // Non-fatal; System default remains selectable.
      } finally {
        devicesPromiseRef.current = null;
        setDevicesLoading(false);
      }
    })();
    devicesPromiseRef.current = request;
    await request;
  }, []);

  const loadDevices = useCallback(async () => {
    if (devicesLoadedRef.current) return;
    if (devicesPromiseRef.current) {
      await devicesPromiseRef.current;
      return;
    }
    await refreshDevices();
  }, [refreshDevices]);

  const runMutation = useCallback(async (work: () => Promise<SoloistStateSnapshot>): Promise<boolean> => {
    const seq = ++seqRef.current;
    inflightRef.current += 1;
    setBusy(true);
    // A previous retry may close over a key. Release it with the error it belonged to.
    failedRef.current = null;
    setActionError(null);
    try {
      const next = await work();
      changesRef.current += 1;
      if (seq === seqRef.current) {
        commitStatus(next);
      }
      return true;
    } catch (err) {
      if (seq === seqRef.current) {
        failedRef.current = work;
        setActionError(wordsOf(err, 'Something went wrong.'));
      }
      return false;
    } finally {
      inflightRef.current = Math.max(0, inflightRef.current - 1);
      if (inflightRef.current === 0) {
        setBusy(false);
      }
    }
  }, [commitStatus]);

  const retry = useCallback(async () => {
    const work = failedRef.current;
    return work ? runMutation(work) : false;
  }, [runMutation]);

  const updateSettings = useCallback(
    (patch: SoloistSettingsPatch) => runMutation(() => updateSoloistSettings(patch)),
    [runMutation],
  );

  const saveKey = useCallback(
    (apiKey: string, enable = true) => runMutation(() => saveSoloistKey(apiKey, enable)),
    [runMutation],
  );

  const removeKey = useCallback(() => runMutation(() => removeSoloistKey()), [runMutation]);

  const activate = useCallback(() => runMutation(() => activateSoloist()), [runMutation]);

  const rePair = useCallback(
    (mode?: 'retry' | 'reset') => runMutation(() => rePairSoloist(mode)),
    [runMutation],
  );

  const checkUpdate = useCallback(() => runMutation(() => checkSoloistUpdate()), [runMutation]);

  const openDashboard = useCallback(async () => {
    try {
      const res = await openSoloistDashboard();
      if (!res.opened) {
        window.open(res.url, '_blank', 'noopener,noreferrer');
      }
    } catch {
      window.open('https://developer.spotify.com/dashboard/soloist', '_blank', 'noopener,noreferrer');
    }
  }, []);

  const clearActionError = useCallback(() => {
    failedRef.current = null;
    setActionError(null);
  }, []);

  const value = useMemo<UseSoloistResult>(
    () => ({
      status,
      devices,
      devicesLoading,
      busy,
      actionError,
      clearActionError,
      retry,
      loadDevices,
      refreshDevices,
      updateSettings,
      saveKey,
      removeKey,
      activate,
      rePair,
      checkUpdate,
      openDashboard,
      watch,
    }),
    [
      status,
      devices,
      devicesLoading,
      busy,
      actionError,
      clearActionError,
      retry,
      loadDevices,
      refreshDevices,
      updateSettings,
      saveKey,
      removeKey,
      activate,
      rePair,
      checkUpdate,
      openDashboard,
      watch,
    ],
  );

  return <SoloistContext.Provider value={value}>{children}</SoloistContext.Provider>;
}

const FALLBACK_SOLOIST: UseSoloistResult = {
  status: null,
  devices: [],
  devicesLoading: false,
  busy: false,
  actionError: null,
  clearActionError: () => undefined,
  retry: async () => false,
  loadDevices: async () => undefined,
  refreshDevices: async () => undefined,
  updateSettings: async () => false,
  saveKey: async () => false,
  removeKey: async () => false,
  activate: async () => false,
  rePair: async () => false,
  checkUpdate: async () => false,
  openDashboard: async () => undefined,
  watch: () => () => undefined,
};

/** The built-in player. `isShown` while something on the screen shows what it does. */
export function useSoloist(isShown = false): UseSoloistResult {
  const soloist = useContext(SoloistContext) ?? FALLBACK_SOLOIST;
  const { watch } = soloist;
  useEffect(() => (isShown ? watch() : undefined), [isShown, watch]);
  return soloist;
}
