import { useEffect, type RefObject } from 'react';
import { LyricsOptions } from '@/components/lyrics/LyricsOptions';
import { PopoverSurface } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/**
 * Quick lyrics settings opened directly beneath the Aa button in fullscreen and in-window lyrics.
 */
export function LyricsOptionsPopover({
  open,
  onClose,
  anchorRef,
  isFullscreen = false,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  isFullscreen?: boolean;
}) {
  useEffect(() => {
    if (!open || !isFullscreen || typeof document === 'undefined') return;
    document.body.classList.add('bside-lyrics-options-full');
    return () => {
      document.body.classList.remove('bside-lyrics-options-full');
    };
  }, [open, isFullscreen]);

  return (
    <PopoverSurface
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      preferredWidth={372}
      side="bottom"
      align="end"
      sideOffset={8}
      role="dialog"
      aria-label="How lyrics look"
      className={cn(
        'overflow-y-auto px-4 py-1.5',
        isFullscreen ? 'lyrics-options-full' : 'lyrics-options-page',
      )}
    >
      <LyricsOptions
        isShort
        hasLayout={isFullscreen}
        className="border-b-0 max-md:[&>*]:py-1 max-md:[&>div>div]:gap-x-2 [&>*:first-child]:border-t-0"
      />
    </PopoverSurface>
  );
}
