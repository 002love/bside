import { describe, expect, it } from 'vitest';
import type { JamPerson, JamState } from '@/types/jam';
import {
  activeJamProtocol,
  canStartProtocol,
  countListeners,
  isJamState,
  jamButtons,
  jamStatus,
  preferredJamProtocol,
  syncLabel,
} from './jamApi';

const person = (name: string, more: Partial<JamPerson> = {}): JamPerson => ({
  id: 1,
  name,
  sync: 'in_sync',
  is_host: false,
  is_you: false,
  ...more,
});

const jam = (more: Partial<JamState> = {}): JamState => ({
  role: 'member',
  can_start: true,
  connection: 'online',
  message: null,
  ended: null,
  link: 'https://relay.example/p/ABCD2345',
  name: 'Maya’s Jam',
  everyone_controls: true,
  can_control: true,
  people: [person('Maya', { id: 0, is_host: true }), person('Sam', { is_you: true })],
  track: {
    uri: 'spotify:track:1',
    name: 'Song',
    artist_name: 'Artist',
    cover_url: null,
    duration_ms: 200_000,
  },
  context: null,
  shuffle: false,
  smart_shuffle: false,
  can_smart_shuffle: false,
  repeat_mode: 'off',
  added_by: null,
  is_playing: true,
  position_ms: 0,
  position_timestamp_ms: 0,
  queue: [],
  sync: 'in_sync',
  on_a_break: false,
  drift_ms: 12,
  ...more,
});

describe('jamStatus', () => {
  it('says in one line whether everyone hears the same', () => {
    expect(jamStatus(jam())).toEqual({ text: 'In sync', kind: 'good' });
    expect(jamStatus(jam({ is_playing: false })).text).toBe('Paused');
    expect(jamStatus(jam({ sync: 'catching_up' })).text).toBe('Catching up…');
    const late = [...jam().people, person('Kim', { id: 2, sync: 'catching_up' })];
    expect(jamStatus(jam({ people: late })).text).toBe('2 of 3 in sync');
    // Those who only add songs in a browser hear nothing.
    const browser = [...jam().people, person('Phone', { id: null, sync: null })];
    expect(jamStatus(jam({ people: browser })).text).toBe('In sync');
    expect(countListeners(browser)).toBe(2);
  });

  it('tells a host who is alone what to do', () => {
    const alone = jam({ role: 'host', people: [person('Maya', { is_host: true, is_you: true })] });
    expect(jamStatus(alone).text).toContain('Send a friend the link');
    expect(jamStatus({ ...alone, track: null }).text).toBe('Play something in Spotify.');
  });

  it('puts the connection first and offers a way back where there is one', () => {
    const away = jam({ connection: 'host_away', sync: 'stepped_out' });
    expect(jamStatus(away)).toEqual({
      text: 'Maya is offline. The music goes on.',
      kind: 'problem',
    });
    expect(jamStatus(jam({ sync: 'stepped_out' }))).toEqual({
      text: 'You left the music. The buttons are only yours now.',
      kind: 'problem',
      action: 'Listen again',
    });
    expect(jamStatus(jam({ sync: 'stepped_out', on_a_break: true }))).toEqual({
      text: 'You paused. The others go on.',
      kind: 'calm',
      action: 'Listen again',
    });
    const quiet = jam({ sync: 'stepped_out', on_a_break: true, is_playing: false });
    expect(jamStatus(quiet)).toEqual({ text: 'Paused', kind: 'calm' });
    expect(jamStatus(jam({ sync: 'failed' })).action).toBe('Try again');
    expect(jamStatus(jam({ sync: 'no_device' })).action).toBeUndefined();
    const old = jam({ connection: 'unavailable', message: 'It needs a newer bside.' });
    expect(jamStatus(old).text).toBe('It needs a newer bside.');
  });
});

it('knows what the ordinary buttons can do for you', () => {
  const all = { areForEveryone: true, canPause: true, canMove: true, canChangeModes: true };
  expect(jamButtons(null)).toEqual({ ...all, areForEveryone: false });
  expect(jamButtons(jam({ role: 'host' }))).toEqual(all);
  // Members with control can also toggle shuffle and repeat.
  expect(jamButtons(jam())).toEqual(all);
  const locked = jam({ everyone_controls: false, can_control: false });
  expect(jamButtons(locked)).toEqual({
    areForEveryone: true,
    canPause: true,
    canMove: false,
    canChangeModes: false,
  });
  expect(jamButtons({ ...locked, sync: 'stepped_out' })).toEqual({ ...all, areForEveryone: false });
  // A break is not the end of it: whatever you play next, you hear with the others.
  const paused = jam({ sync: 'stepped_out', on_a_break: true });
  expect(jamButtons(paused)).toEqual(all);
  const pausedLocked = jam({
    everyone_controls: false,
    can_control: false,
    sync: 'stepped_out',
    on_a_break: true,
  });
  expect(jamButtons(pausedLocked)).toEqual({
    areForEveryone: true,
    canPause: true,
    canMove: false,
    canChangeModes: false,
  });
});

it('does not take an answer of something else for a Jam', () => {
  expect(isJamState(jam())).toBe(true);
  expect(isJamState(null)).toBe(false);
  expect(isJamState({ error: 'Not found' })).toBe(false);
});

describe('Spotify Jam protocol helpers', () => {
  it('defaults omitted protocol fields to bside and resolves capability flags', () => {
    expect(activeJamProtocol(jam({ role: 'none' }))).toBeNull();
    expect(activeJamProtocol(jam())).toBe('bside');
    expect(activeJamProtocol(jam({ protocol: 'spotify' }))).toBe('spotify');
    expect(preferredJamProtocol(jam())).toBe('bside');
    expect(preferredJamProtocol(jam({ preferred_protocol: 'spotify' }))).toBe('spotify');

    const both = jam({ can_start_bside: false, can_start_spotify: true, can_start: true });
    expect(canStartProtocol(both, 'bside')).toBe(false);
    expect(canStartProtocol(both, 'spotify')).toBe(true);
  });

  it('says that a pause in a Spotify Jam is only yours and offers the way back', () => {
    const spotifyStepped = jam({
      protocol: 'spotify',
      sync: 'stepped_out',
      on_a_break: true,
      // Only your own player shows here, and it is silent.
      is_playing: false,
      drift_ms: null,
      people: [
        person('Maya', { id: 0, is_host: true }),
        person('Sam', { is_you: true, sync: 'stepped_out' }),
      ],
    });
    expect(jamStatus(spotifyStepped)).toEqual({
      text: 'You paused. The others go on.',
      kind: 'calm',
      action: 'Listen again',
    });
    const paused = jam({ protocol: 'spotify', sync: 'paused', is_playing: false });
    expect(jamStatus(paused)).toEqual({ text: 'Paused', kind: 'calm' });
    expect(jamStatus(jam({ protocol: 'spotify', sync: 'failed' })).action).toBeUndefined();
    expect(jamStatus(jam({ protocol: 'spotify', connection: 'unavailable' })).text).toBe(
      'Could not reach Spotify Jam.',
    );
    expect(syncLabel('stepped_out')).toBe('Taking a break');
    const locked = { ...spotifyStepped, can_control: false };
    const nothing = { areForEveryone: true, canPause: false, canMove: false, canChangeModes: false };
    // You can always pause your own player, but not the speaker of the host.
    expect(jamButtons(locked)).toEqual({ ...nothing, canPause: true });
    expect(jamButtons({ ...locked, shared_speaker: true })).toEqual(nothing);
  });
});
