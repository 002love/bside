import { memo, type ReactNode } from 'react';
import { StageContext } from '@/components/library/stage';
import { PanelOver } from '@/components/shell/PanelOver';
import { cn } from '@/lib/utils';

export interface WideFrameProps {
  /** Above every page: the sections, the search, friends and the account. */
  top: ReactNode;
  /** The page itself, with the title of its section. */
  page: ReactNode;
  /** The page can ask for its own size with `@container/page`, `cqw` and `cqh`. */
  isContainer: boolean;
  /** Queue, friends and history, over the page or over the fullscreen player. */
  over: ReactNode;
  onCloseOver: () => void;
  /** Lies over everything here, like the lyrics. Nothing below can be reached then. */
  cover: ReactNode;
}

const OVER_WIDTH = 320;

/** The other frame around the same parts: no side panels, the page has the whole window. */
export const WideFrame = memo(function WideFrame({ top, page, isContainer, over, onCloseOver, cover }: WideFrameProps) {
  return (
    <div className="edge-x relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div inert={Boolean(cover)} className="flex min-h-0 w-full flex-1 flex-col">
        {top}
        <main
          className={cn(
            'flex min-h-0 w-full flex-1 flex-col overflow-hidden',
            isContainer && '[container:page/size]',
          )}
        >
          <StageContext value={true}>{page}</StageContext>
        </main>
      </div>
      {cover}
      {over && (
        <PanelOver
          side="right"
          label="Queue, friends and history"
          width={OVER_WIDTH}
          onClose={onCloseOver}
        >
          {over}
        </PanelOver>
      )}
    </div>
  );
});
