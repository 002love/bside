import { useCallback } from 'react';
import { FolderInput, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { askDeletePlaylist, askRenamePlaylist } from '@/components/library/edit/dialogs';
import { askFolder } from '@/components/library/edit/folderRequest';
import { tellProblem } from '@/components/library/edit/notice';
import { useStage } from '@/components/library/stage';
import { useLibrary } from '@/components/library/useLibrary';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import { useIsPhone } from '@/hooks/useIsPhone';
import { folderOf } from '@/lib/arrange';
import { pinPlaylist, unpinPlaylist } from '@/lib/libraryEdits';
import { DJ_URI, LIKED_SONGS_URI, type PlaylistCard } from '@/types/library';

/**
 * What can be done with a playlist besides playing it: pin it, move it to a folder, rename or
 * delete it. The same entries in every menu, only those that are possible. Nothing for Liked Songs
 * and the DJ, which stay on top.
 */
export function usePlaylistActions(): (playlist: PlaylistCard) => ContextMenuEntry[] {
  const { data: library } = useLibrary();
  const isPhone = useIsPhone();
  const isStage = useStage();
  const hasNoPanel = isPhone || isStage;
  return useCallback(
    (playlist) => {
      const { uri, name } = playlist;
      if (uri === LIKED_SONGS_URI || uri === DJ_URI) return [];
      const actions: ContextMenuEntry[] = [];
      if (library) {
        const isPinned = library.pins.some((pin) => pin.uri === uri);
        actions.push({
          type: 'item',
          id: 'pin',
          // Phones and the big record have no panel, pins are on top of the library there.
          label: isPinned ? 'Unpin' : hasNoPanel ? 'Pin to the top' : 'Pin to the panel',
          icon: isPinned ? <PinOff /> : <Pin />,
          onSelect: () => {
            (isPinned ? unpinPlaylist(uri) : pinPlaylist(playlist)).catch(tellProblem);
          },
        });
        if (folderOf(library.entries, uri) !== undefined) {
          actions.push({
            type: 'item',
            id: 'move',
            label: 'Move to folder',
            icon: <FolderInput />,
            onSelect: () => askFolder({ item: uri, name }),
          });
        }
      }
      if (playlist.is_own) {
        actions.push(
          {
            type: 'item',
            id: 'rename',
            label: 'Rename',
            icon: <Pencil />,
            onSelect: () => askRenamePlaylist(playlist),
          },
          { type: 'divider', id: 'before-delete' },
          {
            type: 'item',
            id: 'delete',
            label: 'Delete',
            icon: <Trash2 />,
            destructive: true,
            onSelect: () => askDeletePlaylist(playlist),
          },
        );
      }
      return actions;
    },
    [library, hasNoPanel],
  );
}
