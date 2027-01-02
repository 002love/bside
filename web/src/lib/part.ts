import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react';

/** A component in a file of its own, which the start does not wait for. */
export interface Part<P> {
  /** Fetches the file ahead of time. Nobody hears of it if that fails: whoever wants it asks again. */
  preload: () => void;
  /**
   * The component, or null until its file is there, which `isWanted` asks for. If it does not come,
   * the error boundary says so, as with `lazy`. Draw it with `createElement`: it is always the same
   * one, but the linter takes it for one made while drawing.
   */
  use: (isWanted: boolean) => ComponentType<P> | null;
}

/**
 * Like `lazy`, for what has to be there at once when it is opened. `lazy` shows its fallback the
 * first time even if the file was fetched long ago, and React then keeps that for 300 ms.
 */
export function createPart<P>(load: () => Promise<ComponentType<P>>): Part<P> {
  let loaded: ComponentType<P> | null = null;
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const fetchFile = () =>
    (loading ??= load().then(
      (component) => {
        loaded = component;
        for (const listener of [...listeners]) listener();
      },
      (err: unknown) => {
        loading = null;
        throw err;
      },
    ));
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    preload: () => void fetchFile().catch(() => {}),
    use: (isWanted) => {
      const component = useSyncExternalStore(subscribe, () => loaded);
      const [problem, setProblem] = useState<unknown>(null);
      const isMissing = isWanted && !component;
      useEffect(() => {
        if (!isMissing) return;
        let isHere = true;
        fetchFile().catch((err: unknown) => {
          if (isHere) setProblem(err);
        });
        return () => {
          isHere = false;
        };
      }, [isMissing]);
      if (problem) throw problem;
      return component;
    },
  };
}
