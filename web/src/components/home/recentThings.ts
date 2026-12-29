import { albumDetail, playlistDetail } from '@/components/library/LibraryItems';
import { thingKeyOf } from '@/hooks/useAppRouter';
import { allPlaylists, libraryUri } from '@/lib/libraryApi';
import type { ContextSummary } from '@/types/api';
import {
  DJ_URI,
  LIKED_SONGS_URI,
  type Library,
  type NamedUri,
  type PlaylistCard,
  type Saved,
} from '@/types/library';

export interface RecentThing {
  uri: string;
  kind: 'liked' | 'dj' | 'playlist' | 'album' | 'artist';
  name: string;
  detail: string;
  imageUrl: string | null;
  /** Who made it, and what is known of it as a playlist, for its menu. */
  artists?: readonly NamedUri[];
  playlist?: PlaylistCard;
}

export interface RecentSources {
  /** What the account played from, by anyone's address for it. */
  contexts: readonly ContextSummary[];
  library: Library | null;
  saved: Saved | null;
  selfUri: string | null;
}

const KINDS = { playlist: 'Playlist', album: 'Album', artist: 'Artist' } as const;

/** Everything the library knows, as one would see it there. */
function known({ library, saved }: RecentSources): Map<string, RecentThing> {
  const things = new Map<string, RecentThing>();
  const add = (thing: RecentThing) => things.set(thing.uri, thing);
  const newestFirst = allPlaylists(library?.entries ?? []).sort(
    (a, b) => (b.added_at_ms ?? 0) - (a.added_at_ms ?? 0),
  );
  for (const card of [...(library?.pins ?? []), ...newestFirst]) {
    if (card.uri === DJ_URI) continue;
    add({
      uri: card.uri,
      kind: 'playlist',
      name: card.name,
      detail: playlistDetail(card),
      imageUrl: card.image_url,
      playlist: card,
    });
  }
  for (const card of saved?.albums ?? []) {
    const { uri, name, artists, cover_url: imageUrl } = card;
    const detail = albumDetail(card, { isMixed: true });
    add({ uri, kind: 'album', name, detail, imageUrl, artists });
  }
  return things;
}

/**
 * What to go on with: what the account played from last, and after that what it keeps, for those who
 * are new here. Search results and temporary radio stations are left out.
 */
export function recentThings(sources: RecentSources, most: number): RecentThing[] {
  const { contexts, selfUri } = sources;
  const inLibrary = known(sources);
  const found = new Map<string, RecentThing>();
  for (const context of [...contexts].sort((a, b) => b.last_seen_ms - a.last_seen_ms)) {
    const uri = libraryUri(context.context_uri, selfUri);
    if (found.has(uri)) continue;
    if (uri === LIKED_SONGS_URI) {
      found.set(uri, { uri, kind: 'liked', name: 'Liked Songs', detail: 'Your songs', imageUrl: null });
    } else if (uri === DJ_URI) {
      found.set(uri, { uri, kind: 'dj', name: 'DJ', detail: 'Picks songs for you', imageUrl: null });
    } else {
      const kind = thingKeyOf(uri);
      const kept = inLibrary.get(uri);
      if (!kind || kind === 'radio' || kind === 'show' || !(kept?.name || context.context_name)) continue;
      found.set(uri, {
        uri,
        kind,
        name: context.context_name,
        detail: KINDS[kind],
        ...kept,
        imageUrl: kept?.imageUrl ?? context.image_url ?? null,
      });
    }
  }
  for (const [uri, thing] of inLibrary) {
    if (!found.has(uri)) found.set(uri, thing);
  }
  return [...found.values()].slice(0, most);
}
