import type { RefObject } from 'react';
import { createPortal } from 'react-dom';

/** The name of the song that is being dragged. `useSongDrag` keeps it next to the pointer. */
export function SongDragLabel({
  name,
  labelRef,
}: {
  name: string;
  labelRef: RefObject<HTMLDivElement | null>;
}) {
  return createPortal(
    <div
      ref={labelRef}
      data-drag-active=""
      aria-hidden="true"
      className="pointer-events-none fixed top-0 left-0 z-[100] max-w-[260px] truncate rounded-[8px] border border-[var(--hairline-strong)] bg-[var(--bg-popover)] px-3 py-1.5 text-[13px] text-white shadow-[var(--shadow-popover)]"
    >
      {name}
    </div>,
    document.body,
  );
}

/** Between the two rows it lands between. */
export function SongDragLine({ lineRef }: { lineRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div
      ref={lineRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 -top-px z-10 h-0.5 rounded-full bg-[var(--accent-ember)] opacity-0"
    />
  );
}
