import { useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { Headphones, History } from 'lucide-react';
import { isPlaying, type FriendPerson } from '@/components/friend/people';
import { UserAvatar } from '@/components/UserAvatar';
import { SPRING_SNAPPY } from '@/components/ui/motion';
import { useListenAlongState } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';

const PORTRAIT_CLASS =
  'tactile-press group relative flex w-[76px] shrink-0 cursor-pointer flex-col items-center gap-2 rounded-[10px] px-1.5 pt-1.5 pb-2.5 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-focus)]';

function PortraitLabel({ active, children }: { active: boolean; children: string }) {
  return (
    <span
      className={cn(
        'w-full truncate text-[12px] font-medium leading-tight transition-colors',
        active ? 'text-white' : 'text-[var(--ink-secondary)] group-hover:text-white',
      )}
    >
      {children}
    </span>
  );
}

function ActiveMarker({ color }: { color: string }) {
  return (
    <motion.span
      layoutId="active-friend-tab"
      transition={SPRING_SNAPPY}
      style={{ backgroundColor: color }}
      className="absolute inset-x-3 bottom-0 h-[2.5px] rounded-full"
    />
  );
}

function FriendPortrait({
  person,
  active,
  onSelect,
}: {
  person: FriendPerson;
  active: boolean;
  onSelect: () => void;
}) {
  const playing = isPlaying(person);
  const listenAlong = useListenAlongState();
  const following = !person.isSelf && listenAlong.isFollowing(person.uri);
  const accentImageUrl =
    playing || active || following
      ? (playing ? person.live?.cover_url : null) ?? person.imageUrl
      : null;
  const palette = useCoverAccent(accentImageUrl, person.uri, person.color);
  const label = person.isSelf ? 'You' : person.name;
  const status = playing ? `playing ${person.live?.track_name}` : 'not playing';

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? 'page' : undefined}
      aria-label={`${label}, ${status}${following ? ', listening along' : ''}`}
      title={playing ? `${label} · ${person.live?.track_name}` : label}
      data-active={active || undefined}
      className={cn(PORTRAIT_CLASS, !active && 'hover:bg-white/[0.04]')}
    >
      <span className="relative flex">
        <UserAvatar
          name={person.name}
          imageUrl={person.imageUrl}
          size="lg"
          isLive={playing}
          isSelf={person.isSelf}
          ringColor={playing ? palette.accent : undefined}
          className={cn(
            'transition-opacity duration-200',
            !active && !playing && 'opacity-75 group-hover:opacity-100',
          )}
        />
        {following && (
          <span
            className="absolute -right-1 -bottom-1 inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#09090b] ring-1 ring-white/15"
            style={{ color: palette.accent }}
          >
            <Headphones className="h-2.5 w-2.5" aria-hidden="true" />
          </span>
        )}
      </span>
      <PortraitLabel active={active}>{label}</PortraitLabel>
      {active && <ActiveMarker color={palette.accent} />}
    </button>
  );
}

export interface FriendSwitcherProps {
  people: FriendPerson[];
  activeUri: string | null;
  activityActive: boolean;
  onSelectFriend: (userUri: string) => void;
  onSelectActivity: () => void;
}

export function FriendSwitcher({
  people,
  activeUri,
  activityActive,
  onSelectFriend,
  onSelectActivity,
}: FriendSwitcherProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  // Bring the selected person into view without moving the page itself.
  useEffect(() => {
    const scroller = scrollerRef.current;
    const active = scroller?.querySelector<HTMLElement>('[data-active]');
    if (!scroller || !active) return;
    const box = scroller.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left >= box.left && item.right <= box.right) return;
    scroller.scrollLeft += item.left - box.left - (box.width - item.width) / 2;
  }, [activeUri, activityActive]);

  return (
    <nav aria-label="Friends" className="relative z-10 w-full px-4 pt-4 pb-1 sm:px-6 lg:px-8">
      <div
        ref={scrollerRef}
        className="flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <button
          type="button"
          onClick={onSelectActivity}
          aria-current={activityActive ? 'page' : undefined}
          title="Profile changes across all your friends"
          data-active={activityActive || undefined}
          className={cn(PORTRAIT_CLASS, !activityActive && 'hover:bg-white/[0.04]')}
        >
          <span
            className={cn(
              'inline-flex h-11 w-11 items-center justify-center rounded-full ring-1 transition-colors duration-200',
              activityActive
                ? 'bg-white text-[#050507] ring-white'
                : 'bg-white/[0.06] text-[var(--ink-secondary)] ring-white/[0.12] group-hover:bg-white/[0.1] group-hover:text-white',
            )}
          >
            <History className="h-[18px] w-[18px]" aria-hidden="true" />
          </span>
          <PortraitLabel active={activityActive}>Activity</PortraitLabel>
          {activityActive && <ActiveMarker color="#ffffff" />}
        </button>

        <span className="mx-1.5 h-10 w-px shrink-0 bg-white/[0.1]" aria-hidden="true" />

        {people.map((person) => (
          <FriendPortrait
            key={person.uri}
            person={person}
            active={!activityActive && person.uri === activeUri}
            onSelect={() => onSelectFriend(person.uri)}
          />
        ))}
      </div>
    </nav>
  );
}
