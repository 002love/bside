import { useState } from 'react';
import { Face } from '@/components/library/Faces';
import { useLibraryNav } from '@/components/library/LibraryNav';
import type { Fan } from '@/components/library/peopleNow';
import { Section, TextButton } from '@/components/library/Section';
import { useLiveColor } from '@/components/library/useLiveColor';
import { playCount } from '@/components/library/words';

const FEW = 5;

function FanRow({ fan, onOpen }: { fan: Fan; onOpen: (uri: string) => void }) {
  const color = useLiveColor(fan.live);
  const song = fan.topSong ? `Mostly ${fan.topSong.name}` : fan.live?.track_name;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(fan.uri)}
        className="-mx-3 flex h-[58px] w-[calc(100%+24px)] cursor-pointer items-center gap-3.5 rounded-[8px] px-3 text-left text-[14px] text-white hover:bg-white/[0.055] focus-visible:bg-white/[0.055] focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none"
      >
        <Face name={fan.name} imageUrl={fan.imageUrl} live={fan.live} className="h-10 w-10" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate">{fan.name}</span>
            {color && (
              <span className="shrink-0 text-[13px]" style={{ color }}>
                playing now
              </span>
            )}
          </span>
          {song && (
            <span className="block truncate text-[13px] text-[var(--ink-secondary)]">{song}</span>
          )}
        </span>
        {fan.plays > 0 && (
          <span className="shrink-0 text-[13px] text-[var(--ink-secondary)] tabular-nums">
            {playCount(fan.plays)}
          </span>
        )}
      </button>
    </li>
  );
}

/** Friends who listen to an artist or an album, and what they play most of it. */
export function FansSection({ fans, className }: { fans: readonly Fan[]; className?: string }) {
  const { open } = useLibraryNav();
  const [isOpen, setIsOpen] = useState(false);
  const hasMore = fans.length > FEW;
  return (
    <Section
      title="Your friends"
      className={className}
      action={
        hasMore && (
          <TextButton onClick={() => setIsOpen((was) => !was)}>
            {isOpen ? 'Show less' : 'Show all'}
          </TextButton>
        )
      }
    >
      <ul>
        {(isOpen ? fans : fans.slice(0, FEW)).map((fan) => (
          <FanRow key={fan.uri} fan={fan} onOpen={open} />
        ))}
      </ul>
    </Section>
  );
}
