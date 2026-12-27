import { placesOfFriend, placesOfRecord, type SongPlaces } from '@/lib/songPlaces';
import type {
  AvatarMap,
  LiveFriendItem,
  LiveSnapshot,
  OverviewResponse,
  PublicProfile,
  StoredProfile,
} from '@/types/api';

/** One person on the friend page, merged from every source that knows about them. */
export interface FriendPerson {
  uri: string;
  name: string;
  imageUrl: string | null;
  /** Spotify's own profile color, used when there is no picture to take one from. */
  color: number | null;
  isSelf: boolean;
  /** Their entry in the live snapshot, playing or not. */
  live: LiveFriendItem | null;
  /** Their synced public profile. People without one still get a page. */
  profile: PublicProfile | null;
  /** Loaded for this visit only, without syncing history or social changes. */
  publicOnly?: boolean;
}

export function sameUser(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b) && a!.trim().toLowerCase() === b!.trim().toLowerCase();
}

export interface PeopleSources {
  profiles: StoredProfile[];
  avatarMap: AvatarMap;
  snapshot: LiveSnapshot | null;
  selfUri: string | null;
}

export function isPlaying(person: FriendPerson): boolean {
  return Boolean(person.live?.playing);
}

function sortRank(person: FriendPerson): number {
  if (person.isSelf) return 2;
  return isPlaying(person) ? 0 : 1;
}

/** Everyone we know of: people playing right now first, then the rest, you last. */
export function buildPeople({
  profiles,
  avatarMap,
  snapshot,
  selfUri,
}: PeopleSources): FriendPerson[] {
  const byUri = new Map<string, FriendPerson>();

  const entryFor = (uri: string): FriendPerson => {
    const key = uri.trim().toLowerCase();
    let person = byUri.get(key);
    if (!person) {
      person = {
        uri,
        name: '',
        imageUrl: null,
        color: null,
        isSelf: sameUser(uri, selfUri),
        live: null,
        profile: null,
      };
      byUri.set(key, person);
    }
    return person;
  };

  for (const profile of profiles) {
    const person = entryFor(profile.user_uri);
    person.profile = profile;
    person.name = profile.user_name;
    person.imageUrl = profile.image_url;
    person.color = profile.color;
    person.isSelf = person.isSelf || Boolean(profile.is_self);
  }
  for (const live of snapshot?.friends ?? []) {
    const person = entryFor(live.user_uri);
    person.live = live;
    person.name = person.name || live.user_name;
    person.imageUrl = person.imageUrl ?? live.user_image_url;
    person.isSelf = person.isSelf || Boolean(live.is_self);
  }
  // The map lists people both by URI and by name; the URI on the entry is what identifies them.
  for (const entry of Object.values(avatarMap)) {
    const person = entryFor(entry.user_uri);
    person.name = person.name || entry.name;
    person.imageUrl = person.imageUrl ?? entry.imageUrl;
    person.isSelf = person.isSelf || Boolean(entry.isSelf);
  }

  for (const person of byUri.values()) {
    person.name = person.name || nameFromUri(person.uri);
  }

  return Array.from(byUri.values()).sort(
    (a, b) =>
      sortRank(a) - sortRank(b) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
      a.uri.localeCompare(b.uri),
  );
}

export function nameFromUri(uri: string): string {
  return uri.split(':').pop()?.trim() || uri;
}

export function findPerson(
  people: readonly FriendPerson[],
  target: string | null | undefined,
): FriendPerson | null {
  if (!target) return null;
  return (
    people.find((p) => sameUser(p.uri, target)) ??
    people.find((p) => sameUser(p.name, target)) ??
    null
  );
}

/** A page for someone we were linked to but know nothing about, instead of showing somebody else. */
export function unknownPerson(uri: string): FriendPerson {
  return {
    uri,
    name: nameFromUri(uri),
    imageUrl: null,
    color: null,
    isSelf: false,
    live: null,
    profile: null,
  };
}

/** What the hero shows: the track playing now, or the last one we saw. */
export interface HeroTrack {
  playing: boolean;
  trackUri: string;
  trackName: string;
  artists: string;
  /** The pages of its artists and its album, as far as they are known. */
  places: SongPlaces;
  albumName: string | null;
  coverUrl: string | null;
  spotifyUrl: string | null;
  durationMs: number | null;
  startedMs: number;
  contextName: string | null;
  contextUri: string | null;
  contextType: string | null;
  contextImageUrl: string | null;
  contextIsPrivate: boolean;
}

export function resolveHeroTrack(
  person: FriendPerson,
  overview: OverviewResponse | null,
): HeroTrack | null {
  const live = person.live;
  if (live?.track_uri || live?.track_name) {
    return {
      playing: live.playing,
      trackUri: live.track_uri,
      trackName: live.track_name,
      artists: live.all_artists,
      places: placesOfFriend(live),
      albumName: live.album_name,
      coverUrl: live.cover_url,
      spotifyUrl: live.spotify_url || null,
      durationMs: live.duration_ms,
      startedMs: live.timestamp_ms,
      contextName: live.context_name,
      contextUri: live.context_uri,
      contextType: live.context_type,
      contextImageUrl: live.context_image_url ?? null,
      contextIsPrivate: live.context_is_private,
    };
  }

  const recent = overview?.recent_listens.find((l) => sameUser(l.user_uri, person.uri));
  if (recent) {
    return {
      playing: false,
      trackUri: recent.track_uri,
      trackName: recent.track_name,
      artists: recent.all_artists || recent.artist_name,
      places: placesOfRecord(recent),
      albumName: recent.album_name,
      coverUrl: recent.cover_url,
      spotifyUrl: recent.spotify_url || null,
      durationMs: recent.duration_ms,
      startedMs: recent.played_at_ms,
      contextName: recent.context_name,
      contextUri: recent.context_uri,
      contextType: recent.context_type,
      contextImageUrl: recent.context_image_url ?? null,
      contextIsPrivate: recent.context_is_private,
    };
  }

  // Not limited to the selected period, so it still answers "last played" for someone quiet.
  const summary = overview?.friends_summary.find((f) => sameUser(f.user_uri, person.uri));
  if (summary?.latest_track_name && summary.last_active_ms > 0) {
    return {
      playing: false,
      trackUri: summary.latest_track_uri,
      trackName: summary.latest_track_name,
      artists: summary.latest_artist_name,
      places: { artists: [], album: null },
      albumName: null,
      coverUrl: summary.latest_cover_url,
      spotifyUrl: summary.latest_spotify_url || null,
      durationMs: null,
      startedMs: summary.last_active_ms,
      contextName: null,
      contextUri: null,
      contextType: null,
      contextImageUrl: null,
      contextIsPrivate: false,
    };
  }

  return null;
}
