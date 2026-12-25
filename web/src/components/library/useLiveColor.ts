import { useCoverAccent } from '@/lib/extractColor';
import type { LiveFriendItem } from '@/types/api';

/** The color of the cover somebody hears right now. `null` if they do not play. */
export function useLiveColor(live: LiveFriendItem | null): string | null {
  const palette = useCoverAccent(live?.cover_url, live?.track_uri);
  return live ? palette.accent : null;
}
