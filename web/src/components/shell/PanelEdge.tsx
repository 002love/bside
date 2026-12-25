import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { PanelSide } from '@/components/shell/panelWidth';
import { cn } from '@/lib/utils';

/** A press that trembles is not a drag. */
const DRAG_FROM = 3;

export interface PanelEdgeProps {
  /** The panel this is the inner edge of. */
  side: PanelSide;
  label: string;
  width: number;
  min: number;
  max: number;
  /** How wide the panel really is at the moment. */
  measure: () => number;
  /** At most once per frame, with the width the pointer asks for. Must not render the app. */
  onDrag: (wanted: number) => void;
  onDragEnd: () => void;
  onKey: (key: string) => boolean;
  /** Back to the usual width. */
  onReset: () => void;
}

interface Drag {
  fromX: number;
  fromWidth: number;
  x: number;
  hasMoved: boolean;
  frame: number;
}

/** The line between a side panel and the page. Pulling it makes the panel wider or narrower. */
export function PanelEdge({
  side,
  label,
  width,
  min,
  max,
  measure,
  onDrag,
  onDragEnd,
  onKey,
  onReset,
}: PanelEdgeProps) {
  const dragRef = useRef<Drag | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  useEffect(
    () => () => {
      if (dragRef.current) cancelAnimationFrame(dragRef.current.frame);
    },
    [],
  );

  const follow = (drag: Drag) => {
    drag.frame = 0;
    const way = drag.x - drag.fromX;
    onDrag(drag.fromWidth + (side === 'left' ? way : -way));
  };
  const handleDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const x = event.clientX;
    dragRef.current = { fromX: x, fromWidth: measure(), x, hasMoved: false, frame: 0 };
  };
  const handleMove = (event: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    drag.x = event.clientX;
    if (!drag.hasMoved) {
      if (Math.abs(drag.x - drag.fromX) < DRAG_FROM) return;
      drag.hasMoved = true;
      setIsDragging(true);
    }
    drag.frame ||= requestAnimationFrame(() => follow(drag));
  };
  const handleEnd = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag?.hasMoved) return;
    if (drag.frame) {
      cancelAnimationFrame(drag.frame);
      follow(drag);
    }
    setIsDragging(false);
    onDragEnd();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={handleEnd}
      onPointerCancel={handleEnd}
      onLostPointerCapture={handleEnd}
      // Otherwise the browser starts to select text.
      onMouseDown={(event) => event.preventDefault()}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (onKey(event.key)) event.preventDefault();
      }}
      className={cn('panel-edge', `panel-edge-${side}`, isDragging && 'is-dragging')}
    />
  );
}
