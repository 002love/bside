import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface SettingsSceneProps {
  title: ReactNode;
  /** Right under the title, also on phones, where the stage comes before the rest. */
  lead?: ReactNode;
  /** What the settings of this page do, shown rather than explained. */
  stage: ReactNode;
  /** On phones: the stage above the title instead of under the lead. */
  stageFirst?: boolean;
  children: ReactNode;
}

/** One page of the settings: the choices on the left, and next to them what they do. */
export function SettingsScene({
  title,
  lead,
  stage,
  stageFirst = false,
  children,
}: SettingsSceneProps) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,min(500px,44vw))_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
      {/* The title stays where it is from page to page, however long the page is. */}
      <div className="px-5 pt-3 sm:px-8 lg:pt-[clamp(16px,13dvh,136px)] lg:pr-0 lg:pl-9">
        <h2 className="mb-4 text-[32px] leading-[1.08] font-bold tracking-[-0.04em] break-words text-white lg:mb-7 lg:text-[46px]">
          {title}
        </h2>
        {lead}
      </div>
      <div
        className={cn(
          'relative grid min-w-0 lg:sticky lg:top-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:-mt-[var(--settings-bar)] lg:h-dvh lg:pt-[var(--settings-bar)]',
          stageFirst && 'max-lg:order-first',
        )}
      >
        {stage}
      </div>
      <div className="px-5 pb-[calc(env(safe-area-inset-bottom)+36px)] sm:px-8 lg:pr-0 lg:pl-9">
        {children}
      </div>
    </div>
  );
}
