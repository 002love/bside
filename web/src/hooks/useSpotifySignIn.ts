import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelSignIn,
  completeSignIn,
  DEFAULT_REDIRECT_URI,
  fetchAuthStatus,
  startSignIn,
  type AuthFlowError,
  type AuthStatus,
  type SignInLink,
} from '@/lib/authApi';
import { NO_ANSWER, wordsOf } from '@/lib/noAnswer';
import type { AccountProfile } from '@/types/api';

const STATUS_POLL_MS = 1000;

export interface SpotifySignIn {
  authUrl: string | null;
  redirectUri: string;
  /** Whether bside could bind the local OAuth callback port (127.0.0.1:8898). */
  localListenerActive: boolean | null;
  /** Why there is no sign-in link. */
  linkError: string | null;
  /** Structured error returned from Spotify's local OAuth callback. */
  lastError: AuthFlowError | null;
  /** Whether a fresh sign-in link is being requested right now. */
  restarting: boolean;
  retryLink: () => void;
  /** Starts a fresh sign-in attempt with `restart: true`, clearing any previous error. */
  restartSignIn: () => Promise<SignInLink | null>;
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
  const [localListenerActive, setLocalListenerActive] = useState<boolean | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [lastError, setLastError] = useState<AuthFlowError | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const connectedRef = useRef(false);
  const onConnectedRef = useRef(onConnected);
  const lastErrorRef = useRef<AuthFlowError | null>(null);
  const attemptRef = useRef(0);

  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);

  const markConnected = useCallback(() => {
    if (connectedRef.current) return;
    connectedRef.current = true;
    lastErrorRef.current = null;
    setLastError(null);
    setConnected(true);
    onConnectedRef.current();
  }, []);

  const loadingLinkRef = useRef(false);
  const loadLink = useCallback(async (options?: { restart?: boolean }): Promise<SignInLink | null> => {
    const attempt = ++attemptRef.current;
    loadingLinkRef.current = true;
    if (options?.restart) {
      setRestarting(true);
      setLinkError(null);
    }
    try {
      const next = await startSignIn(options);
      if (attempt !== attemptRef.current) return null;
      setLink(next);
      setLocalListenerActive(next.localListenerActive);
      setLinkError(null);
      lastErrorRef.current = null;
      setLastError(null);
      return next;
    } catch (err) {
      if (attempt === attemptRef.current) {
        setLinkError(wordsOf(err, NO_ANSWER));
      }
      return null;
    } finally {
      if (attempt === attemptRef.current) {
        loadingLinkRef.current = false;
        if (options?.restart) {
          setRestarting(false);
        }
      }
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
      const attempt = attemptRef.current;
      try {
        const status = await fetchAuthStatus();
        if (!active || attempt !== attemptRef.current) return;
        beforeRef.current ??= status;
        const before = beforeRef.current;
        const isSignedIn =
          connectedRef.current ||
          (status.authenticated && (!before.authenticated || status.signIns > before.signIns));
        if (isSignedIn) {
          setProfile(status.profile);
          markConnected();
        } else if (status.lastError) {
          if (!loadingLinkRef.current) {
            lastErrorRef.current = status.lastError;
            setLastError(status.lastError);
          }
        } else {
          if (status.inProgress && status.localListenerActive !== null) {
            setLocalListenerActive(status.localListenerActive);
          }
          if (hasLink && !status.inProgress && !loadingLinkRef.current && !lastErrorRef.current) {
            // The link expired, or another tab gave up on it: people need one that works.
            void loadLink();
          }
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
        setSubmitError(wordsOf(err, 'That did not work. Try again.'));
      } finally {
        setSubmitting(false);
      }
    },
    [markConnected],
  );

  return {
    authUrl: link?.authUrl ?? null,
    redirectUri: link?.redirectUri ?? DEFAULT_REDIRECT_URI,
    localListenerActive,
    linkError,
    lastError,
    restarting,
    retryLink: useCallback(() => {
      setLinkError(null);
      void loadLink();
    }, [loadLink]),
    restartSignIn: useCallback(() => loadLink({ restart: true }), [loadLink]),
    submitting,
    submitError,
    clearSubmitError: useCallback(() => setSubmitError(null), []),
    submit,
    connected,
    profile,
  };
}
