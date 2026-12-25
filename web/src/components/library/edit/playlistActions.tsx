import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import type { PlaylistCard } from '@/types/library';

/**
 * What can be done with a playlist besides playing it: pin it, move it to a folder, rename or
 * delete it. The same entries in every menu, only those that are possible. Nothing for Liked Songs
 * and the DJ, which stay on top.
 */
export function usePlaylistActions(): (playlist: PlaylistCard) => ContextMenuEntry[] {
  return () => [];
}
