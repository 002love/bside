import {
  memo,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { moodActions } from '@/components/dj/moodMenu';
import { useDjTalk, useMoodActions } from '@/components/dj/useDj';
import { folderActions } from '@/components/library/edit/folderActions';
import { isMenuKey, useEntryMenu, type MenuContent } from '@/components/library/edit/folderMenu';
import { moveInto } from '@/components/library/edit/folderMoves';
import { tellProblem } from '@/components/library/edit/notice';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { PinSign } from '@/components/library/LibraryTileParts';
import { useLibrary } from '@/components/library/useLibrary';
import { usePlayActions } from '@/components/library/usePlay';
import { panelRows, stepInTree, stripRows, type PanelRow } from '@/components/shell/leftPanel';
import { useTreeDrag } from '@/components/shell/treeDrag';
import {
  arranged,
  moveWithKey,
  placeText,
  rowAfter,
  TREE_ROW_HEIGHT,
  treeIndent,
  type TreeDrop,
  type TreeMove,
} from '@/components/shell/treeMoves';
import { TreeRow, type TreeRowProps } from '@/components/shell/TreeRow';
import { VirtualList } from '@/components/ui/VirtualList';
import { usePlayerCommands } from '@/hooks/usePlayerSelector';
import { pinPlaylist } from '@/lib/libraryEdits';
import { cn } from '@/lib/utils';
import type { DjMood } from '@/types/dj';
import type { Library } from '@/types/library';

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

/** Liked Songs, the DJ and its moods, pinned playlists, and the own ones in their folders. */
export const LibraryTree = memo(function LibraryTree(props: LibraryTreeProps) {
  const { data, error, retry } = useLibrary();
  if (data) return <Tree {...props} library={data} />;
  return (
    <div className="min-h-0 flex-1">
      {error && error !== 'unauthenticated' && (
        <NoAnswer isStrip={props.isStrip} onRetry={retry} />
      )}
      {!error && <Placeholder isStrip={props.isStrip} />}
    </div>
  );
});

const keyOf = (row: PanelRow) => row.key;

const NO_MOODS: DjMood[] = [];

/**
 * A mood has no page, so its row plays it. The focus stays on the list as a whole and the keys move
 * a mark in it, because rows that are out of sight are not there to be focused.
 */
const Tree = memo(function Tree({
  library,
  isStrip,
  openFolders,
  currentUri,
  onToggleFolder,
  onExpand,
}: LibraryTreeProps & { library: Library }) {
  const { open } = useLibraryNav();
  const { play, togglePlay } = usePlayerCommands();
  const { isFromNow, isPlayingNow } = usePlayActions();
  const { data: talk } = useDjTalk();
  const { mood: moodOn, playMood } = useMoodActions(talk);
  const moods = talk?.moods ?? NO_MOODS;
  const { openAt, openNextTo, isOpen: isMenuOpen, menu } = useEntryMenu();
  const listId = useId();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [markedKey, setMarkedKey] = useState<string | null>(null);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [isKeyboard, setIsKeyboard] = useState(false);
  const [said, setSaid] = useState('');

  const rows = useMemo(() => {
    const all = panelRows(library, openFolders, moods);
    return isStrip ? stripRows(all) : all;
  }, [library, openFolders, moods, isStrip]);

  const change = (row: PanelRow, move: TreeMove, shown: ReadonlySet<string> = openFolders) => {
    const after = panelRows(arranged(library, row, move), shown, moods);
    const moved = rowAfter(after, row, move);
    if (move.kind === 'pin') {
      pinPlaylist(row.card!, move.before).catch(tellProblem);
    } else {
      const shouldUnpin =
        row.isPinned ||
        (move.folder === null &&
          row.uri !== null &&
          library.pins.some((pin) => pin.uri === row.uri));
      moveInto(
        library,
        { item: row.folderId ?? row.uri!, name: row.name },
        move.folder,
        move.before,
        shouldUnpin,
      );
    }
    if (!moved) return;
    setMarkedKey(moved.key);
    setSaid(placeText(after, moved));
    return after.indexOf(moved);
  };

  const { held, labelRef, handlers } = useTreeDrag({
    scrollerRef,
    rows,
    entries: library.entries,
    isOff: isStrip,
    onOpenFolder: onToggleFolder,
    onDrop: change,
  });
  const heldRow = held ? rows.find((row) => row.key === held.key) : undefined;

  const activate = useCallback(
    (row: PanelRow) => {
      setMarkedKey(row.key);
      if (row.mood) playMood(row.mood);
      else if (row.uri) open(row.uri);
      else if (isStrip) onExpand(row.folderId!);
      else onToggleFolder(row.folderId!);
    },
    [open, playMood, isStrip, onExpand, onToggleFolder],
  );
  const handleToggle = useCallback(
    (row: PanelRow) => {
      setMarkedKey(row.key);
      onToggleFolder(row.toggle!);
    },
    [onToggleFolder],
  );
  const menuContent = useCallback(
    ({ uri, folderId, name, detail, imageUrl, card, mood }: PanelRow): MenuContent => {
      if (folderId) return folderActions({ id: folderId, name });
      if (mood) {
        return moodActions(mood, isPlayingNow() && mood.id === moodOn?.id, () => playMood(mood));
      }
      return { uri: uri!, name, detail, imageUrl, playlist: card ?? undefined };
    },
    [isPlayingNow, moodOn, playMood],
  );
  const handleMenu = useCallback(
    (event: MouseEvent, row: PanelRow) => {
      setMenuKey(row.key);
      openAt(event, menuContent(row));
    },
    [openAt, menuContent],
  );
  const sourceOf = useCallback(
    ({ kind, mood, isOpen }: PanelRow): TreeRowProps['source'] => {
      if (mood) return mood.id === moodOn?.id ? 'on' : 'off';
      // The row of the DJ stands for its moods while they are put away.
      return kind === 'dj' && isOpen && moodOn ? 'off' : 'ask';
    },
    [moodOn],
  );
  const handlePlay = useCallback(
    (row: PanelRow) => {
      setMarkedKey(row.key);
      if (!row.uri) return;
      const source = sourceOf(row);
      if (source === 'on' || (source === 'ask' && isFromNow(row.uri))) void togglePlay();
      else void play({ context_uri: row.uri });
    },
    [sourceOf, isFromNow, play, togglePlay],
  );
  const canPlayRow = (row: PanelRow) =>
    row.uri !== null &&
    row.card?.total_songs !== 0 &&
    !(row.kind === 'liked' && library.liked_total === 0);

  const indexOf = (key: string | null) => rows.findIndex((row) => row.key === key);
  const current = rows.findIndex((row) => row.uri !== null && row.uri === currentUri);
  const marked = Math.max(indexOf(markedKey) >= 0 ? indexOf(markedKey) : current, 0);
  const rowId = (index: number) => `${listId}-${index}`;

  const scrollTo = (index: number) => {
    const scroller = scrollerRef.current!;
    const top = index * TREE_ROW_HEIGHT;
    const lowest = top + TREE_ROW_HEIGHT - scroller.clientHeight;
    if (scroller.scrollTop > top) scroller.scrollTop = top;
    else if (scroller.scrollTop < lowest) scroller.scrollTop = lowest;
  };

  const moveMarked = (key: string): boolean => {
    const row = rows[marked];
    const move = moveWithKey(rows, library.entries, row, key);
    if (!move) return false;
    const folder = move.kind === 'move' ? move.folder : null;
    const isClosed = folder !== null && !openFolders.has(folder);
    // Otherwise it would be gone from sight, and the mark with it.
    if (isClosed) onToggleFolder(folder);
    const index = change(row, move, isClosed ? new Set([...openFolders, folder]) : openFolders);
    if (index !== undefined) scrollTo(index);
    return true;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isMenuKey(event)) {
      event.preventDefault();
      const row = document.getElementById(rowId(marked));
      if (!row) return;
      setMenuKey(rows[marked].key);
      openNextTo(row, menuContent(rows[marked]));
      return;
    }
    if (event.metaKey || event.ctrlKey || held) return;
    if (event.altKey) {
      if (!event.key.startsWith('Arrow') || isStrip) return;
      // The browser goes back with these keys, also from where there is nothing to move.
      event.preventDefault();
      if (moveMarked(event.key)) setIsKeyboard(true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      activate(rows[marked]);
      return;
    }
    const step = stepInTree(rows, marked, event.key);
    if (!step) return;
    event.preventDefault();
    setIsKeyboard(true);
    setMarkedKey(rows[step.index].key);
    if (step.toggle) {
      if (isStrip) onExpand(step.toggle);
      else onToggleFolder(step.toggle);
    }
    scrollTo(step.index);
  };

  const pinEnd = useMemo(() => {
    let last = -1;
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].isPinned) last = i;
    }
    return last >= 0 && last + 1 < rows.length ? last + 1 : null;
  }, [rows]);

  return (
    <>
      <div
        ref={scrollerRef}
        role="tree"
        data-dragging={held ? '' : undefined}
        aria-label="Your playlists"
        aria-describedby={isStrip ? undefined : `${listId}-help`}
        aria-activedescendant={rowId(marked)}
        tabIndex={0}
        {...handlers}
        onPointerDown={(event) => {
          setIsKeyboard(false);
          handlers.onPointerDown(event);
        }}
        onKeyDown={handleKeyDown}
        onFocus={(event) => setIsKeyboard(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => setIsKeyboard(false)}
        className={cn(
          'group/tree min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none',
          isStrip ? '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden' : 'px-2.5',
          held && 'cursor-grabbing',
        )}
      >
        <div className="relative">
          <VirtualList
            items={rows}
            rowHeight={TREE_ROW_HEIGHT}
            getKey={keyOf}
            renderRow={(row, index) => (
              <TreeRow
                row={row}
                id={rowId(index)}
                isStrip={isStrip}
                isOnScreen={index === current}
                isMarked={isKeyboard && index === marked}
                hasMenu={isMenuOpen && row.key === menuKey}
                source={sourceOf(row)}
                canPlay={canPlayRow(row)}
                isHeld={held !== null && `${row.key}/`.startsWith(`${held.key}/`)}
                takesIn={held?.drop?.intoKey === row.key}
                onPress={activate}
                onPlay={handlePlay}
                onToggle={handleToggle}
                onMenu={handleMenu}
              />
            )}
          />
          {!isStrip && pinEnd !== null && (
            <div
              data-pin-divider=""
              aria-hidden="true"
              style={{ transform: `translateY(${pinEnd * TREE_ROW_HEIGHT - 1}px)` }}
              className="pointer-events-none absolute top-0 right-2.5 left-2.5 h-px bg-white/[0.07]"
            />
          )}
          {held?.drop?.line && (
            <LandingLine
              {...held.drop.line}
              isPin={held.drop.move.kind === 'pin'}
              pinEnd={pinEnd}
            />
          )}
        </div>
      </div>
      {menu}
      <p id={`${listId}-help`} hidden>
        Hold Alt and press an arrow key to move a playlist or a folder.
      </p>
      <p aria-live="polite" className="sr-only">
        {said}
      </p>
      {heldRow && (
        <HeldLabel ref={labelRef} name={heldRow.name} isPin={held?.drop?.move.kind === 'pin'} />
      )}
    </>
  );
});

/** Where the row lands that is held, as far in as it will stand. */
function LandingLine({
  index,
  depth,
  isPin,
  pinEnd,
}: NonNullable<TreeDrop['line']> & { isPin: boolean; pinEnd: number | null }) {
  const offset = pinEnd !== null && index === pinEnd ? (isPin ? -4 : 1) : -2;
  return (
    <div
      data-tree-line=""
      aria-hidden="true"
      style={{
        transform: `translateY(${index * TREE_ROW_HEIGHT + offset}px)`,
        left: treeIndent(depth) + 10,
      }}
      className="pointer-events-none absolute top-0 right-2 h-0.5 rounded-full bg-[var(--accent-ember)]"
    />
  );
}

/** The name of what is held, at the pointer. Whoever holds it moves it. */
function HeldLabel({
  ref,
  name,
  isPin,
}: {
  ref: RefObject<HTMLDivElement | null>;
  name: string;
  isPin: boolean;
}) {
  return createPortal(
    <div
      ref={ref}
      data-tree-label=""
      aria-hidden="true"
      // It is a popover to the panel below, which leaves Escape to it then.
      style={{ borderRadius: 8 }}
      className="bside-popover pointer-events-none fixed top-0 left-0 z-[100] flex max-w-[220px] items-center gap-2 px-2.5 py-1.5 text-[13px] will-change-transform"
    >
      {isPin && (
        <span className="shrink-0 [&_svg]:text-[var(--accent-ember)]">
          <PinSign />
        </span>
      )}
      <span className="truncate">{name}</span>
    </div>,
    document.body,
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
