import { memo, useCallback, useMemo } from 'react';
import { Pin } from 'lucide-react';
import { askAhead } from '@/components/library/askAhead';
import type { MenuHandlers } from '@/components/library/edit/folderMenu';
import { countOf, folderDetail, playlistDetail } from '@/components/library/LibraryItems';
import { useLibraryNav } from '@/components/library/LibraryNav';
import {
  COVER_FOCUS,
  TILE,
  TILE_OPEN,
  TileCaption,
  TileFaces,
  TilePlay,
  TileShade,
} from '@/components/library/LibraryTileParts';
import { ThingArt } from '@/components/library/ThingArt';
import { useAnswer } from '@/components/library/useAnswer';
import {
  useContextPlaybackStatus,
  useFolderPlaybackActive,
  usePlayerCommands,
} from '@/hooks/usePlayerSelector';
import { LikedHeart, LIKED_TILE_GRADIENT } from '@/components/LikedCoverArt';
import { PixelEq } from '@/components/PixelEq';
import { allPlaylists, isSongList, playlistSongsUrl } from '@/lib/libraryApi';
import { cn } from '@/lib/utils';
import { LIKED_SONGS_URI, type LibraryFolder, type PlaylistCard } from '@/types/library';

const NEWEST_LIKED = playlistSongsUrl(LIKED_SONGS_URI, 0, 1);

/** Liked Songs, as wide as two covers. */
export const LikedTile = memo(function LikedTile({
  total,
  menu,
}: {
  total: number | null;
  menu: MenuHandlers;
}) {
  const { open, selfUri } = useLibraryNav();
  const contextStatus = useContextPlaybackStatus(LIKED_SONGS_URI, selfUri);
  const { play, togglePlay } = usePlayerCommands();
  const newest = useAnswer(NEWEST_LIKED, isSongList).data?.items[0];
  const isPlayingThis = contextStatus === 'playing';
  const isFromThis = contextStatus !== 'none';
  const handlePlay = useCallback(() => {
    if (isFromThis) void togglePlay();
    else void play({ context_uri: LIKED_SONGS_URI });
  }, [isFromThis, play, togglePlay]);
  const by = newest?.artists.map((artist) => artist.name).join(', ');
  return (
    <div className={TILE} {...menu}>
      <button
        type="button"
        onPointerDown={(event) => askAhead(LIKED_SONGS_URI, event)}
        onClick={() => open(LIKED_SONGS_URI)}
        className={TILE_OPEN}
      >
        <span
          className={cn(
            'relative flex h-[var(--tile)] items-end justify-between gap-4 rounded-[4px] p-5 @3xl:p-6',
            LIKED_TILE_GRADIENT,
            COVER_FOCUS,
          )}
        >
          <span className="min-w-0">
            <span className="flex items-center gap-3">
              <span className="truncate text-[24px] leading-8 font-bold tracking-[-0.03em] text-white @3xl:text-[28px]">
                Liked Songs
              </span>
              {isPlayingThis && <PixelEq color="#ffffff" className="h-4 shrink-0" />}
            </span>
            {total !== null && (
              <span className="mt-1 block text-[15px] leading-5 text-white/75">
                {countOf(total, 'song')}
              </span>
            )}
          </span>
          <LikedHeart className="h-10 w-10 shrink-0 text-white @3xl:h-12 @3xl:w-12" />
          <TileShade />
        </span>
        <span className="mt-3 block h-10 truncate text-[14px] leading-5 text-[var(--ink-secondary)]">
          {newest?.name && `Last added: ${newest.name}${by ? `, ${by}` : ''}`}
        </span>
      </button>
      <span className="pointer-events-none absolute inset-x-0 top-0 flex h-[var(--tile)] items-center justify-center">
        <TilePlay
          name="Liked Songs"
          isPlaying={isPlayingThis}
          onPlay={handlePlay}
        />
      </span>
    </div>
  );
});

/** Like any other tile, with a sign that pins it. */
export const PlaylistTile = memo(function PlaylistTile({
  card,
  isPinned,
  pinLabel,
  onPin,
  menu,
}: {
  card: PlaylistCard;
  isPinned: boolean;
  /** Where it goes then. */
  pinLabel: string;
  onPin: () => void;
  menu: MenuHandlers;
}) {
  const { open, selfUri } = useLibraryNav();
  const { uri, name } = card;
  const contextStatus = useContextPlaybackStatus(uri, selfUri);
  const { play, togglePlay } = usePlayerCommands();
  const isPlayingThis = contextStatus === 'playing';
  const isFromThis = contextStatus !== 'none';
  const handlePlay = useCallback(() => {
    if (isFromThis) void togglePlay();
    else void play({ context_uri: uri });
  }, [isFromThis, play, togglePlay, uri]);
  return (
    <div className={TILE} {...menu}>
      <button
        type="button"
        onPointerDown={(event) => askAhead(uri, event)}
        onClick={() => open(uri)}
        className={TILE_OPEN}
      >
        <span className={cn('relative block rounded-[4px]', COVER_FOCUS)}>
          <ThingArt
            kind="playlist"
            imageUrl={card.image_url}
            isStill
            className="aspect-square w-full"
          />
          <TileShade />
          {!card.is_blend && <TileFaces uri={uri} />}
        </span>
        <TileCaption
          name={name}
          detail={playlistDetail(card)}
          isPlaying={isPlayingThis}
          isPinned={isPinned}
        />
      </button>
      <span className="pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-center justify-center">
        <TilePlay name={name} isPlaying={isPlayingThis} onPlay={handlePlay} />
        <button
          type="button"
          // The menu of the tile has it for the keyboard.
          tabIndex={-1}
          aria-label={isPinned ? `Unpin ${name}` : `Pin ${name} ${pinLabel}`}
          title={isPinned ? 'Unpin' : `Pin ${pinLabel}`}
          onClick={onPin}
          className="absolute top-0 right-0 flex h-11 w-11 cursor-pointer items-center justify-center text-white opacity-0 transition-opacity duration-150 group-hover/tile:pointer-events-auto group-hover/tile:opacity-100"
        >
          <Pin
            aria-hidden="true"
            fill={isPinned ? 'currentColor' : 'none'}
            className="h-5 w-5 rotate-45"
          />
        </button>
      </span>
    </div>
  );
});

/** Opens in place, so there is nothing to play. */
export const FolderTile = memo(function FolderTile({
  folder,
  onOpen,
  menu,
}: {
  folder: LibraryFolder;
  onOpen: () => void;
  menu: MenuHandlers;
}) {
  const { selfUri } = useLibraryNav();
  const playlistUris = useMemo(
    () => allPlaylists(folder.entries).map(({ uri }) => uri),
    [folder.entries],
  );
  const isPlaying = useFolderPlaybackActive(playlistUris, selfUri);
  return (
    <div className={TILE} {...menu}>
      <button type="button" onClick={onOpen} className={TILE_OPEN}>
        <span className={cn('block rounded-[4px]', COVER_FOCUS)}>
          <ThingArt
            kind="folder"
            className="aspect-square w-full bg-[#131317] transition-colors duration-150 group-hover/tile:bg-[#1b1b21] [&_svg]:h-[29%] [&_svg]:w-[29%] [&_svg]:stroke-[1.5]"
          />
        </span>
        <TileCaption
          name={folder.name}
          detail={folderDetail(folder)}
          isPlaying={isPlaying}
        />
      </button>
    </div>
  );
});

/** Where a tile will be. */
export function EmptyTile({ isRound = false }: { isRound?: boolean }) {
  return (
    <div aria-hidden="true">
      <div className={cn('aspect-square w-full rounded-[4px] bg-[#131317]', isRound && 'rounded-full')} />
      <div className="mt-[17px] h-2.5 w-3/5 rounded-full bg-[#1b1b21]" />
      <div className="mt-2.5 h-2.5 w-2/5 rounded-full bg-[#131317]" />
    </div>
  );
}

export function EmptyLikedTile() {
  return <div aria-hidden="true" className="h-[var(--tile)] rounded-[4px] bg-[#131317]" />;
}
