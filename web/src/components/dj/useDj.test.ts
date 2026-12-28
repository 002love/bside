import { describe, expect, it } from 'vitest';
import { ready, turn } from '@/components/dj/testTalk';
import { ResourceError } from '@/lib/resourceCache';
import type { DjTurn } from '@/types/dj';
import { labelFor } from './moodColors';
import {
  askProblem,
  DJ_UNAVAILABLE_MESSAGE,
  isDjUnavailableError,
  moodOfTurn,
  onAir,
} from './useDj';

const MOODS = [ready('Night drive'), ready('Workout')];
const talk = (...turns: DjTurn[]) => ({ turns, moods: MOODS, takes_pictures: true });

describe('onAir', () => {
  const asked = turn(2, { mood_id: 'Workout' });

  it('is the mood whose songs the DJ plays', () => {
    expect(onAir(talk(turn(1), asked), true, 'spotify:track:2b').mood?.name).toBe('Workout');
  });

  it('ends when the DJ is through with it, or something else plays', () => {
    expect(onAir(talk(asked), true, 'spotify:track:other').mood).toBeNull();
    expect(onAir(talk(asked), false, 'spotify:track:2a').mood).toBeNull();
    expect(onAir(null, true, 'spotify:track:2a').turn).toBeNull();
  });

  it('starts with the request, before there are songs', () => {
    const waiting = turn(3, { mood_id: 'Workout', songs: [], says: null, is_waiting: true });
    expect(onAir(talk(asked, waiting), false, null).mood?.name).toBe('Workout');
  });
});

describe('moodOfTurn', () => {
  it('knows a request that was kept as a mood afterwards', () => {
    expect(moodOfTurn(turn(1, { asked: 'Workout, please' }), MOODS)?.name).toBe('Workout');
    expect(moodOfTurn(turn(1), MOODS)).toBeNull();
  });

  it('does not take another mood for one that is gone or an unprompted monologue', () => {
    const gone = turn(1, { asked: 'Workout, please', mood_id: 'gone' });
    expect(moodOfTurn(gone, MOODS)).toBeNull();
    expect(moodOfTurn(turn(2, { asked: null }), MOODS)).toBeNull();
  });
});

describe('askProblem', () => {
  it('says in a sentence why the DJ could not be asked', () => {
    const refused = new ResourceError(400, 'invalid_input', 'This mood is no longer there');
    expect(askProblem(refused)).toBe('This mood is no longer there.');
    expect(askProblem(new ResourceError(401, 'unauthenticated', 'x'))).toContain('Sign in');
    expect(askProblem(new ResourceError(403, 'dj_unavailable', 'x'))).toBe(DJ_UNAVAILABLE_MESSAGE);
    expect(askProblem(new ResourceError(403, 'not_allowed', null))).toBe(DJ_UNAVAILABLE_MESSAGE);
    expect(askProblem(new ResourceError(403, 'not_allowed', 'Only the host picks the music'))).toBe(
      'Only the host picks the music.',
    );
    expect(askProblem(new TypeError('gone'))).toContain('did not answer');
  });

  it('recognizes regional unavailability error codes', () => {
    expect(isDjUnavailableError('dj_unavailable')).toBe(true);
    expect(isDjUnavailableError('not_allowed')).toBe(true);
    expect(isDjUnavailableError('busy')).toBe(false);
    expect(isDjUnavailableError(null)).toBe(false);
  });
});

describe('labelFor', () => {
  const lightness = (hex: string) => {
    const parts = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
    return (Math.max(...parts) + Math.min(...parts)) / 2;
  };

  it('stands out on any record', () => {
    for (const color of ['#000000', '#ffffff', '#7f3fbf', '#102030', '#ffee00', '#808080']) {
      const label = labelFor(color);
      expect(label).toMatch(/^#[0-9a-f]{6}$/);
      expect(Math.abs(lightness(label) - lightness(color)), color).toBeGreaterThan(0.15);
    }
  });
});
