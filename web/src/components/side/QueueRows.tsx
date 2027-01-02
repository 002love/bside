import {
  useEffect,
  useMemo,
  useState,
  type FocusEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { SONG_ROW_PX } from '@/components/side/parts';
import type { QueuedSong } from '@/components/side/queueParts';
import { useVirtualWindow, type VirtualWindow } from '@/hooks/useVirtualWindow';

/** Up to here every song has a row, as that costs less than finding out which ones are seen. */
const ALL_ROWS = 40;

/** The rows of the window, and those of `keep` wherever they are. From the first to the last. */
function rowsToShow({ start, end }: VirtualWindow, keep: readonly number[]): number[] {
  const shown = new Set(keep.filter((index) => index >= 0));
  for (let index = start; index < end; index++) shown.add(index);
  return [...shown].sort((a, b) => a - b);
}

/**
 * The songs of the queue in a list of their own, so that only it is drawn anew when it is scrolled.
 * A long one has just the rows near the page. Room is left for the others between them, so every row
 * is where it would be anyway.
 */
export function QueueRows({
  songs,
  listRef,
  hintId,
  draggedKey,
  renderRow,
  children,
}: {
  songs: readonly QueuedSong[];
  listRef: RefObject<HTMLOListElement | null>;
  hintId?: string;
  /** Its row stays, however far the page is scrolled meanwhile. */
  draggedKey: string | null;
  renderRow: (song: QueuedSong, index: number) => ReactNode;
  /** What lies over the rows. */
  children?: ReactNode;
}) {
  const count = songs.length;
  const isLong = count > ALL_ROWS;
  // Without rows it does not listen to anything.
  const layout = useMemo(
    () => ({ count: isLong ? count : 0, rowHeight: SONG_ROW_PX }),
    [isLong, count],
  );
  const range = useVirtualWindow(listRef, layout);

  // A list that grows while it is scrolled keeps all its rows until the window is known.
  const [isMeasured, setIsMeasured] = useState(isLong);
  useEffect(() => {
    if (isMeasured === isLong) return;
    const frame = requestAnimationFrame(() => setIsMeasured(isLong));
    return () => cancelAnimationFrame(frame);
  }, [isMeasured, isLong]);

  // Without its row the focus would be gone, and with it the place of whoever uses the keys.
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const handleFocus = (event: FocusEvent<HTMLElement>) => {
    const row = event.target.closest<HTMLElement>('[data-row]');
    setFocusedKey(songs[Number(row?.dataset.row)]?.key ?? null);
  };

  const rows: ReactNode[] = [];
  if (isLong && isMeasured) {
    const placeOf = (key: string | null) =>
      key === null ? -1 : songs.findIndex((song) => song.key === key);
    let next = 0;
    const leaveRoom = (until: number) => {
      if (until > next) {
        rows.push(
          <li
            key={`room ${rows.length}`}
            aria-hidden="true"
            style={{ height: (until - next) * SONG_ROW_PX }}
          />,
        );
      }
    };
    for (const index of rowsToShow(range, [placeOf(draggedKey), placeOf(focusedKey)])) {
      const song = songs[index];
      leaveRoom(index);
      rows.push(
        <li key={song.key} aria-posinset={index + 1} aria-setsize={count}>
          {renderRow(song, index)}
        </li>,
      );
      next = index + 1;
    }
    leaveRoom(count);
  } else {
    songs.forEach((song, index) => rows.push(<li key={song.key}>{renderRow(song, index)}</li>));
  }

  return (
    <ol
      ref={listRef}
      aria-describedby={hintId}
      className="relative"
      onFocus={isLong ? handleFocus : undefined}
    >
      {rows}
      {children}
    </ol>
  );
}
