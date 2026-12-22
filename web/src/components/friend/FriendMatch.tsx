import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { findFriendPair, formatNameList, formatPeriod } from '@/components/friend/friendStats';
import { EmptyNote, LoadError, SectionHeading } from '@/components/friend/parts';
import type { FriendPerson } from '@/components/friend/people';
import type { ResourceView } from '@/components/friend/useScopedResource';
import { TasteBridgeDialog } from '@/components/TasteBridgeDialog';
import { UserAvatar } from '@/components/UserAvatar';
import type { OverlapReport } from '@/types/api';

export interface FriendMatchProps {
  person: FriendPerson;
  self: FriendPerson;
  overlap: ResourceView<OverlapReport> & { retry: () => void };
}

/** The overlap report may still use an older or newer display name than the profile. */
function namesOf(person: FriendPerson) {
  return [person.name, person.live?.user_name, person.profile?.user_name];
}

/** "You and <name>": how close your taste is, and a way into the full comparison. */
export function FriendMatch({ person, self, overlap }: FriendMatchProps) {
  const [bridgeOpen, setBridgeOpen] = useState(false);

  const match = overlap.data
    ? findFriendPair(
        overlap.data.friend_pairs,
        { uri: self.uri, names: namesOf(self) },
        { uri: person.uri, names: namesOf(person) },
      )
    : null;

  let body;
  if (overlap.failed) {
    body = <LoadError what="your match" onRetry={overlap.retry} />;
  } else if (overlap.loading) {
    body = (
      <div aria-hidden="true" className="flex h-[72px] items-center gap-5">
        <div className="h-9 w-20 rounded bg-white/[0.06]" />
        <div className="space-y-2.5">
          <div className="h-3 w-64 max-w-full rounded bg-white/[0.06]" />
          <div className="h-2.5 w-40 rounded bg-white/[0.04]" />
        </div>
      </div>
    );
  } else if (!match) {
    body = (
      <EmptyNote>
        You both need some recorded plays {formatPeriod(overlap.dataDays)} before your taste can be
        compared.
      </EmptyNote>
    );
  } else {
    const { pair, selfSide } = match;
    const artists = pair.top_shared_artists;
    const avatarA = selfSide === 'a' ? self.imageUrl : person.imageUrl;
    const avatarB = selfSide === 'a' ? person.imageUrl : self.imageUrl;
    body = (
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
        <div className="flex shrink-0 items-center gap-4">
          <div className="flex -space-x-2.5" aria-hidden="true">
            <UserAvatar
              name={self.name}
              imageUrl={self.imageUrl}
              size="lg"
              className="rounded-full ring-[3px] ring-[#09090b]"
            />
            <UserAvatar
              name={person.name}
              imageUrl={person.imageUrl}
              size="lg"
              className="rounded-full ring-[3px] ring-[#09090b]"
            />
          </div>
          <p className="flex items-baseline gap-1.5">
            <span className="text-[34px] font-semibold leading-none tracking-[-0.04em] text-white tabular-nums">
              {Math.round(pair.compatibility_score * 100)}%
            </span>
            <span className="text-[14px] text-[var(--ink-secondary)]">match</span>
          </p>
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-[14px] leading-snug text-white">
            {artists.length > 0
              ? `You both play ${formatNameList(artists)}.`
              : `You haven’t played any of the same artists ${formatPeriod(overlap.dataDays)}.`}
          </p>
          {artists.length > 0 && (
            <p className="mt-1 text-[13px] text-[var(--ink-secondary)] tabular-nums">
              {pair.shared_artists} {pair.shared_artists === 1 ? 'artist' : 'artists'} and{' '}
              {pair.shared_tracks} {pair.shared_tracks === 1 ? 'track' : 'tracks'} in common
            </p>
          )}
        </div>

        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setBridgeOpen(true)}
          className="tactile-press inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 self-start rounded-full bg-white/[0.08] px-4 text-[13px] font-medium text-white hover:bg-white/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] sm:h-9 sm:self-auto"
        >
          Compare your taste
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {bridgeOpen && (
          <TasteBridgeDialog
            pair={pair}
            avatarA={avatarA}
            avatarB={avatarB}
            onClose={() => setBridgeOpen(false)}
          />
        )}
      </div>
    );
  }

  return (
    <section className="space-y-3 border-y border-white/[0.07] py-6">
      <SectionHeading title={`You and ${person.name}`} />
      {body}
    </section>
  );
}
