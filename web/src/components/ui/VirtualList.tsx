import { useMemo, useRef, type Key, type ReactNode } from 'react';
import { useVirtualWindow } from '@/hooks/useVirtualWindow';

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Height in pixels, including the gap to the next row. */
  rowHeight: number | ((item: T, index: number) => number);
  overscanPx?: number;
  /** Changing this resets the virtual window to the top without remounting the list. */
  resetKey?: Key;
  getKey: (item: T) => Key;
  renderRow: (item: T, index: number) => ReactNode;
}

/** Renders just the rows near the viewport of the closest scrollable ancestor. */
export function VirtualList<T>({
  items, rowHeight, overscanPx, resetKey, getKey, renderRow,
}: VirtualListProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const count = items.length;
  const fixedRowHeight = typeof rowHeight === 'number' ? rowHeight : null;
  const fixedLayout = useMemo(
    () => (fixedRowHeight !== null ? { count, rowHeight: fixedRowHeight } : null),
    [count, fixedRowHeight],
  );
  const variableLayout = useMemo(() => {
    if (typeof rowHeight === 'number') return null;
    const offsets = [0];
    for (let i = 0; i < count; i++) offsets.push(offsets[i] + rowHeight(items[i], i));
    return offsets;
  }, [count, items, rowHeight]);
  const layout = fixedLayout ?? variableLayout!;
  const { start, end } = useVirtualWindow(listRef, layout, overscanPx, resetKey);
  const offset = (index: number) => Array.isArray(layout) ? layout[index] : index * layout.rowHeight;
  const totalHeight = offset(count);

  return (
    <div
      ref={listRef}
      style={{
        position: 'relative',
        height: totalHeight,
        overflowAnchor: 'none',
      }}
    >
      {items.slice(start, end).map((item, i) => {
        const index = start + i;
        const y = offset(index);
        const height = offset(index + 1) - y;
        return (
          <div
            key={getKey(item)}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height,
              transform: `translateY(${y}px)`,
              contain: 'layout style',
            }}
          >
            {renderRow(item, index)}
          </div>
        );
      })}
    </div>
  );
}
