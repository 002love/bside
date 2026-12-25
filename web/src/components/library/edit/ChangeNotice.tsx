import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { hideNotice, useNotice } from '@/components/library/edit/notice';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';

const SHOWN_MS = 6000;

/** One quiet line above the player bar. It goes by itself, or when it is pressed. */
export function ChangeNotice() {
  const notice = useNotice();
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => hideNotice(notice.id), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <div className="pointer-events-none relative z-[95] h-0">
      <div role="status" className="absolute inset-x-3 bottom-3 flex justify-center">
        <AnimatePresence mode="wait">
          {notice && (
            <motion.button
              key={notice.id}
              type="button"
              title="Hide"
              onClick={() => hideNotice(notice.id)}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT }}
              className="pointer-events-auto max-w-[440px] cursor-pointer rounded-[10px] border border-[var(--hairline-strong)] bg-[var(--bg-popover)] px-4 py-2.5 text-left text-[14px] text-white shadow-[var(--shadow-popover)] focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
            >
              {notice.text}
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
