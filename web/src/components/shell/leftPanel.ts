import { useCallback, useState } from 'react';
import type { ThingArtKind } from '@/components/library/ThingArt';
import { allPlaylists, panelEntries } from '@/lib/libraryApi';
import {
  DJ_URI,
  LIKED_SONGS_URI,
  type Library,
  type LibraryEntry,
  type PlaylistCard,
} from '@/types/library';

const PANEL_KEY = 'bside:left-panel';
const FOLDERS_KEY = 'bside:open-folders';

/** Liked Songs, the DJ, a playlist or a folder in the panel on the left. */
export interface PanelRow {
  /** Where it is in the tree. A playlist can be in several folders. */
  key: string;
  kind: Extract<ThingArtKind, 'liked' | 'dj' | 'playlist' | 'folder' | 'folder-open'>;
  /** Null for a folder, which has no page. */
  uri: string | null;
  /** Null for everything else. */
  folderId: string | null;
  name: string;
  detail: string;
  imageUrl: string | null;
  depth: number;
  /** The folder it is in. Null for the top level. */
  parentId: string | null;
  /** One of those that stand right below Liked Songs and the DJ. */
  isPinned: boolean;
  /** Null for everything that is not a playlist. */
  card: PlaylistCard | null;
}

function count(n: number, one: string, many: string): string {
  if (n === 0) return `No ${many}`;
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** Nothing while the number is not known. */
export function countSongs(total: number | null): string {
  return total === null ? '' : count(total, 'song', 'songs');
}

function playlistDetail({ is_own, owner, total_songs }: PlaylistCard): string {
  return is_own || !owner?.name ? countSongs(total_songs) : `by ${owner.name}`;
}

const playlistRow = (
  card: PlaylistCard,
  place: Pick<PanelRow, 'key' | 'depth' | 'parentId' | 'isPinned'>,
): PanelRow => ({
  ...place,
  kind: 'playlist',
  uri: card.uri,
  folderId: null,
  name: card.name,
  detail: playlistDetail(card),
  imageUrl: card.image_url,
  card,
});

function rowsOf(
  entries: readonly LibraryEntry[],
  openFolders: ReadonlySet<string>,
  parentKey: string,
  parentId: string | null,
  depth: number,
): PanelRow[] {
  return entries.flatMap((entry): PanelRow[] => {
    if (entry.type === 'playlist') {
      const key = `${parentKey}/${entry.uri}`;
      return [playlistRow(entry, { key, depth, parentId, isPinned: false })];
    }
    const key = `${parentKey}/${entry.id}`;
    const isOpen = openFolders.has(entry.id);
    const folder: PanelRow = {
      key,
      kind: isOpen ? 'folder-open' : 'folder',
      uri: null,
      folderId: entry.id,
      name: entry.name,
      detail: count(allPlaylists(entry.entries).length, 'playlist', 'playlists'),
      imageUrl: null,
      depth,
      parentId,
      isPinned: false,
      card: null,
    };
    return isOpen
      ? [folder, ...rowsOf(entry.entries, openFolders, key, entry.id, depth + 1)]
      : [folder];
  });
}

const ON_TOP = { imageUrl: null, depth: 0, parentId: null, isPinned: false, card: null } as const;

/**
 * What the panel shows from top to bottom. Open folders are followed by what they hold. A pinned
 * playlist is not on the top level a second time, but stays in its folder.
 */
export function panelRows(library: Library, openFolders: ReadonlySet<string>): PanelRow[] {
  const liked: PanelRow = {
    key: LIKED_SONGS_URI,
    kind: 'liked',
    uri: LIKED_SONGS_URI,
    folderId: null,
    name: 'Liked Songs',
    detail: countSongs(library.liked_total),
    ...ON_TOP,
  };
  const dj: PanelRow = {
    key: DJ_URI,
    kind: 'dj',
    uri: DJ_URI,
    folderId: null,
    name: 'DJ',
    detail: 'Picks songs for you',
    ...ON_TOP,
  };
  const pins = library.pins.map((card) =>
    playlistRow(card, { key: `pin/${card.uri}`, depth: 0, parentId: null, isPinned: true }),
  );
  const pinned = new Set(library.pins.map(({ uri }) => uri));
  const others = panelEntries(library.entries).filter(
    (entry) => entry.type === 'folder' || !pinned.has(entry.uri),
  );
  return [liked, dj, ...pins, ...rowsOf(others, openFolders, '', null, 0)];
}

/** The shrunk panel has no room for what is in a folder. */
export const stripRows = (rows: readonly PanelRow[]): PanelRow[] =>
  rows.filter((row) => row.depth === 0);

/**
 * Where a key leads from row `index`, and the folder it opens or closes: the keys every tree of
 * files has. Null if the key means nothing here.
 */
export function stepInTree(
  rows: readonly PanelRow[],
  index: number,
  key: string,
): { index: number; toggle?: string } | null {
  const row = rows[index];
  if (!row) return null;
  switch (key) {
    case 'ArrowDown':
      return { index: Math.min(index + 1, rows.length - 1) };
    case 'ArrowUp':
      return { index: Math.max(index - 1, 0) };
    case 'Home':
      return { index: 0 };
    case 'End':
      return { index: rows.length - 1 };
    case 'ArrowRight':
      if (row.kind === 'folder') return { index, toggle: row.folderId! };
      return { index: (rows[index + 1]?.depth ?? 0) > row.depth ? index + 1 : index };
    case 'ArrowLeft': {
      if (row.kind === 'folder-open') return { index, toggle: row.folderId! };
      let parent = index;
      while (parent > 0 && rows[parent].depth >= row.depth && row.depth > 0) parent -= 1;
      return { index: parent };
    }
    default:
      return null;
  }
}

export function readOpenFolders(saved: string | null): Set<string> {
  try {
    const ids: unknown = JSON.parse(saved ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors (private mode / restricted webviews).
  }
}

export interface LeftPanelResult {
  /** Only covers and icons are next to the page. */
  isStrip: boolean;
  /** The whole panel lies over the page, because the window is too narrow for both. */
  isOver: boolean;
  closeOver: () => void;
  openFolders: ReadonlySet<string>;
  shrink: () => void;
  /** Shows the whole panel, with this folder open. */
  expand: (folderId?: string) => void;
  setStrip: (isStrip: boolean) => void;
  toggleFolder: (folderId: string) => void;
}

/**
 * The panel on the left: in full or shrunk, and which folders are open. Remembered on this computer.
 * Without room it is a strip whatever was chosen, and opens over the page for the moment.
 */
export function useLeftPanel(hasRoom: boolean): LeftPanelResult {
  const [isShrunk, setIsShrunk] = useState(() => read(PANEL_KEY) === 'strip');
  const [openFolders, setOpenFolders] = useState(() => readOpenFolders(read(FOLDERS_KEY)));
  const [isOver, setIsOver] = useState(false);
  const [hadRoom, setHadRoom] = useState(hasRoom);
  if (hadRoom !== hasRoom) {
    setHadRoom(hasRoom);
    setIsOver(false);
  }

  const closeOver = useCallback(() => setIsOver(false), []);

  const setFolder = useCallback((id: string, isOpen: (prev: boolean) => boolean) => {
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (isOpen(prev.has(id))) next.add(id);
      else next.delete(id);
      save(FOLDERS_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);

  const shrink = useCallback(() => {
    if (!hasRoom) {
      setIsOver(false);
      return;
    }
    setIsShrunk(true);
    save(PANEL_KEY, 'strip');
  }, [hasRoom]);

  const expand = useCallback(
    (folderId?: string) => {
      if (folderId) setFolder(folderId, () => true);
      if (!hasRoom) {
        setIsOver(true);
        return;
      }
      setIsShrunk(false);
      save(PANEL_KEY, 'full');
    },
    [hasRoom, setFolder],
  );

  const setStrip = useCallback(
    (isStrip: boolean) => (isStrip ? shrink() : expand()),
    [shrink, expand],
  );

  const toggleFolder = useCallback((id: string) => setFolder(id, (prev) => !prev), [setFolder]);

  return {
    isStrip: isShrunk || !hasRoom,
    isOver,
    closeOver,
    openFolders,
    shrink,
    expand,
    setStrip,
    toggleFolder,
  };
}
