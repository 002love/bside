// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsePartyHostResult } from '@/hooks/usePartyHost';
import { PartyApiError } from '@/lib/partyApi';
import type { PartyGuestInfo, PartyHostState, PartyQueueEntry } from '@/types/party';
import { PartyTab } from './PartyTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = vi.hoisted(() => ({
  track: null,
  isPlaying: true,
  loading: false,
  devices: [{ id: 'mac', name: 'MacBook Pro' }],
  activeDevice: { id: 'mac', name: 'MacBook Pro' } as { id: string; name: string } | null,
}));
const soloist = vi.hoisted(() => ({
  status: null as { available: boolean; supported: boolean; has_key: boolean; phase: string } | null,
}));
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  usePlayerProgress: () => ({ positionMs: 0, durationMs: 0, progress: 0 }),
}));
vi.mock('@/hooks/useSoloist', () => ({
  useSoloist: () => soloist,
}));

let container: HTMLDivElement;
let root: Root;
let party: UsePartyHostResult;
let onExit: ReturnType<typeof vi.fn<() => void>>;
let onOpenLinks: ReturnType<typeof vi.fn<() => void>>;
let onOpenPlayerSettings: ReturnType<typeof vi.fn<() => void>>;

const song = (
  id: number,
  name: string,
  status: PartyQueueEntry['status'] = 'pending',
): PartyQueueEntry => ({
  id,
  track_uri: `spotify:track:${id}`,
  track_name: name,
  artist_name: 'Someone',
  album_name: null,
  cover_url: null,
  duration_ms: 180_000,
  spotify_url: '',
  guest_id: 'nina',
  guest_name: 'Nina',
  queued_at_ms: id,
  status,
});
const guest = (id: string, name: string, more: Partial<PartyGuestInfo> = {}): PartyGuestInfo => ({
  id,
  name,
  joined_at_ms: 1,
  last_seen_ms: 1,
  queued_total: 2,
  active_queued: 1,
  blocked: false,
  ...more,
});

const NO_PARTY: PartyHostState = {
  active: false,
  is_jam: false,
  status: 'inactive',
  code: null,
  started_at_ms: null,
  updated_at_ms: 1,
  host_name: 'robin',
  settings: {
    room_name: null,
    max_tracks_per_guest: 3,
    cooldown_secs: 15,
    allow_duplicates: false,
    require_name: false,
    guests_control: false,
    device_id: null,
    guests_via: 'relay',
  },
  guests: [],
  requests: [],
  stats: { total_queued: 0, pending_queued: 0, active_guests: 0, blocked_guests: 0 },
  network: {
    runs_as: 'program',
    bind_host: '127.0.0.1',
    port: 8787,
    is_lan_accessible: false,
    lan_ip: null,
    suggested_lan_url: null,
    allowed_hosts: [],
  },
  relay: { server: 'https://relay.example', state: 'off', url: null, message: null },
  own_address: null,
};
const PARTY: PartyHostState = {
  ...NO_PARTY,
  active: true,
  status: 'open',
  code: 'ABCD2345',
  relay: {
    server: 'https://relay.example',
    state: 'online',
    url: 'https://relay.example/p/ABCD2345',
    message: null,
  },
  guests: [guest('nina', 'Nina'), guest('sam', 'Sam', { blocked: true })],
  requests: [song(1, 'Gone', 'played'), song(2, 'Nights', 'playing'), song(3, 'Sofia')],
  stats: { total_queued: 3, pending_queued: 1, active_guests: 2, blocked_guests: 1 },
};

const show = async (state: PartyHostState | null, more: Partial<UsePartyHostResult> = {}) => {
  party = { ...party, state, ...more };
  await act(async () =>
    root.render(
      <PartyTab
        party={party}
        onExit={onExit}
        onOpenLinks={onOpenLinks}
        onOpenPlayerSettings={onOpenPlayerSettings}
      />,
    ),
  );
};
const text = () => document.body.textContent ?? '';
const find = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].find(
    (el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label,
  );
const click = async (label: string) => {
  const button = find(label);
  if (!button) throw new Error(`No button "${label}" in: ${text()}`);
  await act(async () => button.click());
};
const qrCode = () => container.querySelector('svg[role="img"]');

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  player.activeDevice = player.devices[0];
  soloist.status = null;
  onOpenLinks = vi.fn();
  onExit = vi.fn();
  onOpenPlayerSettings = vi.fn();
  const answer = () => vi.fn(async () => null);
  party = {
    state: null,
    loading: false,
    pendingAction: null,
    error: null,
    clearError: vi.fn(),
    refresh: answer(),
    start: answer(),
    stop: answer(),
    pause: answer(),
    resume: answer(),
    regenerateCode: answer(),
    updateSettings: answer(),
    blockGuest: answer(),
    unblockGuest: answer(),
    dismissRequest: answer(),
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  MotionGlobalConfig.skipAnimations = false;
});

describe('before a party', () => {
  it('starts one with the saved rules, and shows no settings', async () => {
    await show(NO_PARTY);
    expect(text()).toContain('Guests scan a QR code');
    expect(text()).not.toContain('Songs per guest');
    expect(container.querySelector('input, [role="switch"]')).toBeNull();
    await click('Start a party');
    expect(party.start).toHaveBeenCalledWith();
  });

  it('has the settings one press away, without a link that could be renewed', async () => {
    await show(NO_PARTY);
    await click('Room settings');
    expect(text()).toContain('Songs per guest');
    expect(text()).not.toContain('Make a new link');
  });

  it('shows the room at once while the party starts', async () => {
    await show(NO_PARTY, { pendingAction: 'start' });
    expect(text()).toContain('robin’s party');
    expect(text()).toContain('Making a link…');
    expect(find('Start a party')).toBeUndefined();
    expect(qrCode()).toBeNull();
  });

  it('says why it did not start', async () => {
    await show(NO_PARTY, { error: new PartyApiError('A Jam is on.') });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('A Jam is on.');
    await click('Dismiss error');
    expect(party.clearError).toHaveBeenCalled();
  });

  it('does not take a Jam for a party', async () => {
    await show({ ...PARTY, is_jam: true });
    expect(text()).toContain('You have a Jam on.');
    expect(find('Start a party')).toHaveProperty('disabled', true);
  });
});

describe('the room', () => {
  it('shows the link and who is there', async () => {
    await show(PARTY);
    expect(qrCode()).not.toBeNull();
    expect(text()).toContain('relay.example/p/ABCD2345');
    expect(text()).toContain('2 guests, 1 song waiting');
  });

  it('never shows a code before it is certain which link is right', async () => {
    await show({ ...PARTY, relay: { ...PARTY.relay, state: 'connecting', url: null } });
    expect(qrCode()).toBeNull();
    expect(text()).toContain('Making a link…');
    expect(text()).not.toContain('ABCD2345');
    expect(find('Show the QR code on the big screen')).toBeUndefined();
  });

  it('says plainly that requests are paused', async () => {
    await show(PARTY);
    expect(text()).not.toContain('Requests are paused');
    await click('Pause requests');
    expect(party.pause).toHaveBeenCalled();
    await show({ ...PARTY, status: 'paused' });
    expect(text()).toContain('Requests are paused');
    await click('Resume requests');
    expect(party.resume).toHaveBeenCalled();
  });

  it('keeps settings, the guest page and the end behind the dots', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await show(PARTY);
    expect(find('End party')).toBeUndefined();

    await click('More about the party');
    await click('Open guest page');
    expect(open).toHaveBeenCalledWith('/party/ABCD2345', '_blank', expect.any(String));

    await click('More about the party');
    await click('Room settings');
    expect(text()).toContain('Songs per guest');
    expect(text()).toContain('Make a new link');
    await click('Close room settings');

    vi.mocked(party.stop).mockResolvedValue(NO_PARTY);
    await click('More about the party');
    await click('End party');
    expect(party.stop).toHaveBeenCalled();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('stays at the party if ending it fails', async () => {
    await show(PARTY, { stop: async () => null });
    await click('More about the party');
    await click('End party');
    expect(onExit).not.toHaveBeenCalled();
  });

  it('removes a song that waits, but not the one that plays', async () => {
    await show(PARTY);
    expect(find('Remove Nights from the list')).toBeUndefined();
    await click('Remove Sofia from the list');
    expect(party.dismissRequest).toHaveBeenCalledWith(3);
  });

  it('keeps played songs out of the way', async () => {
    await show(PARTY);
    expect(text()).not.toContain('Gone');
    await click('Show 1 played');
    expect(text()).toContain('Gone');
    expect(find('Remove Gone from the list')).toBeUndefined();
  });

  it('blocks and unblocks guests', async () => {
    await show(PARTY);
    await click('Block Nina');
    expect(party.blockGuest).toHaveBeenCalledWith('nina');
    await click('Unblock Sam');
    expect(party.unblockGuest).toHaveBeenCalledWith('sam');
  });

  it('says what keeps songs from playing and guests from coming in', async () => {
    player.activeDevice = null;
    await show({
      ...PARTY,
      relay: { ...PARTY.relay, state: 'reconnecting', message: 'The relay restarts.' },
    });
    expect(text()).toContain('Spotify is not open anywhere.');
    expect(text()).toContain('Guests can’t reach the party right now. The relay restarts.');

    const settings = { ...PARTY.settings, guests_via: 'own_address' as const, device_id: 'tv' };
    await show({ ...PARTY, settings, relay: NO_PARTY.relay });
    expect(text()).not.toContain('Spotify is not open anywhere.');
    await click('Enter it');
    expect(onOpenLinks).toHaveBeenCalled();
  });

  it('offers the built-in player when Spotify is not open anywhere', async () => {
    player.activeDevice = null;
    soloist.status = { available: true, supported: true, has_key: false, phase: 'needs_key' };
    await show(PARTY);
    await click('play right inside bside');
    expect(onOpenPlayerSettings).toHaveBeenCalledOnce();
  });
});
