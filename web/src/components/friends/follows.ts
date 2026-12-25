import { listNames } from '@/components/friends/changes';
import type { CircleConnection } from '@/types/api';

/** Whom one of the friends follows among the others, and who follows them. */
export interface PersonFollows {
  uri: string;
  name: string;
  imageUrl: string | null;
  line: string;
}

/** One entry per person instead of one per pair, the best connected first. */
export function groupFollows(
  connections: readonly CircleConnection[],
  selfUri: string | null,
): PersonFollows[] {
  interface Person {
    uri: string;
    name: string;
    imageUrl: string | null;
    mutual: Set<string>;
    follows: Set<string>;
    followers: Set<string>;
  }
  const people = new Map<string, Person>();
  const personOf = (uri: string, name: string, imageUrl: string | null): Person => {
    const known = people.get(uri);
    if (known) {
      known.imageUrl ??= imageUrl;
      return known;
    }
    const person: Person = {
      uri,
      name: uri === selfUri ? 'You' : name,
      imageUrl,
      mutual: new Set(),
      follows: new Set(),
      followers: new Set(),
    };
    people.set(uri, person);
    return person;
  };
  for (const connection of connections) {
    const from = personOf(connection.from_uri, connection.from_name, connection.from_image_url);
    const to = personOf(connection.to_uri, connection.to_name, connection.to_image_url);
    if (connection.is_mutual) {
      from.mutual.add(to.name);
      to.mutual.add(from.name);
    } else {
      from.follows.add(to.name);
      to.followers.add(from.name);
    }
  }
  const named = (names: Set<string>) =>
    listNames([...names].map((name) => (name === 'You' ? 'you' : name)).sort());
  return [...people.values()]
    .sort(
      (a, b) =>
        b.mutual.size - a.mutual.size ||
        b.follows.size + b.followers.size - a.follows.size - a.followers.size ||
        a.name.localeCompare(b.name),
    )
    .map(({ uri, name, imageUrl, mutual, follows, followers }) => ({
      uri,
      name,
      imageUrl,
      line: [
        mutual.size > 0 && `Mutual with ${named(mutual)}`,
        follows.size > 0 && `${uri === selfUri ? 'Follow' : 'Follows'} ${named(follows)}`,
        followers.size > 0 && `Followed by ${named(followers)}`,
      ]
        .filter(Boolean)
        .join(' · '),
    }));
}
