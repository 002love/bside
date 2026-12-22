import { describe, expect, it } from 'vitest';
import {
  friendsFound,
  friendsSentence,
  greetingName,
  isFinishedPaste,
  isSameMachine,
} from './onboarding';
import type { LiveFriendItem, LiveSnapshot } from '@/types/api';

const friend = (user_uri: string, playing = false, is_self = false) =>
  ({ user_uri, user_name: user_uri, playing, is_self }) as LiveFriendItem;

const snapshot = (patch: Partial<LiveSnapshot>) =>
  ({ connected: true, status: 'live', account_uri: 'me', friends: [], ...patch }) as LiveSnapshot;

describe('isSameMachine', () => {
  it.each(['localhost', '127.0.0.1', '127.0.1.1', '[::1]', 'bside.localhost'])('%s is', (host) => {
    expect(isSameMachine(host)).toBe(true);
  });
  it.each(['192.168.1.20', 'nas.local', 'bside.example.com', '127.example.com'])('%s is not', (host) => {
    expect(isSameMachine(host)).toBe(host.startsWith('127.'));
  });
});

describe('isFinishedPaste', () => {
  it('sends a whole redirect address and an access token right away', () => {
    expect(isFinishedPaste(' http://127.0.0.1:8898/login?code=AQDx&state=1 ')).toBe(true);
    expect(isFinishedPaste('http://127.0.0.1:8898/login?error=access_denied&state=1')).toBe(true);
    expect(isFinishedPaste(`BQ${'x'.repeat(60)}`)).toBe(true);
  });
  it('waits for anything else', () => {
    expect(isFinishedPaste('http://127.0.0.1:8898/login')).toBe(false);
    expect(isFinishedPaste('http://127.0.0.1:8898/login?code=')).toBe(false);
    expect(isFinishedPaste('hello')).toBe(false);
  });
});

describe('greetingName', () => {
  const profile = { user_uri: 'u', username: '31f8dvzif1w4', display_name: 'robin', image_url: null };
  it('uses a real name and never the account id', () => {
    expect(greetingName(profile)).toBe('robin');
    expect(greetingName({ ...profile, display_name: '31f8dvzif1w4' })).toBeNull();
    expect(greetingName({ ...profile, display_name: '  ' })).toBeNull();
    expect(greetingName(null)).toBeNull();
  });
});

describe('friendsFound', () => {
  it('keeps searching until the feed is live', () => {
    expect(friendsFound(null).kind).toBe('searching');
    expect(friendsFound(snapshot({ connected: false, status: 'unauthenticated' })).kind).toBe('searching');
    expect(friendsFound(snapshot({ connected: false, status: 'connecting' })).kind).toBe('searching');
    expect(friendsFound(snapshot({ connected: false, status: 'error' })).kind).toBe('trouble');
  });
  it('does not count your own account as a friend', () => {
    expect(friendsFound(snapshot({ friends: [friend('me', true), friend('x', true, true)] })).kind).toBe('none');
    expect(friendsFound(snapshot({ friends: [friend('me'), friend('a', true), friend('b')] }))).toMatchObject({
      kind: 'found',
      playing: 1,
      friends: [{ user_uri: 'a' }, { user_uri: 'b' }],
    });
  });
});

describe('friendsSentence', () => {
  it('reads naturally for every count', () => {
    expect(friendsSentence(1, 0)).toBe(
      'We found 1 friend who shares their music. Nobody is playing right now, but you’ll see it when they do.',
    );
    expect(friendsSentence(1, 1)).toBe('We found 1 friend who shares their music. They’re listening right now.');
    expect(friendsSentence(9, 1)).toBe('We found 9 friends who share their music. One is listening right now.');
    expect(friendsSentence(9, 5)).toBe('We found 9 friends who share their music. 5 are listening right now.');
    expect(friendsSentence(3, 3)).toBe('We found 3 friends who share their music. All of them are listening right now.');
  });
});
