import { useState } from 'react';
import { BlendStories } from '@/components/library/blend/BlendStories';
import { storiesLabel } from '@/components/library/blend/blendWords';
import { UserAvatar } from '@/components/UserAvatar';
import type { Blend } from '@/types/library';

const MOST = 5;

/** The faces of a blend and how well they match. A press shows what Spotify tells about it. */
export function BlendTaste({ blend, onPlay }: { blend: Blend; onPlay: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const label = storiesLabel(blend);
  if (!label) return null;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setIsOpen(true)}
        className="group/taste tactile-press mt-4 flex min-h-10 cursor-pointer items-center gap-3 rounded-[4px] text-[16px] font-semibold text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none"
      >
        <span className="flex">
          {blend.people.slice(0, MOST).map((person, index) => (
            <span
              key={person.uri}
              className={`flex rounded-full bg-[var(--bg-canvas)] shadow-[0_0_0_2px_var(--bg-canvas)] ${index > 0 ? '-ml-2' : ''}`}
            >
              <UserAvatar name={person.name} imageUrl={person.image_url} size="md" />
            </span>
          ))}
        </span>
        <span className="underline-offset-4 group-hover/taste:underline">{label}</span>
      </button>
      <BlendStories blend={blend} open={isOpen} onOpenChange={setIsOpen} onPlay={onPlay} />
    </>
  );
}
