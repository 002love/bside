import { requestPlaybackJson } from '@/lib/playerApi';
import type {
  NotificationSettingsPatch,
  NotificationSettingsResponse,
  TestNotificationResponse,
} from '@/types/notifications';

const SETTINGS_URL = '/api/notifications/settings';

export function fetchNotificationSettings(): Promise<NotificationSettingsResponse> {
  return requestPlaybackJson<NotificationSettingsResponse>(SETTINGS_URL);
}

export function updateNotificationSettings(
  patch: NotificationSettingsPatch,
): Promise<NotificationSettingsResponse> {
  return requestPlaybackJson<NotificationSettingsResponse>(SETTINGS_URL, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function sendTestNotification(): Promise<TestNotificationResponse> {
  return requestPlaybackJson<TestNotificationResponse>('/api/notifications/test', {
    method: 'POST',
  });
}

export function syncLikedTracks(): Promise<NotificationSettingsResponse> {
  return requestPlaybackJson<NotificationSettingsResponse>('/api/notifications/liked/sync', {
    method: 'POST',
  });
}
