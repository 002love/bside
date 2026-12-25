import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react';
import { askNewPlaylist } from '@/components/library/edit/dialogs';
import { changeProblem, tell } from '@/components/library/edit/notice';
import { closePicker, isPickerOpen, type OpenedPicker } from '@/components/library/edit/picker';
import { markOf, pickSong, usePicked } from '@/components/library/edit/pickerMarks';
import {
  foldersWith,
  foundRows,
  NOTE_LINE,
  noteHeight,
  PICKER_ROW,
  pickerRows,
  rowsAtMost,
  type PickerRow,
} from '@/components/library/edit/pickerRows';
import { CheckSign } from '@/components/library/edit/SaveButton';
import { ThingArt } from '@/components/library/ThingArt';
import { useAnswer } from '@/components/library/useAnswer';
import { useLibrary } from '@/components/library/useLibrary';
import { problemText } from '@/components/library/words';
import { VirtualList } from '@/components/ui/VirtualList';
import { holdingUrl, isHolding } from '@/lib/libraryApi';
import { saveSong } from '@/lib/libraryEdits';
import { useSavedSong } from '@/lib/savedSongs';
import { cn } from '@/lib/utils';
import { LIKED_SONGS_URI, type LibraryEntry } from '@/types/library';

/** The half row says that there are more. */
const MOST_ROWS = 7.5;
/** Everything around the list: the field, "New playlist" and the line below it. */
const AROUND = 113;
const INDENT = 18;
/** Deeper folders do not move further in: names need the room. */
const MAX_INDENTS = 3;

const NOTHING: LibraryEntry[] = [];
const NONE: ReadonlySet<string> = new Set();
const NO_NOTES: ReadonlyMap<string, string> = new Map();
/** The place of "New playlist" for the arrow keys, above the first row. */
const NEW = 'new';

interface ListedRow extends PickerRow {
  /** What became of the last press, if that has to be said. */
  note: string | null;
}

const keyOf = (row: ListedRow) => row.key;
const heightOf = (row: ListedRow) => PICKER_ROW + noteHeight(row.note);

/** Everything in the picker. The focus stays in the field, and the arrow keys move a mark. */
export function PickerList({
  request,
  ref,
}: {
  request: OpenedPicker;
  ref: Ref<HTMLDivElement>;
}) {
  const { id: requestId, songUri, songName } = request;
  const id = useId();
  const { data, error, retry } = useLibrary();
  const holding = useAnswer(holdingUrl(songUri), isHolding);
  const isLiked = useSavedSong(songUri);
  const picked = usePicked();
  const fieldRef = useRef<HTMLInputElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  const [text, setText] = useState('');
  const [openFolders, setOpenFolders] = useState(NONE);
  const [notes, setNotes] = useState(NO_NOTES);
  const [markedKey, setMarkedKey] = useState<string | null>(null);

  const entries = data?.entries ?? NOTHING;
  const held = useMemo(
    () => holding.data && new Set(holding.data.playlists),
    [holding.data],
  );

  // Folders with the song open once, and only while nobody could press the wrong row by that.
  const [isBegun, setIsBegun] = useState(false);
  const begin = () => setIsBegun(true);
  if (!isBegun && data && held) {
    setIsBegun(true);
    setOpenFolders(new Set(foldersWith(entries, (uri) => held.has(uri))));
  }

  const markFor = useCallback(
    (uri: string) => (uri === LIKED_SONGS_URI ? isLiked : markOf(picked, songUri, uri, held)),
    [isLiked, picked, songUri, held],
  );
  const foldersWithSong = useMemo(
    () => new Set(foldersWith(entries, (uri) => markFor(uri) === true)),
    [entries, markFor],
  );

  const isSearching = text.trim() !== '';
  const rows = useMemo(
    () =>
      (isSearching ? foundRows(entries, text) : pickerRows(entries, openFolders)).map(
        (row): ListedRow => ({ ...row, note: (row.uri && notes.get(row.uri)) ?? null }),
      ),
    [isSearching, entries, text, openFolders, notes],
  );
  const shownRows = useRef(rows);
  useEffect(() => {
    shownRows.current = rows;
  }, [rows]);

  // In the next frame: until then it is not visible, and a menu may still give the focus back.
  useEffect(() => {
    const frame = requestAnimationFrame(() => fieldRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  const setNote = (uri: string, note: string | null) =>
    setNotes((all) => {
      if (!note && !all.has(uri)) return all;
      const next = new Map(all);
      if (note) next.set(uri, note);
      else next.delete(uri);
      return next;
    });

  /** Says it at the row, or at the bottom of the window if that is out of sight. */
  const say = (row: PickerRow, words: string) => {
    const isThere = shownRows.current.some((other) => other.uri === row.uri);
    if (isThere && isPickerOpen(requestId)) setNote(row.uri!, words);
    else tell(`${row.name}: ${words}`);
  };

  const toggleFolder = (folderId: string) => {
    begin();
    setOpenFolders((all) => {
      const next = new Set(all);
      if (!next.delete(folderId)) next.add(folderId);
      return next;
    });
  };

  const press = (row: PickerRow) => {
    if (row.uri === null) {
      toggleFolder(row.folderId!);
      return;
    }
    setNote(row.uri, null);
    const was = markFor(row.uri);
    const change =
      row.uri === LIKED_SONGS_URI
        ? saveSong(songUri, !was)
        : pickSong(songUri, row.uri, !was, was).then((end) => {
            if (end === 'was-there') say(row, 'It already had this song.');
          });
    change.catch((err: unknown) => say(row, changeProblem(err)));
  };
  // The rows only get to know this one, so that they are not all drawn again with every change.
  const latestPress = useRef(press);
  useEffect(() => {
    latestPress.current = press;
  });
  const pressRow = useCallback((row: PickerRow) => latestPress.current(row), []);

  const askForNew = () => {
    closePicker();
    askNewPlaylist({ song: { uri: songUri, name: songName } });
  };

  // While searching, Enter means the first match until the arrow keys say otherwise.
  const keyIndex = rows.findIndex((row) => row.key === markedKey);
  const isNewMarked = markedKey === NEW;
  const markedIndex = keyIndex >= 0 ? keyIndex : isSearching && !isNewMarked ? 0 : -1;
  const marked = rows[markedIndex] ?? null;
  const rowId = (index: number) => `${id}-${index}`;
  const newId = `${id}-new`;
  const listId = `${id}-list`;

  const moveTo = (index: number) => {
    setMarkedKey(index < 0 ? NEW : rows[index].key);
    const scroller = scrollerRef.current;
    if (index < 0 || !scroller) return;
    const top = rows.slice(0, index).reduce((sum, row) => sum + heightOf(row), 0);
    const lowest = top + heightOf(rows[index]) - scroller.clientHeight;
    if (scroller.scrollTop > top) scroller.scrollTop = top;
    else if (scroller.scrollTop < lowest) scroller.scrollTop = lowest;
  };

  /** Moves the mark or opens a folder. False for keys that mean nothing here. */
  const step = (key: string): boolean => {
    if (key === 'ArrowDown') {
      const isAtField = !marked && !isNewMarked;
      const next = isAtField ? -1 : markedIndex + 1;
      if (next < rows.length) moveTo(next);
      return true;
    }
    if (key === 'ArrowUp') {
      if (marked) moveTo(markedIndex - 1);
      else setMarkedKey(null);
      return true;
    }
    // To the sides they move in the text, unless they have left it.
    if (keyIndex < 0 || !marked) return false;
    if (key === 'ArrowRight') {
      if (marked.kind === 'folder') toggleFolder(marked.folderId!);
      else if (marked.kind === 'folder-open') moveTo(markedIndex + 1);
      return true;
    }
    if (key === 'ArrowLeft') {
      if (marked.kind === 'folder-open') {
        toggleFolder(marked.folderId!);
      } else if (marked.depth > 0) {
        let parent = markedIndex - 1;
        while (rows[parent].depth >= marked.depth) parent -= 1;
        moveTo(parent);
      }
      return true;
    }
    return false;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      // Only the picker closes, not what is below it as well.
      event.preventDefault();
      event.stopPropagation();
      closePicker();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Tab') {
      event.preventDefault();
      moveFocus(event.currentTarget, event.shiftKey ? -1 : 1);
      return;
    }
    if (step(event.key)) {
      event.preventDefault();
      begin();
      fieldRef.current?.focus({ preventScroll: true });
      return;
    }
    // A button that has the focus is pressed by the browser.
    if (event.target !== fieldRef.current) return;
    const isPress = event.key === 'Enter' || (event.key === ' ' && markedKey !== null);
    if (!isPress) return;
    event.preventDefault();
    if (isNewMarked) askForNew();
    else if (marked) press(marked);
  };

  return (
    <div
      ref={ref}
      onKeyDown={handleKeyDown}
      // The focus stays in the field, whatever is pressed. The list itself is its scrollbar.
      onMouseDown={(event) => {
        const isOwn = event.target === fieldRef.current || event.target === scrollerRef.current;
        if (!isOwn) event.preventDefault();
      }}
      style={{ height: AROUND + Math.min(MOST_ROWS, data ? rowsAtMost(entries) : 4) * PICKER_ROW }}
      className="flex min-h-0 flex-col px-2 pt-2 text-[14px]"
    >
      <label className="flex h-10 shrink-0 items-center gap-2.5 rounded-[8px] bg-[var(--surface-overlay)] px-3 text-[var(--ink-body)]">
        <Search aria-hidden="true" className="h-4 w-4 shrink-0" />
        <input
          ref={fieldRef}
          type="text"
          role="combobox"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setMarkedKey(null);
            if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
          }}
          placeholder="Find a playlist"
          aria-label="Find a playlist"
          aria-expanded="true"
          aria-haspopup="tree"
          aria-autocomplete="list"
          aria-controls={`${newId} ${listId}`}
          aria-activedescendant={
            isNewMarked ? newId : marked ? rowId(markedIndex) : undefined
          }
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-white outline-none placeholder:text-[var(--ink-body)]"
        />
      </label>

      <button
        type="button"
        id={newId}
        onClick={askForNew}
        className={cn(ROW, 'mt-1 h-11 shrink-0 items-center gap-3 px-2', isNewMarked && MARKED)}
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-[#24242b]">
          <Plus aria-hidden="true" className="h-4 w-4" />
        </span>
        New playlist
      </button>
      <div className="my-1 h-px shrink-0 bg-white/[0.08]" />

      <div
        ref={scrollerRef}
        id={listId}
        role="tree"
        aria-label="Playlists"
        aria-busy={holding.isLoading}
        onPointerMove={begin}
        onWheel={begin}
        className="-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2"
      >
        <VirtualList
          items={rows}
          rowHeight={heightOf}
          getKey={keyOf}
          renderRow={(row, index) => (
            <Row
              id={rowId(index)}
              row={row}
              isIn={row.uri === null ? foldersWithSong.has(row.folderId!) : markFor(row.uri)}
              isDim={row.uri !== LIKED_SONGS_URI && holding.isLoading}
              isMarked={index === markedIndex}
              isByKeys={index === keyIndex}
              onPress={pressRow}
            />
          )}
        />
        {isSearching && rows.length === 0 && data && (
          <Line>No playlist is called “{text.trim()}”.</Line>
        )}
        {!data && error && (
          <Line onRetry={retry}>
            {error === 'unauthenticated'
              ? problemText(error, 'playlist')
              : 'Your playlists did not load.'}
          </Line>
        )}
      </div>

      {data && holding.error && (
        <div className="-mx-2 shrink-0 border-t border-white/[0.08] px-2 py-1">
          <Line onRetry={holding.retry}>Cannot see which have it.</Line>
        </div>
      )}
      <p role="alert" className="sr-only">
        {[...notes].map(([uri, note]) => (
          <span key={uri}>
            {rows.find((row) => row.uri === uri)?.name}: {note}
          </span>
        ))}
      </p>
    </div>
  );
}

/** Moves the focus to the next control in `inside`, and from the last to the first. */
function moveFocus(inside: HTMLElement, by: 1 | -1): void {
  const all = [...inside.querySelectorAll<HTMLElement>('input, button')];
  const now = all.indexOf(document.activeElement as HTMLElement);
  all[(now + by + all.length) % all.length].focus();
}

const ROW =
  'flex w-full cursor-pointer rounded-[8px] text-left text-white hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none focus-visible:ring-inset';
const MARKED = 'bg-white/[0.07] ring-2 ring-[var(--border-focus)] ring-inset';

const Row = memo(function Row({
  id,
  row,
  isIn,
  isDim,
  isMarked,
  isByKeys,
  onPress,
}: {
  id: string;
  row: ListedRow;
  /** Has the song, or for a folder: something in it has. Null if nobody knows. */
  isIn: boolean | null;
  /** Nobody knows yet, but soon. */
  isDim: boolean;
  isMarked: boolean;
  isByKeys: boolean;
  onPress: (row: PickerRow) => void;
}) {
  const isFolder = row.uri === null;
  const isOpen = row.kind === 'folder-open';
  const detail = isFolder && !isOpen && isIn ? 'This song is in here' : row.detail;
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={isFolder ? isOpen : undefined}
      aria-checked={isFolder ? undefined : (isIn ?? undefined)}
      onClick={() => onPress(row)}
      style={{ marginLeft: Math.min(row.depth, MAX_INDENTS) * INDENT }}
      className={cn(
        ROW,
        'group/row h-full w-auto flex-col select-none',
        isMarked && 'bg-white/[0.07]',
        isByKeys && MARKED,
      )}
    >
      <span className="flex h-11 shrink-0 items-center gap-3 px-2">
        <ThingArt kind={row.kind} imageUrl={row.imageUrl} isStill isSmall className="h-8 w-8" />
        <span className="min-w-0 flex-1 leading-[1.3]">
          <span className="block truncate">{row.name}</span>
          {detail && (
            <span className="block truncate text-[13px] text-[var(--ink-body)]">{detail}</span>
          )}
        </span>
        {isFolder ? (
          <Chevron aria-hidden="true" className="mr-px h-4 w-4 shrink-0 text-[var(--ink-body)]" />
        ) : isIn ? (
          <CheckSign className="shrink-0 text-[var(--accent-ember)]" />
        ) : (
          <EmptySign className={cn(isIn === null && isDim && 'opacity-35')} />
        )}
      </span>
      {row.note && (
        <span
          style={{ lineHeight: `${NOTE_LINE}px` }}
          className="block pr-2 pl-[52px] text-[13px] text-[var(--ink-secondary)]"
        >
          {row.note}
        </span>
      )}
    </div>
  );
});

/** Not in the playlist, and a press puts it there. */
function EmptySign({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className={cn(
        'h-[18px] w-[18px] shrink-0 text-white/35 group-hover/row:text-white/70',
        className,
      )}
    >
      <circle cx="12" cy="12" r="10" />
    </svg>
  );
}

function Line({ onRetry, children }: { onRetry?: () => void; children: ReactNode }) {
  return (
    <p
      role="status"
      className="flex min-h-9 items-center justify-between gap-3 px-2 text-[13px] text-[var(--ink-secondary)]"
    >
      <span className="min-w-0 break-words">{children}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-9 shrink-0 cursor-pointer rounded-[6px] text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
        >
          Try again
        </button>
      )}
    </p>
  );
}
