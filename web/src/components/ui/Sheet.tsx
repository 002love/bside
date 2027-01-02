import { useRef, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AnimatePresence,
  motion,
  useDragControls,
  useReducedMotion,
  type PanInfo,
} from 'motion/react';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { cn } from '@/lib/utils';

/** Pulled down this far, or flung this fast, it closes. */
const FAR_PX = 110;
const FAST_PX_PER_S = 600;

/**
 * Menus and lists on phones, where a small window next to a finger is hard to use. It comes up from
 * the bottom and goes when it is pulled down at the top, or with a press above it. The children
 * scroll by themselves if they are longer than the screen.
 */
export function Sheet({
  open,
  onClose,
  onExitComplete,
  title,
  header,
  isTall = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  onExitComplete?: () => void;
  /** What it is, for screen readers. */
  title: string;
  /** Stays at the top and can be pulled as well, e.g. the song it is about. */
  header?: ReactNode;
  /** Keeps its height while a search makes the list shorter. */
  isTall?: boolean;
  children: ReactNode;
}) {
  const drag = useDragControls();
  const isCalm = useReducedMotion();
  const contentRef = useRef<HTMLDivElement>(null);
  const hidden = isCalm ? { opacity: 0 } : { y: '100%' };

  const handleDragEnd = (_event: unknown, { offset, velocity }: PanInfo) => {
    if (offset.y > FAR_PX || velocity.y > FAST_PX_PER_S) onClose();
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AnimatePresence onExitComplete={onExitComplete}>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <motion.div
                className="fixed inset-0 z-[100] bg-black/60"
                initial={{ opacity: 0 }}
                animate={{
                  opacity: 1,
                  transition: { duration: MOTION_DURATION.sheetEnter, ease: EASE_SMOOTH_OUT },
                }}
                exit={{ opacity: 0, transition: { duration: MOTION_DURATION.sheetExit } }}
              />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              // The page behind it has keys of its own.
              onKeyDown={(event) => event.stopPropagation()}
              // A field that takes the focus brings up the keyboard, which hides half of the list.
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                contentRef.current?.focus({ preventScroll: true });
              }}
            >
              <motion.div
                ref={contentRef}
                tabIndex={-1}
                drag="y"
                dragListener={false}
                dragControls={drag}
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 1 }}
                onDragEnd={handleDragEnd}
                initial={hidden}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: { duration: MOTION_DURATION.sheetEnter, ease: EASE_SMOOTH_OUT },
                }}
                exit={{
                  ...hidden,
                  transition: { duration: MOTION_DURATION.sheetExit, ease: EASE_SMOOTH_OUT },
                }}
                className={cn(
                  'edge-b fixed inset-x-0 bottom-0 z-[101] mx-auto flex max-h-[calc(100dvh-56px)] w-full max-w-[560px] flex-col rounded-t-[18px] bg-[var(--bg-popover)] text-white shadow-[0_-1px_0_rgba(255,255,255,0.08)] outline-none',
                  isTall && 'h-[calc(100dvh-120px)]',
                )}
              >
                <Dialog.Title className="sr-only">{title}</Dialog.Title>
                <div
                  onPointerDown={(event) => drag.start(event)}
                  className="shrink-0 touch-none px-5 pt-2.5 select-none"
                >
                  <div aria-hidden="true" className="mx-auto mb-3.5 h-1 w-9 rounded-full bg-white/20" />
                  {header}
                </div>
                {children}
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
