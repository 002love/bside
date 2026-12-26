import { useLibraryNav } from '@/components/library/LibraryNav';
import { PageLink } from '@/components/library/PageLink';
import type { BlendPerson } from '@/types/library';

/** Everybody a blend is made of, as in `Blend of you and kiki`. Spotify allows ten. */
export function BlendLine({ people }: { people: readonly BlendPerson[] }) {
  const { open, selfUri } = useLibraryNav();
  if (people.length === 0) return <>Blend</>;
  return (
    <>
      Blend of{' '}
      {people.map((person, index) => (
        <span key={person.uri}>
          {index > 0 && (index === people.length - 1 ? ' and ' : ', ')}
          <span className="text-white">
            <PageLink uri={person.uri} onOpen={open}>
              {person.uri === selfUri ? 'you' : person.name}
            </PageLink>
          </span>
        </span>
      ))}
    </>
  );
}
