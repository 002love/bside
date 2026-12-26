import { Children, isValidElement, type ReactNode } from 'react';
import { useEntryMenu } from '@/components/library/edit/folderMenu';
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
import { usePlay } from '@/components/library/usePlay';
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
}

/** Something to open or play in a grid: a cover with its name below. */
export function Tile({ uri, kind, name, detail, imageUrl, artists, playlist }: TileProps) {
  const { open } = useLibraryNav();
  const { menuOf, menu } = useEntryMenu();
  const { isFrom, isPlaying, isDjSpeaking, playThing } = usePlay();
  const isPlayingThis = isPlaying && isFrom(uri);
  const isRound = kind === 'artist';
  const tile = (
    <div
      className={TILE}
      {...menuOf(() => ({
        uri,
        name,
        imageUrl,
        artists,
        playlist,
        detail: typeof detail === 'string' ? detail : undefined,
      }))}
    >
      <button type="button" onClick={() => open(uri)} className={TILE_OPEN}>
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
        <TileCaption name={name} detail={detail} isPlaying={isPlayingThis} />
      </button>
      <span className="pointer-events-none absolute inset-x-0 top-0 flex aspect-square items-center justify-center">
        <TilePlay name={name} isPlaying={isPlayingThis} onPlay={() => playThing(uri)} />
      </span>
    </div>
  );
  return (
    <>
      {tile}
      {menu}
    </>
  );
}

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
