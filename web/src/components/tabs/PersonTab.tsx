import { useMemo, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { FriendPage, type FriendTab } from '@/components/friend/FriendPage';
import {
  buildPeople,
  findPerson,
  isPlaying,
  sameUser,
  unknownPerson,
} from '@/components/friend/people';
import { LoadError } from '@/components/friend/parts';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { glimpseOf } from '@/components/library/glimpse';
import { ThingPage, ThingTopSkeleton } from '@/components/library/ThingTop';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { useCoverAccent } from '@/lib/extractColor';
import { buildApiUrl, isProfileList, PROFILES_URL } from '@/lib/pageRequests';
import type { AvatarMap, LiveSnapshot, PublicProfile, StoredProfile } from '@/types/api';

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
export function PersonTab({
  uri,
  refreshTick,
  avatarMap,
  liveSnapshot,
  selfUri,
  ...page
}: PersonTabProps) {
  const [tab, setTab] = useState<FriendTab>('overview');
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
  const known = findPerson(people, uri);
  const remote = useScopedResource({
    owner: uri,
    url: buildApiUrl('/api/profiles/public', { uri }),
    enabled: !profiles.loading && !known?.profile && uri.startsWith('spotify:user:'),
    refreshTick: 0,
    isValid: isPublicProfile,
  });
  const hint = !known && uri.startsWith('spotify:user:') ? glimpseOf(uri) : null;
  const base = known ?? {
    ...unknownPerson(uri),
    ...hint,
    isSelf: sameUser(uri, selfUri),
    imageUrl: hint?.imageUrl ?? null,
  };
  const profile = remote.data;
  const person =
    !base.profile && profile && sameUser(profile.user_uri, uri)
      ? {
          ...base,
          profile,
          publicOnly: true,
          name: profile.user_name || base.name,
          imageUrl: profile.image_url ?? base.imageUrl,
          color: profile.color ?? base.color,
        }
      : base;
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
      style={{
        background: `linear-gradient(180deg, ${portrait.wash} 0px, ${portrait.washMid} 155px, transparent 380px)`,
      }}
    >
      <ThingPage>
        {!person.profile && remote.failed && (
          <LoadError what="this Spotify profile" onRetry={remote.retry} />
        )}
        <FriendPage
          person={person}
          self={self}
          tab={tab}
          onTabChange={setTab}
          personPalette={portrait}
          heroPalette={palette}
          refreshTick={refreshTick}
          avatarMap={avatarMap}
          {...page}
        />
      </ThingPage>
    </motion.div>
  );
}
