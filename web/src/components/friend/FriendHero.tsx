import { ExternalLink } from 'lucide-react';
import { FriendNowPlaying } from '@/components/friend/FriendNowPlaying';
import { EmptyNote } from '@/components/friend/parts';
import type { FriendPerson, HeroTrack } from '@/components/friend/people';
import type { SocialSubTab } from '@/components/SocialConnectionsSection';
import { UserAvatar } from '@/components/UserAvatar';
import type { AccentPalette } from '@/lib/extractColor';
import { spotifyUriToUrl } from '@/lib/utils';

export interface FriendHeroProps {
  person: FriendPerson;
  track: HeroTrack | null;
  /** Still finding out what they played last. */
  loadingTrack: boolean;
  palette: AccentPalette;
  onOpenConnections: (tab: SocialSubTab) => void;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist?: (contextUri: string) => void;
}

export function FriendHero({
  person,
  track,
  loadingTrack,
  palette,
  onOpenConnections,
  onOpenFriend,
  onSelectPlaylist,
}: FriendHeroProps) {
  const profileUrl = spotifyUriToUrl(person.uri);
  const { profile } = person;

  return (
    <section className="w-full px-6 pt-4 pb-7 lg:px-8">
      <div className="flex items-center gap-4">
        <UserAvatar
          name={person.name}
          imageUrl={person.imageUrl}
          size="xl"
          isSelf={person.isSelf}
          className="h-14 w-14 sm:h-16 sm:w-16"
        />
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 break-words text-[24px] font-bold leading-tight tracking-[-0.03em] text-white sm:text-[30px]">
            {person.name}
          </h1>
          <div className="-ml-1.5 flex min-h-8 flex-wrap items-center gap-x-2 text-[13px] text-white/80">
            {person.isSelf && <span className="px-1.5">This is you</span>}
            {profile?.followers_count != null && (
              <CountButton
                count={profile.followers_count}
                label={profile.followers_count === 1 ? 'follower' : 'followers'}
                onClick={() => onOpenConnections('followers')}
              />
            )}
            {profile?.following_count != null && (
              <CountButton
                count={profile.following_count}
                label="following"
                onClick={() => onOpenConnections('following')}
              />
            )}
          </div>
        </div>
        {profileUrl && (
          <a
            href={profileUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${person.name} in Spotify`}
            title="Open in Spotify"
            className="tactile-press-icon inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 self-start rounded-full bg-white/[0.1] text-[13px] font-medium text-white hover:bg-white/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 sm:h-9 sm:w-auto sm:px-4"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Open in Spotify</span>
          </a>
        )}
      </div>

      {track ? (
        <FriendNowPlaying
          person={person}
          track={track}
          palette={palette}
          onOpenFriend={onOpenFriend}
          onSelectPlaylist={onSelectPlaylist}
        />
      ) : loadingTrack ? (
        <div aria-hidden="true" className="mt-5 flex items-center gap-4 sm:gap-6">
          <div className="h-[72px] w-[72px] shrink-0 rounded-[8px] bg-white/[0.06] sm:h-[88px] sm:w-[88px]" />
          <div className="space-y-2.5">
            <div className="h-3 w-28 rounded bg-white/[0.06]" />
            <div className="h-4 w-44 rounded bg-white/[0.08]" />
            <div className="h-3 w-32 rounded bg-white/[0.06]" />
          </div>
        </div>
      ) : (
        <EmptyNote className="mt-4 text-white/80">
          {person.isSelf
            ? 'Nothing you played has been recorded yet.'
            : `Nothing ${person.name} played has been recorded yet. It shows up here the next time they listen with sharing turned on in Spotify.`}
        </EmptyNote>
      )}
    </section>
  );
}

function CountButton({
  count,
  label,
  onClick,
}: {
  count: number;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tactile-press inline-flex min-h-10 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 tabular-nums hover:bg-white/[0.1] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 sm:min-h-8"
    >
      <span className="font-semibold text-white">{count.toLocaleString()}</span>
      {label}
    </button>
  );
}
