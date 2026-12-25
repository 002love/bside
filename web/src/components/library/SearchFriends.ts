import type { AvatarMap, LiveFriendItem } from '@/types/api';

export interface FriendMatch {
  uri: string;
  name: string;
  imageUrl: string | null;
  /** What they play or played last, if that is known. */
  live: LiveFriendItem | null;
  /** The name starts with what was typed, so it is most likely them who is looked for. */
  isStart: boolean;
}

/** Small letters without accents, so that "zoe" finds "Zoë". */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

/** 0 if the name starts with the text, 1 if one of its words does, 2 if it is anywhere, else -1. */
function closeness(name: string, text: string): number {
  if (name.startsWith(text)) return 0;
  if (name.split(/[\s._-]+/).some((word) => word.startsWith(text))) return 1;
  return name.includes(text) ? 2 : -1;
}

/** Friends whose names match, the closest first and among those the ones who play something. */
export function matchFriends(
  typed: string,
  friends: readonly LiveFriendItem[],
  avatarMap: AvatarMap,
): FriendMatch[] {
  const text = plain(typed);
  if (text === '') return [];

  const known = new Map<string, Omit<FriendMatch, 'isStart'>>();
  // The map lists everybody by name as well, and has the account itself.
  for (const [key, person] of Object.entries(avatarMap)) {
    if (key !== person.user_uri || person.isSelf) continue;
    known.set(key, { uri: key, name: person.name, imageUrl: person.imageUrl, live: null });
  }
  for (const friend of friends) {
    known.set(friend.user_uri, {
      uri: friend.user_uri,
      name: friend.user_name,
      imageUrl: friend.user_image_url ?? known.get(friend.user_uri)?.imageUrl ?? null,
      live: friend,
    });
  }

  return [...known.values()]
    .map((person) => ({ person, rank: closeness(plain(person.name), text) }))
    .filter(({ rank }) => rank >= 0)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.person.live?.playing ?? false) - Number(a.person.live?.playing ?? false) ||
        a.person.name.localeCompare(b.person.name),
    )
    .map(({ person, rank }) => ({ ...person, isStart: rank === 0 }));
}
