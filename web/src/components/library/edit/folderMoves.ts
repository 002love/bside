import { tell, tellProblem } from '@/components/library/edit/notice';
import { allFolders, folderOf } from '@/lib/arrange';
import { allPlaylists, panelEntries } from '@/lib/libraryApi';
import { moveEntry } from '@/lib/libraryEdits';
import type { Library, LibraryEntry } from '@/types/library';

export interface FolderPlace {
  /** Null for the top level. */
  id: string | null;
  name: string;
  depth: number;
  /** The one it is in now. */
  isHere: boolean;
}

/** Where a playlist or a folder can go. A folder can go neither into itself nor into what it holds. */
export function folderChoices(entries: readonly LibraryEntry[], item: string): FolderPlace[] {
  const here = folderOf(entries, item);
  const choices: FolderPlace[] = [
    { id: null, name: 'No folder', depth: 0, isHere: here === null },
  ];
  const depths = new Map<string, number>();
  for (const { folder, parent } of allFolders(entries)) {
    if (folder.id === item || (parent && !depths.has(parent.id))) continue;
    const depth = parent ? depths.get(parent.id)! + 1 : 0;
    depths.set(folder.id, depth);
    choices.push({ id: folder.id, name: folder.name, depth, isHere: here === folder.id });
  }
  return choices;
}

/** Whether the panel on the left does not show something in `folder`: it is not made for changing. */
export function isLeftOut(library: Library, item: string, folder: string | null): boolean {
  if (folder !== null || library.pins.some(({ uri }) => uri === item)) return false;
  const card = allPlaylists(library.entries).find(({ uri }) => uri === item);
  return card !== undefined && panelEntries([card]).length === 0;
}

/** Moves a playlist or a folder, and says where it is if it is gone from the panel after that. */
export function moveInto(
  library: Library,
  { item, name }: { item: string; name: string },
  folder: string | null,
  before: string | null = null,
  unpin = false,
): void {
  const isGone = isLeftOut(library, item, folder);
  moveEntry(item, folder, before, unpin)
    .then(() => {
      if (isGone) tell(`${name} is out of the folder. You find it in your library, under Playlists.`);
    })
    .catch(tellProblem);
}
