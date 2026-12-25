/** Between tiles, and below their names. */
export const GAP_Y = 28;
/** From the cover down to the end of the second line. */
export const CAPTION = 52;
const MIN_TILE = 148;

export interface GridSize {
  columns: number;
  gap: number;
  /** Width of a tile, and so the height of its cover. */
  tile: number;
}

/** As many tiles as fit into `width`, but never fewer than two. */
export function gridSize(width: number): GridSize {
  const gap = width < 480 ? 16 : 24;
  const columns = Math.max(2, Math.floor((width + gap) / (MIN_TILE + gap)));
  return { columns, gap, tile: (width - gap * (columns - 1)) / columns };
}

export interface GridRow<T> {
  index: number;
  items: T[];
}

/** Something as wide as `leadColumns` tiles stands before the first item. */
export function gridRows<T>(
  items: readonly T[],
  columns: number,
  { leadColumns = 0, most = Infinity }: { leadColumns?: number; most?: number } = {},
): GridRow<T>[] {
  const rows: GridRow<T>[] = [];
  const first = columns - leadColumns;
  if (leadColumns > 0) rows.push({ index: 0, items: items.slice(0, first) });
  let from = leadColumns > 0 ? first : 0;
  while (from < items.length && rows.length < most) {
    rows.push({ index: rows.length, items: items.slice(from, from + columns) });
    from += columns;
  }
  return rows;
}
