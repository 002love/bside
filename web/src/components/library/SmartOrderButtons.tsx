import type { SmartOrder } from '@/components/library/useSmartOrder';
import { cn } from '@/lib/utils';

/**
 * Puts the songs of a playlist into an order in which they go well together. That is only shown and
 * played until somebody saves it.
 */
export function SmartOrderButtons({
  order,
  canReorder,
  onShow,
}: {
  order: SmartOrder;
  canReorder: boolean;
  /** Somebody wants to see the songs in this order. */
  onShow: () => void;
}) {
  if (order.state === 'new') {
    return (
      <>
        <Words isMain title="Give the playlist this order" onClick={order.save}>
          Save order
        </Words>
        <Words title="Back to the order of the playlist" onClick={order.undo}>
          Undo
        </Words>
      </>
    );
  }
  if (order.state === 'saved') {
    return (
      <Words title="Give the playlist the order it had before" onClick={order.undo}>
        Undo reorder
      </Words>
    );
  }
  if (!canReorder) return null;
  return (
    <Words
      title="Put songs next to each other that go well together"
      onClick={() => {
        onShow();
        order.reorder();
      }}
    >
      Smart reorder
    </Words>
  );
}

function Words({
  isMain,
  title,
  onClick,
  children,
}: {
  isMain?: boolean;
  title: string;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        // The field for finding a song needs the room on a narrow page.
        '@max-[1080px]/page:group-has-[form]/end:hidden',
        'tactile-press mr-2 h-10 shrink-0 cursor-pointer rounded-[4px] text-[14px] whitespace-nowrap hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none',
        isMain ? 'text-white' : 'text-[var(--ink-secondary)]',
      )}
    >
      {children}
    </button>
  );
}
