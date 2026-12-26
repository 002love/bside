import { useCallback, useState } from 'react';
import { MOODS_AWAY, setFolderOpen, useOpenFolders } from '@/components/library/openFolders';
import type { ThingArtKind } from '@/components/library/ThingArt';
import { allPlaylists, panelEntries } from '@/lib/libraryApi';
import type { DjMood } from '@/types/dj';
import {
  DJ_URI,
  LIKED_SONGS_URI,
  type Library,
  type LibraryEntry,
  type PlaylistCard,
} from '@/types/library';

const PANEL_KEY = 'bside:left-panel';

/** Liked Songs, the DJ, one of its moods, a playlist or a folder in the panel on the left. */
export interface PanelRow {
  /** Where it is in the tree. A playlist can be in several folders. */
  key: string;
  kind: Extract<ThingArtKind, 'liked' | 'dj' | 'playlist' | 'folder' | 'folder-open'> | 'mood';
  /** Null for a folder and for a mood, which have no page. */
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
  /** What opens and closes what is below it. Null for everything that has nothing. */
  toggle: string | null;
  /** Whether that is there. */
  isOpen: boolean;
  /** Null for everything that is not a mood. */
  mood: DjMood | null;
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

const NOTHING_BELOW = { toggle: null, isOpen: false } as const;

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
  ...NOTHING_BELOW,
  mood: null,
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
      if (entry.uri === DJ_URI) return [];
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
      toggle: entry.id,
      isOpen,
      mood: null,
    };
    return isOpen
      ? [folder, ...rowsOf(entry.entries, openFolders, key, entry.id, depth + 1)]
      : [folder];
  });
}

const ON_TOP = {
  imageUrl: null,
  depth: 0,
  parentId: null,
  isPinned: false,
  card: null,
  mood: null,
} as const;

const moodRow = (mood: DjMood): PanelRow => ({
  ...ON_TOP,
  ...NOTHING_BELOW,
  key: `${DJ_URI}/${mood.id}`,
  kind: 'mood',
  uri: null,
  folderId: null,
  name: mood.name,
  detail: mood.words,
  depth: 1,
  mood,
});

/**
 * What the panel shows from top to bottom. The DJ is followed by its moods, and open folders by what
 * they hold. A pinned playlist is not on the top level a second time, but stays in its folder.
 */
export function panelRows(
  library: Library,
  openFolders: ReadonlySet<string>,
  moods: readonly DjMood[] = [],
): PanelRow[] {
  const liked: PanelRow = {
    key: LIKED_SONGS_URI,
    kind: 'liked',
    uri: LIKED_SONGS_URI,
    folderId: null,
    name: 'Liked Songs',
    detail: countSongs(library.liked_total),
    ...ON_TOP,
    ...NOTHING_BELOW,
  };
  const areMoodsOpen = !openFolders.has(MOODS_AWAY);
  const dj: PanelRow = {
    key: DJ_URI,
    kind: 'dj',
    uri: DJ_URI,
    folderId: null,
    name: 'DJ',
    detail: 'Picks songs for you',
    ...ON_TOP,
    toggle: moods.length > 0 ? MOODS_AWAY : null,
    isOpen: moods.length > 0 && areMoodsOpen,
  };
  const pins = library.pins.map((card) =>
    playlistRow(card, { key: `pin/${card.uri}`, depth: 0, parentId: null, isPinned: true }),
  );
  const pinned = new Set(library.pins.map(({ uri }) => uri));
  const others = panelEntries(library.entries).filter(
    (entry) => entry.type === 'folder' || !pinned.has(entry.uri),
  );
  return [
    liked,
    dj,
    ...(areMoodsOpen ? moods.map(moodRow) : []),
    ...pins,
    ...rowsOf(others, openFolders, '', null, 0),
  ];
}

/** The shrunk panel has no room for what is in a folder, nor for moods. */
export const stripRows = (rows: readonly PanelRow[]): PanelRow[] =>
  rows
    .filter((row) => row.depth === 0)
    .map((row) => (row.kind === 'dj' ? { ...row, ...NOTHING_BELOW } : row));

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
      if (row.toggle && !row.isOpen) return { index, toggle: row.toggle };
      return { index: (rows[index + 1]?.depth ?? 0) > row.depth ? index + 1 : index };
    case 'ArrowLeft': {
      if (row.toggle && row.isOpen) return { index, toggle: row.toggle };
      let parent = index;
      while (parent > 0 && rows[parent].depth >= row.depth && row.depth > 0) parent -= 1;
      return { index: parent };
    }
    default:
      return null;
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
  const openFolders = useOpenFolders();
  const [isOver, setIsOver] = useState(false);
  const [hadRoom, setHadRoom] = useState(hasRoom);
  if (hadRoom !== hasRoom) {
    setHadRoom(hasRoom);
    setIsOver(false);
  }

  const closeOver = useCallback(() => setIsOver(false), []);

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
      if (folderId) setFolderOpen(folderId, true);
      if (!hasRoom) {
        setIsOver(true);
        return;
      }
      setIsShrunk(false);
      save(PANEL_KEY, 'full');
    },
    [hasRoom],
  );

  const setStrip = useCallback(
    (isStrip: boolean) => (isStrip ? shrink() : expand()),
    [shrink, expand],
  );

  const toggleFolder = useCallback((id: string) => setFolderOpen(id), []);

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
