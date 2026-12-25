import { FolderInput, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  askDeleteFolder,
  askNewPlaylist,
  askRenameFolder,
} from '@/components/library/edit/dialogs';
import { askFolder } from '@/components/library/edit/folderRequest';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import type { LibraryFolder } from '@/types/library';

/** What can be done with a folder, in every menu of one. */
export function folderActions({ id, name }: Pick<LibraryFolder, 'id' | 'name'>): ContextMenuEntry[] {
  return [
    {
      type: 'item',
      id: 'new-playlist',
      label: 'New playlist here',
      icon: <Plus />,
      onSelect: () => askNewPlaylist({ folder: id }),
    },
    {
      type: 'item',
      id: 'rename',
      label: 'Rename',
      icon: <Pencil />,
      onSelect: () => askRenameFolder({ id, name }),
    },
    {
      type: 'item',
      id: 'move',
      label: 'Move to folder',
      icon: <FolderInput />,
      onSelect: () => askFolder({ item: id, name }),
    },
    { type: 'divider', id: 'before-delete' },
    {
      type: 'item',
      id: 'delete',
      label: 'Delete folder',
      icon: <Trash2 />,
      destructive: true,
      onSelect: () => askDeleteFolder({ id, name }),
    },
  ];
}
