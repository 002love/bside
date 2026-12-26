import { AvatarPicture } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { BlendPerson } from '@/types/library';

/** More faces than this cannot be told apart on a turning label. */
const MOST = 4;

/** The label of a blend's record: the people it is made of, each with a part of it. */
export function BlendLabel({ people }: { people: readonly BlendPerson[] }) {
  const shown = people.slice(0, MOST);
  const [first, second] = shown;
  // The cover hides the left half of a resting record. Two people each get two corners across from
  // each other, so both are on the half that shows.
  const corners = shown.length === 2 ? [second, first, first, second] : shown;
  return (
    <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-[1.5px] bg-[#0d0d11]">
      {corners.map((person, index) => (
        <span
          key={index}
          className={cn(
            'relative overflow-hidden',
            // Of three, the first has a half.
            shown.length === 3 && index === 0 && 'row-span-2',
            shown.length === 1 && 'col-span-2 row-span-2',
          )}
        >
          <AvatarPicture
            name={person.name}
            imageUrl={person.image_url}
            textClassName={shown.length > 1 ? 'text-[13px]' : 'text-[17px]'}
          />
        </span>
      ))}
    </div>
  );
}
