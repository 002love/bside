import { useMemo, useRef, type Key, type ReactNode } from 'react';
import { useVirtualWindow } from '@/hooks/useVirtualWindow';

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Height of every row in pixels, including the gap to the next one. */
  rowHeight: number;
  getKey: (item: T) => Key;
  renderRow: (item: T, index: number) => ReactNode;
}

/**
 * A long list of equally tall rows that only renders the ones near the viewport. Scrolls with its
 * closest scrollable ancestor.
 */
export function VirtualList<T>({ items, rowHeight, getKey, renderRow }: VirtualListProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const count = items.length;
  const offsets = useMemo(
    () => Array.from({ length: count + 1 }, (_, index) => index * rowHeight),
    [count, rowHeight],
  );
  const { start, end } = useVirtualWindow(listRef, offsets);

  return (
    <div
      ref={listRef}
      style={{ paddingTop: start * rowHeight, paddingBottom: (count - end) * rowHeight }}
    >
      {items.slice(start, end).map((item, i) => (
        <div key={getKey(item)} style={{ height: rowHeight }}>
          {renderRow(item, start + i)}
        </div>
      ))}
    </div>
  );
}
