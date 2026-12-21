import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';

export interface SpotifyConnectModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: () => void;
}

interface AuthLoginResponse {
  started: boolean;
  in_progress: boolean;
  auth_url?: string | null;
  redirect_uri?: string | null;
  expires_in_secs?: number | null;
  local_listener_active?: boolean;
}

interface AuthStatusResponse {
  authenticated: boolean;
  in_progress: boolean;
  account?: string | null;
}

interface ApiErrorPayload {
  error?: string;
}

export function SpotifyConnectModal({
  open,
  onClose,
  onConnected,
}: SpotifyConnectModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const connectedRef = useRef(false);

  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [redirectUri, setRedirectUri] = useState<string>('http://127.0.0.1:8898/login');
  const [localListenerActive, setLocalListenerActive] = useState(false);
  const [loadingLink, setLoadingLink] = useState(false);
  const [copied, setCopied] = useState(false);

  const [tokenInput, setTokenInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectedAccount, setConnectedAccount] = useState<string | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  const handleClose = useCallback(() => {
    if (!connectedRef.current) {
      void fetch('/api/auth/cancel', { method: 'POST' }).catch(() => {
        // Ignore cancel errors when closing modal
      });
    }
    onClose();
  }, [onClose]);

  const startLoginSession = useCallback(async (restart: boolean) => {
    setLoadingLink(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restart }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as ApiErrorPayload;
        throw new Error(errBody.error || `Failed to start Spotify login (${res.status})`);
      }
      const data = (await res.json()) as AuthLoginResponse;
      if (data.auth_url) {
        setAuthUrl(data.auth_url);
      }
      if (data.redirect_uri) {
        setRedirectUri(data.redirect_uri);
      }
      setLocalListenerActive(Boolean(data.local_listener_active));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate Spotify login link.');
    } finally {
      setLoadingLink(false);
    }
  }, []);

  // Initialize a PKCE session whenever the modal opens
  useEffect(() => {
    if (!open) return;
    connectedRef.current = false;
    setIsConnected(false);
    setConnectedAccount(null);
    setTokenInput('');
    setError(null);
    setCopied(false);
    void startLoginSession(false);
  }, [open, startLoginSession]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    panelRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, handleClose]);

  // Poll /api/auth/status so local auto-callback completes seamlessly
  useEffect(() => {
    if (!open || isConnected) return;
    let active = true;

    const pollStatus = async () => {
      try {
        const res = await fetch('/api/auth/status');
        if (!res.ok || !active) return;
        const data = (await res.json()) as AuthStatusResponse;
        if (data.authenticated) {
          connectedRef.current = true;
          setIsConnected(true);
          setConnectedAccount(data.account ?? null);
          onConnected();
          window.setTimeout(() => {
            if (active) onClose();
          }, 900);
        }
      } catch {
        // Ignore transient network errors while waiting
      }
    };

    const id = window.setInterval(() => {
      void pollStatus();
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [open, isConnected, onConnected, onClose]);

  const handleCopyLink = useCallback(async () => {
    if (!authUrl) return;
    try {
      await navigator.clipboard.writeText(authUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback: focus input or ignore if clipboard API unavailable
    }
  }, [authUrl]);

  const handleSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      const trimmed = tokenInput.trim();
      if (!trimmed || submitting) return;

      setSubmitting(true);
      setError(null);
      try {
        const res = await fetch('/api/auth/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: trimmed }),
        });
        const payload = (await res.json().catch(() => ({}))) as ApiErrorPayload & {
          ok?: boolean;
          authenticated?: boolean;
          account?: string | null;
        };
        if (!res.ok || !payload.authenticated) {
          throw new Error(
            payload.error || 'Could not complete Spotify login. Check the pasted URL or token.',
          );
        }
        connectedRef.current = true;
        setIsConnected(true);
        setConnectedAccount(payload.account ?? null);
        onConnected();
        window.setTimeout(() => {
          onClose();
        }, 850);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to complete Spotify login.');
      } finally {
        setSubmitting(false);
      }
    },
    [tokenInput, submitting, onConnected, onClose],
  );

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{
            opacity: 1,
            transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
          }}
          exit={{
            opacity: 0,
            transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
          }}
          className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-4 sm:p-6"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) handleClose();
          }}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Connect Spotify"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{
              opacity: 1,
              scale: 1,
              transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
            }}
            exit={{
              opacity: 0,
              scale: 0.96,
              transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
            }}
            className="flex max-h-[min(90vh,680px)] w-full max-w-[520px] flex-col overflow-hidden rounded-[16px] border border-white/[0.09] bg-[#111114] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] outline-none"
          >
        {/* Header */}
        <header className="relative shrink-0 border-b border-white/[0.07] px-6 pt-5 pb-4">
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="tactile-press absolute top-4 right-4 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-3 pr-8">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] border border-[#1db954]/25 bg-[#1db954]/12">
              <BrandMark size={22} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-white">
                Connect Spotify
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Authorize once to stream live friend activity and sync your listening history.
              </p>
            </div>
          </div>
        </header>

        {/* Body */}
        <div className="overflow-y-auto px-6 py-5">
          {isConnected ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#1db954]/15 text-[#1db954]">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <h3 className="mt-3 text-[15px] font-semibold text-white">Spotify connected</h3>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                {connectedAccount
                  ? `Signed in as ${connectedAccount}. Syncing your feed…`
                  : 'Credentials cached. Syncing your live feed…'}
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Step 1: Open Spotify OAuth link */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-white">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/[0.09] font-mono text-[11px] text-white">
                      1
                    </span>
                    <span>Authorize with Spotify</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void startLoginSession(true)}
                    disabled={loadingLink || submitting}
                    className="tactile-press inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2 py-1 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
                    title="Generate a fresh Spotify login link"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingLink ? 'animate-spin' : ''}`} />
                    <span>New link</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {authUrl ? (
                    <a
                      href={authUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="tactile-press inline-flex h-9 flex-1 items-center justify-center gap-2 rounded-[var(--radius-control)] bg-[#1db954] px-4 text-xs font-semibold text-[#051209] transition-colors hover:bg-[#1ed760]"
                    >
                      <span>Open Spotify Login</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : (
                    <Button
                      type="button"
                      size="md"
                      disabled
                      className="h-9 flex-1 border-transparent bg-[#1db954]/60 text-[#051209]"
                    >
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Generating link…</span>
                    </Button>
                  )}

                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    onClick={() => void handleCopyLink()}
                    disabled={!authUrl}
                    className="h-9 px-3 text-xs"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#1db954]" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy link</span>
                      </>
                    )}
                  </Button>
                </div>

                <p className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                  Approve access in Spotify. On a remote server, your browser will redirect to{' '}
                  <code className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                    {redirectUri}?code=…
                  </code>{' '}
                  and fail to load — that&apos;s expected. Copy that full URL from the address bar
                  and paste it below.
                </p>
              </div>

              {/* Step 2: Paste redirect URL, code, or access token */}
              <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-medium text-white">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/[0.09] font-mono text-[11px] text-white">
                    2
                  </span>
                  <span>Paste redirect URL or Spotify token</span>
                </div>

                <div className="relative">
                  <Input
                    type="text"
                    value={tokenInput}
                    onChange={(e) => {
                      setTokenInput(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder={`${redirectUri}?code=... or access token`}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={submitting}
                    className="h-10 bg-white/[0.04] pr-3 font-mono text-xs text-white placeholder:font-sans placeholder:text-[var(--ink-muted)]"
                  />
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-[8px] border border-[var(--danger)]/25 bg-[var(--danger)]/10 px-3 py-2 text-xs text-[#fca5a5]">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                    <span className="leading-relaxed">{error}</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="flex min-w-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                    {localListenerActive ? (
                      <>
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#1db954]" />
                        <span className="truncate">
                          Auto-detecting localhost callback or paste above
                        </span>
                      </>
                    ) : (
                      <>
                        <KeyRound className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">Accepts redirect URL, code, or access token</span>
                      </>
                    )}
                  </div>

                  <Button
                    type="submit"
                    size="md"
                    disabled={!tokenInput.trim() || submitting}
                    className="shrink-0 border-transparent bg-white text-[#09090b] hover:bg-white/90 disabled:opacity-45"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Connecting…</span>
                      </>
                    ) : (
                      <span>Connect</span>
                    )}
                  </Button>
                </div>
              </form>
            </div>
          )}
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
