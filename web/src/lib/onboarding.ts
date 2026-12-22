import type { AccountProfile, LiveFriendItem, LiveSnapshot } from '@/types/api';

const SEEN_KEY = 'bside:connected-before';

/** Whether this browser has shown a connected account before. */
export function hasConnectedBefore(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === 'true';
  } catch {
    return true;
  }
}

export function rememberConnected(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, 'true');
  } catch {
    // Private mode or a restricted webview: the start screen is only a little slower next time.
  }
}

/**
 * Spotify sends the browser back to 127.0.0.1. That only reaches bside when the browser runs on
 * the same machine; from anywhere else the address has to be carried over by hand.
 */
export function isSameMachine(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host);
}

/** A pasted address (or token) that is complete enough to send without pressing a button. */
export function isFinishedPaste(text: string): boolean {
  const value = text.trim();
  return /[?&](code|error)=[^&\s]+/.test(value) || /^(Bearer\s+)?BQ\S{30,}$/i.test(value);
}

/** The name to greet someone with. Accounts without one only have a long random id. */
export function greetingName(profile: AccountProfile | null): string | null {
  const name = profile?.display_name.trim();
  if (!profile || !name || name === profile.username) return null;
  return name;
}

export type FriendsFound =
  | { kind: 'searching' }
  | { kind: 'trouble' }
  | { kind: 'none' }
  | { kind: 'found'; friends: LiveFriendItem[]; playing: number };

export function friendsFound(snapshot: LiveSnapshot | null): FriendsFound {
  if (snapshot?.status === 'error') return { kind: 'trouble' };
  if (!snapshot || !snapshot.connected || snapshot.status !== 'live') return { kind: 'searching' };
  const friends = snapshot.friends.filter(
    (friend) => !friend.is_self && friend.user_uri !== snapshot.account_uri,
  );
  if (friends.length === 0) return { kind: 'none' };
  return { kind: 'found', friends, playing: friends.filter((friend) => friend.playing).length };
}

export function friendsSentence(total: number, playing: number): string {
  const found =
    total === 1 ? 'We found 1 friend who shares their music.' : `We found ${total} friends who share their music.`;
  if (playing === 0) return `${found} Nobody is playing right now, but you’ll see it when they do.`;
  if (total === 1) return `${found} They’re listening right now.`;
  return `${found} ${playing === 1 ? 'One is' : playing === total ? 'All of them are' : `${playing} are`} listening right now.`;
}
