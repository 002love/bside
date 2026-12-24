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
  /** Missing for those with an older bside, or without a picture on Spotify. */
  image_url?: string | null;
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

/**
 * What there is behind a link, before joining. `unknown`: the Jam goes through a server this bside
 * does not use itself, which it does not call before somebody wants to join, or that server is too
 * old or not reachable.
 */
export interface JamLook {
  status: 'open' | 'over' | 'party' | 'unknown';
  /** Of the Jam, such as "maya's Jam". Empty if unknown, like everything below. */
  name: string;
  /** Who listens, the host first. */
  people: { name: string; image_url: string | null; is_host: boolean }[];
  track: JamTrack | null;
  is_playing: boolean;
  position_ms: number;
  position_timestamp_ms: number;
}
