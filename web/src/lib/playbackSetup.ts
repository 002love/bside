import type { SoloistStateSnapshot } from './soloistApi';
import type { PlayCommandPayload } from '@/types/player';

export type PlaybackSetup = 'invite' | 'setup' | PlayCommandPayload;

export function needsPlaybackSetup(status?: SoloistStateSnapshot | null): boolean {
  return Boolean(status?.available && status.supported && !status.demo && !status.has_key);
}

const OFFER_KEY = 'bside:playback-offered';
let offeredHere = false;

export function hasOfferedPlayback(): boolean {
  try {
    return offeredHere || localStorage.getItem(OFFER_KEY) === 'yes';
  } catch {
    return offeredHere;
  }
}

export function rememberPlaybackOffer() {
  offeredHere = true;
  try {
    localStorage.setItem(OFFER_KEY, 'yes');
  } catch {
    // At least remember the choice until the window closes.
  }
}
