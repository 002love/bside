import { EventsTimeline } from '@/components/friend/EventsTimeline';
import { formatPeriod } from '@/components/friend/friendStats';
import { LoadError, SectionHeading, SkeletonRows } from '@/components/friend/parts';
import { sameUser, type FriendPerson } from '@/components/friend/people';
import type { ResourceView } from '@/components/friend/useScopedResource';
import {
  SocialConnectionsSection,
  type SocialSubTab,
} from '@/components/SocialConnectionsSection';
import { cn } from '@/lib/utils';
import type { AvatarMap, ProfileEvent } from '@/types/api';

export interface FriendConnectionsProps {
  person: FriendPerson;
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  requestedSubTab: { tab: SocialSubTab; seq: number } | null;
  changes: ResourceView<ProfileEvent[]> & { retry: () => void };
  onOpenFriend: (userUri: string) => void;
}

export function FriendConnections({
  person,
  days,
  refreshTick,
  avatarMap,
  requestedSubTab,
  changes,
  onOpenFriend,
}: FriendConnectionsProps) {
  const events = (changes.data ?? []).filter((e) => sameUser(e.user_uri, person.uri));

  return (
    <div className="space-y-9">
      <SocialConnectionsSection
        userUri={person.uri}
        userName={person.name}
        days={days}
        refreshTick={refreshTick}
        avatarMap={avatarMap}
        requestedSubTab={requestedSubTab}
        onSelectFriend={onOpenFriend}
      />

      <section className="border-t border-white/[0.07] pt-7">
        <SectionHeading
          title="Profile changes"
          detail={changes.data && formatPeriod(changes.dataDays)}
        />
        <div
          aria-busy={changes.stale}
          className={cn('mt-3 transition-opacity duration-200', changes.stale && 'opacity-60')}
        >
          {changes.failed ? (
            <LoadError what="profile changes" onRetry={changes.retry} />
          ) : changes.loading ? (
            <SkeletonRows count={3} cover={false} />
          ) : (
            <EventsTimeline
              events={events}
              emptyMessage={`No profile changes noticed ${formatPeriod(changes.dataDays)}.`}
            />
          )}
        </div>
      </section>
    </div>
  );
}
