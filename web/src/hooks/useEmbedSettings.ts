import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchEmbedSettings,
  generateApiToken,
  revokeApiToken,
  updateEmbedSettings,
} from '@/lib/embedsApi';
import { toPlaybackApiError, type PlaybackApiError } from '@/lib/playerApi';
import type { EmbedSettingsPatch, EmbedSettingsResponse } from '@/types/embeds';

const RELAY_STATUS_INTERVAL_MS = 10_000;

export interface UseEmbedSettingsResult {
  data: EmbedSettingsResponse | null;
  error: PlaybackApiError | null;
  pendingTokenAction: 'generate' | 'revoke' | null;
  revealedToken: string | null;
  clearRevealedToken: () => void;
  update: (patch: EmbedSettingsPatch) => Promise<boolean>;
  generateToken: () => Promise<boolean>;
  revokeToken: () => Promise<boolean>;
}

export function useEmbedSettings(enabled: boolean): UseEmbedSettingsResult {
  const [data, setData] = useState<EmbedSettingsResponse | null>(null);
  const [error, setError] = useState<PlaybackApiError | null>(null);
  const [pendingTokenAction, setPendingTokenAction] = useState<'generate' | 'revoke' | null>(null);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);

  const dataRef = useRef<EmbedSettingsResponse | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const apply = useCallback((next: EmbedSettingsResponse) => {
    if (!mountedRef.current) return;
    dataRef.current = next;
    setData(next);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void fetchEmbedSettings()
      .then((next) => {
        if (cancelled) return;
        apply(next);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(toPlaybackApiError(err));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, apply]);

  // The relay is told about new tracks in the background, so its status changes on its own.
  const isRelayOn = data?.settings.relay_enabled ?? false;
  useEffect(() => {
    if (!enabled || !isRelayOn) return;
    let active = true;
    let timer: number | null = null;

    const poll = () => {
      const before = dataRef.current;
      void fetchEmbedSettings()
        .then((next) => {
          // Settings may have been changed while the answer was on its way.
          if (active && dataRef.current === before) apply(next);
        })
        .catch(() => {});
    };

    const stop = () => {
      if (timer != null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const start = () => {
      if (!active || timer != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stop();
          return;
        }
        poll();
      }, RELAY_STATUS_INTERVAL_MS);
    };

    const handleVisibility = () => {
      if (!active) return;
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        poll();
        start();
      }
    };

    start();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      active = false;
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [enabled, isRelayOn, apply]);

  const update = useCallback(
    async (patch: EmbedSettingsPatch): Promise<boolean> => {
      const previous = dataRef.current;
      if (previous) {
        apply({
          ...previous,
          settings: {
            ...previous.settings,
            ...patch,
            public_base_url:
              patch.public_base_url !== undefined
                ? patch.public_base_url
                : previous.settings.public_base_url,
            relay_url:
              patch.relay_url !== undefined ? patch.relay_url : previous.settings.relay_url,
          },
        });
      }
      try {
        apply(await updateEmbedSettings(patch));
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

  const generateToken = useCallback(async (): Promise<boolean> => {
    setPendingTokenAction('generate');
    try {
      const res = await generateApiToken();
      if (!mountedRef.current) return true;
      const { token, ...status } = res;
      setRevealedToken(token);
      apply(status);
      setError(null);
      return true;
    } catch (err) {
      if (mountedRef.current) setError(toPlaybackApiError(err));
      return false;
    } finally {
      if (mountedRef.current) setPendingTokenAction(null);
    }
  }, [apply]);

  const revokeToken = useCallback(async (): Promise<boolean> => {
    setPendingTokenAction('revoke');
    try {
      const res = await revokeApiToken();
      if (!mountedRef.current) return true;
      setRevealedToken(null);
      apply(res);
      setError(null);
      return true;
    } catch (err) {
      if (mountedRef.current) setError(toPlaybackApiError(err));
      return false;
    } finally {
      if (mountedRef.current) setPendingTokenAction(null);
    }
  }, [apply]);

  return {
    data,
    error,
    pendingTokenAction,
    revealedToken,
    clearRevealedToken: () => setRevealedToken(null),
    update,
    generateToken,
    revokeToken,
  };
}
