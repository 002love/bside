import { requestJson } from '@/lib/partyApi';
import type { JamLook, JamPerson, JamProtocol, JamState, JamSync } from '@/types/jam';
import type { PartyTrackChoice } from '@/types/party';


export function isJamState(value: unknown): value is JamState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Record<string, unknown>;
  return (
    typeof state.role === 'string' && Array.isArray(state.people) && Array.isArray(state.queue)
  );
}

export function getJam(): Promise<JamState> {
  return requestJson<JamState>('/api/jam');
}

function post(action: string, body: unknown = {}): Promise<JamState> {
  return requestJson<JamState>(`/api/jam/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export interface JamPlayQueueItemPayload {
  index: number;
  uri: string;
  uid?: string | null;
}

export interface JamMoveSongPayload {
  track_uri: string;
  queue_id?: string | null;
  from_index: number;
  before_queue_id?: string | null;
  before_track_uri?: string | null;
  to_index: number;
}

export interface JamRemoveSongPayload {
  id?: number | null;
  queue_id?: string | null;
  track_uri?: string | null;
}

export interface StartJamOptions {
  protocol?: JamProtocol;
  replace_active?: boolean;
}

export interface JoinJamOptions {
  shared_speaker?: boolean;
  name?: string;
  replace_active?: boolean;
}

export const startJam = (options?: StartJamOptions) => post('start', options ?? {});
export const joinJam = (link: string, options?: JoinJamOptions) =>
  post('join', { link, ...options });
export const leaveJam = () => post('leave');
export const rejoinJam = () => post('rejoin');
export const setEveryoneControls = (everyone_controls: boolean) =>
  post('settings', { everyone_controls });
export const setPreferredProtocol = (preferred_protocol: JamProtocol) =>
  post('settings', { preferred_protocol });
export const removePerson = (guest_id: string) => post('people/remove', { guest_id });
export const playQueueItem = (item: JamPlayQueueItemPayload) => post('queue/play', item);
export const moveSong = (move: JamMoveSongPayload) => post('queue/move', move);
export const removeSong = (song: JamRemoveSongPayload) => post('queue/remove', song);
export const clearQueue = () => post('queue/clear');

/** Active Jam protocol, defaulting to `'bside'` for older responses when a Jam is running. */
export function activeJamProtocol(
  state: Pick<JamState, 'role' | 'protocol'> | null | undefined,
): JamProtocol | null {
  if (!state || state.role === 'none') return null;
  return state.protocol ?? 'bside';
}

/** Persisted default protocol, falling back to `'bside'` when omitted. */
export function preferredJamProtocol(
  state: Pick<JamState, 'preferred_protocol'> | null | undefined,
): JamProtocol {
  return state?.preferred_protocol ?? 'bside';
}

/** Whether a given Jam protocol can be started right now. */
export function canStartProtocol(state: JamState, protocol: JamProtocol): boolean {
  if (protocol === 'bside') {
    if (state.can_start_bside !== undefined) return state.can_start_bside;
    return preferredJamProtocol(state) === 'bside' ? state.can_start : false;
  }
  if (state.can_start_spotify !== undefined) return state.can_start_spotify;
  return preferredJamProtocol(state) === 'spotify' ? state.can_start : false;
}

export function jamProtocolLabel(protocol: JamProtocol): string {
  return protocol === 'spotify' ? 'Spotify Jam' : 'bside Jam';
}

/** Who is in the Jam behind a link and what plays there. Nobody notices that you look. */
export function lookIntoJam(link: string, signal?: AbortSignal): Promise<JamLook> {
  return requestJson<JamLook>('/api/jam/look', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ link }),
    signal,
  });
}

/** Only the URI is known when somebody pastes a link. */
export function addSong(track: Pick<PartyTrackChoice, 'uri'> & Partial<PartyTrackChoice>) {
  return post('queue', {
    track_uri: track.uri,
    name: track.name,
    artist_name: track.all_artists,
    cover_url: track.cover_url,
    duration_ms: track.duration_ms,
  });
}

export async function searchSongs(query: string, signal: AbortSignal): Promise<PartyTrackChoice[]> {
  const params = new URLSearchParams({ q: query });
  const found = await requestJson<{ items: PartyTrackChoice[] }>(`/api/jam/search?${params}`, {
    signal,
  });
  return found.items;
}

/**
 * What to say about somebody who does not hear the same as the room. `null` if all is well. A pause
 * is for everyone, so the page says it once.
 */
export function syncLabel(sync: JamSync | null): string | null {
  switch (sync) {
    case null:
      return 'Adds songs';
    case 'catching_up':
      return 'Catching up';
    case 'stepped_out':
      return 'Taking a break';
    case 'no_device':
      return 'Spotify is closed';
    case 'unavailable':
      return 'Song not available';
    case 'cannot_follow':
      return 'Can’t hear this';
    case 'failed':
      return 'Spotify is stuck';
    default:
      return null;
  }
}

export interface JamStatus {
  text: string;
  /** `good`: everyone hears the same. `problem`: you do not, and can do something about it. */
  kind: 'good' | 'calm' | 'problem';
  /** What `rejoin` is called here, if it helps. */
  action?: string;
}

/** One line about how the Jam goes, for you. */
export function jamStatus(jam: JamState): JamStatus {
  const isSpotify = activeJamProtocol(jam) === 'spotify';
  const host = jam.people.find((person) => person.is_host)?.name ?? 'The host';
  switch (jam.connection) {
    case 'connecting':
      return { text: jam.role === 'host' ? 'Making a link…' : 'Joining…', kind: 'calm' };
    case 'reconnecting':
      return { text: 'Connection lost. Trying again…', kind: 'problem' };
    case 'host_away':
      return { text: `${host} is offline. The music goes on.`, kind: 'problem' };
    case 'unavailable':
      return {
        text:
          jam.message ??
          (isSpotify ? 'Could not reach Spotify Jam.' : 'The relay cannot be reached.'),
        kind: 'problem',
      };
    default:
  }
  switch (jam.sync) {
    case 'stepped_out':
      if (jam.on_a_break) {
        // In a Spotify Jam `is_playing` is about your own player. Spotify tells about a pause of
        // everyone with the sync.
        return jam.is_playing || isSpotify
          ? { text: 'You paused. The others go on.', kind: 'calm', action: 'Listen again' }
          : { text: 'Paused', kind: 'calm' };
      }
      return {
        text: 'You left the music. The buttons are only yours now.',
        kind: 'problem',
        action: 'Listen again',
      };
    case 'no_device':
      return { text: 'Open Spotify on any of your devices to listen.', kind: 'problem' };
    case 'unavailable':
      return { text: 'Spotify doesn’t have this song in your country.', kind: 'problem' };
    case 'cannot_follow':
      return { text: `Only ${host} can hear this one.`, kind: 'problem' };
    case 'failed':
      return isSpotify
        ? { text: 'Your Spotify doesn’t answer.', kind: 'problem' }
        : { text: 'Your Spotify doesn’t answer.', kind: 'problem', action: 'Try again' };
    default:
  }
  if (!jam.track) {
    const text =
      jam.role === 'host' ? 'Play something in Spotify.' : `Waiting for ${host} to play something.`;
    return { text, kind: 'calm' };
  }
  if (!jam.is_playing) return { text: 'Paused', kind: 'calm' };
  if (jam.sync === 'catching_up') return { text: 'Catching up…', kind: 'calm' };
  const listeners = jam.people.filter((person) => person.sync !== null);
  if (listeners.length < 2) return { text: 'Send a friend the link to listen together.', kind: 'calm' };
  const inSync = listeners.filter((person) => person.sync === 'in_sync').length;
  if (inSync === listeners.length) return { text: 'In sync', kind: 'good' };
  if (isSpotify && inSync === 0) return { text: 'Listening together', kind: 'good' };
  return { text: `${inSync} of ${listeners.length} in sync`, kind: 'calm' };
}

export interface JamButtons {
  /** Otherwise they are only for your own Spotify, as is the queue. */
  areForEveryone: boolean;
  /** Whether you can pause. Always so on your own player, but not on a speaker of the host. */
  canPause: boolean;
  /** Whether you can skip and seek. */
  canMove: boolean;
  /** Whether you can shuffle and repeat. */
  canChangeModes: boolean;
}

/** What the ordinary player buttons do, `jam` being the one that is on, if any. */
export function jamButtons(jam: JamState | null): JamButtons {
  const isSpotify = activeJamProtocol(jam) === 'spotify';
  const isFollowing =
    jam?.role === 'member' && (isSpotify || jam.sync !== 'stepped_out' || jam.on_a_break);
  return {
    areForEveryone: jam?.role === 'host' || isFollowing,
    canPause: !isFollowing || jam.can_control || !(isSpotify && jam.shared_speaker),
    canMove: !isFollowing || jam.can_control,
    canChangeModes: !isFollowing || jam.can_control,
  };
}

/** Somebody who went away from the music of the others, mostly with a pause. */
export function isAway(person: JamPerson): boolean {
  return person.sync === 'stepped_out';
}

/** Those who hear the music, for a short count. */
export function countListeners(people: JamPerson[]): number {
  return people.filter((person) => person.sync !== null).length;
}
