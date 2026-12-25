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
    const measure = () => {
      const width = node.clientWidth || window.innerWidth;
      setCount(Math.max(1, Math.floor((width + gap) / (min + gap))));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [min, gap]);
  return [ref, count];
}
