import { useMemo, type ReactNode } from 'react';
import { ArrowLeftRight, ArrowRight } from 'lucide-react';
import { EventsTimeline } from '@/components/friend/EventsTimeline';
import { formatPeriod } from '@/components/friend/friendStats';
import { LoadError, SectionHeading, SkeletonRows } from '@/components/friend/parts';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { lookupAvatar, UserAvatar } from '@/components/UserAvatar';
import { buildApiUrl, isArrayOf } from '@/lib/pageRequests';
import { cn } from '@/lib/utils';
import type {
  AvatarMap,
  CircleConnection,
  ProfileEvent,
  SocialNetworkSummary,
} from '@/types/api';

const isEventList = isArrayOf<ProfileEvent>;

function isNetworkSummary(value: unknown): value is SocialNetworkSummary {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as SocialNetworkSummary).connections)
  );
}

/** One line per pair: a mutual follow is reported from both sides. Mutuals come first. */
function listConnections(network: SocialNetworkSummary | null): CircleConnection[] {
  const seen = new Set<string>();
  const connections = (network?.connections ?? []).filter((connection) => {
    if (!connection.is_mutual) return true;
    const key = [connection.from_uri, connection.to_uri].sort().join('::');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return connections.sort(
    (a, b) =>
      Number(b.is_mutual) - Number(a.is_mutual) || a.from_name.localeCompare(b.from_name),
  );
}

export interface CircleActivityProps {
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  timeControl?: ReactNode;
  onOpenFriend: (userUri: string) => void;
}

/** Profile changes and who follows whom, across everyone rather than for one person. */
export function CircleActivity({
  days,
  refreshTick,
  avatarMap,
  timeControl,
  onOpenFriend,
}: CircleActivityProps) {
  const changes = useScopedResource({
    owner: 'circle',
    url: buildApiUrl('/api/changes', { days, limit: 100 }),
    days,
    refreshTick,
    isValid: isEventList,
  });
  const network = useScopedResource({
    owner: 'circle',
    url: buildApiUrl('/api/social/network', { days }),
    days,
    refreshTick,
    isValid: isNetworkSummary,
  });
  const connections = useMemo(() => listConnections(network.data), [network.data]);

  return (
    <div className="w-full px-6 pt-6 pb-10 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-b border-white/[0.07] pb-5">
        <div className="min-w-0">
          <h1 className="text-[24px] font-bold tracking-[-0.03em] text-white">Activity</h1>
          <p className="mt-1 text-[14px] text-[var(--ink-secondary)]">
            New followers, playlists, artists and names across your friends
          </p>
        </div>
        {timeControl}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-x-12 gap-y-9 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="min-w-0">
          <SectionHeading title="Changes" detail={changes.data && formatPeriod(changes.dataDays)} />
          <div
            aria-busy={changes.stale}
            className={cn('mt-3 transition-opacity duration-200', changes.stale && 'opacity-60')}
          >
            {changes.failed ? (
              <LoadError what="recent changes" onRetry={changes.retry} />
            ) : changes.loading ? (
              <SkeletonRows count={6} cover={false} />
            ) : (
              <EventsTimeline
                events={changes.data ?? []}
                avatarMap={avatarMap}
                onOpenFriend={onOpenFriend}
                emptyMessage={`No profile changes noticed ${formatPeriod(changes.dataDays)}.`}
              />
            )}
          </div>
        </section>

        {connections.length > 0 && (
          <section className="min-w-0">
            <SectionHeading title="Who follows whom" />
            <ul className="mt-3">
              {connections.map((connection) => (
                <li
                  key={`${connection.from_uri}-${connection.to_uri}`}
                  className="grid min-h-11 grid-cols-[minmax(0,10rem)_auto_minmax(0,1fr)] items-center gap-3"
                >
                  <PersonLink
                    uri={connection.from_uri}
                    name={connection.from_name}
                    imageUrl={
                      connection.from_image_url ??
                      lookupAvatar(avatarMap, connection.from_uri, connection.from_name)
                    }
                    onOpenFriend={onOpenFriend}
                  />
                  <span
                    title={connection.is_mutual ? 'Follow each other' : 'Follows'}
                    className={cn(
                      connection.is_mutual
                        ? 'text-[var(--accent-blue)]'
                        : 'text-[var(--ink-secondary)]',
                    )}
                  >
                    {connection.is_mutual ? (
                      <ArrowLeftRight aria-hidden="true" className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                    <span className="sr-only">
                      {connection.is_mutual ? 'and vice versa follow' : 'follows'}
                    </span>
                  </span>
                  <PersonLink
                    uri={connection.to_uri}
                    name={connection.to_name}
                    imageUrl={
                      connection.to_image_url ??
                      lookupAvatar(avatarMap, connection.to_uri, connection.to_name)
                    }
                    onOpenFriend={onOpenFriend}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function PersonLink({
  uri,
  name,
  imageUrl,
  onOpenFriend,
}: {
  uri: string;
  name: string;
  imageUrl: string | null;
  onOpenFriend: (userUri: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpenFriend(uri)}
      title={`Open ${name}`}
      className="tactile-press inline-flex min-h-10 max-w-full cursor-pointer items-center gap-2 justify-self-start text-[14px] font-medium text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] sm:min-h-8"
    >
      <UserAvatar name={name} imageUrl={imageUrl} size="sm" disableCrossfade />
      <span className="truncate">{name}</span>
    </button>
  );
}
