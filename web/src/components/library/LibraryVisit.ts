/**
 * What a page wants to find again when somebody comes back to it, for example the folder that was
 * open. It is kept with the page in the history of the window: going back finds it, and opening the
 * page anew starts from the beginning.
 */
function visit(): Record<string, unknown> {
  const state: unknown = window.history.state;
  return state && typeof state === 'object' ? (state as Record<string, unknown>) : {};
}

export function recallVisit(name: string): unknown {
  return visit()[name];
}

export function rememberVisit(name: string, value: unknown): void {
  window.history.replaceState({ ...visit(), [name]: value }, '');
}

const freshStarts = new Set<() => void>();

/** Tells the page on the screen that it was chosen once more in the menu: it starts from the beginning. */
export function startAnew(): void {
  for (const start of [...freshStarts]) start();
}

/** Returns what ends it. */
export function onStartAnew(start: () => void): () => void {
  freshStarts.add(start);
  return () => {
    freshStarts.delete(start);
  };
}
