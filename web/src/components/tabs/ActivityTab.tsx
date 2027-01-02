import { useMemo } from 'react';
import { formatPeriod } from '@/components/friend/friendStats';
import { LIST_ROW_CLASS, LoadError, SkeletonRows } from '@/components/friend/parts';
import { useScopedResource } from '@/components/friend/useScopedResource';
import { ChangesList } from '@/components/friends/ChangesList';
import { groupFollows } from '@/components/friends/follows';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useAvatarMap, useLibraryRefreshTick } from '@/components/library/libraryContexts';
import { Section } from '@/components/library/Section';
import { lookupAvatar, UserAvatar } from '@/components/UserAvatar';
import { buildApiUrl, isArrayOf } from '@/lib/pageRequests';
import { cn } from '@/lib/utils';
import type { ProfileEvent, SocialNetworkSummary } from '@/types/api';

const isEventList = isArrayOf<ProfileEvent>;

function isNetworkSummary(value: unknown): value is SocialNetworkSummary {
  return Array.isArray((value as SocialNetworkSummary | null)?.connections);
}

/** What changed on the profiles of all friends, and who follows whom among them. */
export function ActivityTab({ days }: { days: number | null }) {
  const { selfUri, open } = useLibraryNav();
  const refreshTick = useLibraryRefreshTick();
  const avatarMap = useAvatarMap();
  const changes = useScopedResource({
    owner: 'circle',
    url: buildApiUrl('/api/changes', { days, limit: 200 }),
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
  const people = useMemo(
    () => groupFollows(network.data?.connections ?? [], selfUri),
    [network.data, selfUri],
  );

  return (
    <div className="grid grid-cols-1 gap-x-12 gap-y-10 px-6 pb-12 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:px-8">
      <Section title="Changes">
        <div
          aria-busy={changes.stale}
          className={cn('transition-opacity duration-200', changes.stale && 'opacity-60')}
        >
          {changes.failed ? (
            <LoadError what="recent changes" onRetry={changes.retry} />
          ) : changes.loading ? (
            <SkeletonRows count={6} />
          ) : (
            <ChangesList
              events={changes.data ?? []}
              avatarMap={avatarMap}
              onOpenFriend={open}
              emptyMessage={`New followers, playlists and names of your friends show up here. Nothing changed ${formatPeriod(changes.dataDays)}.`}
            />
          )}
        </div>
      </Section>

      {people.length > 0 && (
        <Section title="Who follows whom">
          <ul>
            {people.map(({ uri, name, imageUrl, line }) => (
              <li key={uri} className={cn(LIST_ROW_CLASS, 'relative items-start py-2')}>
                <UserAvatar
                  name={name}
                  imageUrl={imageUrl ?? lookupAvatar(avatarMap, uri, name)}
                  size="lg"
                  disableCrossfade
                  className="h-10 w-10"
                />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => open(uri)}
                    title={`Open ${name}`}
                    className="block max-w-full cursor-pointer truncate text-left text-[14px] font-medium text-white after:absolute after:inset-0 after:rounded-[8px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--border-focus)]"
                  >
                    {name}
                  </button>
                  <p className="text-[13px] leading-[19px] text-[var(--ink-secondary)]">{line}</p>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
