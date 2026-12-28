// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PLAYBACK_REMIND_DELAY_MS,
  canRemindPlayback,
  markPlaybackOfferDone,
  needsPlaybackSetup,
  nextPlaybackOffer,
  rememberPlaybackOffer,
  resetPlaybackOfferMemory,
} from './playbackSetup';

const OFFER_KEY = 'bside:playback-offered';
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  localStorage.clear();
  resetPlaybackOfferMemory();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  resetPlaybackOfferMemory();
});

describe('playbackSetup', () => {
  it('offers initial invite, snoozes for 4 days, reminds once, then permanently stops', () => {
    const t0 = 1_700_000_000_000;
    expect(nextPlaybackOffer(t0)).toBe('invite');

    rememberPlaybackOffer('invite', t0);
    expect(JSON.parse(localStorage.getItem(OFFER_KEY)!)).toEqual({
      count: 1,
      nextAt: t0 + PLAYBACK_REMIND_DELAY_MS,
    });

    expect(nextPlaybackOffer(t0)).toBeNull();
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS - 1)).toBeNull();
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBe('remind');

    rememberPlaybackOffer('remind', t0 + 4 * DAY_MS);
    expect(localStorage.getItem(OFFER_KEY)).toBe('done');
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBeNull();
    expect(nextPlaybackOffer(t0 + 34 * DAY_MS)).toBeNull();
  });

  it('keeps invite recording idempotent for React StrictMode and never overwrites done', () => {
    const t0 = 1_700_000_000_000;
    rememberPlaybackOffer('invite', t0);
    const firstStored = localStorage.getItem(OFFER_KEY);

    // Second effect run in StrictMode must not advance to done or shift nextAt.
    rememberPlaybackOffer('invite', t0 + 500);
    expect(localStorage.getItem(OFFER_KEY)).toBe(firstStored);
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBe('remind');

    // Once permanently dismissed, calling invite again must not reset done.
    rememberPlaybackOffer('remind', t0 + 4 * DAY_MS);
    rememberPlaybackOffer('invite', t0 + 5 * DAY_MS);
    expect(localStorage.getItem(OFFER_KEY)).toBe('done');
    expect(nextPlaybackOffer(t0 + 60 * DAY_MS)).toBeNull();
  });

  it('snoozes manual triggers before first invite without prematurely marking done', () => {
    const t0 = 1_700_000_000_000;
    rememberPlaybackOffer('setup', t0);
    expect(JSON.parse(localStorage.getItem(OFFER_KEY)!)).toEqual({
      count: 1,
      nextAt: t0 + PLAYBACK_REMIND_DELAY_MS,
    });

    // Subsequent manual play request while snoozed preserves snooze and does not mark done.
    rememberPlaybackOffer({ track_uri: 'spotify:track:1' }, t0 + DAY_MS);
    expect(JSON.parse(localStorage.getItem(OFFER_KEY)!)).toEqual({
      count: 1,
      nextAt: t0 + PLAYBACK_REMIND_DELAY_MS,
    });
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBe('remind');

    // Manual trigger after done keeps state done.
    markPlaybackOfferDone();
    rememberPlaybackOffer('setup', t0 + 5 * DAY_MS);
    rememberPlaybackOffer({ track_uri: 'spotify:track:1' }, t0 + 5 * DAY_MS);
    expect(localStorage.getItem(OFFER_KEY)).toBe('done');
  });

  it('migrates legacy "yes" to a 4-day snooze without blasting on upgrade', () => {
    const t0 = 1_700_000_000_000;
    localStorage.setItem(OFFER_KEY, 'yes');

    expect(nextPlaybackOffer(t0)).toBeNull();
    expect(JSON.parse(localStorage.getItem(OFFER_KEY)!)).toEqual({
      count: 1,
      nextAt: t0 + PLAYBACK_REMIND_DELAY_MS,
    });
    expect(nextPlaybackOffer(t0 + 3 * DAY_MS)).toBeNull();
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBe('remind');
  });

  it('marks state permanently done when user already has a key (including legacy "yes")', () => {
    localStorage.setItem(OFFER_KEY, 'yes');
    markPlaybackOfferDone();
    expect(localStorage.getItem(OFFER_KEY)).toBe('done');
    expect(nextPlaybackOffer(Date.now() + 30 * DAY_MS)).toBeNull();
  });

  it.each(['', 'not-json', '{broken', '123', 'null', '{"count":0}', '{"count":1,"nextAt":"bad"}', '{"count":1,"nextAt":null}'])(
    'recovers cleanly from corrupted localStorage value %j',
    (corrupted) => {
      const t0 = 1_700_000_000_000;
      localStorage.setItem(OFFER_KEY, corrupted);
      expect(nextPlaybackOffer(t0)).toBe('invite');
      rememberPlaybackOffer('invite', t0);
      expect(JSON.parse(localStorage.getItem(OFFER_KEY)!)).toEqual({
        count: 1,
        nextAt: t0 + PLAYBACK_REMIND_DELAY_MS,
      });
    },
  );

  it('falls back to in-memory state when localStorage throws', () => {
    const t0 = 1_700_000_000_000;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });

    expect(nextPlaybackOffer(t0)).toBe('invite');
    rememberPlaybackOffer('invite', t0);
    expect(nextPlaybackOffer(t0)).toBeNull();
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBe('remind');

    rememberPlaybackOffer('remind', t0 + 4 * DAY_MS);
    expect(nextPlaybackOffer(t0 + 30 * DAY_MS)).toBeNull();
  });

  it('falls back cleanly when getItem returns legacy "yes" but setItem throws', () => {
    const t0 = 1_700_000_000_000;
    vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('yes');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });

    expect(nextPlaybackOffer(t0)).toBeNull();
    // Should remember the first migration timestamp in memory and fire at 4 days.
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBe('remind');
    rememberPlaybackOffer('remind', t0 + 4 * DAY_MS);
    expect(nextPlaybackOffer(t0 + 30 * DAY_MS)).toBeNull();
  });

  it('consumes an overdue snooze when manual setup or pending playback is opened', () => {
    const t0 = 1_700_000_000_000;
    rememberPlaybackOffer('invite', t0);
    // Before 4 days, manual setup does not consume the future reminder.
    rememberPlaybackOffer('setup', t0 + 2 * DAY_MS);
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBe('remind');

    // Once overdue, dismissing manual setup or a play request consumes the final reminder.
    rememberPlaybackOffer('setup', t0 + 4 * DAY_MS);
    expect(localStorage.getItem('bside:playback-offered')).toBe('done');
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBeNull();

    localStorage.setItem(
      'bside:playback-offered',
      JSON.stringify({ count: 1, nextAt: t0 + 4 * DAY_MS }),
    );
    rememberPlaybackOffer({ track_uri: 'spotify:track:1' }, t0 + 4 * DAY_MS);
    expect(localStorage.getItem('bside:playback-offered')).toBe('done');
    expect(nextPlaybackOffer(t0 + 4 * DAY_MS)).toBeNull();
  });

  it('filters 2nd reminders to connected computer or truly idle device only', () => {
    expect(canRemindPlayback(false, null)).toBe(false);
    expect(canRemindPlayback(false, { device_type: 'Computer' })).toBe(false);
    expect(canRemindPlayback(true, null)).toBe(true);
    expect(canRemindPlayback(true, null, null)).toBe(true);
    expect(canRemindPlayback(true, null, 'hidden-external-device')).toBe(false);
    expect(canRemindPlayback(true, undefined)).toBe(true);
    expect(canRemindPlayback(true, { device_type: 'Computer' })).toBe(true);
    expect(canRemindPlayback(true, { device_type: 'computer' })).toBe(true);
    expect(canRemindPlayback(true, { device_type: 'Smartphone' })).toBe(false);
    expect(canRemindPlayback(true, { device_type: 'Speaker' })).toBe(false);
    expect(canRemindPlayback(true, { device_type: 'TV' })).toBe(false);
    expect(canRemindPlayback(true, { device_type: 'AVR' })).toBe(false);
    expect(canRemindPlayback(true, { device_type: 'CastAudio' })).toBe(false);
  });

  it('identifies when playback setup is needed', () => {
    expect(needsPlaybackSetup(null)).toBe(false);
    expect(
      needsPlaybackSetup({
        available: true,
        supported: true,
        demo: false,
        has_key: false,
      } as Parameters<typeof needsPlaybackSetup>[0]),
    ).toBe(true);
    expect(
      needsPlaybackSetup({
        available: true,
        supported: true,
        demo: false,
        has_key: true,
      } as Parameters<typeof needsPlaybackSetup>[0]),
    ).toBe(false);
  });
});
