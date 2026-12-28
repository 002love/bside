/** Dialogs, menus, popovers and active drags. The fullscreen player and a panel over the page lie below them. */
const ON_TOP =
  '[data-drag-active], [role="dialog"]:not(.lyrics-fullscreen), [role="menu"], .bside-popover:not(.panel-over)';

/** What lies over the page. The keys belong to it until it is gone. */
export const whatIsOnTop = (): Element | null => document.querySelector(ON_TOP);
