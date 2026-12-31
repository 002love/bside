import { useState } from 'react';
import { EmptyNote, SectionHeading, TEXT_BUTTON_CLASS } from './parts';
import { sameUser, type FriendPerson } from './people';
import type { GenreMap } from '@/types/api';
import { genrePercent } from './friendStats';

/** Individual shares use all tagged plays for this listener, even if nobody else plays the genre. */
export function ProfileGenres({
  person,
  map,
  accent,
}: {
  person: FriendPerson;
  map?: GenreMap;
  accent: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const profile = map?.friends.find((f) =>
    f.friend_uri ? sameUser(f.friend_uri, person.uri) : sameUser(f.friend, person.name),
  );

  const genres = profile?.top_genres ?? [];
  const max = genres[0]?.share || 1;
  return (
    <section className="min-w-0 [overflow-wrap:anywhere]">
      <SectionHeading
        title={person.isSelf ? 'Your genres' : `${person.name}’s genres`}
        detail={
          profile && profile.coverage < 1 && `${genrePercent(profile.coverage)} of plays tagged`
        }
        action={
          genres.length > 6 && (
            <button
              type="button"
              className={`${TEXT_BUTTON_CLASS} shrink-0`}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? 'Show less' : `Show all ${genres.length}`}
            </button>
          )
        }
      />
      {genres.length === 0 ? (
        <EmptyNote>
          {map?.coverage.artists_pending
            ? 'Still looking up genres.'
            : 'No genres tagged for these plays.'}
        </EmptyNote>
      ) : (
        <div className="@container/genres">
          <ol className="mt-4 grid gap-x-12 gap-y-4 @min-[700px]/genres:grid-cols-2">
            {(expanded ? genres : genres.slice(0, 6)).map(({ genre, share, top_artists }) => (
              <li key={genre} className="min-w-0">
                <div className="flex items-baseline gap-3">
                  <span className="max-w-[52%] text-[15px] font-medium text-white [overflow-wrap:anywhere]">
                    {genre}
                  </span>
                  <span className="flex-1 truncate text-[13px] text-[var(--ink-secondary)]">
                    {top_artists.join(' · ')}
                  </span>
                  <span className="text-[13px] text-white tabular-nums">{genrePercent(share)}</span>
                </div>
                <div className="mt-2 h-1 rounded-full bg-white/[0.07]">
                  <div
                    className="h-full min-w-px rounded-full"
                    style={{ background: accent, width: `${(100 * share) / max}%` }}
                  />
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
