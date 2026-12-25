import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelSignIn,
  completeSignIn,
  DEFAULT_REDIRECT_URI,
  fetchAuthStatus,
  startSignIn,
  type AuthStatus,
  type SignInLink,
} from '@/lib/authApi';
import type { AccountProfile } from '@/types/api';

const STATUS_POLL_MS = 1000;

export interface SpotifySignIn {
  authUrl: string | null;
  redirectUri: string;
  /** Why there is no sign-in link. */
  linkError: string | null;
  retryLink: () => void;
  submitting: boolean;
  submitError: string | null;
  clearSubmitError: () => void;
  submit: (input: string) => Promise<void>;
  connected: boolean;
  /** Known a moment after `connected`. */
  profile: AccountProfile | null;
}

/** One Spotify sign-in, from asking for the link until the server has an account. */
export function useSpotifySignIn(onConnected: () => void): SpotifySignIn {
  const [link, setLink] = useState<SignInLink | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const connectedRef = useRef(false);
  const onConnectedRef = useRef(onConnected);

  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);

  const markConnected = useCallback(() => {
    if (connectedRef.current) return;
    connectedRef.current = true;
    setConnected(true);
    onConnectedRef.current();
  }, []);

  const loadingLinkRef = useRef(false);
  const loadLink = useCallback(async () => {
    loadingLinkRef.current = true;
    try {
      const next = await startSignIn();
      setLink(next);
      setLinkError(null);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'bside is not responding.');
    } finally {
      loadingLinkRef.current = false;
    }
  }, []);

  // The link is ready before it is needed: a tab opened after a request would be blocked.
  const cancelTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(cancelTimerRef.current);
    void loadLink();
    return () => {
      // Deferred so React's development remount doesn't cancel the sign-in it just started.
      cancelTimerRef.current = window.setTimeout(() => {
        if (!connectedRef.current) void cancelSignIn();
      }, 0);
    };
  }, [loadLink]);

  const finished = connected && profile != null;
  const hasLink = link != null;
  /** What there was before this sign-in: only what comes after it counts. */
  const beforeRef = useRef<Pick<AuthStatus, 'authenticated' | 'signIns'> | null>(null);
  useEffect(() => {
    if (finished) return;
    let active = true;
    const check = async () => {
      try {
        const status = await fetchAuthStatus();
        if (!active) return;
        beforeRef.current ??= status;
        const before = beforeRef.current;
        const isSignedIn =
          connectedRef.current ||
          (status.authenticated && (!before.authenticated || status.signIns > before.signIns));
        if (isSignedIn) {
          setProfile(status.profile);
          markConnected();
        } else if (hasLink && !status.inProgress && !loadingLinkRef.current) {
          // The link expired, or another tab gave up on it: people need one that works.
          void loadLink();
        }
      } catch {
        // The next check may get through.
      }
    };
    if (beforeRef.current === null) void check();
    const timer = window.setInterval(() => void check(), STATUS_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [finished, hasLink, loadLink, markConnected]);

  const submit = useCallback(
    async (input: string) => {
      const value = input.trim();
      if (!value) return;
      setSubmitting(true);
      setSubmitError(null);
      try {
        await completeSignIn(value);
        markConnected();
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : 'That did not work. Try again.');
      } finally {
        setSubmitting(false);
      }
    },
    [markConnected],
  );

  return {
    authUrl: link?.authUrl ?? null,
    redirectUri: link?.redirectUri ?? DEFAULT_REDIRECT_URI,
    linkError,
    retryLink: useCallback(() => {
      setLinkError(null);
      void loadLink();
    }, [loadLink]),
    submitting,
    submitError,
    clearSubmitError: useCallback(() => setSubmitError(null), []),
    submit,
    connected,
    profile,
  };
}
