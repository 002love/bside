import { requestPlaybackJson } from '@/lib/playerApi';
import type {
  UpdateInstallState,
  UpdateNotesResponse,
  UpdateSettingsPatch,
  UpdateStatus,
} from '@/types/updates';

const UPDATE_URL = '/api/update';

export function fetchUpdateStatus(): Promise<UpdateStatus> {
  return requestPlaybackJson<UpdateStatus>(UPDATE_URL);
}

export function saveUpdateSettings(patch: UpdateSettingsPatch): Promise<UpdateStatus> {
  return requestPlaybackJson<UpdateStatus>(`${UPDATE_URL}/settings`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

/** Has the server ask GitHub now. */
export function checkForUpdate(): Promise<UpdateStatus> {
  return requestPlaybackJson<UpdateStatus>(`${UPDATE_URL}/check`, { method: 'POST' });
}

/** Answers as soon as the install has started; the status tells how far it is. */
export function installUpdate(): Promise<UpdateStatus> {
  return requestPlaybackJson<UpdateStatus>(`${UPDATE_URL}/install`, { method: 'POST' });
}

/** Published release notes, cached by the server. */
export function fetchUpdateNotes(options?: {
  passive?: boolean;
  force?: boolean;
}): Promise<UpdateNotesResponse> {
  const params = new URLSearchParams();
  if (options?.passive) params.set('passive', 'true');
  if (options?.force) params.set('force', 'true');
  const query = params.toString();
  return requestPlaybackJson<UpdateNotesResponse>(
    query ? `${UPDATE_URL}/notes?${query}` : `${UPDATE_URL}/notes`,
  );
}

/** "43%", or null while there is no number to show. */
export function installPercent(install: UpdateInstallState): string | null {
  if (install.phase !== 'downloading' || install.progress == null) return null;
  return `${Math.round(install.progress * 100)}%`;
}
