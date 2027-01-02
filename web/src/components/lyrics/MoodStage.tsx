import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  MoodStageContext,
  type MoodParts,
  type MoodStageHandle,
} from '@/hooks/useMoodStage';
import { usePlayerState } from '@/headless';
import { useReportedPosition, useSongClock } from '@/hooks/useSongClock';
import { useTrackMood } from '@/hooks/useTrackMood';
import { useLyricsPrefs, useSongMoves } from '@/lib/lyricsPrefs';
import {
  STILL,
  createMoodFrameBuffer,
  hasMood,
  readMoodInto,
  type MoodFrame,
} from '@/lib/mood';
import {
  createLampBuffer,
  drawLampsFrom,
  lampsOfInto,
  type Lamp,
  type Room,
} from '@/lib/moodLamps';
import type { TrackMood } from '@/types/player';

/** Below this the cover is only a small picture in a corner, and no light should come from there. */
const MIN_COVER_PX = 120;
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

function sameRoom(a: Room, b: Room): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  if (a.cover === b.cover) return true;
  if (!a.cover || !b.cover) return false;
  return (
    a.cover.x === b.cover.x &&
    a.cover.y === b.cover.y &&
    a.cover.size === b.cover.size
  );
}

/**
 * Caches layout geometry (`root` size, cover base center/width, disc width, and ring element
 * children) outside the rAF loop, refreshed via `ResizeObserver` on the stage root and targets,
 * `window` resize, explicit layout-key changes, and part mount/unmount so 60fps frames perform
 * zero periodic synchronous layout reads.
 */
class StageGeometryCache {
  readonly grooves = new Map<HTMLElement, GroovesEntry>();
  readonly lamps = new Map<HTMLElement, LampsEntry>();
  coverEl: HTMLElement | null = null;
  dirty = true;
  private observer: ResizeObserver | null = null;
  private observed = new Set<HTMLElement>();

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
    this.dirty = false;

    const groovesSet = parts.get('grooves');
    const cover = firstOf(parts.get('cover'));
    this.coverEl = cover;

    // Prune unmounted entries.
    for (const el of this.grooves.keys()) {
      if (!groovesSet?.has(el)) this.grooves.delete(el);
    }

    const nextObserved = new Set<HTMLElement>();
    if (cover) {
      nextObserved.add(cover);
      // Observe the cover wrapper and enclosing layout regions (e.g. host chip / side panel /
      // strip changes) that can shift the cover without resizing the cover element itself.
      if (cover.parentElement) nextObserved.add(cover.parentElement);
      const layoutBox = cover.closest?.<HTMLElement>('main, section, .lyrics-fullscreen, .lyrics-page');
      if (layoutBox) nextObserved.add(layoutBox);
      const stageRoot = cover.closest?.<HTMLElement>('.lyrics-fullscreen, .lyrics-page');
      if (stageRoot) nextObserved.add(stageRoot);
    }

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
          this.dirty = true;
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
    this.dirty = true;
  }
}

/** `hold` is how much of the frame counts, from 0 to 1. */
function apply(
  parts: MoodParts,
  frame: MoodFrame,
  hold: number,
  cache: StageGeometryCache,
  lampsBuffer: Lamp[],
) {
  if (cache.needsSync(parts)) cache.sync(parts);

  const x = frame.shake[0];
  const y = frame.shake[1];
  const kick = frame.kick * hold;

  const grooves = parts.get('grooves');
  if (grooves) {
    for (const el of grooves) {
      const entry = cache.grooves.get(el);
      if (entry) drawRings(entry.children, frame.rings, entry.reach, hold);
    }
  }

  const lamps = parts.get('lamps');
  if (lamps && lamps.size > 0) {
    // Share one `lampsOfInto` computation per frame across co-located `MoodLamps` containers
    // (e.g. Record mode mounts both `CoverBackdrop` and `RecordLyrics` lamps over the same room).
    let computedRoom: Room | null = null;
    for (const el of lamps) {
      const entry = cache.lamps.get(el);
      if (!entry || entry.width === 0 || entry.height === 0) continue;
      if (!computedRoom || !sameRoom(computedRoom, entry)) {
        lampsOfInto(frame, entry, lampsBuffer);
        computedRoom = entry;
      }
      drawLampsFrom(entry.children, lampsBuffer, entry, hold * entry.share);
    }
  }

  const lights = parts.get('light');
  if (lights) {
    const left = (frame.swing * 1.8 + x * 0.7) * hold;
    const transform = `translate3d(${left.toFixed(3)}%, ${(y * 0.7 * hold).toFixed(3)}%, 0) scale(${(1 + frame.zoom * hold).toFixed(4)})`;
    for (const el of lights) el.style.transform = transform;
  }

  const flares = parts.get('flare');
  if (flares) {
    const opacity = (frame.flare * hold).toFixed(3);
    for (const el of flares) el.style.opacity = opacity;
  }

  const shades = parts.get('shade');
  if (shades) {
    const opacity = (frame.shade * hold).toFixed(3);
    for (const el of shades) el.style.opacity = opacity;
  }

  const covers = parts.get('cover');
  if (covers) {
    const transform = `translate3d(${(x * 5 * hold).toFixed(2)}px, ${(y * 5 * hold).toFixed(2)}px, 0) scale(${(1 + kick * 0.03).toFixed(4)})`;
    for (const el of covers) el.style.transform = transform;
  }

  const discs = parts.get('disc');
  if (discs) {
    const transform = `scale(${(1 + kick * 0.014).toFixed(4)})`;
    for (const el of discs) el.style.transform = transform;
  }

  const drifts = parts.get('drift');
  if (drifts) {
    const speed = 1 + (frame.speed - 1) * hold;
    for (const el of drifts) setSpeed(el, speed);
  }

  const spins = parts.get('spin');
  if (spins) {
    const spin = 1 + (frame.spin - 1) * hold;
    for (const el of spins) setSpeed(el, spin);
  }
}

/**
 * Moves what is inside of it with the song: the light behind the lyrics, the cover, the record. The
 * listener chooses how much in the settings.
 */
export function MoodStage({
  example,
  paused = false,
  layoutKey,
  children,
}: {
  /** A song that does not exist, instead of the one that plays. */
  example?: { mood: TrackMood; positionMs: number };
  /** Stops the animation loop while another view covers this stage. */
  paused?: boolean;
  /** Explicit layout-invalidation key (e.g. side panel, lyrics pane, or preview scale changes). */
  layoutKey?: string | number | boolean;
  children: ReactNode;
}) {
  const player = usePlayerState();
  const reportedPosition = useReportedPosition();
  const amount = useSongMoves();
  const prefs = useLyricsPrefs();
  const isChosen = prefs.moves !== null;
  const pageHidden = useSyncExternalStore(watchVisibility, isPageHidden, () => false);
  const isOn = amount !== 'off';
  const loaded = useTrackMood(player.track?.uri, player.queueNext[0]?.uri, isOn && !example);
  const mood = example && isOn ? example.mood : loaded;
  const isRunning = example != null || (player.isPlaying && !player.isPaused && !player.isBuffering);
  const getPositionMs = useSongClock(
    example?.positionMs ?? reportedPosition.positionMs,
    isRunning,
    example?.mood.track_uri ?? player.track?.uri,
    example ? undefined : reportedPosition.positionAt,
    example ? 1 : reportedPosition.playbackSpeed,
    example ? null : reportedPosition.clockSnapshot,
  );
  const holdRef = useRef(0);
  const frameRef = useRef<MoodFrame>(STILL);
  const parts = useMemo<MoodParts>(() => new Map(), []);
  const cache = useMemo(() => new StageGeometryCache(), []);
  const frameBuffer = useMemo(() => createMoodFrameBuffer(), []);
  const lampsBuffer = useMemo(() => createLampBuffer(), []);

  const readInto = useMemo(() => {
    if (!mood || !hasMood(mood)) return null;
    return readMoodInto(mood, amount === 'calm');
  }, [mood, amount]);

  const isMoving = readInto != null && isRunning;
  const isEffectivelyPaused = paused || pageHidden;
  const hasRings = readInto != null && amount === 'full' && mood?.kind !== 'soft';
  const invalidateLayout = useCallback(() => {
    cache.markDirty();
  }, [cache]);
  const stage = useMemo<MoodStageHandle>(
    () => ({ parts, isMoving, hasRings, movesAnyway: isOn && isChosen, invalidateLayout }),
    [parts, isMoving, hasRings, isOn, isChosen, invalidateLayout],
  );

  // Refresh cached geometry only on explicit layout/mode changes (never on unrelated child re-renders).
  useLayoutEffect(() => {
    if (!isEffectivelyPaused && (isMoving || holdRef.current > 0)) {
      cache.sync(parts);
    } else {
      cache.markDirty();
    }
  }, [layoutKey, prefs.layout, prefs.look, hasRings, isMoving, isEffectivelyPaused, parts, cache]);

  useEffect(() => {
    if (isEffectivelyPaused) return;
    if (!isMoving && holdRef.current === 0) return;

    cache.sync(parts);
    const onResize = () => cache.markDirty();
    window.addEventListener('resize', onResize, { passive: true });

    let lastAt = performance.now();
    let request = 0;
    const draw = (now: number) => {
      const passed = Math.max(0, now - lastAt) / FADE_MS;
      lastAt = now;
      holdRef.current = Math.min(1, Math.max(0, holdRef.current + (isMoving ? passed : -passed)));
      // Paused, or between two songs: what was last there goes away.
      if (isMoving) frameRef.current = readInto(getPositionMs() + LEAD_MS, frameBuffer);
      apply(parts, frameRef.current, holdRef.current, cache, lampsBuffer);
      if (isMoving || holdRef.current > 0) request = requestAnimationFrame(draw);
    };
    request = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(request);
      window.removeEventListener('resize', onResize);
      cache.disconnect();
    };
  }, [readInto, isMoving, isEffectivelyPaused, getPositionMs, parts, cache, frameBuffer, lampsBuffer]);

  return <MoodStageContext value={stage}>{children}</MoodStageContext>;
}
