import { useEffect, useId, useRef } from 'react';
import { cn } from '@/lib/utils';

export interface DjCoverArtProps {
  /** Heavier stroke for small sizes (<= 48px) so the dual waves stay crisp. */
  simplified?: boolean;
  /** Distorts one side of the circular logo waves in speech cadence as if the DJ is talking to you. */
  speaking?: boolean;
  /** Draws only the dual orbital wave rings with no background card, for inline icon buttons. */
  frameless?: boolean;
  /** Stops the wave animation loop while covered beneath another layer. */
  paused?: boolean;
  className?: string;
}

const POINTS = 80;
const TAU = Math.PI * 2;
const BACK_BASE_R = 30.2;
const FRONT_BASE_R = 28.4;

/** Precomputed unit-circle angles and cos/sin for the 80 fixed vertices (bit-for-bit identical). */
const ANGLES = new Float64Array(POINTS);
const COS_A = new Float64Array(POINTS);
const SIN_A = new Float64Array(POINTS);
for (let i = 0; i < POINTS; i += 1) {
  const a = (i / POINTS) * TAU;
  ANGLES[i] = a;
  COS_A[i] = Math.cos(a);
  SIN_A[i] = Math.sin(a);
}

/** Smooth speech-like cadence with varied syllables, accents, and brief breaths. */
function speechEnvelope(t: number): number {
  const raw =
    0.48 +
    0.28 * Math.sin(t * 6.4) +
    0.22 * Math.sin(t * 10.9 + 1.1) +
    0.16 * Math.sin(t * 3.1 + 0.5) -
    0.22 * Math.pow(Math.max(0, Math.sin(t * 1.65)), 3);
  return Math.max(0.08, Math.min(1, raw));
}

/**
 * Builds one closed SVG ring path for the bside DJ waves.
 * When `speak > 0`, a C-infinity periodic one-sided window flexes and ripples the right side
 * outward like a voice speaking toward you while keeping the opposite side calm and round.
 */
function buildDjWavePath(isBack: boolean, speak: number, t: number): string {
  const baseR = isBack ? BACK_BASE_R : FRONT_BASE_R;
  const theta0 = 0.06 + Math.sin(t * 1.1) * 0.28;
  const shiftX = -speak * (isBack ? 2.4 : 1.8);
  let d = '';

  for (let i = 0; i < POINTS; i += 1) {
    const a = ANGLES[i];
    const idleWave = isBack
      ? 1.55 * Math.cos(3 * a - 0.5 + t * 0.45) + 0.75 * Math.cos(2 * a + 1.1)
      : 1.25 * Math.cos(3 * a + 1.4 - t * 0.35) + 0.65 * Math.cos(2 * a - 0.4);

    let offset = 0;
    if (speak > 0.001) {
      const delta = a - theta0;
      const side = Math.pow(0.5 + 0.5 * Math.cos(delta), 2.3);
      const voice = isBack
        ? 8.4 + 4.6 * Math.sin(2 * delta - t * 7.6 + 0.7) + 2.4 * Math.cos(3 * delta + t * 10.4)
        : 6.2 + 3.6 * Math.sin(2 * delta - t * 9.2) + 1.9 * Math.cos(3 * delta - t * 12.6);
      offset = side * speak * voice;
    }

    const r = baseR + idleWave + offset;
    const x = 50 + shiftX + COS_A[i] * r;
    const y = 50 + SIN_A[i] * r;
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
  }

  return `${d}Z`;
}

const IDLE_BACK_PATH = buildDjWavePath(true, 0, 0);
const IDLE_FRONT_PATH = buildDjWavePath(false, 0, 0);
const STILL_SPEAK_BACK_PATH = buildDjWavePath(true, 0.72, 1.9);
const STILL_SPEAK_FRONT_PATH = buildDjWavePath(false, 0.72, 1.9);

function prefersStillMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.softwareRenderer === '1') {
    return true;
  }
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * bside's DJ artwork: the two orbital wave rings from bside's logo without the center prism,
 * rounded closer to a circle. When `speaking` is true, one side flexes and ripples like a voice.
 */
export function DjCoverArt({
  simplified = false,
  speaking = false,
  frameless = false,
  paused = false,
  className,
}: DjCoverArtProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `${uid}-dj-bg`;
  const glowId = `${uid}-dj-glow`;
  const waveId = `${uid}-dj-wave`;

  const svgRef = useRef<SVGSVGElement>(null);
  const backRef = useRef<SVGPathElement>(null);
  const frontRef = useRef<SVGPathElement>(null);
  const glowRef = useRef<SVGCircleElement>(null);
  const levelRef = useRef(0);
  const phaseRef = useRef(0);

  useEffect(() => {
    const svg = svgRef.current;
    const back = backRef.current;
    const front = frontRef.current;
    const glow = glowRef.current;
    if (!back || !front) return;

    if (!speaking && levelRef.current < 0.005) {
      back.setAttribute('d', IDLE_BACK_PATH);
      front.setAttribute('d', IDLE_FRONT_PATH);
      if (glow) {
        glow.setAttribute('cx', '50');
        glow.setAttribute('opacity', '0.52');
      }
      return;
    }

    if (prefersStillMotion()) {
      levelRef.current = speaking ? 1 : 0;
      back.setAttribute('d', speaking ? STILL_SPEAK_BACK_PATH : IDLE_BACK_PATH);
      front.setAttribute('d', speaking ? STILL_SPEAK_FRONT_PATH : IDLE_FRONT_PATH);
      if (glow) {
        glow.setAttribute('cx', speaking ? '58' : '50');
        glow.setAttribute('opacity', speaking ? '0.82' : '0.52');
      }
      return;
    }

    if (paused) return;

    let rafId = 0;
    let lastMs = performance.now();
    let isIntersecting = true;
    let isDocHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const stop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const step = (nowMs: number) => {
      rafId = 0;
      if (!isIntersecting || isDocHidden) return;

      const dt = Math.min(0.05, Math.max(0, (nowMs - lastMs) / 1000));
      lastMs = nowMs;

      const target = speaking ? 1 : 0;
      const rate = speaking ? 9 : 7;
      levelRef.current += (target - levelRef.current) * (1 - Math.exp(-rate * dt));
      phaseRef.current += dt;

      if (!speaking && levelRef.current < 0.005) {
        levelRef.current = 0;
        back.setAttribute('d', IDLE_BACK_PATH);
        front.setAttribute('d', IDLE_FRONT_PATH);
        if (glow) {
          glow.setAttribute('cx', '50');
          glow.setAttribute('opacity', '0.52');
        }
        return;
      }

      const t = phaseRef.current;
      const speakBack = levelRef.current * speechEnvelope(t - 0.06);
      const speakFront = levelRef.current * speechEnvelope(t);

      back.setAttribute('d', buildDjWavePath(true, speakBack, t));
      front.setAttribute('d', buildDjWavePath(false, speakFront, t));
      if (glow) {
        glow.setAttribute('cx', (50 + speakFront * 12).toFixed(2));
        glow.setAttribute('opacity', (0.52 + speakFront * 0.44).toFixed(2));
      }

      rafId = requestAnimationFrame(step);
    };

    const start = () => {
      if (rafId !== 0 || !isIntersecting || isDocHidden) return;
      if (!speaking && levelRef.current < 0.005) return;
      lastMs = performance.now();
      rafId = requestAnimationFrame(step);
    };

    let observer: IntersectionObserver | null = null;
    if (svg && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        isIntersecting = entry.isIntersecting;
        if (isIntersecting) start();
        else stop();
      });
      observer.observe(svg);
    }

    const onVisibility = () => {
      isDocHidden = document.visibilityState === 'hidden';
      if (isDocHidden) stop();
      else start();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    start();
    return () => {
      stop();
      observer?.disconnect();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [speaking, paused]);

  const frontStroke = frameless ? 6.4 : simplified ? 5.6 : 3.4;
  const backStroke = frameless ? 7.2 : simplified ? 6.4 : 4.0;

  return (
    <svg
      ref={svgRef}
      viewBox={frameless ? '12 12 76 76' : '0 0 100 100'}
      fill="none"
      aria-hidden="true"
      data-speaking={speaking ? 'true' : undefined}
      className={cn(
        'dj-orb block',
        frameless ? 'overflow-visible' : 'overflow-hidden',
        className,
      )}
    >
      <defs>
        {!frameless && (
          <>
            <linearGradient id={bgId} x1="10" y1="6" x2="90" y2="94" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#171720" />
              <stop offset="100%" stopColor="#07070b" />
            </linearGradient>
            <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#c8b6ff" stopOpacity="0.46" />
              <stop offset="52%" stopColor="#9be7ff" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#09090b" stopOpacity="0" />
            </radialGradient>
          </>
        )}
        <linearGradient id={waveId} x1="14" y1="14" x2="86" y2="86" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFB8C9" />
          <stop offset="50%" stopColor="#C8B6FF" />
          <stop offset="100%" stopColor="#9BE7FF" />
        </linearGradient>
      </defs>

      {!frameless && (
        <>
          <rect width="100" height="100" fill={`url(#${bgId})`} />
          <circle ref={glowRef} cx="50" cy="50" r="54" fill={`url(#${glowId})`} opacity="0.52" />
        </>
      )}

      <path
        ref={backRef}
        d={IDLE_BACK_PATH}
        stroke={`url(#${waveId})`}
        strokeWidth={backStroke}
        strokeLinejoin="round"
        opacity="0.86"
        className="dj-wave-back"
      />
      <path
        ref={frontRef}
        d={IDLE_FRONT_PATH}
        stroke="#FFFFFF"
        strokeWidth={frontStroke}
        strokeLinejoin="round"
        className="dj-wave-front"
      />
    </svg>
  );
}
