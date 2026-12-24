import { useMemo, useRef, type Key, type ReactNode } from 'react';
import { useVirtualWindow } from '@/hooks/useVirtualWindow';

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Height in pixels, including the gap to the next row. */
  rowHeight: number | ((item: T, index: number) => number);
  overscanPx?: number;
  getKey: (item: T) => Key;
  renderRow: (item: T, index: number) => ReactNode;
}

/** Renders just the rows near the viewport of the closest scrollable ancestor. */
export function VirtualList<T>({
  items, rowHeight, overscanPx, getKey, renderRow,
}: VirtualListProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const count = items.length;
  const layout = useMemo(() => {
    if (typeof rowHeight === 'number') return { count, rowHeight };
    const offsets = [0];
    for (let i = 0; i < count; i++) offsets.push(offsets[i] + rowHeight(items[i], i));
    return offsets;
  }, [count, items, rowHeight]);
  const { start, end } = useVirtualWindow(listRef, layout, overscanPx);
  const offset = (index: number) => Array.isArray(layout) ? layout[index] : index * layout.rowHeight;

  return (
    <div
      ref={listRef}
      style={{ paddingTop: offset(start), paddingBottom: offset(count) - offset(end) }}
    >
      {items.slice(start, end).map((item, i) => (
        <div key={getKey(item)} style={{ height: offset(start + i + 1) - offset(start + i) }}>
          {renderRow(item, start + i)}
        </div>
      ))}
    </div>
  );
}
