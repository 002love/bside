import { memo, useCallback, useEffect, useId, useMemo, type MouseEvent, type ReactNode } from 'react';
import { AudioLines, QrCode } from 'lucide-react';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { Caption, EmptyLine, Scroller, SongRow } from '@/components/side/parts';
import { playsFrom } from '@/components/side/playsFrom';
import { queueParts, type QueuedSong } from '@/components/side/queueParts';
import { ThingLink } from '@/components/side/ThingLink';
import { useTrackContextMenu, type TrackContextMenuTarget } from '@/components/ui/ContextMenu';
import { UserAvatar } from '@/components/UserAvatar';
import { usePlayerState } from '@/headless';
import type { UseJamResult } from '@/hooks/useJam';
import type { PartyHostState, PartyQueueEntry } from '@/types/party';

const NO_REQUESTS: PartyQueueEntry[] = [];

export interface QueuePanelProps {
  jam: UseJamResult;
  party: PartyHostState | null;
  onOpenParty: () => void;
  onOpenJam: () => void;
}

export function QueuePanel({ jam, party, onOpenParty, onOpenJam }: QueuePanelProps) {
  const { snapshot, queueNext, context, play, refresh } = usePlayerState();
  const { selfUri, open } = useLibraryNav();
  const { avatarMap } = useLibraryPeople();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const jamState = jam.isOn ? jam.state : null;
  const requests = party?.requests ?? NO_REQUESTS;
  const queued = snapshot?.queued ?? 0;

  // Runs whenever the tab is shown.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const { isShared, added, next } = useMemo(
    () => queueParts({ jam: jamState, queueNext, queued, requests, avatarMap, selfUri }),
    [jamState, queueNext, queued, requests, avatarMap, selfUri],
  );
  const from = playsFrom(context);
  const playSong = useCallback((uri: string) => void play({ track_uri: uri }), [play]);

  const songs = (list: QueuedSong[]) =>
    list.map((song) => (
      <li key={song.key}>
        <QueueSong
          uri={song.uri}
          name={song.name}
          artist={song.artist}
          coverUrl={song.coverUrl}
          adderName={song.addedBy?.name ?? null}
          adderImageUrl={song.addedBy?.imageUrl ?? null}
          // In a Jam the next song is the same for everyone.
          onPlay={isShared ? undefined : playSong}
          onMenu={openTrackMenu}
        />
      </li>
    ));

  return (
    <>
      <Scroller>
        {added.length === 0 && next.length === 0 && <EmptyLine>Nothing is up next.</EmptyLine>}
        {added.length > 0 && (
          <Songs caption={isShared ? 'Next up' : 'Added by hand'}>{songs(added)}</Songs>
        )}
        {next.length > 0 && (
          <Songs
            caption={
              from ? (
                <>
                  Next from{' '}
                  <ThingLink
                    uri={from.uri}
                    onOpen={open}
                    title={from.name}
                    className="hover:text-white focus-visible:text-white"
                  >
                    {from.name}
                  </ThingLink>
                </>
              ) : (
                'Next up'
              )
            }
          >
            {songs(next)}
          </Songs>
        )}
      </Scroller>

      <div className="shrink-0 px-2 pb-2">
        {(jamState || !party) && (
          <RoomButton icon={AudioLines} onClick={onOpenJam}>
            {jamState ? 'Open the Jam' : 'Listen together in a Jam'}
          </RoomButton>
        )}
        {!jamState && (
          <RoomButton icon={QrCode} onClick={onOpenParty}>
            <span className="flex-1">{party ? 'Party queue' : 'Let guests add songs'}</span>
            {party && (
              <span className="tabular-nums">
                {party.stats.active_guests} {party.stats.active_guests === 1 ? 'guest' : 'guests'}
              </span>
            )}
          </RoomButton>
        )}
      </div>
      {contextMenu}
    </>
  );
}

function Songs({ caption, children }: { caption: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="first:-mt-3">
      <Caption id={id}>{caption}</Caption>
      <ol>{children}</ol>
    </section>
  );
}

/** Drawn anew only when it is another song, not with everything the player reports. */
const QueueSong = memo(function QueueSong({
  uri,
  name,
  artist,
  coverUrl,
  adderName,
  adderImageUrl,
  onPlay,
  onMenu,
}: {
  uri: string;
  name: string;
  artist: string;
  coverUrl: string | null;
  adderName: string | null;
  adderImageUrl: string | null;
  onPlay?: (uri: string) => void;
  onMenu: (event: MouseEvent, target: TrackContextMenuTarget) => void;
}) {
  return (
    <SongRow
      uri={uri}
      name={name}
      artist={artist}
      coverUrl={coverUrl}
      onPlay={onPlay && (() => onPlay(uri))}
      onMenu={(event) => onMenu(event, { trackUri: uri, trackName: name })}
      extra={
        adderName && (
          <span className="flex shrink-0">
            <UserAvatar
              name={adderName}
              imageUrl={adderImageUrl}
              size="sm"
              disableCrossfade
              className="h-[22px] w-[22px]"
            />
            <span className="sr-only">Added by {adderName}</span>
          </span>
        )
      }
    />
  );
});

function RoomButton({
  icon: Icon,
  onClick,
  children,
}: {
  icon: typeof QrCode;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tactile-press flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2 text-left text-[13px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
    >
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      {children}
    </button>
  );
}
