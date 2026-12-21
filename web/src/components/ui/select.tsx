import type { ComponentPropsWithoutRef } from 'react';
import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Select = RadixSelect.Root;
export const SelectValue = RadixSelect.Value;

export function SelectTrigger({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof RadixSelect.Trigger>) {
  return (
    <RadixSelect.Trigger
      className={cn(
        'tactile-press group flex h-8 items-center justify-between gap-2 rounded-[8px] border-0 bg-white/[0.06] px-2.5 text-xs text-white hover:bg-white/[0.09] focus:bg-white/[0.1] focus:outline-none cursor-pointer',
        className,
      )}
      {...props}
    >
      {children}
      <RadixSelect.Icon asChild>
        <ChevronDown className="h-3.5 w-3.5 text-[var(--ink-muted)] transition-transform duration-[var(--motion-collapse)] ease-[var(--motion-ease)] group-data-[state=open]:-scale-y-100" />
      </RadixSelect.Icon>
    </RadixSelect.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  collisionPadding = 12,
  ...props
}: ComponentPropsWithoutRef<typeof RadixSelect.Content>) {
  return (
    <RadixSelect.Portal>
      <RadixSelect.Content
        position="popper"
        sideOffset={6}
        collisionPadding={collisionPadding}
        className={cn(
          't-rx-overlay z-50 min-w-[11rem] max-w-[calc(100vw-1.5rem)] overflow-hidden bside-popover p-1.5',
          className,
        )}
        {...props}
      >
        <RadixSelect.Viewport className="max-h-[min(18rem,var(--radix-select-content-available-height))]">
          {children}
        </RadixSelect.Viewport>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof RadixSelect.Item>) {
  return (
    <RadixSelect.Item
      className={cn(
        'relative flex w-full cursor-pointer select-none items-center rounded-[7px] py-1.5 pr-8 pl-2.5 text-xs text-[var(--ink-secondary)] outline-none focus:bg-white/[0.08] focus:text-white data-[state=checked]:text-white data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    >
      <RadixSelect.ItemText>{children}</RadixSelect.ItemText>
      <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
        <RadixSelect.ItemIndicator>
          <Check className="h-3.5 w-3.5 text-white" />
        </RadixSelect.ItemIndicator>
      </span>
    </RadixSelect.Item>
  );
}
