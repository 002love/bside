/** The two ways from the page behind a Jam's link into somebody's own bside. */

/** Where `bside ui` and the Docker image answer unless told otherwise. */
export const DEFAULT_DASHBOARD = 'http://localhost:8787';

function parseWebAddress(text: string): URL | null {
  try {
    const url = new URL(text.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** Where a link leads, spelled the same for every way to write it. */
function roomOf(text: string): string | null {
  const url = parseWebAddress(text);
  const [, before, code] = /^(.*\/p)\/([^/]+)\/*$/.exec(url?.pathname ?? '') ?? [];
  const room = code?.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return url && room?.length === 8 ? `${url.origin}${before}/${room}` : null;
}

/** Whether this could be the link to a Jam. Whether there is one, only the relay knows. */
export function isJamLink(text: string): boolean {
  return roomOf(text) !== null;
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
