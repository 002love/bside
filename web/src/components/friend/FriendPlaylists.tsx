import { useState } from 'react';
import { Lock } from 'lucide-react';
import { formatPeriod, playedFrom, showsPrivateLock } from '@/components/friend/friendStats';
import {
  COVER_GRID_CLASS,
  EmptyNote,
  LoadError,
  SectionHeading,
  SkeletonCovers,
  TEXT_BUTTON_CLASS,
} from '@/components/friend/parts';
import { sameUser, type FriendPerson } from '@/components/friend/people';
import type { ResourceView } from '@/components/friend/useScopedResource';
import { PlaylistCover } from '@/components/PlaylistCover';
import { cn, formatContextLabel, isPersonalPrivateContext } from '@/lib/utils';
import type { ContextSummary } from '@/types/api';

const COLLAPSED_COVERS = 12;

export interface FriendPlaylistsProps {
  person: FriendPerson;
  contexts: ResourceView<ContextSummary[]> & { retry: () => void };
  onSelectPlaylist?: (contextUri: string) => void;
}

/** What they play from, most played first, then what they show publicly on their profile. */
export function FriendPlaylists({ person, contexts, onSelectPlaylist }: FriendPlaylistsProps) {
  const [expanded, setExpanded] = useState(false);

  const played = (contexts.data ?? []).filter((c) => sameUser(c.user_uri, person.uri));
  const visible = expanded ? played : played.slice(0, COLLAPSED_COVERS);
  const publicPlaylists = person.profile?.public_playlists ?? [];
  const their = person.isSelf ? 'your' : 'their';

  return (
    <div className="space-y-9">
      <section>
        <SectionHeading
          title={person.isSelf ? 'You play from' : 'They play from'}
          detail={contexts.data && formatPeriod(contexts.dataDays)}
          action={
            played.length > COLLAPSED_COVERS && (
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                aria-expanded={expanded}
                className={cn(TEXT_BUTTON_CLASS, '-mr-2.5 shrink-0')}
              >
                {expanded ? 'Show less' : `Show all ${played.length}`}
              </button>
            )
          }
        />
        <div
          aria-busy={contexts.stale}
          className={cn('mt-4 transition-opacity duration-200', contexts.stale && 'opacity-60')}
        >
          {contexts.failed ? (
            <LoadError what={`${their} playlists`} onRetry={contexts.retry} />
          ) : contexts.loading ? (
            <SkeletonCovers count={6} />
          ) : played.length === 0 ? (
            <EmptyNote>
              No playlists or albums recorded {formatPeriod(contexts.dataDays)}. Try a longer time
              range.
            </EmptyNote>
          ) : (
            <ul className={COVER_GRID_CLASS}>
              {visible.map((context) => (
                <ContextCard
                  key={context.context_uri || context.context_name}
                  context={context}
                  onSelectPlaylist={onSelectPlaylist}
                />
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="border-t border-white/[0.07] pt-7">
        <SectionHeading title="Public playlists" detail={`On ${their} Spotify profile`} />
        <div className="mt-4">
          {!person.profile ? (
            <EmptyNote>
              {person.isSelf ? 'Your' : `${person.name}’s`} Spotify profile hasn&rsquo;t been synced
              yet.
            </EmptyNote>
          ) : publicPlaylists.length === 0 ? (
            <EmptyNote>No public playlists.</EmptyNote>
          ) : (
            <ul className={COVER_GRID_CLASS}>
              {publicPlaylists.map((playlist) => (
                <CoverCard
                  key={playlist.uri}
                  uri={playlist.uri}
                  name={playlist.name}
                  imageUrl={playlist.image_url}
                  type="playlist"
                  detail={
                    playlist.followers_count != null
                      ? `${playlist.followers_count.toLocaleString()} ${
                          playlist.followers_count === 1 ? 'follower' : 'followers'
                        }`
                      : null
                  }
                  onSelectPlaylist={onSelectPlaylist}
                />
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

function ContextCard({
  context,
  onSelectPlaylist,
}: {
  context: ContextSummary;
  onSelectPlaylist?: (contextUri: string) => void;
}) {
  const { context_type: type, context_uri: uri } = context;
  const personal = isPersonalPrivateContext(type, uri);
  const plays = `${context.total_plays.toLocaleString()} ${context.total_plays === 1 ? 'play' : 'plays'}`;
  return (
    <CoverCard
      uri={uri}
      name={
        playedFrom({ type, uri, name: context.context_name, isPrivate: context.is_private }) ??
        formatContextLabel(type)
      }
      // The image on Liked Songs and DJ is just some album cover; their own artwork says more.
      imageUrl={personal ? null : (context.image_url ?? null)}
      type={type}
      locked={showsPrivateLock(context.is_private, type)}
      detail={personal ? plays : `${formatContextLabel(type)} · ${plays}`}
      onSelectPlaylist={onSelectPlaylist}
    />
  );
}

function CoverCard({
  uri,
  name,
  imageUrl,
  type,
  detail,
  locked = false,
  onSelectPlaylist,
}: {
  uri: string;
  name: string;
  imageUrl: string | null;
  type: string;
  detail: string | null;
  locked?: boolean;
  onSelectPlaylist?: (contextUri: string) => void;
}) {
  const content = (
    <>
      <PlaylistCover
        imageUrl={imageUrl}
        name={name}
        contextType={type}
        contextUri={uri}
        size="fluid"
        hoverZoom
        disableCrossfade
        className="shadow-[var(--shadow-art)]"
      />
      <span className="mt-2.5 flex min-w-0 items-center gap-1.5">
        {locked && <Lock aria-label="Private" className="h-3 w-3 shrink-0 text-[var(--warning)]" />}
        <span className="truncate text-[14px] font-medium text-white">{name}</span>
      </span>
      {detail && (
        <span className="mt-0.5 block truncate text-[13px] text-[var(--ink-secondary)] tabular-nums">
          {detail}
        </span>
      )}
    </>
  );

  return (
    <li className="min-w-0">
      {uri && onSelectPlaylist ? (
        <button
          type="button"
          onClick={() => onSelectPlaylist(uri)}
          title={name}
          className="tactile-press group -m-2 block w-[calc(100%+16px)] cursor-pointer rounded-[12px] p-2 text-left hover:bg-white/[0.055] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          {content}
        </button>
      ) : (
        <div title={name}>{content}</div>
      )}
    </li>
  );
}
