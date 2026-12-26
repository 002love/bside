import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, Plus } from 'lucide-react';
import { askNewPlaylist } from '@/components/library/edit/dialogs';
import { folderActions } from '@/components/library/edit/folderActions';
import { useEntryMenu } from '@/components/library/edit/folderMenu';
import { NewButton } from '@/components/library/edit/FolderNew';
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
import { listRows } from '@/components/library/LibraryListRows';
import { LibraryNotice } from '@/components/library/LibraryNotice';
import {
  inOrder,
  LIBRARY_ORDERS,
  setLibraryOrder,
  useLibraryOrder,
} from '@/components/library/LibraryOrder';
import { LibraryOrderSelect } from '@/components/library/LibraryOrderSelect';
import { usePlayedAt } from '@/components/library/LibraryPlayed';
import {
  EmptyLikedTile,
  EmptyTile,
  FolderTile,
  LikedTile,
  PlaylistTile,
} from '@/components/library/LibraryTiles';
import { onStartAnew, recallVisit, rememberVisit } from '@/components/library/LibraryVisit';
import { useOpenFolders } from '@/components/library/openFolders';
import { useStage } from '@/components/library/stage';
import { ThingArt } from '@/components/library/ThingArt';
import { Tile } from '@/components/library/Tile';
import { useLibrary, useSaved } from '@/components/library/useLibrary';
import type { Thing } from '@/components/library/useThingEntries';
import type { LibraryKey } from '@/hooks/useAppRouter';
import { useIsPhone } from '@/hooks/useIsPhone';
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

const ORDERED: Record<LibraryKey, string> = {
  library: 'the library',
  'library-playlists': 'the playlists',
  'library-albums': 'the albums',
  'library-artists': 'the artists',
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
const keyOf = (item: LibraryItem | typeof DJ) => item.key;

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

const PATH = 'libraryFolder';

function recallPath(): string[] {
  const known = recallVisit(PATH);
  return Array.isArray(known) ? known.filter((id) => typeof id === 'string') : [];
}

/** The way into the open folder, by the ids of the folders. Going back to the page finds it again. */
function useFolderPath(): [readonly string[], (path: readonly string[]) => void] {
  const [path, setPath] = useState<readonly string[]>(recallPath);
  const change = useCallback((next: readonly string[]) => {
    rememberVisit(PATH, next);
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
    // Folders open in place in the list.
    () => (isList ? [] : foldersAt(library.data?.entries ?? [], path)),
    [isList, library.data, path],
  );
  const folder = folders.at(-1) ?? null;
  const items = useMemo(
    () => (folder ? entryItems(folder.entries) : itemsOf(view, library.data, saved.data)),
    [folder, view, library.data, saved.data],
  );
  const isStage = useStage();
  const sorted = useMemo(() => {
    const all = inOrder(items, order, playedAt ?? NEVER);
    // There is no panel with the pins on a stage, so they come first here.
    if (!isStage || folder || !(view === 'library' || view === 'library-playlists')) return all;
    const onTop = pinItems(library.data?.pins ?? []);
    return [...onTop, ...all.filter(({ key }) => !pinned.has(key))];
  }, [items, order, playedAt, isStage, folder, view, library.data, pinned]);
  const hasLiked = view === 'library' && folder === null && library.data !== null;
  const rows = useMemo(
    () =>
      isList
        ? listRows({
            items,
            pins: library.data?.pins ?? [],
            openFolders,
            hasLiked,
            sort: (level) => inOrder(level, order, playedAt ?? NEVER),
          })
        : [],
    [isList, items, library.data, openFolders, hasLiked, order, playedAt],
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
        renderTile={() => <EmptyTile isRound={view === 'library-artists'} />}
        lead={view === 'library' && path.length === 0 && <EmptyLikedTile />}
      />
    );
  }

  const failed = needed.filter((answer) => answer.error !== null);
  const error = failed[0]?.error ?? null;
  const retry = () => failed.forEach((answer) => answer.retry());
  if (error !== null && failed.length === needed.length) {
    return <LibraryNotice error={error} onRetry={retry} />;
  }

  const goTo = (way: LibraryFolder[]) => {
    setPath(way.map(({ id }) => id));
    top.current?.scrollIntoView({ block: 'start' });
  };
  const isEmpty = sorted.length === 0 && !hasLiked;
  // Next to Liked Songs in every order.
  const shown = hasLiked ? [DJ, ...sorted] : sorted;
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
        <LibraryList
          rows={rows}
          likedTotal={library.data?.liked_total ?? null}
          onMenu={(row, place) => {
            const { item } = row;
            if (item.type === 'folder') {
              const { kind, name, detail } = rowWords(row, null);
              const art = <ThingArt kind={kind} className="h-full w-full" />;
              openAt(place, folderActions(item.folder), { name, detail, art });
            } else if (item.type === 'liked') {
              openAt(place, LIKED);
            } else if (item.type === 'dj') {
              openAt(place, DJ_THING);
            } else if (item.type === 'thing') {
              openAt(place, thingOf(item));
            }
          }}
        />
      ) : (
        <LibraryGrid
          items={shown}
          getKey={keyOf}
          lead={
            hasLiked && (
              <LikedTile total={library.data?.liked_total ?? null} menu={menuOf(() => LIKED)} />
            )
          }
          renderTile={(item) => {
            if (item.type === 'dj') {
              return (
                <Tile uri={DJ_URI} kind="dj" name="DJ" detail="Picks songs for you" imageUrl={null} />
              );
            }
            if (item.type === 'folder') {
              return (
                <FolderTile
                  folder={item.folder}
                  onOpen={() => goTo([...folders, item.folder])}
                  menu={menuOf(() => folderActions(item.folder))}
                />
              );
            }
            const { card } = item;
            if (card) {
              const isPinned = pinned.has(card.uri);
              return (
                <PlaylistTile
                  card={card}
                  isPinned={isPinned}
                  pinLabel={isStage ? 'to the top' : 'to the panel'}
                  onPin={() => {
                    (isPinned ? unpinPlaylist(card.uri) : pinPlaylist(card)).catch(tellProblem);
                  }}
                  menu={menuOf(() => thingOf(item))}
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
              />
            );
          }}
        />
      )}
      {menu}
      {error !== null && (
        <div className="mt-8">
          <LibraryNotice error={error} onRetry={retry}>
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

/**
 * At the right end of the title bar: something new, and the order of the library. All its pages
 * share one.
 */
export function LibrarySort({ view }: { view: LibraryKey }) {
  const order = useLibraryOrder();
  const { data } = useLibrary();
  const hasFolders = view === 'library' || view === 'library-playlists';
  return (
    <div className="flex items-center gap-6 max-sm:-mr-2.5 max-sm:flex-row-reverse max-sm:gap-0">
      {hasFolders && data && (
        <NewButton
          findFolder={() => foldersAt(data.entries, recallPath()).at(-1)?.id ?? null}
          className="tactile-press flex h-10 items-center gap-2 rounded-[4px] text-[14px] text-[var(--ink-secondary)] max-sm:h-11 max-sm:w-11 max-sm:justify-center"
        >
          <Plus aria-hidden="true" className="h-[18px] w-[18px] max-sm:h-[26px] max-sm:w-[26px]" />
          <span className="max-sm:hidden">New</span>
        </NewButton>
      )}
      <LibraryOrderSelect
        label={`Order of ${ORDERED[view]}`}
        value={order}
        options={LIBRARY_ORDERS}
        isShort
        onChange={setLibraryOrder}
      />
    </div>
  );
}
