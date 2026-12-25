import { useCallback, useMemo, useRef, useState } from 'react';
import * as RadixSelect from '@radix-ui/react-select';
import { ArrowDownUp, ChevronLeft } from 'lucide-react';
import { LibraryGrid } from '@/components/library/LibraryGrid';
import {
  albumItems,
  artistItems,
  entryItems,
  foldersAt,
  type LibraryItem,
} from '@/components/library/LibraryItems';
import { LibraryNotice } from '@/components/library/LibraryNotice';
import {
  inOrder,
  LIBRARY_ORDERS,
  setLibraryOrder,
  useLibraryOrder,
  type LibraryOrder,
} from '@/components/library/LibraryOrder';
import { usePlayedAt } from '@/components/library/LibraryPlayed';
import {
  EmptyLikedTile,
  EmptyTile,
  FolderTile,
  LikedTile,
} from '@/components/library/LibraryTiles';
import { recallVisit, rememberVisit } from '@/components/library/LibraryVisit';
import { Tile } from '@/components/library/Tile';
import { useLibrary, useSaved } from '@/components/library/useLibrary';
import { Select, SelectContent, SelectItem, SelectValue } from '@/components/ui/select';
import type { LibraryKey } from '@/hooks/useAppRouter';
import type { Library, LibraryFolder, Saved } from '@/types/library';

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

const NEVER = new Map<string, number>();
const SOON = Array.from({ length: 24 }, (_, index) => index);
const itself = (index: number) => index;
const keyOf = (item: LibraryItem) => item.key;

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

const PATH = 'libraryFolder';

/** The way into the open folder, by the ids of the folders. Going back to the page finds it again. */
function useFolderPath(): [readonly string[], (path: readonly string[]) => void] {
  const [path, setPath] = useState<readonly string[]>(() => {
    const known = recallVisit(PATH);
    return Array.isArray(known) ? known.filter((id) => typeof id === 'string') : [];
  });
  const change = useCallback((next: readonly string[]) => {
    rememberVisit(PATH, next);
    setPath(next);
  }, []);
  return [path, change];
}

/** Everything the account keeps. The title and the switch between its pages are above it. */
export function LibraryPage({ view }: { view: LibraryKey }) {
  return (
    <div className="@container">
      <div className="px-6 pt-2 pb-10 @xl:px-8">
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

  const folders = useMemo(
    () => foldersAt(library.data?.entries ?? [], path),
    [library.data, path],
  );
  const folder = folders.at(-1) ?? null;
  const items = useMemo(
    () => (folder ? entryItems(folder.entries) : itemsOf(view, library.data, saved.data)),
    [folder, view, library.data, saved.data],
  );
  const sorted = useMemo(() => inOrder(items, order, playedAt ?? NEVER), [items, order, playedAt]);

  const needed = [
    ...(view === 'library' || view === 'library-playlists' ? [library] : []),
    ...(view === 'library' || view === 'library-albums' || view === 'library-artists' ? [saved] : []),
  ];
  // All of it at once: tiles that come in between the others would push them away.
  const isLoading =
    needed.some((answer) => answer.isLoading) || (order === 'played' && playedAt === null);
  if (isLoading) {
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
  const hasLiked = view === 'library' && folder === null && library.data !== null;
  const isEmpty = sorted.length === 0 && !hasLiked;
  return (
    <>
      <div ref={top} />
      {folder && <FolderHead folder={folder} onBack={() => goTo(folders.slice(0, -1))} />}
      {isEmpty ? (
        <LibraryNotice>{folder ? 'This folder is empty.' : EMPTY[view]}</LibraryNotice>
      ) : (
        <LibraryGrid
          items={sorted}
          getKey={keyOf}
          lead={hasLiked && <LikedTile total={library.data?.liked_total ?? null} />}
          renderTile={(item) =>
            item.type === 'folder' ? (
              <FolderTile folder={item.folder} onOpen={() => goTo([...folders, item.folder])} />
            ) : (
              <Tile
                uri={item.key}
                kind={item.kind}
                name={item.name}
                detail={item.detail}
                imageUrl={item.imageUrl}
              />
            )
          }
        />
      )}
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

/** The order of the library, chosen at the right end of the title bar. All its pages share one. */
export function LibrarySort({ view }: { view: LibraryKey }) {
  const order = useLibraryOrder();
  return (
    <Select value={order} onValueChange={(value) => setLibraryOrder(value as LibraryOrder)}>
      <RadixSelect.Trigger
        aria-label={`Order of ${ORDERED[view]}`}
        className="tactile-press flex h-10 cursor-pointer items-center gap-2 rounded-[4px] text-[14px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none data-[state=open]:text-white"
      >
        <ArrowDownUp aria-hidden="true" className="h-4 w-4" />
        <SelectValue />
      </RadixSelect.Trigger>
      <SelectContent align="end">
        {LIBRARY_ORDERS.map(({ value, label }) => (
          <SelectItem key={value} value={value} className="min-h-10 pl-3 text-[14px]">
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
