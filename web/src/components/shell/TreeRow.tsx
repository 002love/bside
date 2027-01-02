import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { MoodRecord } from '@/components/dj/MoodRecord';
import { askAhead } from '@/components/library/askAhead';
import { PinSign } from '@/components/library/LibraryTileParts';
import { ThingArt } from '@/components/library/ThingArt';
import { useIsDjSpeaking, useIsPlaying, useThingStatus } from '@/components/library/usePlay';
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
  /**
   * Whether the player plays from it: `ask` the player whether that is its `uri`, or known from the
   * talk with the DJ, which has moods that share one place.
   */
  source: 'ask' | 'on' | 'off';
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
  source,
  canPlay,
  isHeld,
  takesIn,
  onPress,
  onPlay,
  onToggle,
  onMenu,
}: TreeRowProps) {
  const isMood = row.kind === 'mood';
  // Asked for here and not by the tree, so that only the rows it is about are drawn again.
  const status = useThingStatus(source === 'ask' ? row.uri : null);
  const isMoodOn = useIsPlaying(source === 'on');
  const isSpeaking = useIsDjSpeaking(row.kind === 'dj');
  const isSource = source === 'on' || status !== 'none';
  const isOn = isMoodOn || status === 'playing';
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
      <StripRow row={row} item={item} isMarked={isMarked}>
        <span className={cn('rounded-[9px] p-1', plate)}>
          <RowArt row={row} isSpeaking={isSpeaking} className="h-[42px] w-[42px]" />
        </span>
        {isSource && <PixelEq active={isOn} className="absolute right-[2px] h-2.5" />}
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
      {isSource && <PixelEq active={isOn} className="h-3 shrink-0" />}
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

/** Where the pointer came onto a row. */
type Entry = Pick<PointerEventInit, 'clientX' | 'clientY' | 'pointerType'>;

/** What comes from the name beside the row goes through React as if it were in the row. */
const isInside = ({ currentTarget, target }: { currentTarget: Element; target: EventTarget }) =>
  target instanceof Node && currentTarget.contains(target);

/**
 * A cover with its name beside it, under the pointer and where the keys are. Most rows are never
 * pointed at, so the name is prepared when that happens for the first time. The row itself has to
 * stay what it is then: another element in its place would start its colors anew.
 */
function StripRow({
  row,
  item,
  isMarked,
  children,
}: {
  row: PanelRow;
  item: {
    onPointerDown: (event: PointerEvent) => void;
    onClick: () => void;
    onDoubleClick?: (event: MouseEvent) => void;
    onContextMenu: (event: MouseEvent) => void;
  };
  isMarked: boolean;
  children: ReactNode;
}) {
  const nameId = useId();
  const entry = useRef<Entry | null>(null);
  const [hasName, setHasName] = useState(isMarked);
  const [isHovered, setIsHovered] = useState(false);
  if (isMarked && !hasName) setHasName(true);
  const isOpen = isHovered || isMarked;
  return (
    <div
      {...item}
      aria-describedby={isOpen ? nameId : undefined}
      onPointerEnter={({ clientX, clientY, pointerType }) => {
        if (pointerType === 'touch') return;
        entry.current = { clientX, clientY, pointerType };
        setHasName(true);
      }}
      onPointerLeave={() => {
        entry.current = null;
      }}
      onPointerDown={(event) => isInside(event) && item.onPointerDown(event)}
      onClick={(event) => isInside(event) && item.onClick()}
      onDoubleClick={(event) => isInside(event) && item.onDoubleClick?.(event)}
      onContextMenu={(event) => isInside(event) && item.onContextMenu(event)}
      className="group/row relative flex h-full cursor-pointer items-center justify-center"
    >
      {children}
      {hasName && (
        <StripName row={row} id={nameId} isOpen={isOpen} onOpenChange={setIsHovered} entry={entry} />
      )}
    </div>
  );
}

function StripName({
  row,
  id,
  isOpen,
  onOpenChange,
  entry,
}: {
  row: PanelRow;
  id: string;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  entry: RefObject<Entry | null>;
}) {
  const place = useRef<HTMLButtonElement>(null);
  // The pointer that brought this here may not move again, and the name waits for a move.
  useLayoutEffect(() => {
    if (!entry.current) return;
    place.current?.dispatchEvent(
      new window.PointerEvent('pointermove', { ...entry.current, bubbles: true }),
    );
  }, [entry]);
  return (
    <Tooltip open={isOpen} onOpenChange={onOpenChange}>
      <TooltipTrigger asChild ref={place}>
        <span aria-hidden="true" className="absolute inset-0" />
      </TooltipTrigger>
      <TooltipContent id={id} side="right" sideOffset={0} className="text-[13px]">
        {row.name}
        {row.detail && <span className="block text-[var(--ink-secondary)]">{row.detail}</span>}
      </TooltipContent>
    </Tooltip>
  );
}
