import { Children, isValidElement, memo, useCallback, type ReactNode } from 'react';
import { askAhead } from '@/components/library/askAhead';
import { useEntryMenu, type MenuHandlers } from '@/components/library/edit/folderMenu';
import { LibraryGrid } from '@/components/library/LibraryGrid';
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
import { ThingArt, type ThingArtKind } from '@/components/library/ThingArt';
import {
  useContextPlaybackStatus,
  useDjSpeakingStatus,
  usePlayerCommands,
} from '@/hooks/usePlayerSelector';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';
import type { NamedUri, PlaylistCard } from '@/types/library';

export interface TileProps {
  uri: string;
  kind: Exclude<ThingArtKind, 'folder' | 'folder-open'>;
  name: string;
  /** Under the name: who made it, the year, how many songs. */
  detail?: ReactNode;
  imageUrl: string | null;
  /** Who made an album, for its menu. */
  artists?: readonly NamedUri[];
  /** What is known of a playlist, for its menu. */
  playlist?: PlaylistCard;
  /** Shared menu handlers from a parent grid, avoiding per-tile menu hook & portal overhead. */
  menu?: MenuHandlers;
}

const TileBody = memo(function TileBody({
  uri,
  kind,
  name,
  detail,
  imageUrl,
  artists,
  playlist,
  menuHandlers,
}: Omit<TileProps, 'menu'> & { menuHandlers: MenuHandlers }) {
  const { open, selfUri } = useLibraryNav();
  const contextStatus = useContextPlaybackStatus(uri, selfUri);
  const isDjSpeaking = useDjSpeakingStatus(kind === 'dj');
  const { play, togglePlay } = usePlayerCommands();
  const isPlayingThis = contextStatus === 'playing';
  const { accent } = useCoverAccent(isPlayingThis ? imageUrl : null, uri);
  const isFromThis = contextStatus !== 'none';
  const isRound = kind === 'artist';

  const handlePlay = useCallback(() => {
    if (isFromThis) void togglePlay();
    else void play({ context_uri: uri });
  }, [isFromThis, play, togglePlay, uri]);

  return (
    <div className={TILE} {...menuHandlers}>
      <button
        type="button"
        onPointerDown={(event) => askAhead(uri, event, { name, imageUrl, artists })}
        onClick={() => open(uri)}
        className={TILE_OPEN}
      >
        <span className={cn('relative block rounded-[4px]', isRound && 'rounded-full', COVER_FOCUS)}>
          <ThingArt
            kind={kind}
            imageUrl={imageUrl}
            isStill
            speaking={kind === 'dj' && isDjSpeaking}
            className="aspect-square w-full"
          />
          <TileShade className={isRound ? 'rounded-full' : undefined} />
          {!playlist?.is_blend && <TileFaces uri={uri} />}
        </span>
        <TileCaption name={name} detail={detail} isPlaying={isPlayingThis} accent={accent} />
      </button>
      <span className="pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-center justify-center">
        <TilePlay name={name} isPlaying={isPlayingThis} onPlay={handlePlay} />
      </span>
    </div>
  );
});

function StandaloneTile(props: Omit<TileProps, 'menu'>) {
  const { menuOf, menu } = useEntryMenu();
  const { uri, name, detail, imageUrl, artists, playlist } = props;
  const menuHandlers = menuOf(() => ({
    uri,
    name,
    imageUrl,
    artists,
    playlist,
    detail: typeof detail === 'string' ? detail : undefined,
  }));
  return (
    <>
      <TileBody {...props} menuHandlers={menuHandlers} />
      {menu}
    </>
  );
}

/** Something to open or play in a grid: a cover with its name below. */
export const Tile = memo(function Tile(props: TileProps) {
  if (props.menu) {
    const { menu, ...rest } = props;
    // Only the menu needs them, and as a new list each time they would draw the tile again.
    delete rest.artists;
    return <TileBody {...rest} menuHandlers={menu} />;
  }
  return <StandaloneTile {...props} />;
});

const keyOf = (tile: ReactNode) => (isValidElement(tile) ? tile.key : null) ?? '';
const asItIs = (tile: ReactNode) => tile;

/** Tiles side by side, as many as fit. `rows` hides what does not fit into that many. */
export function TileGrid({ rows, children }: { rows?: 1 | 2; children: ReactNode }) {
  return (
    <LibraryGrid
      items={Children.toArray(children)}
      getKey={keyOf}
      renderTile={asItIs}
      rows={rows}
    />
  );
}
