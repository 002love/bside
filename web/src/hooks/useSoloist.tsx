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
  SOLOIST_STREAM_URL,
  activateSoloist,
  checkSoloistUpdate,
  fetchSoloistDevices,
  fetchSoloistStatus,
  openSoloistDashboard,
  rePairSoloist,
  removeSoloistKey,
  saveSoloistKey,
  updateSoloistSettings,
  type AudioOutputDevice,
  type SoloistSettingsPatch,
  type SoloistStateSnapshot,
} from '@/lib/soloistApi';

export interface UseSoloistResult {
  status: SoloistStateSnapshot | null;
  devices: AudioOutputDevice[];
  devicesLoading: boolean;
  busy: boolean;
  actionError: string | null;
  clearActionError: () => void;
  refreshDevices: () => Promise<void>;
  updateSettings: (patch: SoloistSettingsPatch) => Promise<boolean>;
  saveKey: (apiKey: string, enable?: boolean) => Promise<boolean>;
  removeKey: () => Promise<boolean>;
  activate: () => Promise<boolean>;
  rePair: () => Promise<boolean>;
  checkUpdate: () => Promise<boolean>;
  openDashboard: () => Promise<void>;
}

const SoloistContext = createContext<UseSoloistResult | null>(null);

export function SoloistProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SoloistStateSnapshot | null>(null);
  const [devices, setDevices] = useState<AudioOutputDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const inflightRef = useRef(0);
  const seqRef = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    let source: EventSource | null = null;
    let disposed = false;

    void fetchSoloistStatus(controller.signal)
      .then((snap) => {
        if (disposed) return;
        setStatus(snap);
        if (!snap.available) return;
        if (typeof EventSource === 'undefined') return;
        source = new EventSource(SOLOIST_STREAM_URL);
        source.addEventListener('soloist', (event) => {
          try {
            const next = JSON.parse((event as MessageEvent<string>).data) as SoloistStateSnapshot;
            setStatus(next);
          } catch {
            // Ignore malformed keepalive frames.
          }
        });
      })
      .catch(() => {
        // Soloist endpoint unavailable on older servers or offline.
      });

    return () => {
      disposed = true;
      controller.abort();
      source?.close();
    };
  }, []);

  const refreshDevices = useCallback(async () => {
    setDevicesLoading(true);
    try {
      const list = await fetchSoloistDevices();
      setDevices(list);
    } catch {
      // Non-fatal; System default remains selectable.
    } finally {
      setDevicesLoading(false);
    }
  }, []);

  const available = Boolean(status?.available && status?.supported);
  useEffect(() => {
    if (!available) return;
    void refreshDevices();
  }, [available, refreshDevices]);

  const runMutation = useCallback(async (work: () => Promise<SoloistStateSnapshot>): Promise<boolean> => {
    const seq = ++seqRef.current;
    inflightRef.current += 1;
    setBusy(true);
    setActionError(null);
    try {
      const next = await work();
      if (seq === seqRef.current) {
        setStatus(next);
      }
      return true;
    } catch (err) {
      if (seq === seqRef.current) {
        setActionError(err instanceof Error ? err.message : 'Something went wrong.');
      }
      return false;
    } finally {
      inflightRef.current = Math.max(0, inflightRef.current - 1);
      if (inflightRef.current === 0) {
        setBusy(false);
      }
    }
  }, []);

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

  const rePair = useCallback(() => runMutation(() => rePairSoloist()), [runMutation]);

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

  const clearActionError = useCallback(() => setActionError(null), []);

  const value = useMemo<UseSoloistResult>(
    () => ({
      status,
      devices,
      devicesLoading,
      busy,
      actionError,
      clearActionError,
      refreshDevices,
      updateSettings,
      saveKey,
      removeKey,
      activate,
      rePair,
      checkUpdate,
      openDashboard,
    }),
    [
      status,
      devices,
      devicesLoading,
      busy,
      actionError,
      clearActionError,
      refreshDevices,
      updateSettings,
      saveKey,
      removeKey,
      activate,
      rePair,
      checkUpdate,
      openDashboard,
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
  refreshDevices: async () => undefined,
  updateSettings: async () => false,
  saveKey: async () => false,
  removeKey: async () => false,
  activate: async () => false,
  rePair: async () => false,
  checkUpdate: async () => false,
  openDashboard: async () => undefined,
};

export function useSoloist(): UseSoloistResult {
  return useContext(SoloistContext) ?? FALLBACK_SOLOIST;
}
