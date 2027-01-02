import { memo, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { MoodRecord } from '@/components/dj/MoodRecord';
import { askAhead } from '@/components/library/askAhead';
import { PinSign } from '@/components/library/LibraryTileParts';
import { ThingArt } from '@/components/library/ThingArt';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { PixelEq } from '@/components/PixelEq';
import type { PanelRow } from '@/components/shell/leftPanel';
import { treeIndent } from '@/components/shell/treeMoves';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface TreeRowProps {
  row: PanelRow;
  id: string;
  /** Only the cover. */
  isStrip: boolean;
  /** The page on the screen is about it. */
  isOnScreen: boolean;
  /** The keys are on it. */
  isMarked: boolean;
  hasMenu: boolean;
  /** The player plays from it. */
  isSource: boolean;
  isPlaying: boolean;
  /** The DJ is actively speaking a voice break. */
  isSpeaking?: boolean;
  /** Pressing its cover starts or pauses playback. */
  canPlay: boolean;
  /** It is in the hand, or in the folder that is. */
  isHeld: boolean;
  /** Something held over it goes into this folder. */
  takesIn: boolean;
  onPress: (row: PanelRow) => void;
  /** Plays or pauses it from its cover, without opening its page. */
  onPlay: (row: PanelRow) => void;
  /** Opens or closes what is below it. */
  onToggle: (row: PanelRow) => void;
  onMenu: (event: MouseEvent, row: PanelRow) => void;
}

/** On the arrow or on the cover, which do something else than the row. */
const isOnOwnButton = ({ target }: { target: EventTarget }) =>
  target instanceof Element && target.closest('[data-tree-toggle], [data-tree-play]') !== null;

export const TreeRow = memo(function TreeRow({
  row,
  id,
  isStrip,
  isOnScreen,
  isMarked,
  hasMenu,
  isSource,
  isPlaying,
  isSpeaking = false,
  canPlay,
  isHeld,
  takesIn,
  onPress,
  onPlay,
  onToggle,
  onMenu,
}: TreeRowProps) {
  const isMood = row.kind === 'mood';
  const isOn = isSource && isPlaying;
  const label = isMood ? `${isOn ? 'Pause' : 'Play'} ${row.name}` : isStrip ? row.name : null;
  const pinned = row.isPinned ? ', pinned' : '';
  const item = {
    id,
    role: 'treeitem',
    'data-row-key': row.key,
    'aria-level': row.depth + 1,
    'aria-selected': isOnScreen,
    'aria-expanded': row.toggle ? row.isOpen : undefined,
    'aria-label': label === null ? undefined : `${label}${pinned}`,
    onPointerDown: (event: PointerEvent) => {
      if (row.uri !== null && !isMood && !isOnOwnButton(event)) askAhead(row.uri, event);
    },
    onClick: () => onPress(row),
    onDoubleClick: canPlay
      ? (event: MouseEvent) => {
          // It only ever starts the music. What plays already goes on.
          if (isOn) return;
          if (!isOnOwnButton(event)) onPlay(row);
        }
      : undefined,
    onContextMenu: (event: MouseEvent) => onMenu(event, row),
  } as const;
  const plate = cn(
    'transition-colors duration-150',
    isOnScreen
      ? 'bg-[var(--surface-raised)]'
      : hasMenu
        ? 'bg-white/[0.055]'
        : 'group-hover/row:bg-white/[0.055]',
    isMarked && 'ring-2 ring-[var(--border-focus)] ring-inset',
    takesIn && 'ring-2 ring-[var(--accent-ember)] ring-inset',
  );

  if (isStrip) {
    return (
      <StripRow row={row} isMarked={isMarked}>
        <div
          {...item}
          className="group/row relative flex h-full cursor-pointer items-center justify-center"
        >
          <span className={cn('rounded-[9px] p-1', plate)}>
            <RowArt row={row} isSpeaking={isSpeaking} className="h-[42px] w-[42px]" />
          </span>
          {isSource && <PixelEq active={isPlaying} className="absolute right-[2px] h-2.5" />}
        </div>
      </StripRow>
    );
  }
  return (
    <div
      {...item}
      data-takes-in={takesIn || undefined}
      style={{ marginLeft: treeIndent(row.depth) }}
      className={cn(
        'group/row flex h-[50px] cursor-pointer items-center gap-3 rounded-[8px] px-2.5 select-none',
        plate,
        isHeld && 'opacity-40',
      )}
    >
      <RowCover
        row={row}
        isOn={isOn}
        isSpeaking={isSpeaking}
        canPlay={canPlay}
        onPlay={onPlay}
      />
      <span className="min-w-0 flex-1 leading-[1.4]">
        <span className="block truncate text-[14px] text-white">{row.name}</span>
        {row.detail && (
          <span className="block truncate text-[13px] text-[var(--ink-body)]">{row.detail}</span>
        )}
      </span>
      {isSource && <PixelEq active={isPlaying} className="h-3 shrink-0" />}
      {isMood && <PlaySign isOn={isOn} />}
      {row.isPinned && <PinSign />}
      {row.folderId && <FolderSign isOpen={row.isOpen} />}
      {row.toggle && !row.folderId && (
        // The row itself has a page to open. The arrow keys do the same as this.
        <span
          title={row.isOpen ? 'Hide moods' : 'Show moods'}
          data-tree-toggle=""
          onClick={(event) => {
            event.stopPropagation();
            onToggle(row);
          }}
          className="-my-2 -mr-2.5 flex h-[50px] w-9 shrink-0 items-center justify-center [&:hover>svg]:text-white"
        >
          <FolderSign isOpen={row.isOpen} />
        </span>
      )}
    </div>
  );
});

function RowArt({
  row,
  isSpeaking,
  className,
}: {
  row: PanelRow;
  isSpeaking: boolean;
  className: string;
}) {
  if (row.kind === 'mood') return <MoodRecord mood={row.mood} isSmall className={className} />;
  return (
    <ThingArt
      kind={row.kind}
      imageUrl={row.imageUrl}
      isSmall
      isStill
      speaking={row.kind === 'dj' && isSpeaking}
      className={className}
    />
  );
}

/** The cover, with a play sign over it under the pointer when pressing it starts playback. */
function RowCover({
  row,
  isOn,
  isSpeaking,
  canPlay,
  onPlay,
}: {
  row: PanelRow;
  isOn: boolean;
  isSpeaking: boolean;
  canPlay: boolean;
  onPlay: (row: PanelRow) => void;
}) {
  const art = <RowArt row={row} isSpeaking={isSpeaking} className="h-[38px] w-[38px]" />;
  if (!canPlay) return art;
  const Icon = isOn ? PauseIcon : PlayIcon;
  const label = `${isOn ? 'Pause' : 'Play'} ${row.name}`;
  return (
    <span className="group/cover relative shrink-0">
      {art}
      <span
        data-tree-play=""
        title={label}
        onClick={(event) => {
          event.stopPropagation();
          onPlay(row);
        }}
        className="absolute inset-0 hidden cursor-pointer items-center justify-center rounded-[4px] bg-black/60 text-white opacity-0 transition-opacity duration-150 group-hover/cover:opacity-100 group-data-[dragging]/tree:pointer-events-none group-data-[dragging]/tree:opacity-0 [@media(hover:hover)]:flex"
      >
        <Icon className="h-[18px] w-[18px] transition-transform duration-100 group-active/cover:scale-90" />
      </span>
    </span>
  );
}

/** Tells under the pointer that the row plays instead of opening a page. */
function PlaySign({ isOn }: { isOn: boolean }) {
  const Icon = isOn ? PauseIcon : PlayIcon;
  return (
    <Icon
      aria-hidden="true"
      className="hidden h-4 w-4 shrink-0 text-white group-hover/row:block"
    />
  );
}

function FolderSign({ isOpen }: { isOpen: boolean }) {
  const Icon = isOpen ? ChevronDown : ChevronRight;
  return <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--ink-body)]" />;
}

/** A cover with its name beside it, under the pointer and where the keys are. */
function StripRow({
  row,
  isMarked,
  children,
}: {
  row: PanelRow;
  isMarked: boolean;
  children: ReactNode;
}) {
  const [isHovered, setIsHovered] = useState(false);
  return (
    <Tooltip open={isHovered || isMarked} onOpenChange={setIsHovered}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={0} className="text-[13px]">
        {row.name}
        {row.detail && <span className="block text-[var(--ink-secondary)]">{row.detail}</span>}
      </TooltipContent>
    </Tooltip>
  );
}
