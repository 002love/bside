/**
 * What the server tells the page by itself, over one connection.
 *
 * A browser opens no more than six connections to a server, for all tabs together, and an event
 * stream keeps its one for good. With a stream for each thing the second tab never loaded.
 */
const STREAM_URL = '/api/stream';

export type StreamEvent =
  | 'snapshot'
  | 'history_added'
  | 'player'
  | 'sleep_timer'
  | 'listen_along'
  | 'party'
  | 'jam'
  | 'dj';

const EVENTS: readonly StreamEvent[] = [
  'snapshot',
  'history_added',
  'player',
  'sleep_timer',
  'listen_along',
  'party',
  'jam',
  'dj',
];

export interface StreamListener {
  on: Partial<Record<StreamEvent, (data: string) => void>>;
  /** From now on everything comes by itself. */
  onOpen?: () => void;
  /** Nothing comes for now. The connection comes back by itself, also if the server said no. */
  onLost?: (isRefused: boolean) => void;
}

/** The browser tries again when a connection breaks, but not when the server says no. */
const RETRY_MS = 10_000;
/** How long hooks wait for the initial `/api/stream` event burst before falling back to REST. */
export const INIT_REST_WATCHDOG_MS = 400;

const listeners = new Set<StreamListener>();
let listenerSnapshot: StreamListener[] | null = null;
let source: EventSource | null = null;
let isOpen = false;
let retry: number | undefined;

function currentListeners(): readonly StreamListener[] {
  return (listenerSnapshot ??= Array.from(listeners));
}

function notifyEach(call: (listener: StreamListener) => void) {
  for (const listener of currentListeners()) {
    if (!listeners.has(listener)) continue;
    try {
      call(listener);
    } catch {
      // Isolate throwing subscribers so remaining listeners still receive events.
    }
  }
}

/**
 * Whether `/api/stream` is currently establishing its initial connection (`EventSource.CONNECTING`),
 * meaning the server is about to push the initial state burst for all channels.
 */
export function isStreamConnecting(): boolean {
  return source !== null && !isOpen && source.readyState === 0;
}

function open() {
  window.clearTimeout(retry);
  if (source || listeners.size === 0) return;
  const next = new EventSource(STREAM_URL);
  source = next;
  next.onopen = () => {
    isOpen = true;
    notifyEach((listener) => listener.onOpen?.());
  };
  next.onerror = () => {
    isOpen = false;
    const isRefused = next.readyState === EventSource.CLOSED;
    if (isRefused) {
      close();
      retry = window.setTimeout(open, RETRY_MS);
    }
    notifyEach((listener) => listener.onLost?.(isRefused));
  };
  for (const name of EVENTS) {
    next.addEventListener(name, (event) => {
      const { data } = event as MessageEvent<string>;
      notifyEach((listener) => listener.on[name]?.(data));
    });
  }
}

function close() {
  window.clearTimeout(retry);
  source?.close();
  source = null;
  isOpen = false;
}

/** Long enough for a glance at another tab. */
const HIDDEN_MS = 5_000;
let hiding: number | undefined;

// A page one can go back to stays in memory, and its connection with it.
const handleHide = () => close();
const handleShow = () => open();

/**
 * A tab nobody looks at gives its connection back, or the sixth one leaves none for anything else.
 * With the connection comes what is true now, so nothing is missing when it is looked at again.
 */
const handleVisibility = () => {
  window.clearTimeout(hiding);
  if (document.visibilityState === 'hidden') hiding = window.setTimeout(close, HIDDEN_MS);
  else open();
};

/** Listens until the returned function is called. */
export function listenToServer(listener: StreamListener): () => void {
  if (typeof EventSource === 'undefined') {
    try {
      listener.onLost?.(false);
    } catch {
      // Isolate throwing subscriber.
    }
    return () => undefined;
  }
  if (listeners.size === 0) {
    window.addEventListener('pagehide', handleHide);
    window.addEventListener('pageshow', handleShow);
    document.addEventListener('visibilitychange', handleVisibility);
  }
  listeners.add(listener);
  listenerSnapshot = null;
  if (isOpen) {
    try {
      listener.onOpen?.();
    } catch {
      // Isolate throwing subscriber.
    }
  }
  open();
  // Opened behind the others.
  if (document.visibilityState === 'hidden') handleVisibility();
  return () => {
    listeners.delete(listener);
    listenerSnapshot = null;
    if (listeners.size > 0) return;
    close();
    window.removeEventListener('pagehide', handleHide);
    window.removeEventListener('pageshow', handleShow);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.clearTimeout(hiding);
  };
}
