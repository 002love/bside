import { memo, useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent, type RefObject } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useAgo } from '@/components/side/ago';
import { EmptyLine, Scroller, SONG_ROW_PX, SongRow } from '@/components/side/parts';
import { useOwnHistory } from '@/components/side/useOwnHistory';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { VirtualList } from '@/components/ui/VirtualList';
import { usePlayerState } from '@/headless';
import type { ListenRecord } from '@/types/api';

/** How far from the end more is asked for. */
const LOAD_AHEAD_PX = 800;
/** More than this at once are not one song after the other, so they are just there. */
const GLIDING_SONGS = 3;

const recordKey = (record: ListenRecord) => record.id;

/** What the account itself played, the latest first. */
export function HistoryPanel() {
  const { selfUri } = useLibraryNav();
  return selfUri && <OwnHistory key={selfUri} selfUri={selfUri} />;
}

function OwnHistory({ selfUri }: { selfUri: string }) {
  const { items, hasMore, isLoading, hasFailed, hasMoreFailed, loadMore } = useOwnHistory(selfUri);
  const { play } = usePlayerState();
  const { open } = useLibraryNav();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  useCalmTop(items, scrollerRef, listRef);

  const canLoad = hasMore && !hasMoreFailed;
  useEffect(() => {
    const end = endRef.current;
    if (!end || !canLoad) return;
    // Anew for every list: one that is still too short has to say so again.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { root: scrollerRef.current, rootMargin: `0px 0px ${LOAD_AHEAD_PX}px 0px` },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [items, canLoad, loadMore]);

  const playSong = useCallback((uri: string) => void play({ track_uri: uri }), [play]);
  const openMenu = useCallback(
    (event: MouseEvent, record: ListenRecord) =>
      openTrackMenu(event, {
        trackUri: record.track_uri,
        trackName: record.track_name,
        artistNames: record.artist_name,
        coverUrl: record.cover_url,
        spotifyUrl: record.spotify_url,
        artists: record.artist_uri ? [{ uri: record.artist_uri, name: record.artist_name }] : [],
        album: record.album_uri ? { uri: record.album_uri, name: record.album_name ?? '' } : null,
        contextUri: record.context_uri,
        contextType: record.context_type,
        contextLabel: record.context_name,
        onSelectPlaylist: open,
      }),
    [openTrackMenu, open],
  );

  return (
    <>
      <Scroller scrollerRef={scrollerRef}>
        {items.length === 0 && !isLoading && (
          <EmptyLine>
            {hasFailed ? 'Your history cannot be loaded.' : 'What you play shows up here.'}
          </EmptyLine>
        )}
        <div ref={listRef}>
          <VirtualList
            items={items}
            rowHeight={SONG_ROW_PX}
            getKey={recordKey}
            renderRow={(record) => (
              <HistorySong record={record} onPlay={playSong} onMenu={openMenu} />
            )}
          />
        </div>
        <div ref={endRef} />
        {hasMoreFailed && (
          <button
            type="button"
            onClick={loadMore}
            className="tactile-press h-10 cursor-pointer px-2 text-[13px] text-[var(--ink-secondary)] hover:text-white"
          >
            Load more
          </button>
        )}
      </Scroller>
      {contextMenu}
    </>
  );
}

/**
 * A song that comes in moves the others down. Whoever has scrolled keeps what they look at in its
 * place, and at the top the list glides instead of jumping.
 */
function useCalmTop(
  items: readonly ListenRecord[],
  scrollerRef: RefObject<HTMLDivElement | null>,
  listRef: RefObject<HTMLDivElement | null>,
) {
  const firstId = useRef<number | null>(null);
  useLayoutEffect(() => {
    const before = firstId.current;
    firstId.current = items[0]?.id ?? null;
    const added = before === null ? -1 : items.findIndex((item) => item.id === before);
    const scroller = scrollerRef.current;
    if (added <= 0 || !scroller) return;
    const height = added * SONG_ROW_PX;
    if (scroller.scrollTop > 0) {
      scroller.scrollTop += height;
    } else if (
      added <= GLIDING_SONGS &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      listRef.current?.animate(
        [{ transform: `translateY(-${height}px)` }, { transform: 'none' }],
        {
          duration: MOTION_DURATION.slow * 1000,
          easing: `cubic-bezier(${EASE_SMOOTH_OUT.join(',')})`,
        },
      );
    }
  }, [items, scrollerRef, listRef]);
}

const HistorySong = memo(function HistorySong({
  record,
  onPlay,
  onMenu,
}: {
  record: ListenRecord;
  onPlay: (uri: string) => void;
  onMenu: (event: MouseEvent, record: ListenRecord) => void;
}) {
  return (
    <SongRow
      uri={record.track_uri}
      name={record.track_name}
      artist={record.all_artists || record.artist_name}
      coverUrl={record.cover_url}
      onPlay={() => onPlay(record.track_uri)}
      onMenu={(event) => onMenu(event, record)}
      time={<Ago ms={record.played_at_ms} />}
    />
  );
});

/** On its own, so that a minute that passes draws only this. */
function Ago({ ms }: { ms: number }) {
  const ago = useAgo(ms);
  return (
    // As wide for "now" as for "59 min", so the checks stand under each other.
    <span className="min-w-[44px] shrink-0 text-right text-[13px] text-[var(--ink-muted)] tabular-nums">
      {ago}
    </span>
  );
}
