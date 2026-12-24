import { requestPlaybackJson } from '@/lib/playerApi';

/** Which bside the desktop app shows: the one of a server, or its own. */
export interface ServerChoice {
  /** `false` everywhere but in the desktop app. */
  available: boolean;
  /** The server the app is connected to. */
  address: string | null;
}

const SERVER_URL = '/api/server';

/**
 * The server the desktop app is connected to, which the app writes into the page. `null` in a
 * browser and in an app that runs bside itself.
 */
export function connectedServer(): string | null {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="bside-server"]');
  return meta?.content || null;
}

/** Where the bside behind this page is. Only in a connected app is that not the page's address. */
export function bsideOrigin(): string {
  return connectedServer() ?? window.location.origin;
}

export function bsideHostname(): string {
  const server = connectedServer();
  return server ? new URL(server).hostname : window.location.hostname;
}

export function fetchServerChoice(): Promise<ServerChoice> {
  return requestPlaybackJson<ServerChoice>(SERVER_URL);
}

/** Answers once the server is found. The app starts again right after that. */
export function connectToServer(address: string): Promise<ServerChoice> {
  return requestPlaybackJson<ServerChoice>(SERVER_URL, {
    method: 'PUT',
    body: JSON.stringify({ address }),
  });
}

/** Goes back to the bside on this computer. The app starts again. */
export function disconnectFromServer(): Promise<ServerChoice> {
  return requestPlaybackJson<ServerChoice>(SERVER_URL, { method: 'DELETE' });
}
