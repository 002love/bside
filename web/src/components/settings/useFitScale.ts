import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** How much smaller a screen of `width` has to be drawn to fill the element with the ref. */
export function useFitScale(width: number): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const measure = () => setScale(frame.clientWidth / width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [width]);
  return [ref, scale];
}
