import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AriaAttributes,
  type FocusEvent,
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

/** For the `<li>`, as a reader cannot count what is not there. Empty while all of them are. */
export type PlaceInList = Pick<AriaAttributes, 'aria-posinset' | 'aria-setsize'>;
const ALL_THERE: PlaceInList = {};

/** Rows next to each other, from the first to before the last. */
type Run = [start: number, end: number];

/** The rows of the window and those of `keep`, which may be before it, in it or after it. */
function joinRuns(window: Run, keep: Run | null): Run[] {
  if (!keep) return [window];
  const [first, second] = keep[0] < window[0] ? [keep, window] : [window, keep];
  return second[0] > first[1] ? [first, second] : [[first[0], Math.max(first[1], second[1])]];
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
  /** Has to give an `<li>` with the `place`. */
  renderItem: (item: T, place: PlaceInList) => ReactNode;
}

/**
 * A list that CSS lays out, in one column or in as many as its class has for the width of the page.
 * When it is long, only the rows near the page are there. They are laid out as ever, and room is
 * left for the others, so each is exactly where it would be anyway. The row with the focus stays,
 * however far the page is scrolled. For rows with a height that is known beforehand there is
 * `VirtualList`.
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

  // Without its item the focus would be gone, and with it the keys that scroll the page.
  const [focusedKey, setFocusedKey] = useState<Key | null>(null);
  const focused = useMemo(
    () => (focusedKey === null ? -1 : items.findIndex((item) => getKey(item) === focusedKey)),
    [items, getKey, focusedKey],
  );

  // A few are enough to measure. While hidden (0x0), stay bounded until the container is visible.
  let runs: Run[] = [[0, isLong && (!measured || measured === NO_SIZE) ? allUpTo : items.length]];
  if (grid) {
    const row = Math.floor(focused / grid.columns);
    // With the rows next to it, as Tab goes there.
    const keep: Run | null = focused < 0 ? null : [Math.max(0, row - 1), Math.min(rows, row + 2)];
    runs = joinRuns([range.start, range.end], keep).map(([start, end]) => [
      start * grid.columns,
      Math.min(items.length, end * grid.columns),
    ]);
  }
  const places = runs.flatMap(([from, to]) => Array.from({ length: to - from }, (_, i) => from + i));
  const shown = places.map((index) => items[index]);
  const shownRuns = runs.join(' ');

  const handleFocus = (event: FocusEvent<HTMLElement>) => {
    const cells = [...event.currentTarget.children].filter((cell) => !cell.hasAttribute(ROOM));
    const item = shown[cells.findIndex((cell) => cell.contains(event.target))];
    setFocusedKey(item === undefined ? null : getKey(item));
  };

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
  }, [isGuess, shownRuns]);
  useLayoutEffect(() => {
    if (!isLong || !listRef.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [isLong]);

  const cells: ReactNode[] = [];
  let next = 0;
  const leaveRoom = (until: number) => {
    if (!grid || until <= next) return;
    const [start, end] = [next, until].map((index) => offsets[Math.ceil(index / grid.columns)]);
    cells.push(
      <li
        // Named after the first that it stands for, so nothing has to change places with it.
        key={`room ${next}`}
        {...{ [ROOM]: '' }}
        aria-hidden="true"
        style={{ gridColumn: '1 / -1', height: end - start - grid.gap }}
      />,
    );
  };
  for (const index of places) {
    leaveRoom(index);
    const place = isLong
      ? { 'aria-posinset': index + 1, 'aria-setsize': items.length }
      : ALL_THERE;
    cells.push(
      <Fragment key={getKey(items[index])}>{renderItem(items[index], place)}</Fragment>,
    );
    next = index + 1;
  }
  leaveRoom(items.length);
  return (
    <ul ref={listRef} className={className} onFocus={handleFocus}>
      {cells}
    </ul>
  );
}
