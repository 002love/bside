import { requestPlaybackJson } from '@/lib/playerApi';

/** Whether the desktop app starts together with the computer. */
export interface AutostartStatus {
  /** `false` everywhere but in an installed desktop app. */
  available: boolean;
  enabled: boolean;
}

const AUTOSTART_URL = '/api/autostart';

export function fetchAutostart(): Promise<AutostartStatus> {
  return requestPlaybackJson<AutostartStatus>(AUTOSTART_URL);
}

export function saveAutostart(enabled: boolean): Promise<AutostartStatus> {
  return requestPlaybackJson<AutostartStatus>(AUTOSTART_URL, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}
