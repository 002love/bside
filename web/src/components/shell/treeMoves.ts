import type { PanelRow } from '@/components/shell/leftPanel';
import { entryId, moveEntry, pinCard } from '@/lib/arrange';
import type { Library, LibraryEntry } from '@/types/library';

/*
 * From the rows of the panel to a change of the library. The panel leaves out some of the library:
 * playlists of others that are only kept, and pinned ones on the top level. So a place between two
 * rows has to be found in the whole library as well.
 */

export const TREE_ROW_HEIGHT = 52;
export const TREE_INDENT = 18;
/** Deeper folders do not move further in: names need the room. */
const MAX_INDENTS = 3;

export const treeIndent = (depth: number): number => Math.min(depth, MAX_INDENTS) * TREE_INDENT;

/** What a change does with the playlist or the folder of a row. One that is moved is not a pin. */
export type TreeMove =
  | { kind: 'move'; folder: string | null; before: string | null }
  | { kind: 'pin'; before: string | null };

export interface TreePointer {
  /** The row it is on. As many as there are rows means below the last one. */
  index: number;
  /** How far down on it, from 0 to 1. */
  part: number;
  /** How many steps it was pulled to the right, or to the left if less than 0. */
  pull: number;
}

export interface TreeDrop {
  move: TreeMove;
  /** Where it lands: above the row with this index. Null if a folder takes it in. */
  line: { index: number; depth: number } | null;
  /** The row of the folder that takes it in, at its end. */
  intoKey: string | null;
}

/** As in `entryId`. */
const idOf = (row: PanelRow): string => row.folderId ?? row.uri!;

const isFolder = (row: PanelRow): boolean => row.folderId !== null;
/** Neither Liked Songs nor the DJ nor a pin. */
const isInTree = (row: PanelRow): boolean => !row.isPinned && (isFolder(row) || row.card !== null);
/** Liked Songs and the DJ stay where they are. */
export const canMove = (row: PanelRow): boolean => isFolder(row) || row.card !== null;

function entriesIn(entries: readonly LibraryEntry[], folder: string | null): LibraryEntry[] | null {
  if (folder === null) return [...entries];
  for (const entry of entries) {
    if (entry.type !== 'folder') continue;
    const found = entry.id === folder ? entry.entries : entriesIn(entry.entries, folder);
    if (found) return found;
  }
  return null;
}

const holds = (entries: readonly LibraryEntry[], id: string): boolean =>
  entries.some(
    (entry) => entryId(entry) === id || (entry.type === 'folder' && holds(entry.entries, id)),
  );

/** What stands right behind `prev` in the whole library, or first in the folder without one. */
function behind(
  entries: readonly LibraryEntry[],
  folder: string | null,
  prev: PanelRow | null,
  heldId: string,
): string | null {
  const ids = (entriesIn(entries, folder) ?? []).map(entryId).filter((id) => id !== heldId);
  if (!prev) return ids[0] ?? null;
  const at = ids.indexOf(idOf(prev));
  return at < 0 ? null : (ids[at + 1] ?? null);
}

/** The rows of `row` itself and of all that is in it, wherever it is shown in the tree. */
function rowsOfHeld(rows: readonly PanelRow[], held: PanelRow): Set<PanelRow> {
  const own = rows.filter((row) => isInTree(row) && idOf(row) === idOf(held));
  return new Set(
    rows.filter((row) => own.some(({ key }) => `${row.key}/`.startsWith(`${key}/`))),
  );
}

const lastOf = (rows: readonly PanelRow[]): PanelRow | null => rows.at(-1) ?? null;

/** The next one in the same folder that the panel shows. */
function nextTo(rows: readonly PanelRow[], row: PanelRow): PanelRow | null {
  const after = rows.slice(rows.indexOf(row) + 1).find(({ depth }) => depth <= row.depth);
  return after?.depth === row.depth && after.isPinned === row.isPinned ? after : null;
}

function previousTo(rows: readonly PanelRow[], row: PanelRow): PanelRow | null {
  const before = lastOf(
    rows.slice(0, rows.indexOf(row)).filter(({ depth }) => depth <= row.depth),
  );
  const isSibling =
    before?.depth === row.depth && before.isPinned === row.isPinned && canMove(before);
  return isSibling ? before : null;
}

function pinAt(rows: readonly PanelRow[], held: PanelRow, gap: number): TreeDrop | null {
  const [above, below] = [rows[gap - 1], rows[gap]];
  const isThere = (row: PanelRow | undefined) => row?.isPinned && row.uri === held.uri;
  if (isThere(above) || isThere(below)) return null;
  return {
    move: { kind: 'pin', before: below?.isPinned ? below.uri : null },
    line: { index: gap, depth: 0 },
    intoKey: null,
  };
}

/**
 * Where `held` goes when it is let go: as deep as the row under the pointer, and a pull to the side
 * takes it further into a folder or out of it, as far as the place allows. Null if it can not go
 * there or stands there already.
 */
export function dropAt(
  rows: readonly PanelRow[],
  entries: readonly LibraryEntry[],
  held: PanelRow,
  { index, part, pull }: TreePointer,
): TreeDrop | null {
  const firstPin = rows.findIndex(canMove);
  const top = firstPin < 0 ? rows.length : firstPin;
  const pins = rows.filter((row) => row.isPinned).length;
  const treeFrom = top + pins;

  if (pins > 0 && !isFolder(held)) {
    if (index < treeFrom) {
      const gap = part < 0.5 ? index : index + 1;
      return pinAt(rows, held, Math.max(gap, top));
    }
    if (held.isPinned && treeFrom === rows.length) {
      return pinAt(rows, held, treeFrom);
    }
  }
  if (!holds(entries, idOf(held))) return null;

  const own = rowsOfHeld(rows, held);
  const left = rows.filter((row, at) => at >= treeFrom && !own.has(row));
  const over = index < treeFrom ? null : (rows[index] ?? null);
  let gap = treeFrom;
  let wanted = 0;
  if (over && own.has(over)) {
    // It can still be pulled out of its folder there, or into the one above.
    const [self] = own;
    gap = rows.indexOf(self) + own.size;
    wanted = self.depth;
  } else if (over && isFolder(over) && part >= 0.25 && part < 0.75) {
    if (!held.isPinned && entriesIn(entries, over.folderId)?.map(entryId).at(-1) === idOf(held)) {
      return null;
    }
    return {
      move: { kind: 'move', folder: over.folderId, before: null },
      line: null,
      intoKey: over.key,
    };
  } else if (over) {
    gap = part < 0.5 ? index : index + 1;
    wanted = over.depth;
  } else if (index >= rows.length) {
    gap = rows.length;
  }

  const from = rows.slice(treeFrom, gap).filter((row) => !own.has(row)).length;
  const above = left[from - 1] ?? null;
  const below = left[from] ?? null;
  const least = below?.depth ?? 0;
  const most = above ? above.depth + (above.kind === 'folder-open' ? 1 : 0) : 0;
  const depth = Math.max(least, Math.min(wanted + pull, most));

  const next = below?.depth === depth ? below : null;
  const near = lastOf(left.slice(0, from).filter((row) => row.depth <= depth));
  const prev = near?.depth === depth ? near : null;
  const folder = prev ? prev.parentId : (near?.folderId ?? null);

  const isSamePlace =
    !held.isPinned && folder === held.parentId && next === nextTo(rows, held);
  if (isSamePlace) return null;
  const before = next ? idOf(next) : behind(entries, folder, prev, idOf(held));
  return { move: { kind: 'move', folder, before }, line: { index: gap, depth }, intoKey: null };
}

/**
 * Where an arrow key moves a row to: up and down among the others and out of the folder at its ends,
 * to the left out of the folder, to the right into the one above.
 */
export function moveWithKey(
  rows: readonly PanelRow[],
  entries: readonly LibraryEntry[],
  row: PanelRow,
  key: string,
): TreeMove | null {
  if (!canMove(row)) return null;
  const prev = previousTo(rows, row);
  const next = nextTo(rows, row);
  if (row.isPinned) {
    if (key === 'ArrowUp' && prev) return { kind: 'pin', before: prev.uri };
    if (key === 'ArrowDown' && next) {
      return { kind: 'pin', before: nextTo(rows, next)?.uri ?? null };
    }
    return null;
  }

  const after = (other: PanelRow): TreeMove => {
    const follower = nextTo(rows, other);
    const before = follower
      ? idOf(follower)
      : behind(entries, other.parentId, other, idOf(row));
    return { kind: 'move', folder: other.parentId, before };
  };
  const parent = rows.find((other) => isFolder(other) && other.folderId === row.parentId) ?? null;
  switch (key) {
    case 'ArrowUp':
      if (prev) return { kind: 'move', folder: row.parentId, before: idOf(prev) };
      return parent && { kind: 'move', folder: parent.parentId, before: idOf(parent) };
    case 'ArrowDown':
      return next ? after(next) : parent && after(parent);
    case 'ArrowLeft':
      return parent && after(parent);
    case 'ArrowRight':
      return prev && isFolder(prev) ? { kind: 'move', folder: prev.folderId, before: null } : null;
    default:
      return null;
  }
}

/** The library after a move. */
export function arranged(library: Library, row: PanelRow, move: TreeMove): Library {
  if (move.kind === 'pin') {
    return { ...library, pins: pinCard(library.pins, row.card!, move.before) };
  }
  const unpin = row.isPinned || (move.folder === null && row.uri !== null);
  return {
    ...library,
    entries: moveEntry(library.entries, idOf(row), move.folder, move.before),
    pins: unpin ? library.pins.filter(({ uri }) => uri !== row.uri) : library.pins,
  };
}

/** The row of what was moved, among the rows after that. */
export const rowAfter = (
  rows: readonly PanelRow[],
  moved: PanelRow,
  move: TreeMove,
): PanelRow | null =>
  rows.find(
    (row) => canMove(row) && idOf(row) === idOf(moved) && row.isPinned === (move.kind === 'pin'),
  ) ?? null;

/** Where a row stands, for those who do not see it. */
export function placeText(rows: readonly PanelRow[], row: PanelRow): string {
  const around = rows.filter(
    (other) =>
      canMove(other) && other.isPinned === row.isPinned && other.parentId === row.parentId,
  );
  const folder = rows.find((other) => isFolder(other) && other.folderId === row.parentId);
  const place = `${row.name} is ${around.indexOf(row) + 1} of ${around.length}`;
  if (row.isPinned) return `${place} pinned`;
  return folder ? `${place} in ${folder.name}` : place;
}

/** So near to an edge the list starts to scroll. */
const EDGE = 48;
const MOST_SPEED = 14;

/** How far the list scrolls in one frame while something is held at `y`. */
export function scrollSpeed(y: number, top: number, bottom: number): number {
  const near = (distance: number) => Math.min(Math.max(1 - distance / EDGE, 0), 1);
  return Math.round((near(bottom - y) - near(y - top)) * MOST_SPEED);
}
