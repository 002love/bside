import { memo, useMemo } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { folderDetail, playlistCount } from '@/components/library/LibraryItems';
import type { ListRow } from '@/components/library/LibraryListRows';
import { LiveFaces, PinSign } from '@/components/library/LibraryTileParts';
import { setFolderOpen } from '@/components/library/openFolders';
import { ThingArt, type ThingArtKind } from '@/components/library/ThingArt';
import { useIsAnyOn, useIsDjSpeaking, useThingStatus } from '@/components/library/usePlay';
import { PixelEq } from '@/components/PixelEq';
import { VirtualList } from '@/components/ui/VirtualList';
import { useLongPress } from '@/hooks/useLongPress';
import { allPlaylists } from '@/lib/libraryApi';
import { DJ_URI, LIKED_SONGS_URI } from '@/types/library';

const ROW_HEIGHT = 64;
const INDENT = 22;
/** Names need the room more than deep folders do. */
const MOST_INDENTS = 3;

const keyOf = (row: ListRow) => row.key;

interface Words {
  kind: ThingArtKind;
  name: string;
  detail: string;
  imageUrl: string | null;
  /** Null for a folder, which opens in place. */
  uri: string | null;
}

/** What a row says, for its menu as well. */
export function rowWords({ item, isOpen }: ListRow, likedTotal: number | null): Words {
  switch (item.type) {
    case 'liked':
      return {
        kind: 'liked',
        name: 'Liked Songs',
        detail: likedTotal === null ? '' : playlistCount(LIKED_SONGS_URI, likedTotal),
        imageUrl: null,
        uri: LIKED_SONGS_URI,
      };
    case 'dj':
      return {
        kind: 'dj',
        name: 'DJ',
        detail: 'Picks songs for you',
        imageUrl: null,
        uri: DJ_URI,
      };
    case 'folder':
      return {
        kind: isOpen ? 'folder-open' : 'folder',
        name: item.name,
        detail: folderDetail(item.folder),
        imageUrl: null,
        uri: null,
      };
    case 'thing':
      return {
        kind: item.kind,
        name: item.name,
        detail: item.detail,
        imageUrl: item.imageUrl,
        uri: item.key,
      };
  }
}

/** The library on phones. A finger that stays on a row opens what can be done with it. */
export function LibraryList({
  rows,
  likedTotal,
  onMenu,
}: {
  rows: readonly ListRow[];
  likedTotal: number | null;
  onMenu: (row: ListRow, place: { x: number; y: number }) => void;
}) {
  const { open } = useLibraryNav();
  return (
    <VirtualList
      items={rows}
      rowHeight={ROW_HEIGHT}
      getKey={keyOf}
      renderRow={(row) => (
        <Row row={row} likedTotal={likedTotal} onOpen={open} onMenu={onMenu} />
      )}
    />
  );
}

const NO_URIS: readonly string[] = [];

/** Asks on its own whether music comes from it, so that a new song draws only the rows it concerns. */
const Row = memo(function Row({
  row,
  likedTotal,
  onOpen,
  onMenu,
}: {
  row: ListRow;
  likedTotal: number | null;
  onOpen: (uri: string) => void;
  onMenu: (row: ListRow, place: { x: number; y: number }) => void;
}) {
  const { item } = row;
  const { kind, name, detail, imageUrl, uri } = rowWords(row, likedTotal);
  // An open folder leaves it to its rows to say so.
  const inFolder = useMemo(
    () =>
      item.type === 'folder' && !row.isOpen
        ? allPlaylists(item.folder.entries).map((playlist) => playlist.uri)
        : NO_URIS,
    [item, row.isOpen],
  );
  const isFolderOn = useIsAnyOn(inFolder);
  const isOn = useThingStatus(uri) === 'playing' || isFolderOn;
  const isSpeaking = useIsDjSpeaking(item.type === 'dj');
  const isBlend = item.type === 'thing' && item.card?.is_blend;
  const longPress = useLongPress((place) => onMenu(row, place));
  const Chevron = row.isOpen ? ChevronDown : ChevronRight;
  const handleClick = () => {
    if (item.type === 'folder') setFolderOpen(item.folder.id);
    else onOpen(uri!);
  };
  return (
    <button
      type="button"
      {...longPress}
      onClick={handleClick}
      aria-expanded={row.isOpen}
      style={{ paddingLeft: Math.min(row.depth, MOST_INDENTS) * INDENT }}
      className="flex h-full w-full cursor-pointer items-center gap-3.5 text-left select-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none focus-visible:ring-inset active:opacity-70"
    >
      <ThingArt
        kind={kind}
        imageUrl={imageUrl}
        isStill
        isSmall
        speaking={isSpeaking}
        className="h-12 w-12"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px] leading-[22px] text-white">{name}</span>
        <span className="block truncate text-[14px] leading-[19px] text-[var(--ink-secondary)]">
          {detail}
        </span>
      </span>
      {isOn && <PixelEq className="h-3.5 shrink-0" />}
      {uri !== null && !isBlend && <LiveFaces uri={uri} faceClassName="h-[26px] w-[26px]" />}
      {row.isPinned && <PinSign />}
      {item.type === 'folder' && (
        <Chevron aria-hidden="true" className="h-5 w-5 shrink-0 text-[var(--ink-secondary)]" />
      )}
    </button>
  );
});

/** Where the rows will be. */
export function EmptyRows() {
  return (
    <div aria-hidden="true">
      {[1, 0.8, 0.6, 0.45, 0.3, 0.2].map((opacity) => (
        <div key={opacity} style={{ opacity }} className="flex h-16 items-center gap-3.5">
          <span className="h-12 w-12 rounded-[4px] bg-[#131317]" />
          <span className="h-3 w-32 rounded-full bg-[#1b1b21]" />
        </div>
      ))}
    </div>
  );
}
