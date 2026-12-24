import { useId, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';

const FRONT_WAVE_PATH =
  'M96.30,60.00 L96.38,61.79 L96.59,63.60 L96.94,65.48 L97.38,67.44 L97.89,69.49 L98.40,71.65 L98.88,73.91 L99.26,76.26 L99.51,78.69 L99.57,81.15 L99.41,83.62 L98.98,86.05 L98.28,88.39 L97.28,90.60 L96.00,92.62 L94.44,94.44 L92.62,96.00 L90.60,97.28 L88.39,98.28 L86.05,98.98 L83.62,99.41 L81.15,99.57 L78.69,99.51 L76.26,99.26 L73.91,98.88 L71.65,98.40 L69.49,97.89 L67.44,97.38 L65.48,96.94 L63.60,96.59 L61.79,96.38 L60.00,96.30 L58.21,96.38 L56.40,96.59 L54.52,96.94 L52.56,97.38 L50.51,97.89 L48.35,98.40 L46.09,98.88 L43.74,99.26 L41.31,99.51 L38.85,99.57 L36.38,99.41 L33.95,98.98 L31.61,98.28 L29.40,97.28 L27.38,96.00 L25.56,94.44 L24.00,92.62 L22.72,90.60 L21.72,88.39 L21.02,86.05 L20.59,83.62 L20.43,81.15 L20.49,78.69 L20.74,76.26 L21.12,73.91 L21.60,71.65 L22.11,69.49 L22.62,67.44 L23.06,65.48 L23.41,63.60 L23.62,61.79 L23.70,60.00 L23.62,58.21 L23.41,56.40 L23.06,54.52 L22.62,52.56 L22.11,50.51 L21.60,48.35 L21.12,46.09 L20.74,43.74 L20.49,41.31 L20.43,38.85 L20.59,36.38 L21.02,33.95 L21.72,31.61 L22.72,29.40 L24.00,27.38 L25.56,25.56 L27.38,24.00 L29.40,22.72 L31.61,21.72 L33.95,21.02 L36.38,20.59 L38.85,20.43 L41.31,20.49 L43.74,20.74 L46.09,21.12 L48.35,21.60 L50.51,22.11 L52.56,22.62 L54.52,23.06 L56.40,23.41 L58.21,23.62 L60.00,23.70 L61.79,23.62 L63.60,23.41 L65.48,23.06 L67.44,22.62 L69.49,22.11 L71.65,21.60 L73.91,21.12 L76.26,20.74 L78.69,20.49 L81.15,20.43 L83.62,20.59 L86.05,21.02 L88.39,21.72 L90.60,22.72 L92.62,24.00 L94.44,25.56 L96.00,27.38 L97.28,29.40 L98.28,31.61 L98.98,33.95 L99.41,36.38 L99.57,38.85 L99.51,41.31 L99.26,43.74 L98.88,46.09 L98.40,48.35 L97.89,50.51 L97.38,52.56 L96.94,54.52 L96.59,56.40 L96.38,58.21 L96.30,60.00 Z';

const BACK_WAVE_PATH =
  'M108.30,60.00 L108.13,62.36 L107.63,64.69 L106.81,66.94 L105.71,69.09 L104.35,71.11 L102.79,72.98 L101.08,74.70 L99.26,76.26 L97.40,77.69 L95.52,78.99 L93.69,80.19 L91.93,81.33 L90.26,82.44 L88.71,83.56 L87.28,84.72 L85.95,85.95 L84.72,87.28 L83.56,88.71 L82.44,90.26 L81.33,91.93 L80.19,93.69 L78.99,95.52 L77.69,97.40 L76.26,99.26 L74.70,101.08 L72.98,102.79 L71.11,104.35 L69.09,105.71 L66.94,106.81 L64.69,107.63 L62.36,108.13 L60.00,108.30 L57.64,108.13 L55.31,107.63 L53.06,106.81 L50.91,105.71 L48.89,104.35 L47.02,102.79 L45.30,101.08 L43.74,99.26 L42.31,97.40 L41.01,95.52 L39.81,93.69 L38.67,91.93 L37.56,90.26 L36.44,88.71 L35.28,87.28 L34.05,85.95 L32.72,84.72 L31.29,83.56 L29.74,82.44 L28.07,81.33 L26.31,80.19 L24.48,78.99 L22.60,77.69 L20.74,76.26 L18.92,74.70 L17.21,72.98 L15.65,71.11 L14.29,69.09 L13.19,66.94 L12.37,64.69 L11.87,62.36 L11.70,60.00 L11.87,57.64 L12.37,55.31 L13.19,53.06 L14.29,50.91 L15.65,48.89 L17.21,47.02 L18.92,45.30 L20.74,43.74 L22.60,42.31 L24.48,41.01 L26.31,39.81 L28.07,38.67 L29.74,37.56 L31.29,36.44 L32.72,35.28 L34.05,34.05 L35.28,32.72 L36.44,31.29 L37.56,29.74 L38.67,28.07 L39.81,26.31 L41.01,24.48 L42.31,22.60 L43.74,20.74 L45.30,18.92 L47.02,17.21 L48.89,15.65 L50.91,14.29 L53.06,13.19 L55.31,12.37 L57.64,11.87 L60.00,11.70 L62.36,11.87 L64.69,12.37 L66.94,13.19 L69.09,14.29 L71.11,15.65 L72.98,17.21 L74.70,18.92 L76.26,20.74 L77.69,22.60 L78.99,24.48 L80.19,26.31 L81.33,28.07 L82.44,29.74 L83.56,31.29 L84.72,32.72 L85.95,34.05 L87.28,35.28 L88.71,36.44 L90.26,37.56 L91.93,38.67 L93.69,39.81 L95.52,41.01 L97.40,42.31 L99.26,43.74 L101.08,45.30 L102.79,47.02 L104.35,48.89 L105.71,50.91 L106.81,53.06 L107.63,55.31 L108.13,57.64 L108.30,60.00 Z';

interface BrandMarkProps {
  size?: number;
  animated?: boolean;
  className?: string;
}

const ROTATE_LAYER_STYLE: CSSProperties = {
  transformOrigin: '50% 50%',
  transformBox: 'border-box',
};

export function BrandMark({
  size = 24,
  animated = false,
  className,
}: BrandMarkProps) {
  const uid = useId().replace(/:/g, '');
  const prismAId = `${uid}-prismA`;
  const prismBId = `${uid}-prismB`;
  const waveGradId = `${uid}-waveGrad`;
  const clipId = `${uid}-prismClip`;

  const strokeWidth = size <= 24 ? 4.4 : 3.2;

  return (
    <span
      aria-hidden="true"
      style={{ '--brand-size': `${size}px` } as CSSProperties}
      className={cn(
        'relative inline-block h-[var(--brand-size)] w-[var(--brand-size)] shrink-0',
        className,
      )}
    >
      {/* Back wave: own <svg> layer so rotation stays on the GPU compositor instead of 60Hz SVG path repaint. */}
      <svg
        viewBox="0 0 120 120"
        fill="none"
        style={animated ? ROTATE_LAYER_STYLE : undefined}
        className={cn(
          'pointer-events-none absolute inset-0 h-full w-full',
          animated && 'bside-wave-ccw',
        )}
      >
        <defs>
          <linearGradient
            id={waveGradId}
            x1="12"
            y1="12"
            x2="108"
            y2="108"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FFB8C9" />
            <stop offset="50%" stopColor="#C8B6FF" />
            <stop offset="100%" stopColor="#9BE7FF" />
          </linearGradient>
        </defs>
        <path
          d={BACK_WAVE_PATH}
          stroke={`url(#${waveGradId})`}
          strokeWidth={strokeWidth}
          opacity="0.74"
        />
      </svg>

      {/* Static center prism */}
      <svg
        viewBox="0 0 120 120"
        fill="none"
        className="pointer-events-none absolute inset-0 h-full w-full"
      >
        <defs>
          <linearGradient
            id={prismAId}
            x1="22"
            y1="18"
            x2="74"
            y2="102"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#D4B5FF" />
            <stop offset="52%" stopColor="#A7D8FF" />
            <stop offset="100%" stopColor="#FCE4C4" />
          </linearGradient>
          <linearGradient
            id={prismBId}
            x1="56"
            y1="18"
            x2="102"
            y2="102"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FFB8C9" />
            <stop offset="50%" stopColor="#C8B6FF" />
            <stop offset="100%" stopColor="#B8F2E6" />
          </linearGradient>
          <clipPath id={clipId}>
            <rect
              x="33"
              y="33"
              width="54"
              height="54"
              rx="15"
              transform="rotate(45 60 60)"
            />
          </clipPath>
        </defs>

        <g clipPath={`url(#${clipId})`}>
          <rect width="120" height="120" fill={`url(#${prismAId})`} />
          <path
            d="M60,14 C70,42 70,78 60,106 L120,106 L120,14 Z"
            fill={`url(#${prismBId})`}
          />
          <path
            d="M12,62 C44,55 76,66 108,54 L108,112 L12,112 Z"
            fill="#FFFFFF"
            opacity="0.2"
          />
        </g>
      </svg>

      {/* Front wave: own <svg> layer for GPU-composited rotation */}
      <svg
        viewBox="0 0 120 120"
        fill="none"
        style={animated ? ROTATE_LAYER_STYLE : undefined}
        className={cn(
          'pointer-events-none absolute inset-0 h-full w-full',
          animated && 'bside-wave-cw',
        )}
      >
        <path
          d={FRONT_WAVE_PATH}
          stroke="#FFFFFF"
          strokeWidth={strokeWidth}
        />
      </svg>
    </span>
  );
}
