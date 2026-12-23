export interface NotificationSettings {
  enabled: boolean;
  friend_started: boolean;
  started_cooldown_min: number;
  playlist_removed: boolean;
  liked_track: boolean;
  muted_users: string[];
}

export type NotificationSettingsPatch = Partial<NotificationSettings>;

export interface LikedSyncStatus {
  count: number;
  synced_at_ms: number | null;
  syncing: boolean;
  error: string | null;
}

export interface NotificationSettingsResponse {
  settings: NotificationSettings;
  delivery_available: boolean;
  liked: LikedSyncStatus;
}

export interface TestNotificationResponse {
  delivered: boolean;
}

export const STARTED_COOLDOWN_OPTIONS: { minutes: number; label: string }[] = [
  { minutes: 15, label: '15 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 h' },
  { minutes: 120, label: '2 h' },
];
