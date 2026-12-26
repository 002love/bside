import { useLibraryNav } from '@/components/library/LibraryNav';
import { PageLink } from '@/components/library/PageLink';
import type { BlendPerson } from '@/types/library';

const MOST = 4;

/** Who a blend is made of, as in `Blend of you and kiki`. */
export function BlendLine({ people }: { people: readonly BlendPerson[] }) {
  const { open, selfUri } = useLibraryNav();
  if (people.length === 0) return <>Blend</>;
  // Nobody is left out for the word that says so.
  const shown = people.length > MOST + 1 ? people.slice(0, MOST) : people;
  const more = people.length - shown.length;
  return (
    <>
      Blend of{' '}
      {shown.map((person, index) => (
        <span key={person.uri}>
          {index > 0 && (index === shown.length - 1 && more === 0 ? ' and ' : ', ')}
          <span className="text-white">
            <PageLink uri={person.uri} onOpen={open}>
              {person.uri === selfUri ? 'you' : person.name}
            </PageLink>
          </span>
        </span>
      ))}
      {more > 0 && ` and ${more} more`}
    </>
  );
}
