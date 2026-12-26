/** How this copy of bside gets a new version. */
export type UpdateMethod = 'app' | 'command' | 'download';

export type UpdateInstallState =
  | { phase: 'idle' }
  /** From 0 to 1, or null while the size is unknown. */
  | { phase: 'downloading'; progress: number | null }
  /** bside restarts next, and stops answering while it does. */
  | { phase: 'installing' }
  | { phase: 'failed'; error: string };

export interface UpdateStatus {
  current: string;
  /** The newest release seen so far. */
  latest: string | null;
  available: boolean;
  /** The notice about `latest` is hidden. */
  dismissed: boolean;
  notes_url: string | null;
  checked_at_ms: number | null;
  check_enabled: boolean;
  /** This bside never looks for updates, whatever the setting says. */
  check_locked: boolean;
  method: UpdateMethod;
  /** What to run, for the method `command`. */
  command: string | null;
  install: UpdateInstallState;
  /** The version this copy updated from, if known. */
  updated_from?: string | null;
  /** When this copy noticed the update. */
  updated_at_ms?: number | null;
  /** Recently updated and notes for `current` were not opened or hidden yet. */
  has_unseen_notes?: boolean;
  /** Updated via the desktop app's Update button and eligible to open notes automatically. */
  auto_open_notes?: boolean;
  /** The newest version whose notes were opened or hidden. */
  seen_notes_version?: string | null;
}

export interface UpdateSettingsPatch {
  check_enabled?: boolean;
  dismissed_version?: string;
  seen_notes_version?: string;
}

export interface ReleaseNote {
  version: string;
  name: string;
  body: string;
  published_at: string | null;
  url: string;
}

export interface UpdateNotesResponse {
  releases: ReleaseNote[];
  fetched_at_ms: number | null;
  failed: boolean;
}
