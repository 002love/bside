import { memo, useMemo, useState } from 'react';
import { EmptyNote, LIST_ROW_CLASS, TEXT_BUTTON_CLASS } from '@/components/friend/parts';
import { groupChanges } from '@/components/friends/changes';
import { lookupAvatar, UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { AvatarMap, ProfileEvent } from '@/types/api';

const INITIAL_CHANGE_GROUPS = 14;

export interface ChangesListProps {
  events: readonly ProfileEvent[];
  emptyMessage: string;
  /** Pass both to say who it is about; leave them out on a page about one person. */
  avatarMap?: AvatarMap;
  onOpenFriend?: (userUri: string) => void;
}

/** What changed on Spotify profiles, day by day. */
export const ChangesList = memo(function ChangesList({
  events,
  emptyMessage,
  avatarMap,
  onOpenFriend,
}: ChangesListProps) {
  const [now] = useState(Date.now);
  const [expanded, setExpanded] = useState(false);
  const groups = useMemo(() => groupChanges(events, now), [events, now]);
  if (events.length === 0) return <EmptyNote>{emptyMessage}</EmptyNote>;
  const hasPeople = avatarMap !== undefined && onOpenFriend !== undefined;
  const canCollapse = groups.length > INITIAL_CHANGE_GROUPS;
  const visibleGroups = canCollapse && !expanded ? groups.slice(0, INITIAL_CHANGE_GROUPS) : groups;

  return (
    <div>
      <ol className="space-y-6">
        {visibleGroups.map(({ label, people }) => (
          <li key={label} className={cn(!hasPeople && 'gap-x-6 sm:grid sm:grid-cols-[8rem_1fr]')}>
            <h3 className="mb-1 text-[13px] leading-[21px] text-[var(--ink-body)]">{label}</h3>
            {hasPeople ? (
              <ul>
                {people.map(({ uri, name, lines }) => (
                  <li key={uri} className={cn(LIST_ROW_CLASS, 'relative items-start py-2')}>
                    <UserAvatar
                      name={name}
                      imageUrl={lookupAvatar(avatarMap, uri, name)}
                      size="lg"
                      disableCrossfade
                      className="h-10 w-10"
                    />
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => onOpenFriend(uri)}
                        title={`Open ${name}`}
                        className="block max-w-full cursor-pointer truncate text-left text-[14px] font-medium text-white after:absolute after:inset-0 after:rounded-[8px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--border-focus)]"
                      >
                        {name}
                      </button>
                      <Lines lines={lines} className="text-[var(--ink-secondary)]" />
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Lines lines={people.flatMap((person) => person.lines)} className="text-white" />
            )}
          </li>
        ))}
      </ol>
      {canCollapse && (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className={TEXT_BUTTON_CLASS}
          >
            {expanded ? 'Show fewer days' : `Show all ${groups.length} days`}
          </button>
        </div>
      )}
    </div>
  );
});

function Lines({ lines, className }: { lines: readonly string[]; className: string }) {
  return lines.map((line) => (
    <p key={line} className={cn('text-[14px] leading-[21px] break-words', className)}>
      {line}
    </p>
  ));
}
