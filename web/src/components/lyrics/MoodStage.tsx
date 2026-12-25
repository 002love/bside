import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  MoodStageContext,
  type MoodPart,
  type MoodParts,
  type MoodStageHandle,
} from '@/hooks/useMoodStage';
import {
  computeInterpolatedPositionMs,
  usePlayerClockSnapshot,
  usePlayerState,
} from '@/headless';
import { useSongClock } from '@/hooks/useSongClock';
import { useTrackMood } from '@/hooks/useTrackMood';
import { prefersReducedMotion } from '@/lib/glide';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import { STILL, hasMood, readMood, type MoodFrame } from '@/lib/mood';
import { drawLamps, type Room } from '@/lib/moodLamps';
import type { TrackMood } from '@/types/player';

/** Below this the cover is only a small picture in a corner, and no light should come from there. */
const MIN_COVER_PX = 120;
/** The cover can move without a change of its size, so its place is looked up again now and then. */
const MEASURE_MS = 1_500;
/** The size of `.mood-ring`. */
const RING_BASE_PX = 256;
/** Below this opacity a ring is invisible, so hide it to skip full-screen compositing. */
const RING_MIN_OPACITY = 0.001;
/** Setting the speed of an animation is not free, and small differences do not show. */
const SPEED_STEP = 0.12;
/**
 * A picture takes a moment to get to the screen, and light seems to be with the sound when it is
 * brightest and not when it begins. So everything is shown this much earlier.
 */
const LEAD_MS = 28;
/** The song takes hold of the page, and lets go of it, in this time. */
const FADE_MS = 500;

function watchMotionPreference(onChange: () => void) {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  media?.addEventListener?.('change', onChange);
  return () => media?.removeEventListener?.('change', onChange);
}

function watchVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

function isPageHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

const animationCache = new WeakMap<HTMLElement, Animation[]>();

function getCachedAnimations(el: HTMLElement): Animation[] {
  const cached = animationCache.get(el);
  if (
    cached &&
    cached.length > 0 &&
    cached.every((a) => a.playState !== 'finished' && a.playState !== 'idle')
  ) {
    return cached;
  }
  const fresh = el.getAnimations?.() ?? [];
  if (fresh.length > 0) animationCache.set(el, fresh);
  else animationCache.delete(el);
  return fresh;
}

function setSpeed(el: HTMLElement, speed: number) {
  const animations = getCachedAnimations(el);
  for (let i = 0; i < animations.length; i++) {
    const animation = animations[i];
    if (animation.playbackRate === speed) continue;
    if (speed !== 1 && Math.abs(animation.playbackRate - speed) < SPEED_STEP) continue;
    animation.updatePlaybackRate?.(speed);
  }
}

function drawRings(
  children: readonly HTMLElement[],
  rings: MoodFrame['rings'],
  reachPx: number,
  hold = 1,
) {
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    const ring = rings[index];
    const opacity = (ring?.opacity ?? 0) * hold;
    const { style } = child;
    if (opacity <= RING_MIN_OPACITY) {
      if (style.visibility !== 'hidden') {
        style.visibility = 'hidden';
        style.opacity = '0';
        style.willChange = 'auto';
        // Without a layer of its own it counts for the size of the record, and WebKit paints that
        // anew whenever its size changes.
        style.transform = 'translate(-50%, -50%) scale(0)';
      }
      continue;
    }
    if (style.visibility !== 'visible') {
      style.visibility = 'visible';
      style.willChange = 'transform, opacity';
    }
    style.opacity = opacity.toFixed(3);
    if (ring) {
      const scale = (ring.size * reachPx) / RING_BASE_PX;
      style.transform = `translate(-50%, -50%) scale(${scale.toFixed(4)})`;
    }
  }
}

interface LampsEntry extends Room {
  children: HTMLElement[];
  share: number;
}

interface GroovesEntry {
  parent: HTMLElement | null;
  children: HTMLElement[];
  reach: number;
}

function firstOf(set?: Set<HTMLElement>): HTMLElement | null {
  if (!set) return null;
  for (const el of set) return el;
  return null;
}

function sameElements(a: Set<HTMLElement>, b: Set<HTMLElement>): boolean {
  if (a.size !== b.size) return false;
  for (const el of a) {
    if (!b.has(el)) return false;
  }
  return true;
}

/**
 * Caches layout geometry (`root` size, cover base center/width, disc width, and ring element
 * children) outside the rAF loop, refreshed via `ResizeObserver`, `window` resize, and part
 * changes so 60fps frames perform zero synchronous layout reads.
 */
class StageGeometryCache {
  readonly grooves = new Map<HTMLElement, GroovesEntry>();
  readonly lamps = new Map<HTMLElement, LampsEntry>();
  coverEl: HTMLElement | null = null;
  dirty = true;
  private observer: ResizeObserver | null = null;
  private observed = new Set<HTMLElement>();
  private lastParts: MoodParts | null = null;

  markDirty() {
    this.dirty = true;
  }

  needsSync(parts: MoodParts): boolean {
    if (this.dirty) return true;
    if (firstOf(parts.get('cover')) !== this.coverEl) return true;

    const lampsSet = parts.get('lamps');
    if ((lampsSet?.size ?? 0) !== this.lamps.size) return true;
    if (lampsSet) {
      for (const el of lampsSet) if (!this.lamps.has(el)) return true;
    }

    const groovesSet = parts.get('grooves');
    const groovesCount = groovesSet?.size ?? 0;
    if (groovesCount !== this.grooves.size) return true;
    if (groovesSet) {
      for (const el of groovesSet) {
        const entry = this.grooves.get(el);
        if (!entry || entry.children.length !== el.children.length) return true;
      }
    }

    return false;
  }

  sync(parts: MoodParts) {
    this.lastParts = parts;
    this.dirty = false;

    const groovesSet = parts.get('grooves');
    const cover = firstOf(parts.get('cover'));
    this.coverEl = cover;

    // Prune unmounted entries.
    for (const el of this.grooves.keys()) {
      if (!groovesSet?.has(el)) this.grooves.delete(el);
    }

    const nextObserved = new Set<HTMLElement>();
    if (cover) nextObserved.add(cover);

    this.lamps.clear();
    const lampsSet = parts.get('lamps');
    if (lampsSet && lampsSet.size > 0) {
      // Measured without its transform, so that a hit does not move the light behind it.
      const moved = cover?.style.transform;
      if (cover && moved) cover.style.transform = 'translate3d(0, 0, 0)';
      const box = cover?.getBoundingClientRect();
      if (cover && moved) cover.style.transform = moved;

      for (const el of lampsSet) {
        nextObserved.add(el);
        const room = el.getBoundingClientRect();
        const width = el.offsetWidth;
        // The settings show all of this smaller.
        const scale = room.width / (width || 1) || 1;
        const isLarge = box != null && box.width > MIN_COVER_PX * scale;
        this.lamps.set(el, {
          children: Array.from(el.children) as HTMLElement[],
          share: Number(el.dataset.share ?? 1),
          width,
          height: el.offsetHeight,
          cover: isLarge
            ? {
                x: (box.left + box.width / 2 - room.left) / scale,
                y: (box.top + box.height / 2 - room.top) / scale,
                size: box.width / scale,
              }
            : null,
        });
      }
    }

    if (groovesSet && groovesSet.size > 0) {
      for (const el of groovesSet) {
        const parent = el.offsetParent as HTMLElement | null;
        if (parent) nextObserved.add(parent);
        const children = Array.from(el.children) as HTMLElement[];
        this.grooves.set(el, {
          parent,
          children,
          reach: parent?.offsetWidth ?? 0,
        });
      }
    }

    if (typeof ResizeObserver !== 'undefined' && !sameElements(this.observed, nextObserved)) {
      this.observer?.disconnect();
      this.observed = nextObserved;
      if (nextObserved.size > 0) {
        this.observer = new ResizeObserver(() => {
          if (this.lastParts) this.sync(this.lastParts);
          else this.dirty = true;
        });
        for (const target of nextObserved) this.observer.observe(target);
      } else {
        this.observer = null;
      }
    }
  }

  disconnect() {
    this.observer?.disconnect();
    this.observer = null;
    this.observed.clear();
    this.lastParts = null;
    this.dirty = true;
  }
}

/** `hold` is how much of the frame counts, from 0 to 1. */
function apply(parts: MoodParts, frame: MoodFrame, hold: number, cache: StageGeometryCache) {
  if (cache.needsSync(parts)) cache.sync(parts);

  const each = (name: MoodPart, change: (el: HTMLElement) => void) =>
    parts.get(name)?.forEach(change);
  const [x, y] = frame.shake;
  const kick = frame.kick * hold;

  each('grooves', (el) => {
    const entry = cache.grooves.get(el);
    if (!entry) return;
    drawRings(entry.children, frame.rings, entry.reach, hold);
  });
  each('lamps', (el) => {
    const entry = cache.lamps.get(el);
    if (entry) drawLamps(entry.children, frame, entry, hold * entry.share);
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
  paused = false,
  children,
}: {
  /** A song that does not exist, instead of the one that plays. */
  example?: { mood: TrackMood; positionMs: number };
  /** Stops the animation loop while another view covers this stage. */
  paused?: boolean;
  children: ReactNode;
}) {
  const player = usePlayerState();
  const clockSnapshot = usePlayerClockSnapshot();
  const { mood: amount } = useLyricsPrefs();
  const reducedMotion = useSyncExternalStore(watchMotionPreference, prefersReducedMotion);
  const pageHidden = useSyncExternalStore(watchVisibility, isPageHidden, () => false);
  const isOn = amount !== 'off' && !reducedMotion;
  const loaded = useTrackMood(player.track?.uri, player.queueNext[0]?.uri, isOn && !example);
  const mood = example && isOn ? example.mood : loaded;
  const isRunning = example != null || (player.isPlaying && !player.isPaused && !player.isBuffering);
  const livePositionMs = useMemo(
    () => computeInterpolatedPositionMs(clockSnapshot),
    [clockSnapshot],
  );
  const clockAnchor = clockSnapshot
    ? `${clockSnapshot.position_ms}:${clockSnapshot.position_timestamp_ms > 0 ? clockSnapshot.position_timestamp_ms : clockSnapshot.updated_at_ms}`
    : '';
  const getPositionMs = useSongClock(
    example?.positionMs ?? livePositionMs,
    isRunning,
    example?.mood.track_uri ?? player.track?.uri,
    example ? undefined : clockAnchor,
  );
  const holdRef = useRef(0);
  const frameRef = useRef(STILL);
  const parts = useMemo<MoodParts>(() => new Map(), []);
  const cache = useMemo(() => new StageGeometryCache(), []);

  const read = useMemo(() => {
    if (!mood || !hasMood(mood)) return null;
    return readMood(mood, amount === 'calm');
  }, [mood, amount]);

  const isMoving = read != null && isRunning;
  const isEffectivelyPaused = paused || pageHidden;
  const hasRings = read != null && amount === 'full' && mood?.kind !== 'soft';
  const stage = useMemo<MoodStageHandle>(
    () => ({ parts, isMoving, hasRings }),
    [parts, isMoving, hasRings],
  );

  // Refresh cached geometry when children/mode change (e.g. preview scale or cover layout change).
  useLayoutEffect(() => {
    if (!isEffectivelyPaused && (isMoving || holdRef.current > 0)) {
      cache.sync(parts);
    } else {
      cache.markDirty();
    }
  }, [children, hasRings, isMoving, isEffectivelyPaused, parts, cache]);

  useEffect(() => {
    if (isEffectivelyPaused) return;
    if (!isMoving && holdRef.current === 0) return;

    cache.sync(parts);
    const onResize = () => cache.markDirty();
    window.addEventListener('resize', onResize, { passive: true });

    let lastAt = performance.now();
    let measuredAt = lastAt;
    let request = 0;
    const draw = (now: number) => {
      if (now - measuredAt >= MEASURE_MS) {
        measuredAt = now;
        cache.markDirty();
      }
      const passed = Math.max(0, now - lastAt) / FADE_MS;
      lastAt = now;
      holdRef.current = Math.min(1, Math.max(0, holdRef.current + (isMoving ? passed : -passed)));
      // Paused, or between two songs: what was last there goes away.
      if (isMoving) frameRef.current = read(getPositionMs() + LEAD_MS);
      apply(parts, frameRef.current, holdRef.current, cache);
      if (isMoving || holdRef.current > 0) request = requestAnimationFrame(draw);
    };
    request = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(request);
      window.removeEventListener('resize', onResize);
      cache.disconnect();
    };
  }, [read, isMoving, isEffectivelyPaused, getPositionMs, parts, cache]);

  return <MoodStageContext value={stage}>{children}</MoodStageContext>;
}
