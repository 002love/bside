import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { INIT_REST_WATCHDOG_MS, isStreamConnecting, listenToServer } from '@/lib/appStream';
import { toPlaybackApiError, type PlaybackApiError } from '@/lib/playerApi';
import {
  cancelSleepTimer,
  getSleepTimerState,
  isSleepTimerState,
  setSleepTimerDuration,
  setSleepTimerEndOfTrack,
} from '@/lib/sleepTimerApi';
import type { SleepTimerMode, SleepTimerState } from '@/types/sleepTimer';

export interface UseSleepTimerResult {
  state: SleepTimerState | null;
  active: boolean;
  mode: SleepTimerMode | null;
  remainingMs: number | null;
  pending: boolean;
  error: PlaybackApiError | null;
  setDuration: (minutes: number) => Promise<SleepTimerState | null>;
  setEndOfTrack: () => Promise<SleepTimerState | null>;
  cancel: () => Promise<SleepTimerState | null>;
  clearError: () => void;
}

export interface UseSleepTimerOptions {
  /** Fetch the current state immediately on mount (default true). Pass false for passive listeners. */
  fetchOnMount?: boolean;
}

interface AnchoredState {
  state: SleepTimerState;
  receivedAtMs: number;
}

interface SleepTimerStoreSnapshot {
  anchored: AnchoredState | null;
  pending: boolean;
  error: PlaybackApiError | null;
}

const TICK_MS = 1000;
const DISABLED_SNAPSHOT: SleepTimerStoreSnapshot = {
  anchored: null,
  pending: false,
  error: null,
};

const stateListeners = new Set<() => void>();
const remainingListeners = new Set<() => void>();

let storeSnapshot: SleepTimerStoreSnapshot = DISABLED_SNAPSHOT;
let currentRemainingMs: number | null = null;
let streamCleanup: (() => void) | null = null;
let initWatchdog: number | undefined;
let hasInitial = false;
let streamLost = false;
let wantsInitialFetch = false;
/** Counts what the store took over. A request from before that brings nothing newer. */
let appliedSeq = 0;
/** The request that is under way, if its answer still matters. */
let refreshRun: object | null = null;
let tickTimerId: number | null = null;
let visibilityListening = false;

function hasSubscribers(): boolean {
  return stateListeners.size > 0 || remainingListeners.size > 0;
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function computeRemainingMs(
  anchored: AnchoredState | null,
  nowMs: number,
): number | null {
  if (!anchored) return null;
  const { state } = anchored;
  if (!state.active || state.mode !== 'duration') {
    return null;
  }
  if (state.remaining_ms != null) {
    const elapsed = Math.max(0, nowMs - anchored.receivedAtMs);
    return Math.max(0, state.remaining_ms - elapsed);
  }
  if (state.ends_at_ms != null) {
    return Math.max(0, state.ends_at_ms - nowMs);
  }
  return null;
}

function notifyListeners(set: Set<() => void>) {
  for (const listener of Array.from(set)) {
    if (set.has(listener)) {
      listener();
    }
  }
}

function clearInitWatchdog() {
  if (initWatchdog !== undefined) {
    window.clearTimeout(initWatchdog);
    initWatchdog = undefined;
  }
}

function stopTickInterval() {
  if (tickTimerId !== null) {
    window.clearInterval(tickTimerId);
    tickTimerId = null;
  }
}

function shouldRunCountdown(
  anchored: AnchoredState | null,
  remainingMs: number | null,
): boolean {
  return Boolean(
    remainingListeners.size > 0 &&
      anchored?.state.active &&
      anchored.state.mode === 'duration' &&
      remainingMs !== null &&
      remainingMs > 0,
  );
}

function handleTick() {
  if (isDocumentHidden()) {
    stopTickInterval();
    return;
  }
  const next = computeRemainingMs(storeSnapshot.anchored, Date.now());
  if (next !== currentRemainingMs) {
    currentRemainingMs = next;
    notifyListeners(remainingListeners);
  }
  if (next === null || next <= 0) {
    syncCountdownTimer();
  }
}

function handleVisibilityChange() {
  if (isDocumentHidden()) {
    stopTickInterval();
    return;
  }
  const next = computeRemainingMs(storeSnapshot.anchored, Date.now());
  if (next !== currentRemainingMs) {
    currentRemainingMs = next;
    notifyListeners(remainingListeners);
  }
  syncCountdownTimer();
}

function attachVisibilityListener() {
  if (visibilityListening || typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', handleVisibilityChange);
  visibilityListening = true;
}

function detachVisibilityListener() {
  if (!visibilityListening || typeof document === 'undefined') return;
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  visibilityListening = false;
}

function syncCountdownTimer() {
  if (!shouldRunCountdown(storeSnapshot.anchored, currentRemainingMs)) {
    stopTickInterval();
    detachVisibilityListener();
    return;
  }
  attachVisibilityListener();
  if (isDocumentHidden()) {
    stopTickInterval();
    return;
  }
  if (tickTimerId === null) {
    tickTimerId = window.setInterval(handleTick, TICK_MS);
  }
}

function applySleepTimerState(next: SleepTimerState, clearError = false) {
  // Kept without anybody listening it would be out of date for whoever comes next.
  if (!hasSubscribers()) return;
  appliedSeq += 1;
  const now = Date.now();
  const anchored: AnchoredState = { state: next, receivedAtMs: now };
  const nextRemaining = computeRemainingMs(anchored, now);
  const remainingChanged = nextRemaining !== currentRemainingMs;

  storeSnapshot = {
    anchored,
    pending: storeSnapshot.pending,
    error: clearError ? null : storeSnapshot.error,
  };
  currentRemainingMs = nextRemaining;
  hasInitial = true;
  clearInitWatchdog();

  syncCountdownTimer();
  notifyListeners(stateListeners);
  if (remainingChanged) {
    notifyListeners(remainingListeners);
  }
}

function setStoreMeta(patch: Partial<Pick<SleepTimerStoreSnapshot, 'pending' | 'error'>>) {
  if (!hasSubscribers()) return;
  const nextPending = patch.pending ?? storeSnapshot.pending;
  const nextError = 'error' in patch ? (patch.error ?? null) : storeSnapshot.error;
  if (nextPending === storeSnapshot.pending && nextError === storeSnapshot.error) return;
  storeSnapshot = {
    ...storeSnapshot,
    pending: nextPending,
    error: nextError,
  };
  notifyListeners(stateListeners);
}

async function fetchSleepTimerState(): Promise<void> {
  if (refreshRun !== null) return;
  const run = {};
  refreshRun = run;
  const seqBefore = appliedSeq;
  try {
    const next = await getSleepTimerState();
    if (refreshRun === run && appliedSeq === seqBefore && isSleepTimerState(next)) {
      applySleepTimerState(next);
    }
  } catch {
    // The stream says it once it is back.
  } finally {
    if (refreshRun === run) refreshRun = null;
  }
}

function ensureInitialFetch() {
  wantsInitialFetch = true;
  if (hasInitial || refreshRun !== null) return;
  if (streamLost) {
    clearInitWatchdog();
    void fetchSleepTimerState();
    return;
  }
  if (isStreamConnecting()) {
    if (initWatchdog === undefined) {
      initWatchdog = window.setTimeout(() => {
        initWatchdog = undefined;
        if (!hasInitial && hasSubscribers()) {
          void fetchSleepTimerState();
        }
      }, INIT_REST_WATCHDOG_MS);
    }
    return;
  }
  void fetchSleepTimerState();
}

function ensureStreamStarted() {
  if (streamCleanup !== null) return;
  streamLost = false;
  streamCleanup = listenToServer({
    onOpen: () => {
      streamLost = false;
    },
    onLost: () => {
      streamLost = true;
      if (!hasInitial && wantsInitialFetch) {
        clearInitWatchdog();
        void fetchSleepTimerState();
      }
    },
    on: {
      sleep_timer: (raw) => {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (isSleepTimerState(parsed)) {
            applySleepTimerState(parsed, true);
          }
        } catch {
          // Ignore malformed SSE payload.
        }
      },
    },
  });
}

function maybeTeardownStream() {
  if (hasSubscribers()) return;
  clearInitWatchdog();
  stopTickInterval();
  detachVisibilityListener();
  streamCleanup?.();
  streamCleanup = null;
  storeSnapshot = DISABLED_SNAPSHOT;
  currentRemainingMs = null;
  hasInitial = false;
  streamLost = false;
  wantsInitialFetch = false;
  refreshRun = null;
}

function subscribeNoop(): () => void {
  return () => undefined;
}

function getDisabledSnapshot(): SleepTimerStoreSnapshot {
  return DISABLED_SNAPSHOT;
}

function getStateSnapshot(): SleepTimerStoreSnapshot {
  return storeSnapshot;
}

function subscribeState(listener: () => void): () => void {
  stateListeners.add(listener);
  ensureStreamStarted();
  return () => {
    stateListeners.delete(listener);
    maybeTeardownStream();
  };
}

function getRemainingSnapshot(): number | null {
  if (tickTimerId === null) {
    // Nothing counted so far: the first leaf must not show the time from when the state came.
    const now = computeRemainingMs(storeSnapshot.anchored, Date.now());
    const isStale =
      now === null || currentRemainingMs === null
        ? now !== currentRemainingMs
        : Math.abs(now - currentRemainingMs) >= TICK_MS;
    if (isStale) currentRemainingMs = now;
  }
  return currentRemainingMs;
}

function getNullRemaining(): null {
  return null;
}

function subscribeRemaining(listener: () => void): () => void {
  const hadRemainingListeners = remainingListeners.size > 0;
  remainingListeners.add(listener);
  ensureStreamStarted();
  if (!hadRemainingListeners) {
    const next = computeRemainingMs(storeSnapshot.anchored, Date.now());
    if (next !== currentRemainingMs) {
      currentRemainingMs = next;
      notifyListeners(remainingListeners);
    }
  }
  syncCountdownTimer();
  return () => {
    remainingListeners.delete(listener);
    syncCountdownTimer();
    maybeTeardownStream();
  };
}

async function runAction(
  action: () => Promise<SleepTimerState>,
): Promise<SleepTimerState | null> {
  setStoreMeta({ pending: true, error: null });
  try {
    const next = await action();
    applySleepTimerState(next, true);
    return next;
  } catch (err) {
    setStoreMeta({ error: toPlaybackApiError(err) });
    return null;
  } finally {
    setStoreMeta({ pending: false });
  }
}

function setDurationAction(minutes: number): Promise<SleepTimerState | null> {
  return runAction(() => setSleepTimerDuration(minutes));
}

function setEndOfTrackAction(): Promise<SleepTimerState | null> {
  return runAction(() => setSleepTimerEndOfTrack());
}

function cancelAction(): Promise<SleepTimerState | null> {
  return runAction(() => cancelSleepTimer());
}

function clearErrorAction(): void {
  setStoreMeta({ error: null });
}

/**
 * The sleep timer, over one listener for the whole page. It changes only with the timer itself, not
 * every second: `remainingMs` is how long was left when the state came. What shows the countdown
 * takes it from `useSleepTimerRemaining()`.
 */
export function useSleepTimer(
  enabled = true,
  options?: UseSleepTimerOptions,
): UseSleepTimerResult {
  const fetchOnMount = options?.fetchOnMount ?? true;
  const snapshot = useSyncExternalStore(
    enabled ? subscribeState : subscribeNoop,
    enabled ? getStateSnapshot : getDisabledSnapshot,
    getDisabledSnapshot,
  );

  useEffect(() => {
    if (enabled && fetchOnMount) {
      ensureInitialFetch();
    }
  }, [enabled, fetchOnMount]);

  const state = snapshot.anchored?.state ?? null;
  const remainingMs = useMemo(
    () => computeRemainingMs(snapshot.anchored, snapshot.anchored?.receivedAtMs ?? 0),
    [snapshot.anchored],
  );

  return useMemo<UseSleepTimerResult>(
    () => ({
      state,
      active: Boolean(state?.active),
      mode: state?.active ? state.mode : null,
      remainingMs,
      pending: snapshot.pending,
      error: snapshot.error,
      setDuration: setDurationAction,
      setEndOfTrack: setEndOfTrackAction,
      cancel: cancelAction,
      clearError: clearErrorAction,
    }),
    [state, remainingMs, snapshot.pending, snapshot.error],
  );
}

/**
 * How long is left, every second, for the small pieces that show it. All of them share one interval,
 * which runs only while a timer counts down and the page is visible.
 */
export function useSleepTimerRemaining(enabled = true): number | null {
  return useSyncExternalStore(
    enabled ? subscribeRemaining : subscribeNoop,
    enabled ? getRemainingSnapshot : getNullRemaining,
    getNullRemaining,
  );
}
