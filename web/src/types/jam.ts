export type JamRole = 'none' | 'host' | 'member';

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
  sync: JamSync | null;
  is_host: boolean;
  is_you: boolean;
  /** With this the host can remove them. */
  guest_id?: string;
}

export interface JamTrack {
  uri: string;
  name: string;
  artist_name: string;
  cover_url: string | null;
  duration_ms: number | null;
}

export interface JamSong extends JamTrack {
  id: number;
  added_by: string;
  is_mine: boolean;
}

export interface JamState {
  role: JamRole;
  /** Whether there is a relay to start a Jam on. */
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
  people: JamPerson[];
  track: JamTrack | null;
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
