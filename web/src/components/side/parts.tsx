import { useLayoutEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { CoverArt } from '@/components/CoverArt';
import { DjCoverArt } from '@/components/DjCoverArt';
import { RowSaveButton } from '@/components/library/edit/SaveButton';
import { cn, isDjVoiceClip } from '@/lib/utils';

export const SONG_ROW_PX = 50;

/** Every row one can press. */
export const ROW =
  'tactile-press flex w-full cursor-pointer items-center gap-3 rounded-[8px] px-2 text-left hover:bg-white/[0.055] focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none focus-visible:ring-inset';

/** Scrolls on its own, and is where it was when its tab is shown again. */
export function Scroller({
  scrollerRef,
  children,
}: {
  scrollerRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLDivElement | null>(null);
  const ref = scrollerRef ?? ownRef;
  const top = useRef(0);

  // Runs whenever the tab is shown.
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = top.current;
  }, [ref]);

  return (
    <div
      ref={ref}
      onScroll={(event) => {
        // Without a height it is hidden, and any place it says is wrong.
        const { clientHeight, scrollTop } = event.currentTarget;
        if (clientHeight > 0) top.current = scrollTop;
      }}
      className="side-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3"
    >
      {children}
    </div>
  );
}

export function Caption({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h3 id={id} className="mt-4 mb-1 truncate px-2 text-[13px] text-[var(--ink-body)]">
      {children}
    </h3>
  );
}

/** What stands there when there is nothing else. */
export function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="px-2 pt-2 text-[13px] text-[var(--ink-secondary)]">{children}</p>;
}

export function SongRow({
  uri,
  name,
  artist,
  coverUrl,
  onPlay,
  onMenu,
  extra,
  time,
  rowIndex,
  canMove = false,
  isDragged = false,
}: {
  uri: string;
  name: string;
  artist: string;
  coverUrl: string | null;
  /** Without it the row only shows the song. */
  onPlay?: () => void;
  onMenu?: (event: MouseEvent) => void;
  /** Before the plus and after it. */
  extra?: ReactNode;
  time?: ReactNode;
  /** Index within a reorderable list. */
  rowIndex?: number;
  canMove?: boolean;
  isDragged?: boolean;
}) {
  const content = (
    <>
      {isDjVoiceClip(uri) && !coverUrl ? (
        <DjCoverArt simplified className="h-[38px] w-[38px] shrink-0 rounded-[4px]" />
      ) : (
        <CoverArt
          src={coverUrl}
          alt=""
          size="sm"
          disableCrossfade
          className="h-[38px] w-[38px] rounded-[4px]"
        />
      )}
      <span className="min-w-0 flex-1 text-[14px] leading-[1.35]">
        <span className="block truncate text-white">{name}</span>
        <span className="block truncate text-[13px] text-[var(--ink-body)]">{artist}</span>
      </span>
    </>
  );
  return (
    <div
      data-row={rowIndex}
      aria-keyshortcuts={canMove ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
      tabIndex={!onPlay && canMove ? 0 : undefined}
      // The whole name, which the column often has no room for.
      title={`${name}, ${artist}`}
      onContextMenu={onMenu}
      className={cn(
        'group relative flex h-[50px] items-center gap-2 rounded-[8px] px-2',
        (onPlay || canMove) && 'hover:bg-white/[0.055]',
        !onPlay &&
          canMove &&
          'cursor-grab focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none focus-visible:ring-inset',
        canMove && 'scroll-my-3',
        isDragged && 'opacity-40',
      )}
    >
      {onPlay ? (
        // Its edge is the one of the row, so pressing anywhere but the plus plays.
        <button
          type="button"
          data-row-play=""
          onClick={onPlay}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none after:absolute after:inset-0 after:rounded-[8px] focus-visible:after:ring-2 focus-visible:after:ring-[var(--border-focus)] focus-visible:after:ring-inset"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3">{content}</div>
      )}
      {extra}
      <RowSaveButton song={{ uri, name, artistNames: artist, coverUrl }} />
      {time}
    </div>
  );
}
