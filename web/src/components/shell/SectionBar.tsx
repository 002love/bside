import { memo, type ReactNode } from 'react';
import type { Section } from '@/components/shell/sections';
import { SegmentedControl } from '@/components/ui/segmented';
import type { NavKey } from '@/hooks/useAppRouter';
import { cn } from '@/lib/utils';

export interface SectionBarProps {
  section: Section;
  activeTab: NavKey;
  onTabChange: (tab: NavKey) => void;
  /** A detail page has taken over the screen on phones and brings its own way back. */
  hiddenOnPhones?: boolean;
  /** What the pages below are limited to, e.g. people and period. */
  children?: ReactNode;
}

/** Title of a section with several pages, its page switch, and the controls they share. */
export const SectionBar = memo(function SectionBar({
  section,
  activeTab,
  onTabChange,
  hiddenOnPhones,
  children,
}: SectionBarProps) {
  return (
    <header
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 px-6 pt-6 pb-4 lg:px-8',
        hiddenOnPhones && 'max-md:hidden',
      )}
    >
      <div className="flex items-center gap-4 max-sm:w-full max-sm:justify-between">
        <h1 className="font-display text-[26px] leading-tight font-bold tracking-[-0.03em] text-white">
          {section.label}
        </h1>
        <SegmentedControl
          aria-label={`Pages in ${section.label}`}
          value={activeTab}
          options={section.tabs}
          onChange={onTabChange}
          className="sm:[&_button]:px-4 [&_button]:px-3 [&_button]:text-[13px] max-sm:[&_button]:h-10"
        />
      </div>
      {children}
    </header>
  );
});
