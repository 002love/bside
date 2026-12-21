import type { ComponentPropsWithoutRef } from 'react';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cn } from '@/lib/utils';

export const TooltipProvider = RadixTooltip.Provider;
export const Tooltip = RadixTooltip.Root;
export const TooltipTrigger = RadixTooltip.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  collisionPadding = 12,
  ...props
}: ComponentPropsWithoutRef<typeof RadixTooltip.Content>) {
  return (
    <RadixTooltip.Portal>
      <RadixTooltip.Content
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          't-rx-tooltip z-50 max-w-[min(20rem,calc(100vw-1.5rem))] break-words rounded-[8px] bg-[#16161b]/95 px-2.5 py-1.5 text-[11.5px] leading-snug text-white/95 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.75)] ring-1 ring-white/[0.08] backdrop-blur-xl',
          className,
        )}
        {...props}
      />
    </RadixTooltip.Portal>
  );
}
