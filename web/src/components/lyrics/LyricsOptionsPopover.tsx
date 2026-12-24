import { useRef, useState, type RefObject } from 'react';
import { LyricsOptions } from '@/components/lyrics/LyricsOptions';
import { PopoverSurface } from '@/components/ui/popover';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import { cn } from '@/lib/utils';

/**
 * What one changes while looking at the lyrics. It opens where it does not cover the line being
 * sung, as that is what shows the change: over the cover, or in the corner if there is none.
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
  const { look, layout } = useLyricsPrefs();
  const placeRef = useRef<HTMLDivElement>(null);
  // It stays where it opened, even if the cover goes away because of what is chosen here.
  const hasCoverNow = isFullscreen ? layout === 'cover' : look === 'record';
  const [hasCover, setHasCover] = useState(hasCoverNow);
  if (!open && hasCover !== hasCoverNow) setHasCover(hasCoverNow);
  return (
    <>
      <div
        ref={placeRef}
        aria-hidden="true"
        className={cn(
          'pointer-events-none h-0 w-0',
          isFullscreen ? 'fixed right-4 bottom-44 sm:right-8 sm:bottom-32' : 'absolute right-3 bottom-3 sm:right-5',
          hasCover && 'sm:right-auto sm:left-[4%]',
        )}
      />
      <PopoverSurface
        open={open}
        onClose={onClose}
        anchorRef={anchorRef}
        placeRef={placeRef}
        preferredWidth={372}
        side="top"
        align={hasCover ? 'start' : 'end'}
        sideOffset={0}
        role="dialog"
        aria-label="How lyrics look"
        className={cn(
          'overflow-y-auto px-4 py-1.5',
          isFullscreen ? 'lyrics-options-full' : 'lyrics-options-page',
          hasCover && 'lyrics-options-left',
        )}
      >
        <LyricsOptions
          isShort
          hasLayout={isFullscreen}
          className="border-b-0 max-md:[&>*]:py-1 max-md:[&>div>div]:gap-x-2 [&>*:first-child]:border-t-0"
        />
      </PopoverSurface>
    </>
  );
}
