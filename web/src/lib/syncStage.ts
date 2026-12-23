import {
  MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
  MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
} from '@/lib/listenAlongUi';

const SCALE = Math.log(1 + MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS / 1000);
export const OFFSET_STEP_MS = 250;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * Where a time apart sits between the middle (0) and the edge (±1). Half a second and a minute
 * both have to be visible, so far away seconds are closer together.
 */
export function msToShare(ms: number): number {
  return (Math.sign(ms) * Math.log(1 + Math.abs(ms) / 1000)) / SCALE;
}

export function shareToMs(share: number): number {
  return Math.sign(share) * (Math.exp(Math.abs(share) * SCALE) - 1) * 1000;
}

export function snapOffset(ms: number): number {
  return clamp(
    // `+ 0` turns -0 into 0.
    Math.round(ms / OFFSET_STEP_MS) * OFFSET_STEP_MS + 0,
    MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
    MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
  );
}

/** Half seconds while they matter, whole ones above 10 s and steps of five above 20 s. */
function thresholdStep(ms: number): number {
  if (ms < 10_000) return 500;
  return ms < 20_000 ? 1000 : 5000;
}

const clampThreshold = (ms: number) =>
  clamp(ms, MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS, MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS);

export function snapThreshold(ms: number): number {
  const step = thresholdStep(ms);
  return clampThreshold(Math.round(ms / step) * step);
}

export function stepThreshold(ms: number, direction: 1 | -1): number {
  const step = thresholdStep(direction < 0 ? ms - 1 : ms);
  return clampThreshold(
    direction > 0 ? Math.floor(ms / step) * step + step : Math.ceil(ms / step) * step - step,
  );
}

const QUARTERS: Record<number, string> = { 250: '¼', 500: '½', 750: '¾' };

/** "½ s", "1¼ s", "8 s". */
export function formatSeconds(ms: number): string {
  const abs = Math.abs(ms);
  const rest = abs % 1000;
  if (rest !== 0 && !QUARTERS[rest]) return `${(abs / 1000).toFixed(1)} s`;
  const whole = Math.floor(abs / 1000);
  return `${whole || rest === 0 ? whole : ''}${QUARTERS[rest] ?? ''} s`;
}

export function describeOffset(ms: number): string {
  if (ms === 0) return 'You start together';
  return `You start ${formatSeconds(ms)} ${ms > 0 ? 'ahead' : 'behind'}`;
}
