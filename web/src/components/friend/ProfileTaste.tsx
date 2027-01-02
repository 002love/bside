import { memo, useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { lookupAvatar, UserAvatar } from '@/components/UserAvatar';
import { buildApiUrl, isOverlapReport, overlapUrl } from '@/lib/pageRequests';
import { cn } from '@/lib/utils';
import type { AvatarMap, FriendPairOverlap } from '@/types/api';
import { findFriendPair, formatPeriod } from './friendStats';
import { EmptyNote, LoadError, SectionHeading, SkeletonRows, TEXT_BUTTON_CLASS } from './parts';
import { sameUser, type FriendPerson } from './people';
import { ProfileGenres } from './ProfileGenres';
import { TasteComparison } from './TasteComparison';
import { useScopedResource } from './useScopedResource';

interface ProfileTasteProps {
  person: FriendPerson;
  self: FriendPerson | null;
  days: number | null;
  refreshTick: number;
  avatarMap: AvatarMap;
  accent: string;
  onAllMatches?: () => void;
  onOpenTaste: (uri: string) => void;
}

function identity(person: FriendPerson) {
  return {
    uri: person.uri,
    names: [person.name, person.live?.user_name, person.profile?.user_name],
  };
}

/** A friend's report has both listeners so it contains the comparison and their full genre list. */
export const ProfileTaste = memo(function ProfileTaste({
  person,
  self,
  days,
  refreshTick,
  avatarMap,
  accent,
  onAllMatches,
  onOpenTaste,
}: ProfileTasteProps) {
  const other = person.isSelf ? null : self;
  const report = useScopedResource({
    owner: person.uri,
    url: other
      ? overlapUrl(`${other.uri},${person.uri}`, days)
      : buildApiUrl('/api/overlap', { users: person.uri, days, compact: 1 }),
    days,
    refreshTick,
    isValid: isOverlapReport,
  });
  const pairs = report.data?.friend_pairs;
  const match = useMemo(
    () => (other && pairs ? findFriendPair(pairs, identity(other), identity(person)) : null),
    [other, pairs, person],
  );
  const allMatches = onAllMatches && (
    <button type="button" className={cn(TEXT_BUTTON_CLASS, 'shrink-0')} onClick={onAllMatches}>
      All matches <ArrowRight className="size-4" aria-hidden="true" />
    </button>
  );

  return (
    <div className="space-y-8">
      {report.failed ? (
        <LoadError what="taste" onRetry={report.retry} />
      ) : !report.data ? (
        <SkeletonRows count={4} cover={false} />
      ) : (
        <div
          aria-busy={report.stale}
          className={cn(
            'grid items-start gap-8 transition-opacity aria-busy:opacity-60',
            other && '@min-[940px]/page:grid-cols-[1.24fr_1fr] @min-[940px]/page:gap-14',
          )}
        >
          {other && (
            <section className="min-w-0 space-y-4">
              <SectionHeading title="Taste match" action={allMatches} />
              {match ? (
                <TasteComparison
                  pair={match.pair}
                  avatarA={match.selfSide === 'a' ? other.imageUrl : person.imageUrl}
                  avatarB={match.selfSide === 'a' ? person.imageUrl : other.imageUrl}
                />
              ) : (
                <EmptyNote>
                  You both need recorded plays {formatPeriod(report.dataDays)} to compare tastes.
                </EmptyNote>
              )}
            </section>
          )}
          <ProfileGenres person={person} map={report.data.genre_map} accent={accent} />
        </div>
      )}
      {person.isSelf && (
        <section>
          <SectionHeading title="Closest matches" action={allMatches} />
          <ClosestMatches
            person={person}
            days={days}
            refreshTick={refreshTick}
            avatarMap={avatarMap}
            onOpenTaste={onOpenTaste}
          />
        </section>
      )}
    </div>
  );
});

function partner(pair: FriendPairOverlap, person: FriendPerson) {
  const isA = pair.friend_a_uri
    ? sameUser(pair.friend_a_uri, person.uri)
    : sameUser(pair.friend_a, person.name);
  const isB = pair.friend_b_uri
    ? sameUser(pair.friend_b_uri, person.uri)
    : sameUser(pair.friend_b, person.name);
  if ((!isA && !isB) || pair.compatibility_score <= 0) return null;
  return {
    uri: isA ? pair.friend_b_uri : pair.friend_a_uri,
    name: isA ? pair.friend_b : pair.friend_a,
    score: pair.compatibility_score,
    artists: pair.top_shared_artists,
  };
}

const ClosestMatches = memo(function ClosestMatches({
  person,
  days,
  refreshTick,
  avatarMap,
  onOpenTaste,
}: Pick<ProfileTasteProps, 'person' | 'days' | 'refreshTick' | 'avatarMap' | 'onOpenTaste'>) {
  // Reuse the compact report warmed for Friends. Load detailed comparisons only on demand.
  const report = useScopedResource({
    owner: person.uri,
    url: buildApiUrl('/api/overlap', { days, compact: 1, shared_limit: 400 }),
    days,
    refreshTick,
    isValid: isOverlapReport,
  });
  const pairs = report.data?.friend_pairs;
  const matches = useMemo(
    () =>
      (pairs ?? [])
        .map((pair) => partner(pair, person))
        .filter((friend) => friend !== null)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3),
    [pairs, person],
  );
  if (report.failed) return <LoadError what="your matches" onRetry={report.retry} />;
  if (!report.data) return <SkeletonRows count={3} />;

  if (!matches.length) return <EmptyNote>No matches {formatPeriod(report.dataDays)}.</EmptyNote>;
  return (
    <div
      className="mt-3 grid gap-x-6 gap-y-1 @min-[880px]/page:grid-cols-3"
      aria-busy={report.stale}
    >
      {matches.map(({ name, uri, artists, score }) => {
        const target = uri ?? avatarMap[name.toLowerCase()]?.user_uri;
        return (
          <button
            key={target ?? name}
            type="button"
            disabled={!target}
            onClick={() => target && onOpenTaste(target)}
            className="-mx-2.5 flex min-w-0 cursor-pointer items-center gap-3 rounded-[9px] px-2.5 py-2 text-left enabled:hover:bg-white/[0.06] disabled:cursor-default"
          >
            <UserAvatar name={name} imageUrl={lookupAvatar(avatarMap, target, name)} size="lg" disableCrossfade />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium text-white">{name}</span>
              <span className="block truncate text-[13px] text-[var(--ink-secondary)]">
                {artists.slice(0, 2).join(' · ')}
              </span>
            </span>
            <span className="text-xl font-semibold tracking-tight text-white tabular-nums">
              {Math.round(score * 100)}%
            </span>
          </button>
        );
      })}
    </div>
  );
});
