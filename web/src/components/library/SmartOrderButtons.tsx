import { useEffect, useRef } from 'react';
import type { SmartOrder } from '@/components/library/useSmartOrder';
import { cn } from '@/lib/utils';

/**
 * Puts the songs of a playlist into an order in which they go well together. That is only shown and
 * played until somebody saves it.
 */
export function SmartOrderButtons({
  order,
  canReorder,
  canSave,
  onShow,
}: {
  order: SmartOrder;
  canReorder: boolean;
  /** Whether the new order can be saved back to the playlist in Spotify. */
  canSave: boolean;
  /** Somebody wants to see the songs in this order. */
  onShow: () => void;
}) {
  const { state } = order;
  const box = useRef<HTMLDivElement>(null);
  /** The button that has the focus goes away with the press. */
  const wasPressed = useRef(false);
  useEffect(() => {
    const isLost = document.activeElement === document.body;
    if (wasPressed.current && isLost) box.current?.focus({ preventScroll: true });
    wasPressed.current = false;
  }, [state]);
  if ((state === 'none' && !canReorder) || (state === 'saved' && !canSave)) return null;

  const press = (action: () => void) => () => {
    wasPressed.current = true;
    action();
  };
  return (
    <div
      ref={box}
      role="group"
      aria-label="Smart order"
      tabIndex={-1}
      // The field for finding a song needs the room on a narrow page.
      className="mr-2 flex shrink-0 items-center gap-x-5 rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-white/60 @max-[1080px]/page:group-has-[form]/end:hidden"
    >
      {state === 'none' ? (
        <Words
          key="reorder"
          title="Put songs next to each other that go well together"
          onPress={press(() => {
            onShow();
            order.reorder();
          })}
        >
          Smart reorder
        </Words>
      ) : state === 'new' || state === 'saving' ? (
        <>
          {canSave && (
            <Words
              key="save"
              isMain
              isBusy={state === 'saving'}
              title="Give the playlist this order"
              onPress={press(order.save)}
            >
              Save order
            </Words>
          )}
          <Words
            key="undo"
            isBusy={state === 'saving'}
            title="Back to the order of the playlist"
            onPress={press(order.undo)}
          >
            Undo
          </Words>
        </>
      ) : (
        <Words
          key="back"
          isBusy={state === 'undoing'}
          title="Give the playlist the order it had before"
          onPress={press(order.undo)}
        >
          Undo reorder
        </Words>
      )}
    </div>
  );
}

function Words({
  isMain,
  isBusy,
  title,
  onPress,
  children,
}: {
  isMain?: boolean;
  /** The last press is still on its way to Spotify. */
  isBusy?: boolean;
  title: string;
  onPress: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-disabled={isBusy || undefined}
      // Another button stands there after the first click of a double click.
      onClick={(event) => {
        if (event.detail <= 1 && !isBusy) onPress();
      }}
      className={cn(
        'tactile-press h-10 cursor-pointer rounded-[4px] text-[14px] whitespace-nowrap hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none',
        isMain ? 'text-white' : 'text-[var(--ink-secondary)]',
      )}
    >
      {children}
    </button>
  );
}
