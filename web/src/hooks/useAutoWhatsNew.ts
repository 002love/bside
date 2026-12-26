import { useEffect, useRef, useState } from 'react';
import { useUpdates } from '@/hooks/useUpdates';
import { pickAutoOpenRelease } from '@/lib/releaseNotes';

const AUTO_OPEN_BUDGET_MS = 5_000;
const AUTO_OPEN_MEDIA = '(min-width: 768px) and (pointer: fine)';

/**
 * Opens the What's new page automatically once after an in-app desktop Update press, only if:
 * 1. `status.auto_open_notes` is true (Update was pressed and the version really went up).
 * 2. An `X.Y.0` release after `updated_from` up to `current` has a picture in its notes.
 * 3. Notes and the first picture arrive within 5 seconds of the page loading.
 * 4. Nobody has clicked or typed yet, and the page is visible.
 * 5. The window is at least 768px wide with a fine pointer.
 * 6. `canAutoOpen` holds (no onboarding, LookQuestion, Settings, Jam link, or fullscreen view).
 */
export function useAutoWhatsNew(
  canAutoOpen: boolean,
  onAutoOpen: (version: string) => void,
) {
  const { status, notes } = useUpdates();
  const mountTimeRef = useRef<number | null>(null);
  const interactedRef = useRef(false);
  const firedRef = useRef(false);
  const [deadlinePassed, setDeadlinePassed] = useState(false);

  // Stop auto-open as soon as the person clicks or presses a key, or once 5 seconds pass.
  useEffect(() => {
    if (mountTimeRef.current === null) {
      mountTimeRef.current = Date.now();
    }
    const markInteracted = () => {
      interactedRef.current = true;
    };
    window.addEventListener('pointerdown', markInteracted, { capture: true, passive: true });
    window.addEventListener('keydown', markInteracted, { capture: true, passive: true });
    const remaining = Math.max(0, AUTO_OPEN_BUDGET_MS - (Date.now() - mountTimeRef.current));
    const timer = window.setTimeout(() => setDeadlinePassed(true), remaining);
    return () => {
      window.removeEventListener('pointerdown', markInteracted, { capture: true });
      window.removeEventListener('keydown', markInteracted, { capture: true });
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (firedRef.current || deadlinePassed || interactedRef.current || !canAutoOpen) return;
    if (!status?.auto_open_notes || status.check_locked || !status.check_enabled) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      if (!window.matchMedia(AUTO_OPEN_MEDIA).matches) return;
    }

    const picked = pickAutoOpenRelease(notes.releases, status.current, status.updated_from);
    if (!picked) return;

    const startedAt = mountTimeRef.current ?? Date.now();
    const remaining = AUTO_OPEN_BUDGET_MS - (Date.now() - startedAt);
    if (remaining <= 0) return;

    let cancelled = false;
    const trigger = () => {
      if (cancelled || firedRef.current || interactedRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (Date.now() - startedAt > AUTO_OPEN_BUDGET_MS) return;
      firedRef.current = true;
      onAutoOpen(picked.release.version);
    };

    const firstPic = picked.parsed.firstPictureUrl;
    if (!firstPic || typeof Image === 'undefined') {
      // Video-only or non-DOM test environment.
      trigger();
      return;
    }

    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = trigger;
    img.onerror = () => {
      cancelled = true;
    };
    const timeout = window.setTimeout(() => {
      cancelled = true;
    }, remaining);
    img.src = firstPic;
    if (img.complete && img.naturalWidth > 0) {
      trigger();
    }

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      img.onload = null;
      img.onerror = null;
    };
  }, [canAutoOpen, deadlinePassed, status, notes.releases, onAutoOpen]);
}
