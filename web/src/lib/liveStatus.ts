import type { LiveSnapshot } from '@/types/api';

export interface LiveNotice {
  kind: 'connecting' | 'auth' | 'error' | 'offline';
  title: string;
  text: string;
}

/** What to tell people when the live feed isn't running. Null while everything works. */
export function getLiveNotice(snapshot: LiveSnapshot | null, loading: boolean): LiveNotice | null {
  if (!snapshot) {
    return loading
      ? { kind: 'connecting', title: 'Connecting', text: 'Getting your friends’ activity.' }
      : {
          kind: 'offline',
          title: 'Live activity is offline',
          text: 'Everything recorded so far is still here. Live updates return on their own.',
        };
  }
  if (snapshot.connected && snapshot.status === 'live') return null;

  switch (snapshot.status) {
    case 'connecting':
      return {
        kind: 'connecting',
        title: 'Connecting to Spotify',
        text: snapshot.message || 'This usually takes a few seconds.',
      };
    case 'unauthenticated':
      return {
        kind: 'auth',
        title: 'Connect Spotify to see your friends',
        text: snapshot.message || 'Sign in once and their activity shows up here.',
      };
    case 'error':
      return {
        kind: 'error',
        title: 'Spotify isn’t responding',
        text: snapshot.message || 'Trying again on its own.',
      };
    default:
      return {
        kind: 'offline',
        title: 'Live activity is offline',
        text: snapshot.message || 'Live updates return on their own.',
      };
  }
}
