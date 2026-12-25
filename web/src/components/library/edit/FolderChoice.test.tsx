// @vitest-environment jsdom
import { act } from 'react';
import { MotionGlobalConfig } from 'motion/react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { clearResourceCache } from '@/lib/resourceCache';
import {
  DJ_URI,
  LIKED_SONGS_URI,
  type Library,
  type LibraryEntry,
  type LibraryPlaylist,
  type PlaylistCard,
} from '@/types/library';
import { question } from './dialogs';
import { FolderChoice } from './FolderChoice';
import { askFolder, folderChoice } from './folderRequest';
import { usePlaylistActions } from './playlistActions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const list = (uri: string, isOwn = true): LibraryPlaylist => ({
  type: 'playlist',
  uri,
  name: uri,
  image_url: null,
  owner: null,
  total_songs: 1,
  is_own: isOwn,
  can_edit: isOwn,
  added_at_ms: null,
});
const folder = (id: string, ...entries: LibraryEntry[]): LibraryEntry => ({
  type: 'folder',
  id,
  name: id,
  entries,
});

let root: Root;
let host: HTMLDivElement;
let library: Library;
let sent: { path: string; body: unknown }[];
let actionsFor: Actions;

type Actions = (playlist: PlaylistCard) => ContextMenuEntry[];
function Probe({ onActions }: { onActions: (actions: Actions) => void }) {
  onActions(usePlaylistActions());
  return null;
}
function Asked() {
  return <output>{JSON.stringify(question.use())}</output>;
}

beforeEach(async () => {
  MotionGlobalConfig.skipAnimations = true;
  library = {
    entries: [list('a'), folder('F', list('b'), folder('G')), folder('H'), list('theirs', false)],
    liked_total: 1,
    pins: [],
    is_current: true,
  };
  sent = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (!init?.method) return Response.json(library);
    sent.push({ path, body: JSON.parse(init.body as string) });
    return Response.json(path.endsWith('/create') ? { id: 'new', library } : library);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'me', refreshTick: 0, open: () => {}, showRebuilt: () => {} }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <Probe
          onActions={(actions) => {
            actionsFor = actions;
          }}
        />
        <Asked />
        <FolderChoice />
      </LibraryProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => folderChoice.close());
  await act(async () => question.close());
  await act(async () => root.unmount());
  host.remove();
  clearResourceCache();
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const isGone = () => act(() => vi.waitFor(() => expect(dialog()).toBeNull()));
const buttons = () => [...(dialog()?.querySelectorAll('button') ?? [])];
const press = (name: string) =>
  act(async () => buttons().find((button) => button.textContent === name)!.click());

describe('FolderChoice', () => {
  it('moves something to the end of the folder that is pressed, and closes', async () => {
    await act(async () => askFolder({ item: 'a', name: 'golden hour' }));
    expect(dialog()?.textContent).toContain('golden hour');
    expect(buttons().find((b) => b.getAttribute('aria-current'))?.textContent).toBe('No folder');
    await press('G');
    expect(sent).toEqual([
      { path: '/api/library/move', body: { item: 'a', folder: 'G', before: null } },
    ]);
    await isGone();
  });

  it('changes nothing where it is already', async () => {
    await act(async () => askFolder({ item: 'b', name: 'b' }));
    await press('F');
    expect(sent).toEqual([]);
    await isGone();
  });

  it('makes a folder and puts it in there', async () => {
    await act(async () => askFolder({ item: 'a', name: 'a' }));
    await press('New folder');
    const field = dialog()!.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, ' night ');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => field.form!.requestSubmit());
    expect(sent).toEqual([
      { path: '/api/library/folders/create', body: { name: 'night', before: null } },
      { path: '/api/library/move', body: { item: 'a', folder: 'new', before: null } },
    ]);
    await isGone();
  });
});

describe('usePlaylistActions', () => {
  const labels = (card: PlaylistCard) =>
    actionsFor(card).flatMap((entry) => (entry.type === 'item' ? [entry.label] : []));
  const choose = (card: PlaylistCard, label: string) =>
    act(async () => {
      const entry = actionsFor(card).find((e) => e.type === 'item' && e.label === label);
      if (entry?.type === 'item') entry.onSelect();
    });

  it('offers what is possible with a playlist', () => {
    expect(labels(list('a'))).toEqual(['Pin to the panel', 'Move to folder', 'Rename', 'Delete']);
    expect(labels(list('theirs', false))).toEqual(['Pin to the panel', 'Move to folder']);
    expect(labels(list('not kept', false))).toEqual(['Pin to the panel']);
    expect(labels(list(LIKED_SONGS_URI))).toEqual([]);
    expect(labels(list(DJ_URI, false))).toEqual([]);
  });

  it('pins and takes the pin away', async () => {
    library = { ...library, pins: [list('not kept', false)] };
    await choose(list('not kept', false), 'Pin to the panel');
    expect(sent[0]).toMatchObject({ path: '/api/library/pin', body: { uri: 'not kept', before: null } });
    expect(labels(list('not kept', false))).toEqual(['Unpin']);
    await choose(list('not kept', false), 'Unpin');
    expect(sent[1]).toEqual({ path: '/api/library/unpin', body: { uri: 'not kept' } });
  });

  it('asks before it deletes', async () => {
    await choose(list('a'), 'Delete');
    expect(host.textContent).toContain('"kind":"delete-playlist"');
    expect(sent).toEqual([]);
  });
});
