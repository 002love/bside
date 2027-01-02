import { memo, useMemo, useState } from 'react';
import { Face, FaceStack } from '@/components/library/Faces';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useAvatarMap } from '@/components/library/libraryContexts';
import { songFans, type Fan } from '@/components/library/peopleNow';
import { Section, TextButton } from '@/components/library/Section';
import { useLiveColor } from '@/components/library/useLiveColor';
import { knowSongs, playCount } from '@/components/library/words';
import { cn } from '@/lib/utils';
import type { Song } from '@/types/library';

const FanRow = memo(function FanRow({
  fan,
  onOpen,
}: {
  fan: Fan;
  onOpen: (uri: string) => void;
}) {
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
});

/** Friends who listen to an artist or an album, and what they play most of it. */
export const FansSection = memo(function FansSection({
  fans,
  few = 5,
  isWide = false,
  className,
}: {
  fans: readonly Fan[];
  /** So many are there before one asks for all of them. */
  few?: number;
  /** It has the whole width of a page. */
  isWide?: boolean;
  className?: string;
}) {
  const { open } = useLibraryNav();
  const [isOpen, setIsOpen] = useState(false);
  const hasMore = fans.length > few;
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
      <ul
        className={cn(
          isWide &&
            'grid grid-cols-2 gap-x-12 @min-[1200px]/page:grid-cols-3 @min-[2100px]/page:grid-cols-6',
        )}
      >
        {(isOpen ? fans : fans.slice(0, few)).map((fan) => (
          <FanRow key={fan.uri} fan={fan} onOpen={open} />
        ))}
      </ul>
    </Section>
  );
});

/** For a playlist nobody plays as a whole: friends who play some of its songs, in one line. */
export const SongFansLine = memo(function SongFansLine({
  songs,
}: {
  songs: readonly (Song | null)[];
}) {
  const avatarMap = useAvatarMap();
  const fans = useMemo(() => songFans(songs, avatarMap), [songs, avatarMap]);
  if (fans.length === 0) return null;
  return (
    <div className="flex items-center gap-3 text-[14px] text-[var(--ink-secondary)]">
      <FaceStack faces={fans} limit={4} faceClassName="h-7 w-7" />
      <span className="min-w-0 truncate">{knowSongs(fans.map((fan) => fan.name))}</span>
    </div>
  );
});
