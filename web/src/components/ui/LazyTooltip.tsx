import {
  useImperativeHandle,
  useLayoutEffect,
  useState,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** What the tooltip puts on its element, besides what it listens to. */
const ATTRIBUTES = [
  'aria-describedby',
  'data-state',
  'data-radix-popper-side',
  'data-radix-popper-align',
] as const;

type Handlers = Record<
  'onPointerMove' | 'onPointerLeave' | 'onPointerDown' | 'onFocus' | 'onBlur' | 'onClick',
  (event: SyntheticEvent) => void
>;
type Wanted = Partial<Handlers & Record<(typeof ATTRIBUTES)[number], string>>;

/** Goes on the element that has the tooltip. */
export interface LazyTrigger extends Handlers {
  ref: (element: HTMLElement | null) => void;
  onPointerEnter: (event: PointerEvent) => void;
  'data-state': 'closed';
}

/** Hands what happens on the element to the tooltip, and keeps it until there is one. */
function createBridge(build: () => void) {
  let element: HTMLElement | null = null;
  let tooltip: Wanted | null = null;
  const waiting: Array<[keyof Handlers, SyntheticEvent]> = [];

  const hand = (name: keyof Handlers, canStart: (event: SyntheticEvent) => boolean) =>
    (event: SyntheticEvent) => {
      if (tooltip) {
        tooltip[name]?.(event);
      } else if (waiting.length > 0 || canStart(event)) {
        waiting.push([name, event]);
        build();
      }
    };
  const isMouse = (event: SyntheticEvent) => (event as PointerEvent).pointerType !== 'touch';
  const always = () => true;
  const never = () => false;

  const trigger: LazyTrigger = {
    ref: (next) => {
      element = next;
    },
    'data-state': 'closed',
    onPointerEnter: (event) => {
      if (isMouse(event)) build();
    },
    onPointerMove: hand('onPointerMove', isMouse),
    // The focus that a press brings must not open it, so the tooltip has to know of the press.
    onPointerDown: hand('onPointerDown', always),
    onFocus: hand('onFocus', always),
    onPointerLeave: hand('onPointerLeave', never),
    onBlur: hand('onBlur', never),
    onClick: hand('onClick', never),
  };

  return {
    trigger,
    getElement: () => element,
    connect: (next: Wanted) => {
      tooltip = next;
      for (const name of ATTRIBUTES) {
        const value = next[name];
        if (value === undefined) element?.removeAttribute(name);
        else element?.setAttribute(name, value);
      }
      for (const [name, event] of waiting.splice(0)) next[name]?.(event);
    },
  };
}

/**
 * The trigger as the tooltip knows it. It draws nothing: the element on the page stays the one it
 * was, with its focus, its state and its transitions.
 */
function StandIn({
  ref,
  bridge,
  ...wanted
}: Wanted & { ref?: Ref<HTMLElement>; bridge: ReturnType<typeof createBridge> }) {
  useImperativeHandle(ref, () => bridge.getElement()!, [bridge]);
  useLayoutEffect(() => bridge.connect(wanted));
  return null;
}

/**
 * A tooltip that is built only when somebody first points at its element or focuses it, for what is
 * on a page a hundred times. What happened until then it gets to know, so the first time it opens
 * as it would if it had been there from the start.
 */
export function LazyTooltip({
  content,
  side,
  delayDuration,
  contentClassName,
  children,
}: {
  content: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  delayDuration?: number;
  contentClassName?: string;
  /** Draws the element, with `trigger` on it. */
  children: (trigger: LazyTrigger) => ReactNode;
}) {
  const [isBuilt, setIsBuilt] = useState(false);
  const [bridge] = useState(() => createBridge(() => setIsBuilt(true)));
  return (
    <>
      {children(bridge.trigger)}
      {isBuilt && (
        <Tooltip delayDuration={delayDuration}>
          <TooltipTrigger asChild>
            <StandIn bridge={bridge} />
          </TooltipTrigger>
          <TooltipContent side={side} className={contentClassName}>
            {content}
          </TooltipContent>
        </Tooltip>
      )}
    </>
  );
}
