import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** How many things of at least `min` pixels fit next to each other. Zero until it is measured. */
export function useFit<T extends HTMLElement>(
  min: number,
  gap: number,
): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = (allowFallback: boolean) => {
      const width = node.clientWidth || (allowFallback ? window.innerWidth : 0);
      if (width === 0) return;
      setCount(Math.max(1, Math.floor((width + gap) / (min + gap))));
    };
    measure(true);
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure(false));
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [min, gap]);
  return [ref, count];
}
