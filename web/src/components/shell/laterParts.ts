import { createPart } from '@/lib/part';

/*
 * What is not on the screen when the app starts. The start does without these files, and
 * `loadLaterParts` fetches them right after it, so that nobody waits for them at the first press.
 */

export const sidePanel = createPart(() =>
  import('@/components/side/SidePanel').then((m) => m.SidePanel),
);
export const editDialogs = createPart(() =>
  import('@/components/library/edit/EditDialogs').then((m) => m.EditDialogs),
);
export const rollingNumber = createPart(() =>
  import('@/components/RollingNumber').then((m) => m.RollingNumber),
);

export function loadLaterParts(): void {
  sidePanel.preload();
  editDialogs.preload();
  rollingNumber.preload();
}
