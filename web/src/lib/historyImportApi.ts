import { useSyncExternalStore } from 'react';
import { wordsOf } from '@/lib/noAnswer';

/** Maximum total size accepted by `POST /api/history/import` (100 MB). */
export const MAX_HISTORY_UPLOAD_BYTES = 100 * 1024 * 1024;
/** Maximum files accepted in a single upload (mirrors backend `MAX_FILES_PER_REQUEST`). */
export const MAX_HISTORY_UPLOAD_FILES = 64;

export interface ExtendedImportReport {
  files_processed: number;
  entries_total: number;
  imported: number;
  skipped_duplicates: number;
  skipped_short: number;
  skipped_non_track: number;
  skipped_invalid: number;
  errors: string[];
}

export interface HistoryImportState {
  phase: 'idle' | 'importing';
  activeLabel: string;
  report: ExtendedImportReport | null;
  error: string | null;
}

const INITIAL_STATE: HistoryImportState = {
  phase: 'idle',
  activeLabel: '',
  report: null,
  error: null,
};

let state: HistoryImportState = INITIAL_STATE;
let inFlight = false;
const listeners = new Set<() => void>();

function setState(next: HistoryImportState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): HistoryImportState {
  return state;
}

/** Shared across Settings tab switches so an active upload or result is never lost. */
export function useHistoryImportState(): HistoryImportState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Clears any completed import banner or error (e.g. on sign-out) without interrupting an active upload. */
export function clearHistoryImportState(): void {
  if (inFlight) return;
  setState(INITIAL_STATE);
}

/** Test-only reset for isolated unit tests. */
export function resetHistoryImportStateForTests(): void {
  inFlight = false;
  setState(INITIAL_STATE);
}

function isSupportedHistoryFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower.endsWith('.json') || lower.endsWith('.zip');
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isExtendedImportReport(value: unknown): value is ExtendedImportReport {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    isNonNegInt(r.files_processed) &&
    isNonNegInt(r.entries_total) &&
    isNonNegInt(r.imported) &&
    isNonNegInt(r.skipped_duplicates) &&
    isNonNegInt(r.skipped_short) &&
    isNonNegInt(r.skipped_non_track) &&
    isNonNegInt(r.skipped_invalid) &&
    Array.isArray(r.errors) &&
    r.errors.every((e) => typeof e === 'string')
  );
}

function mapServerError(status: number, code: string | undefined, serverMessage: string | undefined): string {
  switch (code) {
    case 'not_signed_in':
      return 'Connect your Spotify account first so bside knows which account this history belongs to.';
    case 'import_in_progress':
      return 'Another history import is already running. Wait for it to finish and try again.';
    case 'demo_mode':
      return 'History import is disabled in demo mode.';
    case 'payload_too_large':
      return 'Selected files exceed the 100 MB upload limit.';
    case 'too_many_files':
      return `Choose at most ${MAX_HISTORY_UPLOAD_FILES} files at once.`;
    case 'no_files':
      return 'Choose at least one Spotify Extended Streaming History .json or .zip file.';
    case 'unsafe_archive':
      return 'This archive exceeds bside’s safety limits and could not be imported.';
    case 'invalid_history_file':
      return serverMessage?.trim()
        ? serverMessage.trim()
        : 'Those files do not look like a Spotify Extended Streaming History export.';
    case 'invalid_multipart':
    case 'invalid_upload':
      return 'bside could not read the uploaded files. Try again.';
    case 'server_unreachable':
      return 'Could not reach your bside server. Check that it is running and try again.';
    default:
      if (status === 413) return 'Selected files exceed the 100 MB upload limit.';
      if (status === 409) return 'Another history import is already running.';
      if (status === 502 || status === 504) {
        return 'Your bside server took too long to answer. Check your history in a moment before trying again.';
      }
      return 'bside could not import those files. Try again.';
  }
}

export async function importExtendedHistory(files: readonly File[]): Promise<ExtendedImportReport> {
  if (files.length === 0) {
    throw new Error('Choose at least one .json or .zip file to import.');
  }
  if (files.length > MAX_HISTORY_UPLOAD_FILES) {
    throw new Error(`Choose at most ${MAX_HISTORY_UPLOAD_FILES} files at once.`);
  }

  let totalBytes = 0;
  for (const file of files) {
    if (!isSupportedHistoryFileName(file.name)) {
      throw new Error(
        `"${file.name}" is not a .json or .zip file. Choose your Spotify Extended Streaming History export.`,
      );
    }
    totalBytes += file.size;
  }
  if (totalBytes > MAX_HISTORY_UPLOAD_BYTES) {
    throw new Error('Selected files exceed the 100 MB upload limit.');
  }

  const formData = new FormData();
  for (const file of files) {
    formData.append('files', file, file.name);
  }

  let response: Response;
  try {
    response = await fetch('/api/history/import', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: formData,
    });
  } catch (err) {
    throw new Error(wordsOf(err, 'bside could not import your history.'), { cause: err });
  }

  const payload = (await response.json().catch(() => null)) as
    | Record<string, unknown>
    | null;

  if (!response.ok) {
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    const message = typeof payload?.error === 'string' ? payload.error : undefined;
    throw new Error(mapServerError(response.status, code, message));
  }

  if (!isExtendedImportReport(payload)) {
    throw new Error('bside returned an unexpected response.');
  }

  return payload;
}

/** Starts an upload guarded against concurrent double-submissions across re-renders/tab switches. */
export async function startHistoryImport(files: readonly File[]): Promise<void> {
  if (files.length === 0 || inFlight) return;
  inFlight = true;
  const activeLabel =
    files.length === 1 ? files[0].name : `${files.length.toLocaleString()} files`;
  setState({
    phase: 'importing',
    activeLabel,
    report: null,
    error: null,
  });

  try {
    const report = await importExtendedHistory(files);
    setState({
      phase: 'idle',
      activeLabel: '',
      report,
      error: null,
    });
  } catch (err) {
    setState({
      phase: 'idle',
      activeLabel: '',
      report: null,
      error: err instanceof Error ? err.message : 'bside could not import those files.',
    });
  } finally {
    inFlight = false;
  }
}
