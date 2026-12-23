import type { ComponentPropsWithoutRef } from 'react';
import * as RadixSwitch from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';

export interface SwitchProps extends ComponentPropsWithoutRef<typeof RadixSwitch.Root> {
  /** `md` is the settings-dialog size; `sm` keeps compact popovers tight. */
  size?: 'sm' | 'md';
}

export function Switch({ className, size = 'sm', ...props }: SwitchProps) {
  return (
    <RadixSwitch.Root
      className={cn(
        'peer group/switch relative inline-flex shrink-0 cursor-pointer items-center rounded-full bg-[#2a2a31] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)] transition-[background-color] duration-[var(--motion-hover-out)] ease-[var(--motion-ease)] hover:bg-[#33333b] hover:duration-[var(--motion-hover-in)] data-[state=checked]:bg-[var(--accent-ember)] data-[state=checked]:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)] data-[state=checked]:hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ember)]/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-overlay)] disabled:cursor-not-allowed disabled:opacity-40',
        size === 'md'
          ? // Easier to hit than it looks.
            "h-[22px] w-[38px] after:absolute after:-inset-x-2 after:-inset-y-[9px] after:content-['']"
          : 'h-[18px] w-8',
        className,
      )}
      {...props}
    >
      <RadixSwitch.Thumb
        className={cn(
          'pointer-events-none block rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.45),0_0_0_0.5px_rgba(0,0,0,0.2)] transition-[transform,width] duration-[var(--motion-release)] ease-[var(--motion-ease)] data-[state=checked]:duration-[var(--motion-slide)] data-[state=checked]:ease-[var(--motion-ease-pop)] group-active/switch:w-[calc(var(--thumb)+4px)] data-[state=checked]:bg-white',
          size === 'md'
            ? 'h-[18px] w-[18px] translate-x-[2px] [--thumb:18px] data-[state=checked]:translate-x-[18px] group-active/switch:data-[state=checked]:translate-x-[14px]'
            : 'h-[14px] w-[14px] translate-x-[2px] [--thumb:14px] data-[state=checked]:translate-x-[16px] group-active/switch:data-[state=checked]:translate-x-[12px]',
        )}
      />
    </RadixSwitch.Root>
  );
}
