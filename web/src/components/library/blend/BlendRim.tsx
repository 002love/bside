import { useMemo } from 'react';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import type { Fan } from '@/components/library/peopleNow';
import { RimFaces } from '@/components/library/Sleeve';
import { useSteadyList } from '@/hooks/useSteady';
import type { BlendPerson } from '@/types/library';

const uriOf = (fan: Fan) => fan.uri;

/** Everybody a blend is made of, on the rim of its record. Whoever plays it right now has a ring. */
export function BlendRim({ uri, people }: { uri: string; people: readonly BlendPerson[] }) {
  const { open, selfUri } = useLibraryNav();
  const { liveFriends, avatarMap } = useLibraryPeople();
  const faces = useMemo(
    () =>
      people.map((person): Fan => ({
        uri: person.uri,
        name: person.uri === selfUri ? 'you' : person.name,
        imageUrl: person.image_url ?? avatarMap[person.uri]?.imageUrl ?? null,
        plays: 0,
        topSong: null,
        live:
          liveFriends.find(
            (friend) => friend.user_uri === person.uri && friend.context_uri === uri,
          ) ?? null,
      })),
    [people, liveFriends, uri, selfUri, avatarMap],
  );
  return (
    <RimFaces fans={useSteadyList(faces, uriOf)} onOpen={open} label="In this blend" showMore />
  );
}
