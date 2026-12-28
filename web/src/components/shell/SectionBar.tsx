import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { Section } from '@/components/shell/sections';
import type { NavKey } from '@/hooks/useAppRouter';
import { cn } from '@/lib/utils';

export interface SectionBarProps {
  section: Section;
  activeTab: NavKey;
  onTabChange: (tab: NavKey) => void;
  onPreloadTab?: (tab: NavKey) => void;
  /** A detail page has taken over the screen on phones and brings its own way back. */
  hiddenOnPhones?: boolean;
  /** The controls fit next to the title on phones, and the words have a line of their own there. */
  hasShortControls?: boolean;
  /** What the pages below are limited to, e.g. people and period. */
  children?: ReactNode;
}

/**
 * Title of a section, its pages as words beside it if there are several, and the controls they share.
 * The words scroll sideways where there is no room; the controls go below them before that is needed.
 */
export const SectionBar = memo(function SectionBar({
  section,
  activeTab,
  onTabChange,
  onPreloadTab,
  hiddenOnPhones,
  hasShortControls = false,
  children,
}: SectionBarProps) {
  const wordsRef = useRef<HTMLElement>(null);

  // The open page has to be among the words one sees, also when it was opened from elsewhere.
  useLayoutEffect(() => {
    const words = wordsRef.current;
    const active = words?.querySelector<HTMLElement>('[aria-current]');
    if (!words || !active) return;
    const box = words.getBoundingClientRect();
    const word = active.getBoundingClientRect();
    if (word.left >= box.left && word.right <= box.right) return;
    words.scrollLeft += word.left - box.left - (box.width - word.width) / 2;
  }, [activeTab]);

  return (
    <header
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 pt-3 pb-4 lg:px-8 lg:pt-1 lg:pb-5',
        hasShortControls && 'max-sm:gap-y-0 max-sm:px-5 max-sm:pb-2',
        hiddenOnPhones && 'max-md:hidden',
      )}
    >
      <div
        className={cn(
          'flex min-w-0 flex-auto items-center gap-8',
          hasShortControls ? 'max-sm:contents' : 'max-sm:basis-full max-sm:gap-6',
        )}
      >
        <h1
          className={cn(
            'font-display text-[34px] leading-none font-bold tracking-[-0.03em] text-white',
            hasShortControls
              ? 'max-sm:-order-1 max-sm:flex max-sm:h-11 max-sm:items-center max-sm:text-[30px]'
              : 'max-sm:text-[28px]',
          )}
        >
          {section.label}
        </h1>
        {section.tabs.length > 1 && (
          <nav
            ref={wordsRef}
            aria-label={`Pages in ${section.label}`}
            className={cn(
              'flex min-w-0 gap-6 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
              // On to the edge of the screen, where the next word looks in if there are too many.
              hasShortControls &&
                'max-sm:order-1 max-sm:-mx-5 max-sm:basis-[calc(100%+2.5rem)] max-sm:gap-[18px] max-sm:px-5',
            )}
          >
            {section.tabs.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-current={value === activeTab ? 'page' : undefined}
                onClick={() => onTabChange(value)}
                onMouseEnter={onPreloadTab ? () => onPreloadTab(value) : undefined}
                onFocus={onPreloadTab ? () => onPreloadTab(value) : undefined}
                className={cn(
                  'h-10 shrink-0 cursor-pointer rounded-[6px] text-[14px] whitespace-nowrap transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none focus-visible:ring-inset',
                  value === activeTab ? 'text-white' : 'text-[var(--ink-body)] hover:text-white',
                )}
              >
                {label}
              </button>
            ))}
          </nav>
        )}
      </div>
      {children}
    </header>
  );
});
