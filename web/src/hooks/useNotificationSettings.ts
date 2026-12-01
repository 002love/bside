import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchNotificationSettings,
  sendTestNotification,
  syncLikedTracks,
  updateNotificationSettings,
} from '@/lib/notificationsApi';
import { toPlaybackApiError, type PlaybackApiError } from '@/lib/playerApi';
import type {
  NotificationSettingsPatch,
  NotificationSettingsResponse,
} from '@/types/notifications';

const POLL_INTERVAL_MS = 1000;
/** Keep polling briefly after "Sync" so the spinner appears once the backend picks it up. */
const SYNC_REQUEST_POLL_WINDOW_MS = 5000;

export interface UseNotificationSettingsResult {
  data: NotificationSettingsResponse | null;
  error: PlaybackApiError | null;
  pendingAction: 'test' | 'sync' | null;
  /** Optimistically applies the patch; resolves `false` (and rolls back) when saving fails. */
  update: (patch: NotificationSettingsPatch) => Promise<boolean>;
  sendTest: () => Promise<boolean | null>;
  syncLiked: () => Promise<void>;
}

export function useNotificationSettings(enabled: boolean): UseNotificationSettingsResult {
  const [data, setData] = useState<NotificationSettingsResponse | null>(null);
  const [error, setError] = useState<PlaybackApiError | null>(null);
  const [pendingAction, setPendingAction] = useState<'test' | 'sync' | null>(null);
  const [pollUntil, setPollUntil] = useState(0);

  const dataRef = useRef<NotificationSettingsResponse | null>(null);
  const mountedRef = useRef(true);
  dataRef.current = data;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const apply = useCallback((next: NotificationSettingsResponse) => {
    if (!mountedRef.current) return;
    dataRef.current = next;
    setData(next);
  }, []);

  const refresh = useCallback(async () => {
    try {
      apply(await fetchNotificationSettings());
      if (mountedRef.current) setError(null);
    } catch (err) {
      if (mountedRef.current) setError(toPlaybackApiError(err));
    }
  }, [apply]);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || !data) return;
    if (!data.liked.syncing && Date.now() >= pollUntil) return;
    const timer = window.setTimeout(() => void refresh(), POLL_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, data, pollUntil, refresh]);

  const update = useCallback(
    async (patch: NotificationSettingsPatch): Promise<boolean> => {
      const previous = dataRef.current;
      if (previous) {
        apply({ ...previous, settings: { ...previous.settings, ...patch } });
      }
      try {
        apply(await updateNotificationSettings(patch));
        if (mountedRef.current) setError(null);
        return true;
      } catch (err) {
        if (previous) apply(previous);
        if (mountedRef.current) setError(toPlaybackApiError(err));
        return false;
      }
    },
    [apply],
  );

  const sendTest = useCallback(async () => {
    setPendingAction('test');
    try {
      const res = await sendTestNotification();
      return res.delivered;
    } catch (err) {
      if (mountedRef.current) setError(toPlaybackApiError(err));
      return null;
    } finally {
      if (mountedRef.current) setPendingAction(null);
    }
  }, []);

  const syncLiked = useCallback(async () => {
    setPendingAction('sync');
    try {
      apply(await syncLikedTracks());
      if (mountedRef.current) setPollUntil(Date.now() + SYNC_REQUEST_POLL_WINDOW_MS);
    } catch (err) {
      if (mountedRef.current) setError(toPlaybackApiError(err));
    } finally {
      if (mountedRef.current) setPendingAction(null);
    }
  }, [apply]);

  return { data, error, pendingAction, update, sendTest, syncLiked };
}
