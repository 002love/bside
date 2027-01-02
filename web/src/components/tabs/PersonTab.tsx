import { memo, useMemo, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import type { ProfileTab } from '@/hooks/useAppRouter';
import { FriendPage } from '@/components/friend/FriendPage';
import {
  buildPeople,
  findPerson,
  isPlaying,
  sameUser,
  unknownPerson,
  type FriendPerson,
} from '@/components/friend/people';
import { LoadError } from '@/components/friend/parts';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { glimpseOf } from '@/components/library/glimpse';
import { ThingPage, ThingTopSkeleton } from '@/components/library/ThingTop';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useSteadyList } from '@/hooks/useSteady';
import { useCoverAccent } from '@/lib/extractColor';
import { buildApiUrl, isProfileList, PROFILES_URL } from '@/lib/pageRequests';
import type { AvatarMap, LiveSnapshot, PublicProfile, StoredProfile } from '@/types/api';

export interface PersonTabProps {
  uri: string;
  /** The current page of the profile, when controlled by the app router. */
  profileTab?: ProfileTab | null;
  onAllMatches?: () => void;
  onOpenTaste?: (uri: string) => void;
  onProfileTabChange?: (tab: ProfileTab) => void;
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
const personKey = (person: FriendPerson) => person.uri;

const APPEAR = {
  initial: { opacity: 0, y: 8 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
  },
};

function isPublicProfile(value: unknown): value is PublicProfile {
  const profile = value as PublicProfile | null;
  return (
    typeof profile?.user_uri === 'string' &&
    typeof profile.user_name === 'string' &&
    Array.isArray(profile.public_playlists) &&
    Array.isArray(profile.recently_played_artists)
  );
}

/** The page of one person. */
export const PersonTab = memo(function PersonTab({
  uri,
  profileTab,
  onProfileTabChange,
  refreshTick,
  avatarMap,
  liveSnapshot,
  selfUri,
  ...page
}: PersonTabProps) {
  const [tab, setTab] = useState<ProfileTab>('overview');
  const profiles = useScopedResource({
    owner: 'circle',
    url: PROFILES_URL,
    refreshTick,
    isValid: isProfileList,
  });
  const everybody = useMemo(
    () =>
      buildPeople({
        profiles: profiles.data ?? NO_PROFILES,
        avatarMap,
        snapshot: liveSnapshot,
        selfUri,
      }),
    [profiles.data, avatarMap, liveSnapshot, selfUri],
  );
  // Somebody else's next song is no reason to draw this page again.
  const people = useSteadyList(everybody, personKey);
  const known = useMemo(() => findPerson(people, uri), [people, uri]);
  const remote = useScopedResource({
    owner: uri,
    url: buildApiUrl('/api/profiles/public', { uri }),
    enabled: !profiles.loading && !known?.profile && uri.startsWith('spotify:user:'),
    refreshTick: 0,
    isValid: isPublicProfile,
  });
  const hint = !known && uri.startsWith('spotify:user:') ? glimpseOf(uri) : null;
  const profile = remote.data;
  const person = useMemo<FriendPerson>(() => {
    const base = known ?? {
      ...unknownPerson(uri),
      ...hint,
      isSelf: sameUser(uri, selfUri),
      imageUrl: hint?.imageUrl ?? null,
    };
    return !base.profile && profile && sameUser(profile.user_uri, uri)
      ? {
          ...base,
          profile,
          publicOnly: true,
          name: profile.user_name || base.name,
          imageUrl: profile.image_url ?? base.imageUrl,
          color: profile.color ?? base.color,
        }
      : base;
  }, [known, hint, profile, uri, selfUri]);
  const palette = useCoverAccent(
    (isPlaying(person) ? person.live?.cover_url : null) ?? person.imageUrl,
    person.uri,
    person.color,
  );
  const portrait = useCoverAccent(person.imageUrl, person.uri, person.color);
  if (
    !known &&
    !hint &&
    (profiles.loading || (uri.startsWith('spotify:user:') && remote.loading))
  ) {
    return (
      <ThingPage>
        <ThingTopSkeleton songs={6} />
      </ThingPage>
    );
  }
  const self = people.find((other) => other.isSelf) ?? null;
  return (
    <motion.div
      key={person.uri}
      {...APPEAR}
      className="relative isolate"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 -z-10 h-[184px] w-full max-w-[600px] sm:h-[340px]"
        style={{
          background: `radial-gradient(ellipse 85% 68% at 15% 30%, ${portrait.wash}, ${portrait.washMid} 57%, transparent)`,
          maskImage: 'linear-gradient(transparent, rgba(0,0,0,0.78) 18%, black 31%)',
        }}
      />
      <ThingPage>
        {!person.profile && remote.failed && (
          <LoadError what="this Spotify profile" onRetry={remote.retry} />
        )}
        <FriendPage
          person={person}
          self={self}
          tab={profileTab ?? tab}
          onTabChange={profileTab && onProfileTabChange ? onProfileTabChange : setTab}
          personPalette={portrait}
          heroPalette={palette}
          refreshTick={refreshTick}
          avatarMap={avatarMap}
          {...page}
        />
      </ThingPage>
    </motion.div>
  );
});
