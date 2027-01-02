import { memo, type MouseEvent } from 'react';
import { ListenAlongButton, PlayableCover } from '@/components/PlaybackActions';
import { trackProgress } from '@/components/friend/friendStats';
import { AvatarPicture } from '@/components/UserAvatar';
import { useListenAlongState } from '@/headless';
import { useIsBehindFullscreen } from '@/hooks/behindFullscreen';
import { useLiveClock } from '@/hooks/useLiveFeed';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';
import type { LiveFriendItem } from '@/types/api';

/** Places for `LiveCard`s: a row per friend on phones, records side by side from there on. */
export const LIVE_GRID_CLASS =
  'grid gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(264px,1fr))] sm:gap-x-12 sm:gap-y-11 lg:grid-cols-[repeat(auto-fill,minmax(290px,1fr))]';

/** On phones the text is next to the record. With more room the name goes over it, the song under. */
const CARD_CLASS =
  "grid min-w-0 grid-cols-[min(45%,190px)_minmax(0,1fr)] gap-x-4 [grid-template-areas:'record_name''record_song''record_action'] sm:grid-cols-[minmax(0,1fr)_auto] sm:[grid-template-areas:'name_name''record_record''song_action']";
const RECORD_CLASS = 'relative aspect-[1.66] self-center [grid-area:record]';

export interface LiveCardProps {
  friend: LiveFriendItem;
  avatarUrl: string | null;
  /** One of a row on a page about other things: its button is only a sign. */
  isShort?: boolean;
  /** Optional clock override (primarily for deterministic unit tests). */
  now?: number;
  onOpenFriend: (userUri: string) => void;
  onContextMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
}

const RING_RADIUS = 46;

/** Ticks once a second on a shared clock so neither FriendsTab nor the rest of LiveCard re-renders. */
const LiveProgressRing = memo(function LiveProgressRing({
  timestampMs,
  durationMs,
  accent,
  now: explicitNow,
}: {
  timestampMs: number;
  durationMs: number | null | undefined;
  accent: string;
  now?: number;
}) {
  const isBehindFullscreen = useIsBehindFullscreen();
  const liveNow = useLiveClock(explicitNow === undefined && !isBehindFullscreen);
  const played =
    trackProgress(timestampMs, durationMs ?? null, explicitNow ?? liveNow)?.percent ?? 100;

  return (
    <svg
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
      data-progress={Math.round(played)}
      className="pointer-events-none absolute inset-[27.5%] h-[45%] w-[45%] -rotate-90"
    >
      <circle
        cx="50"
        cy="50"
        r={RING_RADIUS}
        stroke="rgba(255,255,255,0.16)"
        strokeWidth="8"
      />
      <circle
        cx="50"
        cy="50"
        r={RING_RADIUS}
        pathLength={100}
        stroke={accent}
        strokeWidth="8"
        strokeDasharray="100"
        strokeDashoffset={100 - played}
      />
    </svg>
  );
});

/**
 * A friend who is playing right now: the sleeve is the song, and the record coming out of it has
 * the friend on its label. The whole card opens their page; its controls sit on top.
 */
export const LiveCard = memo(function LiveCard({
  friend,
  avatarUrl,
  isShort = false,
  now,
  onOpenFriend,
  onContextMenu,
}: LiveCardProps) {
  const palette = useCoverAccent(friend.cover_url, friend.track_uri || friend.track_name);
  const following = useListenAlongState().isFollowing(friend.user_uri);

  return (
    <article
      onContextMenu={(event) => onContextMenu(event, friend)}
      className={cn('group relative [contain:layout_style]', CARD_CLASS)}
    >
      <h3 className="min-w-0 [grid-area:name] sm:mb-3">
        <button
          type="button"
          onClick={() => onOpenFriend(friend.user_uri)}
          title={`Open ${friend.user_name}`}
          className="block max-w-full cursor-pointer truncate text-left text-[17px] font-semibold tracking-[-0.02em] text-white after:absolute after:-inset-2 after:rounded-[8px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-white/60 sm:text-[20px] sm:leading-tight sm:tracking-[-0.025em]"
        >
          {friend.user_name}
        </button>
      </h3>

      <div className={RECORD_CLASS}>
        <div
          aria-hidden="true"
          className="absolute top-[2.5%] right-0 aspect-square h-[95%] transition-transform duration-500 ease-out group-hover:translate-x-[3%] motion-reduce:transform-none"
        >
          <div className="record-vinyl absolute inset-0 rounded-full" />
          <div className="record-sheen absolute inset-0 rounded-full opacity-80" />
          {/* How much of the song has played, around the label. */}
          <LiveProgressRing
            timestampMs={friend.timestamp_ms}
            durationMs={friend.duration_ms}
            accent={palette.accent}
            now={now}
          />
          <div className="absolute inset-[29.6%] rounded-full bg-[#0d0d11]" />
          <div className="record-label record-label-spin absolute inset-[31%] overflow-hidden rounded-full">
            <AvatarPicture name={friend.user_name} imageUrl={avatarUrl} onRecord />
          </div>
          <div className="record-spindle absolute inset-[48.4%] rounded-full bg-[var(--bg-canvas)]" />
        </div>
        <div className="absolute inset-y-0 left-0 aspect-square">
          <PlayableCover
            src={friend.cover_url}
            trackUri={friend.track_uri}
            trackName={friend.track_name}
            accentColor={palette.accent}
            size="lg"
            className="relative z-10 h-full w-full rounded-[4px] shadow-[8px_0_24px_rgba(0,0,0,0.55)]"
          />
          {/* Black covers would have no edge on the black canvas. */}
          <div className="pointer-events-none absolute inset-0 z-10 rounded-[4px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]" />
        </div>
      </div>

      <div className="mt-1 min-w-0 [grid-area:song] sm:mt-3.5">
        <p title={friend.track_name} className="truncate text-[14px] text-white/90 sm:text-[15px]">
          {friend.track_name}
        </p>
        <p className="truncate text-[14px] text-[var(--ink-secondary)] sm:mt-0.5">
          {friend.all_artists}
        </p>
      </div>

      <div
        className={cn(
          '[grid-area:action] sm:mt-3.5 sm:self-center',
          isShort ? 'max-sm:mt-0.5' : 'max-sm:mt-2.5',
        )}
      >
        <ListenAlongButton
          userUri={friend.user_uri}
          userName={friend.user_name}
          accentColor={palette.accent}
          {...(isShort
            ? {
                variant: 'icon',
                alwaysVisible: true,
                className:
                  'relative z-10 h-10 w-10 rounded-full text-[var(--ink-secondary)] hover:text-white max-sm:-ml-3',
              }
            : {
                className: cn(
                  'relative z-10 h-10 px-4 text-[13px] backdrop-blur-none max-sm:px-3.5',
                  // Quiet until the pointer is on it: there is one on every card.
                  !following &&
                    'border-transparent bg-[#1b1b21] hover:border-transparent hover:bg-white hover:text-[#09090b]',
                ),
              })}
        />
      </div>
    </article>
  );
});

/** The shape of a card while the first friends are loading. */
export function LiveCardSkeleton() {
  return (
    <div className={CARD_CLASS}>
      <div className="h-5 w-24 rounded-[4px] bg-white/[0.05] [grid-area:name] sm:mb-3 sm:h-6" />
      <div className={RECORD_CLASS}>
        <div className="absolute top-[2.5%] right-0 aspect-square h-[95%] rounded-full bg-white/[0.03]" />
        <div className="absolute inset-y-0 left-0 aspect-square rounded-[4px] bg-[#151519]" />
      </div>
      <div className="mt-1 h-11 [grid-area:song] sm:mt-3.5">
        <div className="mt-2 h-3.5 w-28 rounded-[4px] bg-white/[0.05]" />
        <div className="mt-2 h-3.5 w-20 rounded-[4px] bg-white/[0.04]" />
      </div>
    </div>
  );
}
