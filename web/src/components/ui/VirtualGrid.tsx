import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Key,
  type ReactNode,
} from 'react';
import { useVirtualWindow } from '@/hooks/useVirtualWindow';

/** Pictures are asked for when their row comes. This far ahead they are there in time. */
const AHEAD_PX = 800;
const ROOM = 'data-room';
/** Nothing has a size, as the page is hidden. */
const NO_SIZE = 'no size';
const NO_ROWS = [0];

/** What the browser made of the class. A height is not known until a row of its kind was there. */
interface Grid {
  columns: number;
  gap: number;
  tall?: number;
  low?: number;
}

const kindOf = <T,>(row: readonly T[], isTall?: (item: T) => boolean): 'tall' | 'low' =>
  isTall && row.some(isTall) ? 'tall' : 'low';

function measureGrid<T>(
  list: HTMLElement,
  shown: readonly T[],
  isTall?: (item: T) => boolean,
): Grid | typeof NO_SIZE {
  const style = window.getComputedStyle(list);
  const columns = style.display === 'grid' ? style.gridTemplateColumns.split(' ').length : 1;
  const grid: Grid = { columns, gap: parseFloat(style.rowGap) || 0 };
  const cells = [...list.children].filter((cell) => !cell.hasAttribute(ROOM));
  for (let from = 0; from < cells.length; from += columns) {
    const kind = kindOf(shown.slice(from, from + columns), isTall);
    if (grid[kind] !== undefined) continue;
    const { height } = cells[from].getBoundingClientRect();
    if (height === 0) return NO_SIZE;
    grid[kind] = height;
  }
  return grid;
}

/** A height that was known stays known as long as nothing else has changed. */
function withKnown(prev: Grid | null, next: Grid): Grid {
  if (!prev || prev.columns !== next.columns || prev.gap !== next.gap) return next;
  const isSame = (kind: 'tall' | 'low') =>
    prev[kind] === undefined || next[kind] === undefined || prev[kind] === next[kind];
  if (!isSame('tall') || !isSame('low')) return next;
  const all = { ...prev, ...next };
  return all.tall === prev.tall && all.low === prev.low ? prev : all;
}

export interface VirtualGridProps<T> {
  items: readonly T[];
  /** A list that is no longer than this has all its items, and nothing is measured. */
  allUpTo: number;
  /** Makes the columns. Without a grid there is one. */
  className?: string;
  overscanPx?: number;
  getKey: (item: T) => Key;
  /** Items can have two heights, as some have a line more. A row is as high as its highest. */
  isTall?: (item: T) => boolean;
  /** Has to give an `<li>`. */
  renderItem: (item: T) => ReactNode;
}

/**
 * A list that CSS lays out, in one column or in as many as its class has for the width of the page.
 * When it is long, only the rows near the page are there. They are laid out as ever, and room is
 * left above and below for the others, so each is exactly where it would be anyway. For rows with a
 * height that is known beforehand there is `VirtualList`.
 */
export function VirtualGrid<T>({
  items,
  allUpTo,
  className,
  overscanPx = AHEAD_PX,
  getKey,
  isTall,
  renderItem,
}: VirtualGridProps<T>) {
  const listRef = useRef<HTMLUListElement | null>(null);
  const isLong = items.length > allUpTo;
  const [measured, setMeasured] = useState<Grid | typeof NO_SIZE | null>(null);
  const grid = isLong && measured !== NO_SIZE ? measured : null;

  const { offsets, isGuess } = useMemo(() => {
    if (!grid) return { offsets: NO_ROWS, isGuess: isLong };
    const tops = [0];
    let isGuess = false;
    for (let from = 0; from < items.length; from += grid.columns) {
      const kind = kindOf(items.slice(from, from + grid.columns), isTall);
      if (grid[kind] === undefined) isGuess = true;
      const height = grid[kind] ?? grid.tall ?? grid.low ?? 0;
      tops.push(tops[tops.length - 1] + height + grid.gap);
    }
    return { offsets: tops, isGuess };
  }, [grid, isLong, items, isTall]);

  const range = useVirtualWindow(listRef, offsets, overscanPx);
  const rows = offsets.length - 1;
  // A few are enough to measure. If that says nothing, all are there.
  let [from, to, above, below] = [0, isLong && !measured ? allUpTo : items.length, 0, 0];
  if (grid) {
    from = range.start * grid.columns;
    to = range.end * grid.columns;
    if (range.start > 0) above = offsets[range.start] - grid.gap;
    if (range.end < rows) below = offsets[rows] - grid.gap - offsets[range.end];
  }
  const shown = items.slice(from, to);

  const measure = () => {
    if (!listRef.current) return;
    const next = measureGrid(listRef.current, shown, isTall);
    setMeasured((prev) => {
      if (next === NO_SIZE) return prev ?? next;
      return prev === NO_SIZE ? next : withKnown(prev, next);
    });
  };
  const latest = useRef(measure);
  useLayoutEffect(() => {
    latest.current = measure;
  });
  // Before the first picture, and again until a row of each height was there.
  useLayoutEffect(() => {
    if (isGuess) latest.current();
  }, [isGuess, from, to]);
  useLayoutEffect(() => {
    if (!isLong || !listRef.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [isLong]);

  const room = (height: number) =>
    height > 0 && (
      <li {...{ [ROOM]: '' }} aria-hidden="true" style={{ gridColumn: '1 / -1', height }} />
    );
  return (
    <ul ref={listRef} className={className}>
      {room(above)}
      {shown.map((item) => (
        <Fragment key={getKey(item)}>{renderItem(item)}</Fragment>
      ))}
      {room(below)}
    </ul>
  );
}
