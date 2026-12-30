import type { NamedUri } from '@/types/library';
import type { RepeatMode } from '@/types/player';

export type JamRole = 'none' | 'host' | 'member';
export type JamProtocol = 'bside' | 'spotify';

/**
 * `host_away`: the host's bside is offline, and the music goes on. `unavailable`: there is no room,
 * and bside keeps trying.
 */
export type JamConnection =
  | 'off'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'host_away'
  | 'unavailable';

/** How well somebody follows the room. */
export type JamSync =
  | 'waiting'
  | 'catching_up'
  | 'in_sync'
  | 'paused'
  | 'stepped_out'
  | 'no_device'
  | 'unavailable'
  | 'cannot_follow'
  | 'failed'
  | 'unknown';

export interface JamPerson {
  /** `null` for those who only opened the page in a browser. */
  id: number | null;
  name: string;
  /** Missing for those with an older bside, or without a picture on Spotify. */
  image_url?: string | null;
  sync: JamSync | null;
  is_host: boolean;
  is_you: boolean;
  /** With this the host can remove them. */
  guest_id?: string;
}

export interface JamContext {
  uri: string;
  name: string | null;
  context_type: string;
  image_url: string | null;
}

export interface JamTrack {
  uri: string;
  name: string;
  artist_name: string;
  /** Artist pages this track leads to, omitted if unknown. */
  artists?: NamedUri[];
  album_name?: string | null;
  album_uri?: string | null;
  cover_url: string | null;
  duration_ms: number | null;
}

export interface JamSong extends JamTrack {
  /** Attribution ID for manually queued items; `null` for upcoming context tracks or unattributed host additions. */
  id: number | null;
  /** `true` for manually queued items; `false` for upcoming tracks from the host's playlist/album/context. */
  is_queued: boolean;
  /** Who added it (manually queued); `null` for upcoming context tracks or unattributed host additions. */
  added_by: string | null;
  /** `true` if the current user added this manually queued track. */
  is_mine: boolean;
  /** Spotify Connect queue_id (manually queued items). */
  queue_id?: string | null;
  /** Context row uid (context tracks, for skip-to disambiguation). */
  context_uid?: string | null;
  /** Smart Shuffle recommendation pick. */
  is_pick?: boolean;
}

export interface JamState {
  role: JamRole;
  /** Active Jam protocol, or `null` when not in a Jam. */
  protocol?: JamProtocol | null;
  /** Persisted default protocol used when starting a Jam. */
  preferred_protocol?: JamProtocol;
  /** Whether a bside Jam can be started right now (relay configured). */
  can_start_bside?: boolean;
  /** Whether a native Spotify Jam can be started right now. */
  can_start_spotify?: boolean;
  /** Whether the currently preferred Jam protocol can start. */
  can_start: boolean;
  connection: JamConnection;
  /** What is wrong with the connection. */
  message: string | null;
  /** How the last Jam was over. */
  ended: 'over' | 'removed' | null;
  link: string | null;
  name: string;
  everyone_controls: boolean;
  can_control: boolean;
  /** You hear a Spotify Jam from the speaker of the host. Then even a pause is theirs. */
  shared_speaker?: boolean;
  people: JamPerson[];
  track: JamTrack | null;
  context: JamContext | null;
  shuffle: boolean;
  smart_shuffle: boolean;
  can_smart_shuffle?: boolean;
  repeat_mode: RepeatMode;
  added_by: string | null;
  is_playing: boolean;
  position_ms: number;
  /** When the song was at `position_ms`, by the clock of the computer bside runs on. */
  position_timestamp_ms: number;
  queue: JamSong[];
  sync: JamSync;
  /** You stepped out with a pause, so whatever you play next brings you back. */
  on_a_break: boolean;
  drift_ms: number | null;
}

/**
 * What there is behind a link, before joining. `unknown`: the Jam goes through a server this bside
 * does not use itself, which it does not call before somebody wants to join, or that server is too
 * old or not reachable.
 */
export interface JamLook {
  status: 'open' | 'over' | 'party' | 'unknown';
  /** Which Jam protocol the link belongs to, if known. */
  protocol?: JamProtocol;
  /** Of the Jam, such as "maya's Jam". Empty if unknown, like everything below. */
  name: string;
  /** Who listens, the host first. */
  people: { name: string; image_url: string | null; is_host: boolean }[];
  track: JamTrack | null;
  is_playing: boolean;
  position_ms: number;
  position_timestamp_ms: number;
}
