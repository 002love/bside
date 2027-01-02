/** Long enough that the start is over, for browsers that cannot say when they have time (WebKit). */
const START_IS_OVER_MS = 2000;
const LATEST_MS = 2500;

/** Runs it once the browser has nothing else to do. The answer calls it off. */
export function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(run, { timeout: LATEST_MS });
    return () => window.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(run, START_IS_OVER_MS);
  return () => window.clearTimeout(id);
}
