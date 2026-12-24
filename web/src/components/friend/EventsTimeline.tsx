import { lookupAvatar, UserAvatar } from '@/components/UserAvatar';
import { EmptyNote } from '@/components/friend/parts';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { AvatarMap, ProfileEvent } from '@/types/api';

function eventColor(eventType: string): string {
  switch (eventType) {
    case 'playlist_added':
      return 'bg-[var(--accent-orange)]';
    case 'playlist_removed':
    case 'follower_removed':
      return 'bg-[var(--danger)]';
    case 'rename':
    case 'following_removed':
      return 'bg-[var(--warning)]';
    case 'followers':
    case 'following_added':
      return 'bg-[var(--accent-blue)]';
    case 'follower_added':
      return 'bg-[var(--accent-sage)]';
    default:
      return 'bg-[var(--ink-muted)]';
  }
}

export interface EventsTimelineProps {
  events: ProfileEvent[];
  emptyMessage: string;
  /** Pass both to name the person on every line; leave out on a page about one person. */
  avatarMap?: AvatarMap;
  onOpenFriend?: (userUri: string) => void;
}

export function EventsTimeline({
  events,
  emptyMessage,
  avatarMap,
  onOpenFriend,
}: EventsTimelineProps) {
  if (events.length === 0) return <EmptyNote>{emptyMessage}</EmptyNote>;

  return (
    <ol className="relative ml-1.5 border-l border-white/[0.1]">
      {events.map((event) => (
        <li
          key={event.id}
          className="relative flex min-h-10 items-center justify-between gap-4 py-1 pl-5"
        >
          <span
            aria-hidden="true"
            className={cn(
              'absolute top-1/2 -left-[4.5px] h-2 w-2 -translate-y-1/2 rounded-full ring-[3px] ring-[#09090b]',
              eventColor(event.event_type),
            )}
          />
          <div className="flex min-w-0 flex-col items-start gap-x-3 text-[14px] sm:flex-row sm:items-center">
            {avatarMap && onOpenFriend && (
              <button
                type="button"
                onClick={() => onOpenFriend(event.user_uri)}
                title={`Open ${event.user_name}`}
                className="tactile-press inline-flex min-h-10 max-w-full shrink-0 cursor-pointer items-center gap-2 font-medium text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] sm:min-h-8"
              >
                <UserAvatar
                  name={event.user_name}
                  imageUrl={lookupAvatar(avatarMap, event.user_uri, event.user_name)}
                  size="sm"
                  disableCrossfade
                />
                <span className="truncate">{event.user_name}</span>
              </button>
            )}
            <span className={cn('min-w-0 break-words', avatarMap ? 'text-[var(--ink-secondary)]' : 'text-white')}>
              {event.summary}
            </span>
          </div>
          <time
            dateTime={new Date(event.detected_at_ms).toISOString()}
            title={event.detected_at_local}
            className="shrink-0 text-[13px] text-[var(--ink-secondary)] tabular-nums"
          >
            {formatRelativeTime(event.detected_at_ms)}
          </time>
        </li>
      ))}
    </ol>
  );
}
