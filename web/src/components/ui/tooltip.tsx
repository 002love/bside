import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cn } from '@/lib/utils';

const TooltipSuppressedContext = createContext(false);

/** Closes and blocks tooltips inside a subtree (e.g. fullscreen chrome that faded out). */
export function TooltipSuppressed({
  suppressed,
  children,
}: {
  suppressed: boolean;
  children: ReactNode;
}) {
  return (
    <TooltipSuppressedContext.Provider value={suppressed}>
      {children}
    </TooltipSuppressedContext.Provider>
  );
}

export const TooltipProvider = RadixTooltip.Provider;
export const TooltipTrigger = RadixTooltip.Trigger;

export function Tooltip({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: ComponentPropsWithoutRef<typeof RadixTooltip.Root>) {
  const suppressed = useContext(TooltipSuppressedContext);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const [wasSuppressed, setWasSuppressed] = useState(suppressed);
  if (wasSuppressed !== suppressed) {
    setWasSuppressed(suppressed);
    if (suppressed && openProp === undefined) {
      setUncontrolledOpen(false);
    }
  }

  const isControlled = openProp !== undefined;
  const open = suppressed ? false : isControlled ? openProp : uncontrolledOpen;

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (suppressed && next) return;
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [suppressed, isControlled, onOpenChange],
  );

  return <RadixTooltip.Root {...props} open={open} onOpenChange={handleOpenChange} />;
}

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
          't-rx-tooltip z-50 max-w-[min(20rem,calc(100vw-1.5rem))] break-words rounded-[8px] bg-[#16161b] px-2.5 py-1.5 text-[12px] leading-snug text-white/95 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.75)] ring-1 ring-white/[0.08]',
          className,
        )}
        {...props}
      />
    </RadixTooltip.Portal>
  );
}
