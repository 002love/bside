import { Plus } from 'lucide-react';
import { NewButton } from '@/components/library/edit/FolderNew';
import { foldersAt } from '@/components/library/LibraryItems';
import {
  LIBRARY_ORDERS,
  setLibraryOrder,
  useLibraryOrder,
} from '@/components/library/LibraryOrder';
import { LibraryOrderSelect } from '@/components/library/LibraryOrderSelect';
import { recallVisit } from '@/components/library/LibraryVisit';
import { useLibrary } from '@/components/library/useLibrary';
import type { LibraryKey } from '@/hooks/useAppRouter';

export const LIBRARY_FOLDER_PATH_KEY = 'libraryFolder';

const ORDERED: Record<LibraryKey, string> = {
  library: 'the library',
  'library-playlists': 'the playlists',
  'library-albums': 'the albums',
  'library-artists': 'the artists',
};

export function recallLibraryFolderPath(): string[] {
  const known = recallVisit(LIBRARY_FOLDER_PATH_KEY);
  return Array.isArray(known) ? known.filter((id) => typeof id === 'string') : [];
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
          findFolder={() => foldersAt(data.entries, recallLibraryFolderPath()).at(-1)?.id ?? null}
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
