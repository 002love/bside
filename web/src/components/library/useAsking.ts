import { useEffect, useRef } from 'react';

/**
 * Runs `ask` right away and again with every `refreshTick`. A question that is still open is not
 * asked twice: friends change songs all the time, and a slow answer would never arrive.
 */
export function useAsking(
  ask: ((signal: AbortSignal) => Promise<void>) | null,
  refreshTick: number,
): void {
  const again = useRef<(() => void) | null>(null);
  const seenTick = useRef(refreshTick);

  useEffect(() => {
    if (!ask) return;
    let open: AbortController | null = null;
    const run = () => {
      if (open) return;
      const own = new AbortController();
      open = own;
      void ask(own.signal).finally(() => {
        if (open === own) open = null;
      });
    };
    run();
    again.current = run;
    return () => {
      again.current = null;
      open?.abort();
    };
  }, [ask]);

  useEffect(() => {
    if (seenTick.current === refreshTick) return;
    seenTick.current = refreshTick;
    again.current?.();
  }, [refreshTick]);
}
