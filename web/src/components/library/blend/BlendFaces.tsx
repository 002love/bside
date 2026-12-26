import { blendReason } from '@/components/library/blend/blendWords';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { BlendedFor } from '@/types/library';

const MOST = 4;

/**
 * The people a song of a blend is there for, in a row. Pressing one opens them, but not with a
 * finger: they are too small for that, and a press on the row plays the song.
 */
export function BlendFaces({
  people,
  className,
}: {
  people: readonly BlendedFor[];
  className?: string;
}) {
  const { open, selfUri } = useLibraryNav();
  if (people.length === 0) return null;
  // Oneself comes first in every row, so that the eye finds the same face at the same place.
  const inOrder = [...people].sort(
    (a, b) => Number(b.uri === selfUri) - Number(a.uri === selfUri),
  );
  return (
    <span
      role="group"
      aria-label={inOrder.map((person) => blendReason(person, selfUri)).join(', ')}
      className={cn('flex shrink-0', className)}
    >
      {inOrder.slice(0, MOST).map((person, index) => (
        // With the keyboard, people are reached from the line at the top of the page.
        <button
          key={person.uri}
          type="button"
          tabIndex={-1}
          title={blendReason(person, selfUri)}
          onClick={() => open(person.uri)}
          className={cn(
            'relative flex cursor-pointer rounded-full bg-[var(--bg-canvas)] shadow-[0_0_0_2px_var(--bg-canvas)] hover:z-10 [@media(hover:none)]:pointer-events-none',
            index > 0 && '-ml-1.5',
          )}
        >
          <UserAvatar
            name={person.name}
            imageUrl={person.image_url}
            size="sm"
            disableCrossfade
            className="[&_*]:pointer-events-none"
          />
        </button>
      ))}
    </span>
  );
}
