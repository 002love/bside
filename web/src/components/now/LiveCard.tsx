import type { MouseEvent } from 'react';
import { ListenAlongButton, PlayableCover, QueueButton } from '@/components/PlaybackActions';
import { playedFrom, trackProgress } from '@/components/friend/friendStats';
import { UserAvatar } from '@/components/UserAvatar';
import { useListenAlongState } from '@/headless';
import { accentFadeVars, useCoverAccent } from '@/lib/extractColor';
import { cn, formatDuration, isInspectableContext } from '@/lib/utils';
import type { LiveFriendItem } from '@/types/api';

export interface LiveCardProps {
  friend: LiveFriendItem;
  avatarUrl: string | null;
  now: number;
  onOpenFriend: (userUri: string) => void;
  onSelectPlaylist: (contextUri: string) => void;
  onContextMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
}

/** A friend who is playing right now. The whole card opens their page; its controls sit on top. */
export function LiveCard({
  friend,
  avatarUrl,
  now,
  onOpenFriend,
  onSelectPlaylist,
  onContextMenu,
}: LiveCardProps) {
  const palette = useCoverAccent(friend.cover_url, friend.track_uri || friend.track_name);
  const listenAlong = useListenAlongState();
  const following = listenAlong.isFollowing(friend.user_uri);
  const progress = trackProgress(friend.timestamp_ms, friend.duration_ms, now);
  const contextUri = friend.context_uri;
  const contextLabel = playedFrom({
    type: friend.context_type,
    uri: contextUri,
    name: friend.context_name,
    isPrivate: friend.context_is_private,
  });
  const canOpenContext = isInspectableContext(friend.context_type, contextUri);

  return (
    <article
      onContextMenu={(event) => onContextMenu(event, friend)}
      style={following ? { boxShadow: `inset 0 0 0 2px ${palette.accent}` } : undefined}
      className="group relative isolate flex h-full flex-col overflow-hidden rounded-[14px] bg-[var(--surface-group)] p-4 shadow-[inset_0_0_0_1px_var(--hairline)] transition-[box-shadow] duration-200 hover:shadow-[inset_0_0_0_1px_var(--border-active)]"
    >
      <div
        aria-hidden="true"
        className="accent-fade absolute inset-0 -z-10"
        style={{
          ...accentFadeVars(`rgba(${palette.rgb}, 0.36)`, `rgba(${palette.rgb}, 0.08)`),
          background:
            'linear-gradient(160deg, var(--accent-fade-1) 0%, var(--accent-fade-2) 62%, transparent 100%)',
        }}
      />

      <div className="flex items-center gap-2.5">
        <UserAvatar
          name={friend.user_name}
          imageUrl={avatarUrl}
          size="md"
          isLive
          ringColor={palette.accent}
        />
        <h3 className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onOpenFriend(friend.user_uri)}
            title={`Open ${friend.user_name}`}
            className="block max-w-full cursor-pointer truncate text-left text-[15px] font-semibold tracking-[-0.01em] text-white after:absolute after:inset-0 after:rounded-[14px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-white/60"
          >
            {friend.user_name}
          </button>
        </h3>
      </div>

      <div className="mt-3.5 flex min-w-0 items-center gap-4">
        <PlayableCover
          src={friend.cover_url}
          trackUri={friend.track_uri}
          trackName={friend.track_name}
          accentColor={palette.accent}
          size="lg"
          className="relative z-10 h-24 w-24 shrink-0 rounded-[10px] shadow-[0_10px_28px_rgba(0,0,0,0.45)]"
        />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[18px] font-bold leading-tight tracking-[-0.02em] break-words text-white">
            {friend.track_name}
          </p>
          <p className="mt-1 truncate text-[14px] text-white/80">{friend.all_artists}</p>
          {contextLabel &&
            (canOpenContext && contextUri ? (
              <button
                type="button"
                onClick={() => onSelectPlaylist(contextUri)}
                title={`Open ${contextLabel}`}
                className="relative z-10 mt-0.5 block min-h-7 max-w-full cursor-pointer truncate rounded-[4px] text-left text-[13px] text-white/70 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
              >
                from {contextLabel}
              </button>
            ) : (
              <p className="mt-0.5 min-h-7 truncate text-[13px] leading-7 text-white/70">
                from {contextLabel}
              </p>
            ))}
        </div>
      </div>

      <div className="mt-auto pt-4">
        <div className="h-[3px] overflow-hidden rounded-full bg-white/[0.14]">
          <div
            className="h-full rounded-full transition-[width,background-color] duration-1000 ease-linear"
            style={{ width: `${progress?.percent ?? 100}%`, backgroundColor: palette.accent }}
          />
        </div>
        <div className="mt-3 flex items-center gap-2">
          <ListenAlongButton
            userUri={friend.user_uri}
            userName={friend.user_name}
            accentColor={palette.accent}
            className={cn(
              'relative z-10 h-10 px-4 text-[13px] font-semibold backdrop-blur-none sm:h-9',
              !following &&
                'border-transparent bg-white text-[#09090b] hover:border-transparent hover:bg-white/90',
            )}
          />
          <QueueButton
            trackUri={friend.track_uri}
            trackName={friend.track_name}
            alwaysVisible
            className="relative z-10 h-10 w-10 rounded-full bg-white/[0.1] text-white hover:bg-white/[0.18] sm:h-9 sm:w-9"
          />
          {progress && (
            <span className="ml-auto font-mono text-[12px] tabular-nums text-white/70">
              {formatDuration(progress.elapsedMs)} / {formatDuration(friend.duration_ms)}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
