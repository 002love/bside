import { memo, useCallback, useEffect, useId, useMemo, type MouseEvent, type ReactNode } from 'react';
import { AudioLines, QrCode, X } from 'lucide-react';
import { tell } from '@/components/library/edit/notice';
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
  const { snapshot, queueNext, context, play, refresh, removeFromQueue } = usePlayerState();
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
  const { removeSong: removeFromJam } = jam;
  const removeSong = useCallback(
    async ({ uri, name, removal }: QueuedSong) => {
      if (!removal) return;
      if ('queueId' in removal) {
        void removeFromQueue({ queue_id: removal.queueId, track_uri: uri });
      } else if (!(await removeFromJam(removal.jamId))) {
        // Why is on the page of the Jam.
        tell(`${name} is still in the queue. Try again.`);
      }
    },
    [removeFromQueue, removeFromJam],
  );

  const songs = (list: QueuedSong[]) =>
    list.map((song) => (
      <li key={song.key}>
        <QueueSong
          song={song}
          // In a Jam the next song is the same for everyone.
          onPlay={isShared ? undefined : playSong}
          onRemove={removeSong}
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

interface QueueSongProps {
  song: QueuedSong;
  onPlay?: (uri: string) => void;
  onRemove: (song: QueuedSong) => void;
  onMenu: (event: MouseEvent, target: TrackContextMenuTarget) => void;
}

/** Drawn anew only when it is another song, not with everything the player reports. */
const QueueSong = memo(
  function QueueSong({ song, onPlay, onRemove, onMenu }: QueueSongProps) {
    const { uri, name, artist, coverUrl, artists, album, addedBy, removal } = song;
    const remove = removal ? () => onRemove(song) : undefined;
    return (
      <SongRow
        uri={uri}
        name={name}
        artist={artist}
        coverUrl={coverUrl}
        onPlay={onPlay && (() => onPlay(uri))}
        onMenu={(event) =>
          onMenu(event, {
            trackUri: uri,
            trackName: name,
            artistNames: artist,
            coverUrl,
            artists,
            album,
            onPlay: onPlay ? undefined : null,
            onRemoveFromQueue: remove,
          })
        }
        extra={
          <>
            {addedBy && (
              <span className="flex shrink-0">
                <UserAvatar
                  name={addedBy.name}
                  imageUrl={addedBy.imageUrl}
                  size="sm"
                  disableCrossfade
                  className="h-[22px] w-[22px]"
                />
                <span className="sr-only">Added by {addedBy.name}</span>
              </span>
            )}
            {remove && (
              <button
                type="button"
                aria-label={`Remove ${name} from the queue`}
                title="Remove from queue"
                onClick={remove}
                // There under the pointer. Until then its room, with the gap, is for the name.
                className="relative -ml-2 flex w-0 shrink-0 cursor-pointer justify-center text-[var(--ink-secondary)] opacity-0 group-hover:ml-0 group-hover:w-[18px] group-hover:opacity-100 group-has-[:focus-visible]:ml-0 group-has-[:focus-visible]:w-[18px] group-has-[:focus-visible]:opacity-100 after:absolute after:-inset-x-1 after:-inset-y-3 after:content-[''] hover:text-white focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none [@media(hover:none)]:ml-0 [@media(hover:none)]:w-[18px] [@media(hover:none)]:opacity-100"
              >
                <X aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
              </button>
            )}
          </>
        }
      />
    );
  },
  (before, after) =>
    before.onPlay === after.onPlay &&
    before.onRemove === after.onRemove &&
    before.onMenu === after.onMenu &&
    JSON.stringify(before.song) === JSON.stringify(after.song),
);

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
