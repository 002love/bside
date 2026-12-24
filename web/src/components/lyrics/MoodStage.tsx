import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import {
  MoodStageContext,
  type MoodPart,
  type MoodParts,
  type MoodStageHandle,
} from '@/hooks/useMoodStage';
import { usePlayerContext } from '@/headless';
import { useSongClock } from '@/hooks/useSongClock';
import { useTrackMood } from '@/hooks/useTrackMood';
import { prefersReducedMotion } from '@/lib/glide';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import { STILL, readMood, type MoodFrame } from '@/lib/mood';
import type { TrackMood } from '@/types/player';

/** Below this the cover is only a small picture in a corner, and nothing should start there. */
const MIN_ORIGIN_PX = 120;
/** The size of `.mood-ring`, and how large it gets, compared with the longer side of the screen. */
const RING_PX = 640;
const RING_REACH = 2;
/** Setting the speed of an animation is not free, and small differences do not show. */
const SPEED_STEP = 0.12;
/** The song takes hold of the page, and lets go of it, in this time. */
const FADE_MS = 500;

function watchMotionPreference(onChange: () => void) {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  media?.addEventListener?.('change', onChange);
  return () => media?.removeEventListener?.('change', onChange);
}

function setSpeed(el: HTMLElement, speed: number) {
  for (const animation of el.getAnimations?.() ?? []) {
    if (animation.playbackRate === speed) continue;
    if (speed !== 1 && Math.abs(animation.playbackRate - speed) < SPEED_STEP) continue;
    animation.updatePlaybackRate?.(speed);
  }
}

function drawRings(el: HTMLElement, rings: MoodFrame['rings'], reachPx: number, hold = 1) {
  [...el.children].forEach((child, index) => {
    const ring = rings[index];
    const { style } = child as HTMLElement;
    style.opacity = ((ring?.opacity ?? 0) * hold).toFixed(3);
    if (ring) {
      const scale = (ring.size * reachPx) / RING_PX;
      style.transform = `translate(-50%, -50%) scale(${scale.toFixed(4)})`;
    }
  });
}

/** `hold` is how much of the frame counts, from 0 to 1. */
function apply(parts: MoodParts, frame: MoodFrame, hold: number) {
  const each = (name: MoodPart, change: (el: HTMLElement) => void) =>
    parts.get(name)?.forEach(change);
  const [x, y] = frame.shake;
  const kick = frame.kick * hold;

  // First, because it asks where the cover is, which costs more once something has been moved.
  const hasRecord = Boolean(parts.get('grooves')?.size);
  each('rings', (el) => {
    if (hasRecord || frame.rings.length === 0) return drawRings(el, [], 0);
    const root = el.offsetParent as HTMLElement | null;
    if (!root) return;
    const [cover] = parts.get('cover') ?? [];
    const box = cover?.getBoundingClientRect();
    const room = root.getBoundingClientRect();
    // The settings show all of this smaller.
    const scale = room.width / (root.offsetWidth || 1) || 1;
    const isOrigin = box != null && box.width > MIN_ORIGIN_PX * scale;
    const left = isOrigin ? box.left + box.width / 2 - room.left : room.width / 2;
    const top = isOrigin ? box.top + box.height / 2 - room.top : room.height / 2;
    el.style.transform = `translate3d(${(left / scale).toFixed(1)}px, ${(top / scale).toFixed(1)}px, 0)`;
    const reach = RING_REACH * Math.max(root.offsetWidth, root.offsetHeight);
    drawRings(el, frame.rings, reach, hold);
  });
  each('grooves', (el) => {
    drawRings(el, frame.rings, (el.offsetParent as HTMLElement | null)?.offsetWidth ?? 0, hold);
  });
  each('light', (el) => {
    const left = (frame.swing * 1.8 + x * 0.7) * hold;
    el.style.transform = `translate3d(${left.toFixed(3)}%, ${(y * 0.7 * hold).toFixed(3)}%, 0) scale(${(1 + frame.zoom * hold).toFixed(4)})`;
  });
  each('flare', (el) => (el.style.opacity = (frame.flare * hold).toFixed(3)));
  each('shade', (el) => (el.style.opacity = (frame.shade * hold).toFixed(3)));
  each('cover', (el) => {
    el.style.transform = `translate3d(${(x * 5 * hold).toFixed(2)}px, ${(y * 5 * hold).toFixed(2)}px, 0) scale(${(1 + kick * 0.03).toFixed(4)})`;
  });
  each('disc', (el) => (el.style.transform = `scale(${(1 + kick * 0.014).toFixed(4)})`));
  each('drift', (el) => setSpeed(el, 1 + (frame.speed - 1) * hold));
  each('spin', (el) => setSpeed(el, 1 + (frame.spin - 1) * hold));
}

/**
 * Moves what is inside of it with the song: the light behind the lyrics, the cover, the record. The
 * listener chooses how much in the settings, and nothing moves for those who asked their system
 * for less motion.
 */
export function MoodStage({
  example,
  children,
}: {
  /** A song that does not exist, instead of the one that plays. */
  example?: { mood: TrackMood; positionMs: number };
  children: ReactNode;
}) {
  const player = usePlayerContext();
  const { mood: amount } = useLyricsPrefs();
  const reducedMotion = useSyncExternalStore(watchMotionPreference, prefersReducedMotion);
  const isOn = amount !== 'off' && !reducedMotion;
  const loaded = useTrackMood(player.track?.uri, player.queueNext[0]?.uri, isOn && !example);
  const mood = example && isOn ? example.mood : loaded;
  const isRunning = example != null || (player.isPlaying && !player.isPaused && !player.isBuffering);
  const getPositionMs = useSongClock(
    example?.positionMs ?? player.positionMs,
    isRunning,
    example?.mood.track_uri ?? player.track?.uri,
  );
  const holdRef = useRef(0);
  const frameRef = useRef(STILL);
  const parts = useMemo<MoodParts>(() => new Map(), []);

  const read = useMemo(() => {
    if (!mood || !(mood.beats_ms.length || mood.energy.length || mood.drops.length)) return null;
    return readMood(mood, amount === 'calm');
  }, [mood, amount]);

  const isMoving = read != null && isRunning;
  const hasRings = read != null && amount === 'full' && mood?.kind === 'dance';
  const stage = useMemo<MoodStageHandle>(
    () => ({ parts, isMoving, hasRings }),
    [parts, isMoving, hasRings],
  );

  useEffect(() => {
    if (!isMoving && holdRef.current === 0) return;

    let lastAt = performance.now();
    let request = 0;
    const draw = (now: number) => {
      const passed = Math.max(0, now - lastAt) / FADE_MS;
      lastAt = now;
      holdRef.current = Math.min(1, Math.max(0, holdRef.current + (isMoving ? passed : -passed)));
      // Paused, or between two songs: what was last there goes away.
      if (isMoving) frameRef.current = read(getPositionMs());
      apply(parts, frameRef.current, holdRef.current);
      if (isMoving || holdRef.current > 0) request = requestAnimationFrame(draw);
    };
    request = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(request);
  }, [read, isMoving, getPositionMs, parts]);

  return <MoodStageContext value={stage}>{children}</MoodStageContext>;
}
