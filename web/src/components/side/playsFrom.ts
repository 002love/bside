import { thingKeyOf } from '@/hooks/useAppRouter';
import { isInspectableContext, isLikedSongsContext, isSingleTrackContext } from '@/lib/utils';
import type { PlayerContext } from '@/types/player';

/** Whether there is something to see about what the player plays from. */
export function canOpenContext(context: PlayerContext | null): boolean {
  if (!context) return false;
  const { uri, context_type: type } = context;
  if (thingKeyOf(uri) !== null || isLikedSongsContext(type, uri)) return true;
  return isInspectableContext(type, uri) && (type === 'playlist' || type === 'album');
}

/** What the next songs come from, or `null` if that has no name. */
export function playsFrom(
  context: PlayerContext | null,
): { name: string; uri: string | null } | null {
  if (!context || isSingleTrackContext(context.context_type, context.uri)) return null;
  const isLiked = isLikedSongsContext(context.context_type, context.uri);
  const name = context.name?.trim() || (isLiked ? 'Liked Songs' : null);
  return name ? { name, uri: canOpenContext(context) ? context.uri : null } : null;
}
