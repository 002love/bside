import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { askNewPlaylist } from '@/components/library/edit/dialogs';
import { folderActions } from '@/components/library/edit/folderActions';
import {
  useEntryMenu,
  type EntryMenu,
  type MenuContent,
} from '@/components/library/edit/folderMenu';
import { tellProblem } from '@/components/library/edit/notice';
import { LibraryGrid } from '@/components/library/LibraryGrid';
import {
  albumItems,
  artistItems,
  entryItems,
  foldersAt,
  pinItems,
  type LibraryItem,
} from '@/components/library/LibraryItems';
import { EmptyRows, LibraryList, rowWords } from '@/components/library/LibraryList';
import { listRows, type ListRow } from '@/components/library/LibraryListRows';
import { LibraryNotice } from '@/components/library/LibraryNotice';
import { inOrder, useLibraryOrder } from '@/components/library/LibraryOrder';
import { usePlayedAt } from '@/components/library/LibraryPlayed';
import {
  LIBRARY_FOLDER_PATH_KEY,
  LibrarySort,
  recallLibraryFolderPath,
} from '@/components/library/LibrarySort';
import {
  EmptyLikedTile,
  EmptyTile,
  FolderTile,
  LikedTile,
  PlaylistTile,
} from '@/components/library/LibraryTiles';
import { onStartAnew, rememberVisit } from '@/components/library/LibraryVisit';
import { useOpenFolders } from '@/components/library/openFolders';
import { useStage } from '@/components/library/stage';
import { ThingArt } from '@/components/library/ThingArt';
import { Tile } from '@/components/library/Tile';
import { useLibrary, useSaved } from '@/components/library/useLibrary';
import type { Thing } from '@/components/library/useThingEntries';
import type { LibraryKey } from '@/hooks/useAppRouter';
import { useIsPhone } from '@/hooks/useIsPhone';
import { useSteadyList } from '@/hooks/useSteady';
import { pinPlaylist, unpinPlaylist } from '@/lib/libraryEdits';
import {
  DJ_URI,
  LIKED_SONGS_URI,
  type Library,
  type LibraryFolder,
  type Saved,
} from '@/types/library';

const EMPTY: Record<LibraryKey, string> = {
  library: '',
  'library-playlists': 'Playlists you make or keep on Spotify are here.',
  'library-albums': 'Albums you save on Spotify are here.',
  'library-artists': 'Artists you follow on Spotify are here.',
};

const DJ = { type: 'dj', key: DJ_URI } as const;
const DJ_THING: Thing = {
  uri: DJ_URI,
  name: 'DJ',
  detail: 'Picks songs for you',
  imageUrl: null,
};
const LIKED: Thing = { uri: LIKED_SONGS_URI, name: 'Liked Songs', imageUrl: null };
const NEVER = new Map<string, number>();
const SOON = Array.from({ length: 24 }, (_, index) => index);
const itself = (index: number) => index;
type Shown = LibraryItem | typeof DJ;
const keyOf = (item: Shown) => item.key;
const renderSoon = () => <EmptyTile />;
const renderRoundSoon = () => <EmptyTile isRound />;

function itemsOf(view: LibraryKey, library: Library | null, saved: Saved | null): LibraryItem[] {
  switch (view) {
    case 'library':
      return [
        ...entryItems(library?.entries ?? []),
        ...albumItems(saved?.albums ?? [], { isMixed: true }),
      ];
    case 'library-playlists':
      return entryItems(library?.entries ?? []);
    case 'library-albums':
      return albumItems(saved?.albums ?? [], { isMixed: false });
    case 'library-artists':
      return artistItems(saved?.artists ?? []);
  }
}

const thingOf = (item: Extract<LibraryItem, { type: 'thing' }>): Thing => ({
  uri: item.key,
  name: item.name,
  detail: item.detail,
  imageUrl: item.imageUrl,
  artists: item.artists,
  playlist: item.card ?? undefined,
});

/** What the menu of a tile or a row is about. */
function menuContent(item: ListRow['item'] | typeof DJ): MenuContent {
  switch (item.type) {
    case 'folder':
      return folderActions(item.folder);
    case 'liked':
      return LIKED;
    case 'dj':
      return DJ_THING;
    case 'thing':
      return thingOf(item);
  }
}

/** One tile of the page. Given the same things it stays as it is, whatever happens around it. */
const KeptTile = memo(function KeptTile({
  item,
  isPinned,
  pinLabel,
  onOpenFolder,
  menuOf,
}: {
  item: Shown;
  isPinned: boolean;
  pinLabel: string;
  onOpenFolder: (folder: LibraryFolder) => void;
  menuOf: EntryMenu['menuOf'];
}) {
  const menu = useMemo(() => menuOf(() => menuContent(item)), [menuOf, item]);
  const folder = item.type === 'folder' ? item.folder : null;
  const card = item.type === 'thing' ? item.card : null;
  const openFolder = useCallback(() => {
    if (folder) onOpenFolder(folder);
  }, [folder, onOpenFolder]);
  const pin = useCallback(() => {
    if (card) (isPinned ? unpinPlaylist(card.uri) : pinPlaylist(card)).catch(tellProblem);
  }, [card, isPinned]);
  if (item.type === 'dj') {
    return (
      <Tile
        uri={DJ_URI}
        kind="dj"
        name="DJ"
        detail="Picks songs for you"
        imageUrl={null}
        menu={menu}
      />
    );
  }
  if (item.type === 'folder') {
    return <FolderTile folder={item.folder} onOpen={openFolder} menu={menu} />;
  }
  if (item.card) {
    return (
      <PlaylistTile
        card={item.card}
        isPinned={isPinned}
        pinLabel={pinLabel}
        onPin={pin}
        menu={menu}
      />
    );
  }
  return (
    <Tile
      uri={item.key}
      kind={item.kind}
      name={item.name}
      detail={item.detail}
      imageUrl={item.imageUrl}
      artists={item.artists}
      menu={menu}
    />
  );
});

/** The way into the open folder, by the ids of the folders. Going back to the page finds it again. */
function useFolderPath(): [readonly string[], (path: readonly string[]) => void] {
  const [path, setPath] = useState<readonly string[]>(recallLibraryFolderPath);
  const change = useCallback((next: readonly string[]) => {
    rememberVisit(LIBRARY_FOLDER_PATH_KEY, next);
    setPath(next);
  }, []);
  // "Library" and "All" lead to the top of it, also from inside a folder.
  useEffect(() => onStartAnew(() => change([])), [change]);
  return [path, change];
}

/** Everything the account keeps. The title and the switch between its pages are above it. */
export function LibraryPage({ view }: { view: LibraryKey }) {
  return (
    <div className="@container">
      <div className="px-6 pt-2 pb-10 max-sm:px-5 max-sm:pt-0 @xl:px-8">
        <Kept view={view} />
      </div>
    </div>
  );
}

function Kept({ view }: { view: LibraryKey }) {
  const library = useLibrary();
  const saved = useSaved();
  const order = useLibraryOrder();
  const playedAt = usePlayedAt();
  const [path, setPath] = useFolderPath();
  const top = useRef<HTMLDivElement>(null);
  const { menuOf, openAt, menu } = useEntryMenu();
  const openFolders = useOpenFolders();
  // There is no panel with the playlists on phones, so this page is that as well.
  const isList = useIsPhone() && (view === 'library' || view === 'library-playlists');
  const pinned = useMemo(
    () => new Set(library.data?.pins.map(({ uri }) => uri)),
    [library.data],
  );

  const folders = useMemo(
    () => foldersAt(library.data?.entries ?? [], path),
    [library.data, path],
  );
  const folder = folders.at(-1) ?? null;
  const items = useMemo(
    () => (folder ? entryItems(folder.entries) : itemsOf(view, library.data, saved.data)),
    [folder, view, library.data, saved.data],
  );
  const isStage = useStage();
  const inPlace = useMemo(() => {
    const all = inOrder(items, order, playedAt ?? NEVER);
    // There is no panel with the pins on a stage, so they come first here.
    if (!isStage || folder || !(view === 'library' || view === 'library-playlists')) return all;
    const onTop = pinItems(library.data?.pins ?? []);
    return [...onTop, ...all.filter(({ key }) => !pinned.has(key))];
  }, [items, order, playedAt, isStage, folder, view, library.data, pinned]);
  const sorted = useSteadyList<LibraryItem>(inPlace, keyOf);
  const hasLiked = view === 'library' && folder === null && library.data !== null;
  const rows = useMemo(
    () =>
      isList
        ? listRows({
            items,
            pins: folder ? [] : library.data?.pins ?? [],
            openFolders,
            hasLiked,
            sort: (level) => inOrder(level, order, playedAt ?? NEVER),
          })
        : [],
    [isList, items, folder, library.data, openFolders, hasLiked, order, playedAt],
  );

  const goTo = useCallback(
    (way: readonly LibraryFolder[]) => {
      setPath(way.map(({ id }) => id));
      top.current?.scrollIntoView({ block: 'start' });
    },
    [setPath],
  );
  const openFolder = useCallback(
    (next: LibraryFolder) => goTo([...folders, next]),
    [goTo, folders],
  );
  const pinLabel = isStage ? 'to the top' : 'to the panel';
  // Next to Liked Songs in every order.
  const shown = useMemo<readonly Shown[]>(
    () => (hasLiked ? [DJ, ...sorted] : sorted),
    [hasLiked, sorted],
  );
  const renderTile = useCallback(
    (item: Shown) => (
      <KeptTile
        item={item}
        isPinned={item.type === 'thing' && item.card !== null && pinned.has(item.card.uri)}
        pinLabel={pinLabel}
        onOpenFolder={openFolder}
        menuOf={menuOf}
      />
    ),
    [pinned, pinLabel, openFolder, menuOf],
  );
  const likedTotal = library.data?.liked_total ?? null;
  const lead = useMemo(
    () => hasLiked && <LikedTile total={likedTotal} menu={menuOf(() => LIKED)} />,
    [hasLiked, likedTotal, menuOf],
  );
  const openRowMenu = useCallback(
    (row: ListRow, place: { x: number; y: number }) => {
      const { item } = row;
      if (item.type !== 'folder') {
        openAt(place, menuContent(item));
        return;
      }
      const { kind, name, detail } = rowWords(row, null);
      const art = <ThingArt kind={kind} className="h-full w-full" />;
      openAt(place, menuContent(item), { name, detail, art });
    },
    [openAt],
  );

  const needed = [
    ...(view === 'library' || view === 'library-playlists' ? [library] : []),
    ...(view === 'library' || view === 'library-albums' || view === 'library-artists' ? [saved] : []),
  ];
  // All of it at once: tiles that come in between the others would push them away.
  const isLoading =
    needed.some((answer) => answer.isLoading) || (order === 'played' && playedAt === null);
  if (isLoading) {
    if (isList) return <EmptyRows />;
    return (
      <LibraryGrid
        items={SOON}
        getKey={itself}
        renderTile={view === 'library-artists' ? renderRoundSoon : renderSoon}
        lead={view === 'library' && path.length === 0 && <EmptyLikedTile />}
      />
    );
  }

  const failed = needed.filter((answer) => answer.error !== null);
  const error = failed[0]?.error ?? null;
  const retryAfterSecs = failed.reduce<number | undefined>((max, answer) => {
    if (answer.retryAfterSecs === undefined) return max;
    return max === undefined ? answer.retryAfterSecs : Math.max(max, answer.retryAfterSecs);
  }, undefined);
  const retry = () => failed.forEach((answer) => answer.retry());
  if (error !== null && failed.length === needed.length) {
    return <LibraryNotice error={error} retryAfterSecs={retryAfterSecs} onRetry={retry} />;
  }

  const isEmpty = sorted.length === 0 && !hasLiked;
  return (
    <>
      <div ref={top} />
      {folder && <FolderHead folder={folder} onBack={() => goTo(folders.slice(0, -1))} />}
      {isEmpty ? (
        folder ? (
          <EmptyFolder onNew={() => askNewPlaylist({ folder: folder.id })} />
        ) : (
          <LibraryNotice>{EMPTY[view]}</LibraryNotice>
        )
      ) : isList ? (
        <LibraryList rows={rows} likedTotal={likedTotal} onMenu={openRowMenu} />
      ) : (
        <LibraryGrid items={shown} getKey={keyOf} lead={lead} renderTile={renderTile} />
      )}
      {menu}
      {error !== null && (
        <div className="mt-8">
          <LibraryNotice error={error} retryAfterSecs={retryAfterSecs} onRetry={retry}>
            {library.data ? 'Your albums are missing.' : 'Your playlists are missing.'}
          </LibraryNotice>
        </div>
      )}
    </>
  );
}

function FolderHead({ folder, onBack }: { folder: LibraryFolder; onBack: () => void }) {
  return (
    <div className="mb-4 flex items-center">
      <button
        type="button"
        // The tile that had the focus is gone.
        autoFocus
        aria-label="Leave the folder"
        title="Leave the folder"
        onClick={onBack}
        className="tactile-press-icon -ml-2.5 flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
      >
        <ChevronLeft aria-hidden="true" className="h-6 w-6" />
      </button>
      <h2 className="truncate text-[20px] font-semibold tracking-[-0.025em] text-white">
        {folder.name}
      </h2>
    </div>
  );
}

function EmptyFolder({ onNew }: { onNew: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 text-[15px] text-[var(--ink-secondary)]">
      <p className="py-2">This folder is empty.</p>
      <button
        type="button"
        onClick={onNew}
        className="min-h-10 cursor-pointer rounded-[4px] font-medium text-white hover:underline focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
      >
        New playlist
      </button>
    </div>
  );
}

export { LibrarySort };
