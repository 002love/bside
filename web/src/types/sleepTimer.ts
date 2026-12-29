export type SleepTimerMode = 'duration' | 'end_of_track';

export interface SleepTimerState {
  active: boolean;
  mode: SleepTimerMode | null;
  /** Epoch milliseconds when a `duration` timer will fire. */
  ends_at_ms: number | null;
  /** Remaining milliseconds as of `updated_at_ms` for a `duration` timer. */
  remaining_ms: number | null;
  /** Original duration in milliseconds for a `duration` timer. */
  duration_ms: number | null;
  /** Track URI waited on in `end_of_track` mode. */
  track_uri: string | null;
  /** Track name waited on in `end_of_track` mode. */
  track_name: string | null;
  /** Epoch milliseconds when this snapshot was produced. */
  updated_at_ms: number;
}
