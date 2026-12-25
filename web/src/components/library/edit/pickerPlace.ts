import type { RefObject } from 'react';
import type { PickerRequest } from '@/components/library/edit/picker';

/** Room it wants above or below, for the list to be worth it. */
const WANTED_HEIGHT = 460;

export interface PickerPlace {
  anchorRef: RefObject<HTMLElement | null>;
  placeRef: RefObject<HTMLElement | null>;
  side: 'top' | 'bottom';
  align: 'start' | 'end';
  sideOffset: number;
}

/** Null while the anchor is not on the screen. */
function measure(anchor: PickerRequest['anchor']): DOMRect | null {
  if (!(anchor instanceof HTMLElement)) return new DOMRect(anchor.x, anchor.y, 0, 0);
  if (anchor.getClientRects().length === 0) return null;
  const { left, width, top, height } = anchor.getBoundingClientRect();
  // Out of the player bar it opens above the whole bar.
  const edge = anchor.closest('[data-picker-edge]')?.getBoundingClientRect();
  return new DOMRect(left, edge?.top ?? top, width, edge?.height ?? height);
}

/** Where the picker opens. It stays there when the row with its button disappears. */
export function placePicker(anchor: PickerRequest['anchor']): PickerPlace {
  let last = measure(anchor) ?? new DOMRect();
  const { top, bottom } = last;
  // Never on the page: it only answers the popover's question where the button is, or was last.
  const place = document.createElement('span');
  place.getBoundingClientRect = () => (last = measure(anchor) ?? last);
  const below = window.innerHeight - bottom;
  const isButton = anchor instanceof HTMLElement;
  return {
    anchorRef: { current: isButton ? anchor : null },
    placeRef: { current: place },
    side: below < WANTED_HEIGHT && top > below ? 'top' : 'bottom',
    align: isButton ? 'end' : 'start',
    sideOffset: isButton ? 8 : 0,
  };
}
