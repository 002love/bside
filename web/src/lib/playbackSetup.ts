import type { SoloistStateSnapshot } from './soloistApi';
import type { PlayCommandPayload, PlayerDevice } from '@/types/player';

export type PlaybackSetup = 'invite' | 'remind' | 'setup' | PlayCommandPayload;

export const PLAYBACK_REMIND_DELAY_MS = 4 * 24 * 60 * 60 * 1000;

export function needsPlaybackSetup(status?: SoloistStateSnapshot | null): boolean {
  return Boolean(status?.available && status.supported && !status.demo && !status.has_key);
}

const OFFER_KEY = 'bside:playback-offered';

type StoredOffer =
  | { kind: 'none' }
  | { kind: 'snoozed'; count: 1; nextAt: number }
  | { kind: 'done' };

let memoryFallback: StoredOffer | null = null;

function parseStoredOffer(raw: string): StoredOffer | 'legacy' {
  if (raw === 'done') return { kind: 'done' };
  if (raw === 'yes') return 'legacy';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { kind: 'none' };
    const record = parsed as Record<string, unknown>;
    if (record.done === true) return { kind: 'done' };
    if (typeof record.count === 'number' && record.count >= 2) return { kind: 'done' };
    if (
      record.count === 1 &&
      typeof record.nextAt === 'number' &&
      Number.isFinite(record.nextAt)
    ) {
      return { kind: 'snoozed', count: 1, nextAt: record.nextAt };
    }
  } catch {
    // Corrupted JSON — fall back safely to unoffered.
  }
  return { kind: 'none' };
}

function writeOffer(state: Exclude<StoredOffer, { kind: 'none' }>) {
  try {
    localStorage.setItem(
      OFFER_KEY,
      state.kind === 'done'
        ? 'done'
        : JSON.stringify({ count: state.count, nextAt: state.nextAt }),
    );
    memoryFallback = null;
  } catch {
    // At least remember the choice until the window closes.
    memoryFallback = state;
  }
}

function readOffer(now: number): StoredOffer {
  if (memoryFallback !== null) return memoryFallback;
  let raw: string | null;
  try {
    raw = localStorage.getItem(OFFER_KEY);
  } catch {
    return { kind: 'none' };
  }
  if (raw === null) return { kind: 'none' };
  const parsed = parseStoredOffer(raw);
  if (parsed === 'legacy') {
    const migrated: StoredOffer = {
      kind: 'snoozed',
      count: 1,
      nextAt: now + PLAYBACK_REMIND_DELAY_MS,
    };
    writeOffer(migrated);
    return migrated;
  }
  return parsed;
}

export function nextPlaybackOffer(now = Date.now()): 'invite' | 'remind' | null {
  const state = readOffer(now);
  if (state.kind === 'none') return 'invite';
  if (state.kind === 'snoozed') return now >= state.nextAt ? 'remind' : null;
  return null;
}

export function markPlaybackOfferDone() {
  if (memoryFallback?.kind === 'done') return;
  try {
    if (localStorage.getItem(OFFER_KEY) === 'done') {
      memoryFallback = null;
      return;
    }
  } catch {
    // Fall through to writeOffer so the in-memory fallback records 'done'.
  }
  writeOffer({ kind: 'done' });
}

export function rememberPlaybackOffer(request: PlaybackSetup = 'invite', now = Date.now()) {
  if (request === 'remind') {
    markPlaybackOfferDone();
    return;
  }
  const current = readOffer(now);
  if (current.kind === 'none') {
    writeOffer({ kind: 'snoozed', count: 1, nextAt: now + PLAYBACK_REMIND_DELAY_MS });
  } else if (current.kind === 'snoozed' && now >= current.nextAt) {
    // User already opened setup after the 4-day snooze elapsed; consume the final reminder so
    // dismissing this screen doesn't immediately pop up another modal.
    markPlaybackOfferDone();
  }
}

/** Only remind when connected and either truly idle or already listening on a computer. */
export function canRemindPlayback(
  connected: boolean,
  activeDevice: Pick<PlayerDevice, 'device_type'> | null | undefined,
  activeDeviceId?: string | null,
): boolean {
  if (!connected) return false;
  if (!activeDevice) return !activeDeviceId;
  return (activeDevice.device_type ?? '').toLowerCase() === 'computer';
}

/** @internal Reset in-memory fallback between unit tests that stub throwing storage. */
export function resetPlaybackOfferMemory() {
  memoryFallback = null;
}
