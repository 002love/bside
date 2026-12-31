import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { cn } from '@/lib/utils';

export interface PopoverSurfaceProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  /** Where to open, if that is not at the button in `anchorRef`. */
  placeRef?: RefObject<HTMLElement | null>;
  preferredWidth?: number;
  side?: 'auto' | 'top' | 'bottom' | 'right';
  sideOffset?: number;
  collisionPadding?: number;
  align?: 'start' | 'end';
  role?: string;
  'aria-label'?: string;
  'aria-multiselectable'?: boolean | 'true' | 'false';
  className?: string;
  children: ReactNode;
}

interface PopoverCoords {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight: number;
  placedSide: 'top' | 'bottom' | 'right';
}

export function PopoverSurface({
  open,
  onClose,
  anchorRef,
  placeRef,
  preferredWidth = 288,
  side = 'auto',
  sideOffset = 8,
  collisionPadding = 12,
  align = 'end',
  role,
  'aria-label': ariaLabel,
  'aria-multiselectable': ariaMultiselectable,
  className,
  children,
}: PopoverSurfaceProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const updatePosition = useCallback(() => {
    const anchor = (placeRef ?? anchorRef).current;
    if (!anchor) return;

    const rect = anchor.getBoundingClientRect();
    const vv = window.visualViewport;
    const viewportWidth = vv?.width ?? (document.documentElement.clientWidth || window.innerWidth);
    const viewportHeight = vv?.height ?? window.innerHeight;
    const viewportLeft = vv?.offsetLeft ?? 0;
    const viewportTop = vv?.offsetTop ?? 0;

    const maxAvailableWidth = Math.max(0, viewportWidth - collisionPadding * 2);
    const width = Math.min(preferredWidth, maxAvailableWidth);

    const minLeft = viewportLeft + collisionPadding;
    const maxLeft = Math.max(minLeft, viewportLeft + viewportWidth - width - collisionPadding);

    const commitCoords = (next: PopoverCoords) => {
      setCoords((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.width === next.width &&
        prev.maxHeight === next.maxHeight &&
        prev.placedSide === next.placedSide
          ? prev
          : next,
      );
    };

    if (side === 'right') {
      const preferredLeft = rect.right + sideOffset;
      const left = Math.max(minLeft, Math.min(preferredLeft, maxLeft));
      const maxHeight = Math.max(120, Math.floor(viewportHeight - collisionPadding * 2));
      const top = Math.max(
        viewportTop + collisionPadding,
        Math.min(rect.top, viewportTop + viewportHeight - collisionPadding - 120),
      );
      commitCoords({ left, top, width, maxHeight, placedSide: 'right' });
      return;
    }

    const preferredLeft = align === 'end' ? rect.right - width : rect.left;
    const left = Math.max(minLeft, Math.min(preferredLeft, maxLeft));

    const belowTop = rect.bottom + sideOffset;
    const spaceBelow = viewportTop + viewportHeight - belowTop - collisionPadding;
    const spaceAbove = rect.top - sideOffset - (viewportTop + collisionPadding);

    const placeAbove =
      side === 'top' || (side === 'auto' && spaceBelow < 180 && spaceAbove > spaceBelow);

    if (placeAbove) {
      commitCoords({
        left,
        bottom: window.innerHeight - rect.top + sideOffset,
        width,
        maxHeight: Math.max(120, Math.floor(spaceAbove)),
        placedSide: 'top',
      });
    } else {
      commitCoords({
        left,
        top: belowTop,
        width,
        maxHeight: Math.max(120, Math.floor(spaceBelow)),
        placedSide: 'bottom',
      });
    }
  }, [anchorRef, placeRef, preferredWidth, side, sideOffset, collisionPadding, align]);

  useLayoutEffect(() => {
    if (!open) return;

    updatePosition();

    let rafId: number | null = null;
    const handleReposition = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updatePosition();
      });
    };
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, { capture: true, passive: true });
    window.visualViewport?.addEventListener('resize', handleReposition);
    window.visualViewport?.addEventListener('scroll', handleReposition, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
      window.visualViewport?.removeEventListener('resize', handleReposition);
      window.visualViewport?.removeEventListener('scroll', handleReposition);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    // A nested select renders its options in a portal. Let it handle dismissal first.
    const childList = () => {
      const trigger = popoverRef.current?.querySelector('button[role="combobox"][aria-expanded="true"]');
      const id = trigger?.getAttribute('aria-controls');
      return id ? document.getElementById(id) : null;
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target) || childList()?.contains(target)) return;
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !childList()) {
        onClose();
      }
    };

    // At another window width the anchor may not be shown at all: nothing to hang on to then.
    const handleResize = () => {
      if (anchorRef.current?.getClientRects().length === 0) onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose, anchorRef]);

  if (typeof document === 'undefined') return null;

  const placedSide =
    coords?.placedSide ?? (side === 'right' ? 'right' : side === 'top' ? 'top' : 'bottom');
  const transformOrigin =
    placedSide === 'right'
      ? 'left top'
      : placedSide === 'top'
        ? align === 'end'
          ? 'bottom right'
          : 'bottom left'
        : align === 'end'
          ? 'top right'
          : 'top left';
  const initialOffset =
    placedSide === 'right'
      ? { x: -4, y: 0 }
      : placedSide === 'top'
        ? { x: 0, y: 4 }
        : { x: 0, y: -4 };

  const style: CSSProperties = coords
    ? {
        position: 'fixed',
        left: `${coords.left}px`,
        top: coords.top !== undefined ? `${coords.top}px` : undefined,
        bottom: coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
        width: `${coords.width}px`,
        maxHeight: `${coords.maxHeight}px`,
        transformOrigin,
        animation: 'none',
      }
    : {
        position: 'fixed',
        visibility: 'hidden',
        left: 0,
        top: 0,
        width: `${preferredWidth}px`,
        transformOrigin,
        animation: 'none',
      };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          ref={popoverRef}
          role={role}
          aria-label={ariaLabel}
          aria-multiselectable={ariaMultiselectable}
          initial={{ opacity: 0, scale: 0.97, ...initialOffset }}
          animate={{
            opacity: 1,
            scale: 1,
            x: 0,
            y: 0,
            transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
          }}
          exit={{
            opacity: 0,
            scale: 0.99,
            transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
          }}
          style={style}
          className={cn('bside-popover z-50', className)}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
