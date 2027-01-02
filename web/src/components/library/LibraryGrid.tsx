import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Key,
  type ReactNode,
} from 'react';
import { CAPTION, GAP_Y, gridRows, gridSize, type GridSize } from '@/components/library/LibraryRows';
import { VirtualList } from '@/components/ui/VirtualList';

/** How much a tile takes of the row, for something wider than one. */
const LEAD_COLUMNS = 2;

export interface LibraryGridProps<T> {
  items: readonly T[];
  getKey: (item: T) => Key;
  renderTile: (item: T) => ReactNode;
  /** Stands before the tiles and is as wide as two of them. The height of a cover is `--tile`. */
  lead?: ReactNode;
  /** Shows no more than this many rows. */
  rows?: number;
}

function Grid<T>({ items, getKey, renderTile, lead, rows: most }: LibraryGridProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<GridSize | null>(null);

  // Measured before the first picture, so nothing jumps into place.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = (allowFallback: boolean) => {
      const width = node.clientWidth || (allowFallback ? window.innerWidth : 0);
      if (width === 0) return;
      const next = gridSize(width);
      setSize((prev) => (prev?.columns === next.columns && prev.tile === next.tile ? prev : next));
    };
    measure(true);
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure(false));
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);

  const columns = size?.columns ?? 0;
  const hasLead = Boolean(lead);
  const gridded = useMemo(
    () =>
      columns === 0
        ? []
        : gridRows(items, columns, { leadColumns: hasLead ? LEAD_COLUMNS : 0, most }),
    [items, columns, hasLead, most],
  );

  const rowHeight = (size?.tile ?? 0) + CAPTION + GAP_Y;
  return (
    <div
      ref={ref}
      // The last row has the gap to the next one below it as well.
      style={{ '--tile': `${size?.tile ?? 0}px`, marginBottom: -GAP_Y } as CSSProperties}
    >
      {size && (
        <VirtualList
          items={gridded}
          rowHeight={rowHeight}
          overscanPx={rowHeight}
          getKey={(row) => row.index}
          renderRow={(row) => (
            <div
              className="grid"
              style={{
                columnGap: size.gap,
                gridTemplateColumns: `repeat(${size.columns}, minmax(0, 1fr))`,
              }}
            >
              {hasLead && row.index === 0 && <div className="col-span-2 min-w-0">{lead}</div>}
              {row.items.map((item) => (
                <div key={getKey(item)} className="min-w-0">
                  {renderTile(item)}
                </div>
              ))}
            </div>
          )}
        />
      )}
    </div>
  );
}

/**
 * Tiles in rows, as many as fit into the place the grid has. Draws only the rows near the screen,
 * and none of them again while it is given the same list and the same functions.
 */
export const LibraryGrid = memo(Grid) as typeof Grid;
