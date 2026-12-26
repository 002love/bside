// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Library, LibraryEntry, LibraryFolder, LibraryPlaylist } from '@/types/library';
import { LIKED_SONGS_URI } from '@/types/library';
import {
  countSongs,
  panelRows,
  stepInTree,
  stripRows,
  useLeftPanel,
  type LeftPanelResult,
} from './leftPanel';
import { readOpenFolders } from '@/components/library/openFolders';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const playlist = (name: string, more: Partial<LibraryPlaylist> = {}): LibraryPlaylist => ({
  type: 'playlist',
  uri: `spotify:playlist:${name}`,
  name,
  image_url: null,
  owner: { uri: 'spotify:user:me', name: 'me' },
  total_songs: 28,
  is_own: true,
  can_edit: true,
  added_at_ms: null,
  ...more,
});
const folder = (id: string, entries: LibraryEntry[]): LibraryFolder => ({
  type: 'folder',
  id,
  name: `Folder ${id}`,
  entries,
});
const maya = { owner: { uri: 'spotify:user:maya', name: 'maya' }, is_own: false, can_edit: false };

const ENTRIES = [
  folder('night', [playlist('drive', maya), folder('deep', [playlist('walk')])]),
  playlist('golden'),
  playlist('not mine', maya),
];
const library = (entries: LibraryEntry[], more: Partial<Library> = {}): Library => ({
  entries,
  liked_total: null,
  pins: [],
  is_current: true,
  ...more,
});
const brief = (rows: ReturnType<typeof panelRows>) =>
  rows.map((r) => `${'  '.repeat(r.depth)}${r.name}: ${r.detail}${r.isPinned ? ', pinned' : ''}`);

describe('panelRows', () => {
  it('shows all library playlists and closed folders below Liked Songs and the DJ', () => {
    expect(brief(panelRows(library(ENTRIES, { liked_total: 1204 }), new Set()))).toEqual([
      'Liked Songs: 1,204 songs',
      'DJ: Picks songs for you',
      'Folder night: 2 playlists',
      'golden: 28 songs',
      'not mine: by maya',
    ]);
  });

  it('shows what an open folder holds in place, also what others made', () => {
    expect(brief(panelRows(library(ENTRIES, { liked_total: 1 }), new Set(['night', 'deep'])))).toEqual([
      'Liked Songs: 1 song',
      'DJ: Picks songs for you',
      'Folder night: 2 playlists',
      '  drive: by maya',
      '  Folder deep: 1 playlist',
      '    walk: 28 songs',
      'golden: 28 songs',
      'not mine: by maya',
    ]);
  });

  it('keeps an open folder in a closed one out of sight', () => {
    expect(panelRows(library(ENTRIES, { liked_total: 1 }), new Set(['deep']))).toHaveLength(5);
  });

  it('has a different key for the same playlist in two folders', () => {
    const twice = [folder('a', [playlist('x')]), folder('b', [playlist('x')]), playlist('x')];
    const keys = panelRows(library(twice), new Set(['a', 'b'])).map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('shows pins of anyone below the DJ, and not again further down', () => {
    const pins = [playlist('theirs', maya), playlist('golden'), playlist('walk')];
    const rows = panelRows(library(ENTRIES, { pins }), new Set(['night', 'deep']));
    expect(brief(rows)).toEqual([
      'Liked Songs: ',
      'DJ: Picks songs for you',
      'theirs: by maya, pinned',
      'golden: 28 songs, pinned',
      'walk: 28 songs, pinned',
      'Folder night: 2 playlists',
      '  drive: by maya',
      '  Folder deep: 1 playlist',
      // In a folder it stays as well.
      '    walk: 28 songs',
      'not mine: by maya',
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it('knows the folder something is in', () => {
    const rows = panelRows(library(ENTRIES), new Set(['night', 'deep']));
    expect(rows.slice(2).map((row) => row.parentId)).toEqual([
      null,
      'night',
      'night',
      'deep',
      null,
      null,
    ]);
  });

  it('says that a folder has nothing in it', () => {
    expect(brief(panelRows(library([folder('new', [])]), new Set(['new'])))[2]).toBe(
      'Folder new: No playlists',
    );
  });

  it('says nothing about a number nobody knows', () => {
    const rows = panelRows(library([playlist('new', { total_songs: null })]), new Set());
    expect([rows[0].detail, rows[2].detail]).toEqual(['', '']);
    expect(countSongs(0)).toBe('No songs');
  });
});

describe('stripRows', () => {
  it('leaves out what is in folders', () => {
    const rows = stripRows(panelRows(library(ENTRIES, { liked_total: 1 }), new Set(['night'])));
    expect(rows.map((row) => row.name)).toEqual([
      'Liked Songs',
      'DJ',
      'Folder night',
      'golden',
      'not mine',
    ]);
    expect(rows[0].uri).toBe(LIKED_SONGS_URI);
  });

  it('has the pins', () => {
    const pins = [playlist('theirs', maya)];
    const rows = stripRows(panelRows(library(ENTRIES, { pins }), new Set()));
    expect(rows.map((row) => row.name)).toEqual([
      'Liked Songs',
      'DJ',
      'theirs',
      'Folder night',
      'golden',
      'not mine',
    ]);
  });
});

describe('stepInTree', () => {
  const rows = panelRows(library(ENTRIES, { liked_total: 1 }), new Set(['night']));
  // Liked Songs, DJ, night (open), drive, deep (closed), golden, not mine

  it('walks up and down and stops at the ends', () => {
    expect(stepInTree(rows, 0, 'ArrowDown')).toEqual({ index: 1 });
    expect(stepInTree(rows, 0, 'ArrowUp')).toEqual({ index: 0 });
    expect(stepInTree(rows, 6, 'ArrowDown')).toEqual({ index: 6 });
    expect(stepInTree(rows, 2, 'Home')).toEqual({ index: 0 });
    expect(stepInTree(rows, 2, 'End')).toEqual({ index: 6 });
  });

  it('opens a folder and goes into it, goes out of it and closes it', () => {
    expect(stepInTree(rows, 4, 'ArrowRight')).toEqual({ index: 4, toggle: 'deep' });
    expect(stepInTree(rows, 2, 'ArrowRight')).toEqual({ index: 3 });
    expect(stepInTree(rows, 3, 'ArrowLeft')).toEqual({ index: 2 });
    expect(stepInTree(rows, 2, 'ArrowLeft')).toEqual({ index: 2, toggle: 'night' });
    expect(stepInTree(rows, 5, 'ArrowRight')).toEqual({ index: 5 });
  });

  it('leaves every other key alone', () => {
    expect(stepInTree(rows, 2, 'a')).toBeNull();
    expect(stepInTree([], 0, 'ArrowDown')).toBeNull();
  });
});

describe('readOpenFolders', () => {
  it('survives whatever is in the storage', () => {
    expect([...readOpenFolders('["a","b",3]')]).toEqual(['a', 'b']);
    for (const broken of [null, '', '{', '"a"', '{"a":1}']) {
      expect(readOpenFolders(broken).size).toBe(0);
    }
  });
});

describe('useLeftPanel', () => {
  let root: Root;
  let panel: LeftPanelResult;

  function Probe({ hasRoom }: { hasRoom: boolean }) {
    panel = useLeftPanel(hasRoom);
    return null;
  }
  const show = (hasRoom: boolean) =>
    act(async () => root.render(createElement(Probe, { hasRoom })));
  const reopen = async (hasRoom: boolean) => {
    await act(async () => root.unmount());
    root = createRoot(document.createElement('div'));
    await show(hasRoom);
  };

  beforeEach(() => {
    window.localStorage.clear();
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => act(async () => root.unmount()));

  it('starts in full and remembers that it was shrunk', async () => {
    await show(true);
    expect(panel.isStrip).toBe(false);
    await act(async () => panel.shrink());
    expect(panel.isStrip).toBe(true);
    await reopen(true);
    expect(panel.isStrip).toBe(true);
    await act(async () => panel.expand());
    await reopen(true);
    expect(panel.isStrip).toBe(false);
  });

  it('is a strip in a narrow window without forgetting the choice', async () => {
    await show(true);
    await show(false);
    expect(panel).toMatchObject({ isStrip: true, isOver: false });
    await show(true);
    expect(panel.isStrip).toBe(false);
  });

  it('opens over the page in a narrow window, for the moment only', async () => {
    window.localStorage.setItem('bside:left-panel', 'strip');
    await show(false);
    await act(async () => panel.expand());
    expect(panel).toMatchObject({ isStrip: true, isOver: true });
    await act(async () => panel.shrink());
    expect(panel.isOver).toBe(false);
    await act(async () => panel.expand());
    await show(true);
    expect(panel).toMatchObject({ isStrip: true, isOver: false });
  });

  it('remembers open folders on this computer', async () => {
    await show(true);
    await act(async () => panel.toggleFolder('night'));
    await act(async () => panel.toggleFolder('deep'));
    await act(async () => panel.toggleFolder('deep'));
    await reopen(true);
    expect([...panel.openFolders]).toEqual(['night']);
  });

  it('opens on a folder from the strip', async () => {
    window.localStorage.setItem('bside:left-panel', 'strip');
    await show(true);
    await act(async () => panel.expand('night'));
    expect(panel.isStrip).toBe(false);
    expect(panel.openFolders.has('night')).toBe(true);
    await act(async () => panel.expand('night'));
    expect(panel.openFolders.has('night')).toBe(true);
  });
});
