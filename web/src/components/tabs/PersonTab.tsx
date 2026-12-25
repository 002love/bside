import { useMemo, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { FriendPage, type FriendTab } from '@/components/friend/FriendPage';
import { buildPeople, findPerson, isPlaying, unknownPerson } from '@/components/friend/people';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { ThingPage, ThingTopSkeleton } from '@/components/library/ThingTop';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useCoverAccent } from '@/lib/extractColor';
import { isProfileList, PROFILES_URL } from '@/lib/pageRequests';
import type { AvatarMap, LiveSnapshot, StoredProfile } from '@/types/api';

export interface PersonTabProps {
  uri: string;
  days: number | null;
  /** The period, at the end of the row with the pages about the person. */
  timeControl?: ReactNode;
  refreshTick: number;
  avatarMap: AvatarMap;
  liveSnapshot: LiveSnapshot | null;
  selfUri: string | null;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
  onOpenHistory?: (userUri: string) => void;
}

const NO_PROFILES: StoredProfile[] = [];

const APPEAR = {
  initial: { opacity: 0, y: 8 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
  },
};

/** Remembered while bside is open: whoever compares two friends wants the same page of both. */
let lastTab: FriendTab = 'listening';

/** The page of one person. */
export function PersonTab({
  uri,
  refreshTick,
  avatarMap,
  liveSnapshot,
  selfUri,
  ...page
}: PersonTabProps) {
  const [tab, setTab] = useState<FriendTab>(lastTab);
  const profiles = useScopedResource({
    owner: 'circle',
    url: PROFILES_URL,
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
  const person = findPerson(people, uri) ?? (profiles.loading ? null : unknownPerson(uri));
  const palette = useCoverAccent(
    (person && isPlaying(person) ? person.live?.cover_url : null) ?? person?.imageUrl,
    person?.uri,
    person?.color,
  );
  if (!person) {
    return (
      <ThingPage>
        <ThingTopSkeleton songs={6} />
      </ThingPage>
    );
  }
  const self = people.find((other) => other.isSelf) ?? null;
  const handleTabChange = (next: FriendTab) => {
    lastTab = next;
    setTab(next);
  };
  return (
    <motion.div key={person.uri} {...APPEAR}>
      <ThingPage>
        <FriendPage
          person={person}
          self={self}
          tab={tab}
          onTabChange={handleTabChange}
          heroPalette={palette}
          refreshTick={refreshTick}
          avatarMap={avatarMap}
          {...page}
        />
      </ThingPage>
    </motion.div>
  );
}
