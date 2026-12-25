import {
  memo,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { ThingArt } from '@/components/library/ThingArt';
import { useLibrary } from '@/components/library/useLibrary';
import { usePlay } from '@/components/library/usePlay';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { PixelEq } from '@/components/PixelEq';
import { panelRows, stepInTree, stripRows, type PanelRow } from '@/components/shell/leftPanel';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { VirtualList } from '@/components/ui/VirtualList';
import { cn } from '@/lib/utils';

const ROW_HEIGHT = 52;
const INDENT = 18;
/** Deeper folders do not move further in: names need the room. */
const MAX_INDENTS = 3;

export interface LibraryTreeProps {
  /** Covers only, without what is in folders. */
  isStrip: boolean;
  openFolders: ReadonlySet<string>;
  /** What the page on the screen is about. */
  currentUri: string | null;
  onToggleFolder: (folderId: string) => void;
  /** Shows the whole panel with this folder open. */
  onExpand: (folderId: string) => void;
}

const keyOf = (row: PanelRow) => row.key;

/**
 * Liked Songs, the DJ, own playlists and folders. The DJ has no page, so its row plays it. The focus stays on the list as a whole and the keys move a
 * mark in it, because rows that are out of sight are not there to be focused.
 */
export const LibraryTree = memo(function LibraryTree({
  isStrip,
  openFolders,
  currentUri,
  onToggleFolder,
  onExpand,
}: LibraryTreeProps) {
  const { open } = useLibraryNav();
  const { isFrom, isPlaying, playThing } = usePlay();
  const { data, error, retry } = useLibrary();
  const listId = useId();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [markedKey, setMarkedKey] = useState<string | null>(null);
  const [isKeyboard, setIsKeyboard] = useState(false);

  const rows = useMemo(() => {
    const all = panelRows(data?.entries ?? [], data?.liked_total ?? null, openFolders);
    return isStrip ? stripRows(all) : all;
  }, [data, openFolders, isStrip]);

  const activate = useCallback(
    (row: PanelRow) => {
      setMarkedKey(row.key);
      if (row.kind === 'dj') playThing(row.uri!);
      else if (row.uri) open(row.uri);
      else if (isStrip) onExpand(row.folderId!);
      else onToggleFolder(row.folderId!);
    },
    [open, playThing, isStrip, onExpand, onToggleFolder],
  );

  if (!data) {
    return (
      <div className="min-h-0 flex-1">
        {error && error !== 'unauthenticated' && <NoAnswer isStrip={isStrip} onRetry={retry} />}
        {!error && <Placeholder isStrip={isStrip} />}
      </div>
    );
  }

  const known = (key: string | null) => rows.findIndex((row) => row.key === key);
  const current = rows.findIndex((row) => row.uri !== null && row.uri === currentUri);
  const marked = Math.max(known(markedKey) >= 0 ? known(markedKey) : current, 0);
  const rowId = (index: number) => `${listId}-${index}`;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      activate(rows[marked]);
      return;
    }
    const step = stepInTree(rows, marked, event.key);
    if (!step) return;
    event.preventDefault();
    setMarkedKey(rows[step.index].key);
    if (step.toggle) {
      if (isStrip) onExpand(step.toggle);
      else onToggleFolder(step.toggle);
    }
    const scroller = scrollerRef.current!;
    const top = step.index * ROW_HEIGHT;
    const lowest = top + ROW_HEIGHT - scroller.clientHeight;
    if (scroller.scrollTop > top) scroller.scrollTop = top;
    else if (scroller.scrollTop < lowest) scroller.scrollTop = lowest;
  };

  return (
    <div
      ref={scrollerRef}
      role="tree"
      aria-label="Your playlists"
      aria-activedescendant={rowId(marked)}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onFocus={(event) => setIsKeyboard(event.currentTarget.matches(':focus-visible'))}
      onBlur={() => setIsKeyboard(false)}
      className={cn(
        'min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none',
        isStrip ? '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden' : 'px-2.5',
      )}
    >
      <VirtualList
        items={rows}
        rowHeight={ROW_HEIGHT}
        getKey={keyOf}
        renderRow={(row, index) => {
          const isOnScreen = index === current;
          const isMarked = isKeyboard && index === marked;
          const isSource = row.uri !== null && isFrom(row.uri);
          const item = {
            id: rowId(index),
            role: 'treeitem',
            'aria-level': row.depth + 1,
            'aria-selected': isOnScreen,
            'aria-expanded': row.folderId ? row.kind === 'folder-open' : undefined,
            'aria-label': row.kind === 'dj' ? `${isSource && isPlaying ? 'Pause' : 'Play'} DJ` : undefined,
            onClick: () => activate(row),
          } as const;
          if (isStrip) {
            return (
              <StripRow row={row} isMarked={isMarked}>
                <div
                  {...item}
                  aria-label={item['aria-label'] ?? row.name}
                  className="group/row relative flex h-full cursor-pointer items-center justify-center"
                >
                  <span className={cn('rounded-[9px] p-1', plate(isOnScreen, isMarked))}>
                    <ThingArt
                      kind={row.kind}
                      imageUrl={row.imageUrl}
                      isSmall
                      className="h-[42px] w-[42px]"
                    />
                  </span>
                  {isSource && (
                    <PixelEq active={isPlaying} className="absolute right-[2px] h-2.5" />
                  )}
                </div>
              </StripRow>
            );
          }
          return (
            <div
              {...item}
              style={{ marginLeft: Math.min(row.depth, MAX_INDENTS) * INDENT }}
              className={cn(
                'group/row flex h-[50px] cursor-pointer items-center gap-3 rounded-[8px] px-2.5 select-none',
                plate(isOnScreen, isMarked),
              )}
            >
              <ThingArt
                kind={row.kind}
                imageUrl={row.imageUrl}
                isSmall
                className="h-[38px] w-[38px]"
              />
              <span className="min-w-0 flex-1 leading-[1.4]">
                <span className="block truncate text-[14px] text-white">{row.name}</span>
                {row.detail && (
                  <span className="block truncate text-[13px] text-[var(--ink-body)]">
                    {row.detail}
                  </span>
                )}
              </span>
              {isSource && <PixelEq active={isPlaying} className="h-3 shrink-0" />}
              {row.kind === 'dj' && <PlaySign isOn={isSource && isPlaying} />}
              {row.folderId && <FolderSign isOpen={row.kind === 'folder-open'} />}
            </div>
          );
        }}
      />
    </div>
  );
});

function plate(isOnScreen: boolean, isMarked: boolean): string {
  return cn(
    'transition-colors duration-150',
    isOnScreen ? 'bg-[var(--surface-raised)]' : 'group-hover/row:bg-white/[0.055]',
    isMarked && 'ring-2 ring-[var(--border-focus)] ring-inset',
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

/** The place of the list while it is asked for the very first time. */
function Placeholder({ isStrip }: { isStrip: boolean }) {
  return (
    <div aria-hidden="true" className={cn(!isStrip && 'px-2.5')}>
      {[1, 0.7, 0.4].map((opacity) => (
        <div
          key={opacity}
          style={{ opacity }}
          className={cn('flex h-[52px] items-center gap-3', isStrip ? 'justify-center' : 'px-2.5')}
        >
          <span
            className={cn(
              'rounded-[4px] bg-[var(--surface-group)]',
              isStrip ? 'h-[42px] w-[42px]' : 'h-[38px] w-[38px]',
            )}
          />
          {!isStrip && <span className="h-3 w-24 rounded-[4px] bg-[var(--surface-group)]" />}
        </div>
      ))}
    </div>
  );
}

function NoAnswer({ isStrip, onRetry }: { isStrip: boolean; onRetry: () => void }) {
  const button = (
    <button
      type="button"
      onClick={onRetry}
      className="tactile-press min-h-8 cursor-pointer rounded-[6px] text-[13px] font-medium text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
    >
      Try again
    </button>
  );
  if (isStrip) return <div className="px-1 text-center">{button}</div>;
  return (
    <div className="px-5 pt-1">
      <p className="text-[13px] text-[var(--ink-secondary)]">Your playlists did not load.</p>
      {button}
    </div>
  );
}
