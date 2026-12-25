import type { CSSProperties, ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useMatches } from '@/components/jam/useMatches';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';

/** A window over whatever page is open. On phones it comes up from the bottom. */
export function JamDialog({
  open,
  onClose,
  style,
  children,
}: {
  open: boolean;
  onClose: () => void;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const isPhone = useMatches('(max-width: 639px)');
  const isCalm = useReducedMotion();
  const hidden = isCalm
    ? { opacity: 0 }
    : isPhone
      ? { opacity: 1, y: '100%' }
      : { opacity: 0, y: 14, scale: 0.98 };
  const enter = isPhone ? MOTION_DURATION.sheetEnter : MOTION_DURATION.overlayEnter;
  const leave = isPhone ? MOTION_DURATION.sheetExit : MOTION_DURATION.overlayExit;

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <motion.div
                className="fixed inset-0 z-[80] bg-black/65 backdrop-blur-[6px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: enter, ease: EASE_SMOOTH_OUT } }}
                exit={{ opacity: 0, transition: { duration: leave, ease: EASE_SMOOTH_OUT } }}
              />
            </Dialog.Overlay>
            <div className="pointer-events-none fixed inset-0 z-[81] flex items-end justify-center sm:items-center sm:p-6">
              <Dialog.Content
                forceMount
                asChild
                // The page behind it has keys of its own.
                onKeyDown={(event) => event.stopPropagation()}
                // A key that is still held down must not press the first button.
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  const content = event.currentTarget as HTMLElement;
                  (content.querySelector<HTMLElement>('[data-autofocus]') ?? content).focus();
                }}
              >
                <motion.div
                  tabIndex={-1}
                  style={style}
                  initial={hidden}
                  animate={{
                    opacity: 1,
                    y: 0,
                    scale: 1,
                    transition: { duration: enter, ease: EASE_SMOOTH_OUT },
                  }}
                  exit={{ ...hidden, transition: { duration: leave, ease: EASE_SMOOTH_OUT } }}
                  className="pointer-events-auto max-h-[calc(100dvh-20px)] w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-[22px] bg-[#121217] pb-[env(safe-area-inset-bottom)] text-white shadow-[0_0_0_1px_rgba(255,255,255,0.08),0_40px_120px_rgba(0,0,0,0.7)] outline-none sm:max-h-[calc(100dvh-48px)] sm:w-[460px] sm:rounded-[22px] sm:pb-0"
                >
                  {children}
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

export const JAM_DIALOG_TITLE =
  'font-display text-[28px] leading-[1.1] font-bold tracking-[-0.04em] text-balance break-words text-white sm:text-[32px]';
