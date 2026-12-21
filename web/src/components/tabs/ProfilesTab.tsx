import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { EmptyState } from '@/components/EmptyState';
import { CircleActivity } from '@/components/friend/CircleActivity';
import { FriendPage, type FriendTab } from '@/components/friend/FriendPage';
import { FriendSwitcher } from '@/components/friend/FriendSwitcher';
import { LoadError } from '@/components/friend/parts';
import {
  buildPeople,
  findPerson,
  isPlaying,
  sameUser,
  unknownPerson,
} from '@/components/friend/people';
import { isArrayOf, useScopedResource } from '@/components/friend/useScopedResource';
import { AmbientArtGlow, EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useCoverAccent } from '@/lib/extractColor';
import type { AvatarMap, LiveSnapshot, StoredProfile } from '@/types/api';

export interface ProfilesTabProps {
  days: number | null;
  /** Time range picker for this page, placed at the end of its sub-tab bar. */
  timeControl?: ReactNode;
  refreshTick: number;
  avatarMap: AvatarMap;
  /** Person from the route. Without one, the first friend is shown. */
  focusedFriendUri?: string | null;
  liveSnapshot: LiveSnapshot | null;
  selfUri: string | null;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenHistory?: (userUri: string) => void;
}

const isProfileList = isArrayOf<StoredProfile>;
const NO_PROFILES: StoredProfile[] = [];

const STAGE_MOTION = {
  initial: { opacity: 0, y: 8 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
  },
  exit: {
    opacity: 0,
    transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
  },
};

export function ProfilesTab({
  days,
  timeControl,
  refreshTick,
  avatarMap,
  focusedFriendUri,
  liveSnapshot,
  selfUri,
  onOpenFriend,
  onSelectPlaylist,
  onOpenHistory,
}: ProfilesTabProps) {
  const [showActivity, setShowActivity] = useState(false);
  const [tab, setTab] = useState<FriendTab>('listening');
  const [defaultUri, setDefaultUri] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const profiles = useScopedResource({
    owner: 'circle',
    url: '/api/profiles',
    refreshTick,
    isValid: isProfileList,
  });

  const people = useMemo(
    () =>
      buildPeople({
        profiles: profiles.data ?? NO_PROFILES,
        avatarMap,
        snapshot: liveSnapshot,
        selfUri,
      }),
    [profiles.data, avatarMap, liveSnapshot, selfUri],
  );

  // Without a person in the route the first one is picked once and kept: the list reorders as
  // friends start and stop playing, and that must not swap the page someone is reading.
  const fallback = findPerson(people, defaultUri) ?? people[0] ?? null;
  const fallbackUri = focusedFriendUri ? null : (fallback?.uri ?? null);
  if (defaultUri !== fallbackUri) setDefaultUri(fallbackUri);

  const focused = findPerson(people, focusedFriendUri);
  const person = focusedFriendUri
    ? (focused ?? (profiles.loading ? null : unknownPerson(focusedFriendUri)))
    : fallback;
  const activeUri = person?.uri ?? null;

  const [shownFocus, setShownFocus] = useState(focusedFriendUri);
  if (shownFocus !== focusedFriendUri) {
    setShownFocus(focusedFriendUri);
    setShowActivity(false);
  }

  const handleOpenFriend = useCallback(
    (uri: string) => {
      setShowActivity(false);
      onOpenFriend(uri);
    },
    [onOpenFriend],
  );

  // A new person starts at the top of the page, also when opened from far down the last one.
  const scrolledForRef = useRef(activeUri);
  useEffect(() => {
    if (scrolledForRef.current === activeUri) return;
    const isFirstPerson = scrolledForRef.current == null;
    scrolledForRef.current = activeUri;
    if (!isFirstPerson) rootRef.current?.scrollIntoView({ block: 'start' });
  }, [activeUri]);

  const heroPalette = useCoverAccent(
    (person && isPlaying(person) ? person.live?.cover_url : null) ?? person?.imageUrl,
    person?.uri,
    person?.color,
  );

  const self =
    people.find((p) => (selfUri ? sameUser(p.uri, selfUri) : p.isSelf)) ?? null;

  if (people.length === 0 && !focusedFriendUri) {
    if (profiles.loading) return <PageSkeleton />;
    return (
      <div className="w-full px-6 py-10 lg:px-8">
        {profiles.failed ? (
          <LoadError what="your friends" onRetry={profiles.retry} />
        ) : (
          <EmptyState
            title="No friends here yet"
            description="Friends show up once they play something with listening activity shared, or after their profiles are synced."
            command="bside profiles --refresh"
          />
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative w-full">
      {/* One continuous glow behind the friend switcher and the hero */}
      {!showActivity && person && (
        <AmbientArtGlow
          palette={heroPalette}
          intensity="vivid"
          className="bottom-auto h-[420px]"
        />
      )}

      <FriendSwitcher
        people={people}
        activeUri={activeUri}
        activityActive={showActivity}
        onSelectFriend={handleOpenFriend}
        onSelectActivity={() => setShowActivity(true)}
      />

      <div className="relative z-10">
        <AnimatePresence mode="wait" initial={false}>
          {showActivity ? (
            <motion.div key="activity" {...STAGE_MOTION} className="w-full">
              <CircleActivity
                days={days}
                refreshTick={refreshTick}
                avatarMap={avatarMap}
                timeControl={timeControl}
                onOpenFriend={handleOpenFriend}
              />
            </motion.div>
          ) : person ? (
            <motion.div key={person.uri} {...STAGE_MOTION} className="w-full">
              <FriendPage
                person={person}
                self={self}
                tab={tab}
                onTabChange={setTab}
                heroPalette={heroPalette}
                days={days}
                timeControl={timeControl}
                refreshTick={refreshTick}
                avatarMap={avatarMap}
                onOpenFriend={handleOpenFriend}
                onSelectPlaylist={onSelectPlaylist}
                onOpenHistory={onOpenHistory}
              />
            </motion.div>
          ) : (
            <HeroSkeleton key="loading" />
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function HeroSkeleton() {
  return (
    <div aria-hidden="true" className="px-6 pt-4 pb-7 lg:px-8">
      <div className="flex items-center gap-4">
        <div className="h-14 w-14 rounded-full bg-white/[0.06] sm:h-16 sm:w-16" />
        <div className="space-y-2.5">
          <div className="h-6 w-44 rounded bg-white/[0.07]" />
          <div className="h-3 w-36 rounded bg-white/[0.05]" />
        </div>
      </div>
      <div className="mt-5 h-[72px] w-[72px] rounded-[8px] bg-white/[0.06] sm:h-[88px] sm:w-[88px]" />
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="w-full" aria-busy="true" aria-label="Loading friends">
      <div aria-hidden="true" className="flex items-center gap-1 overflow-hidden px-6 pt-5 pb-3 lg:px-8">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex w-[76px] shrink-0 flex-col items-center gap-2">
            <div className="h-11 w-11 rounded-full bg-white/[0.06]" />
            <div className="h-2.5 w-12 rounded bg-white/[0.05]" />
          </div>
        ))}
      </div>
      <HeroSkeleton />
    </div>
  );
}
