import type { JamProtocol } from '@/types/jam';

/** The two ways from the page behind a Jam's link into somebody's own bside. */

/** Where `bside ui` and the Docker image answer unless told otherwise. */
export const DEFAULT_DASHBOARD = 'http://localhost:8787';

const SPOTIFY_SHORT_HOSTS = new Set(['spotify.link', 'spotify.app.link']);

function parseWebAddress(text: string): URL | null {
  try {
    const url = new URL(text.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** Where a bside relay link leads, spelled the same for every way to write it. */
function bsideRoomOf(text: string): string | null {
  const url = parseWebAddress(text);
  const [, before, code] = /^(.*\/p)\/([^/]+)\/*$/.exec(url?.pathname ?? '') ?? [];
  const room = code?.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return url && room?.length === 8 ? `${url.origin}${before}/${room}` : null;
}

/** Canonical key for a native Spotify Jam link or URI, or `null` if it is not one. */
function spotifyJamKeyOf(text: string): string | null {
  const trimmed = text.trim();
  const uriMatch = /^spotify:socialsession:([^\s/?#]+)$/i.exec(trimmed);
  if (uriMatch) return `spotify:socialsession:${uriMatch[1]}`;

  const url = parseWebAddress(trimmed);
  if (!url) return null;
  const host = url.hostname.toLowerCase();

  if (host === 'open.spotify.com') {
    const match = /^\/(?:intl-[a-z]{2}(?:-[a-z0-9]+)?\/)?(?:socialsession|jam)\/([^/]+)\/*$/i.exec(
      url.pathname,
    );
    return match ? `spotify:socialsession:${match[1]}` : null;
  }

  if (SPOTIFY_SHORT_HOSTS.has(host)) {
    const match = /^\/([^/]+)\/*$/.exec(url.pathname);
    return match ? `${host}/${match[1]}` : null;
  }

  return null;
}

/** Which Jam protocol a link belongs to, or `null` if it is not a Jam link. */
export function jamLinkProtocol(text: string): JamProtocol | null {
  if (spotifyJamKeyOf(text) !== null) return 'spotify';
  if (bsideRoomOf(text) !== null) return 'bside';
  return null;
}

/** Where a link leads, spelled the same for every way to write it. */
function roomOf(text: string): string | null {
  return spotifyJamKeyOf(text) ?? bsideRoomOf(text);
}

/** Whether this could be the link to a bside Jam or Spotify Jam. */
export function isJamLink(text: string): boolean {
  return jamLinkProtocol(text) !== null;
}

export function isSameJam(a: string | null, b: string | null): boolean {
  const room = a === null ? null : roomOf(a);
  return room !== null && b !== null && room === roomOf(b);
}

/** The server a Jam goes through. */
export function relayOf(link: string): string {
  return parseWebAddress(link)?.host ?? link;
}

/** Opens the desktop app at the invitation. */
export function desktopInvitation(link: string): string {
  return `bside://jam?link=${encodeURIComponent(link)}`;
}

/** The invitation in a bside that runs in the browser, or `null` if that is not an address. */
export function browserInvitation(dashboard: string, link: string): string | null {
  const typed = dashboard.trim();
  const url = parseWebAddress(/^https?:\/\//i.test(typed) ? typed : `http://${typed}`);
  if (!typed || !url) return null;
  return `${url.origin}/jam?link=${encodeURIComponent(link)}`;
}

const DASHBOARD_KEY = 'bside:own-dashboard';

/** Where somebody opens their bside in the browser. Empty for the desktop app. */
export function savedDashboard(): string {
  try {
    return window.localStorage.getItem(DASHBOARD_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveDashboard(address: string) {
  try {
    if (address) window.localStorage.setItem(DASHBOARD_KEY, address);
    else window.localStorage.removeItem(DASHBOARD_KEY);
  } catch {
    // Private mode: then they type it again the next time.
  }
}

/** The page somebody is on, without what others have added to its address. */
export function linkOfThisPage(): string {
  return window.location.origin + window.location.pathname;
}
