import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';
import { accentFadeVars, type AccentPalette } from '@/lib/extractColor';

export const SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 36,
  mass: 0.7,
};

export const SPRING_SMOOTH = {
  type: 'spring' as const,
  stiffness: 320,
  damping: 30,
  mass: 0.85,
};

export const EASE_SMOOTH_OUT = [0.22, 1, 0.36, 1] as const;

export const MOTION_DURATION = {
  micro: 0.08,
  quick: 0.15,
  fast: 0.25,
  medium: 0.35,
  slow: 0.4,
  overlayEnter: 0.25,
  overlayExit: 0.15,
  sheetEnter: 0.4,
  sheetExit: 0.25,
  swap: 0.15,
  swapIcon: 0.25,
  stagger: 0.04,
} as const;

export const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;

export interface PageTransitionProps {
  children: ReactNode;
  className?: string;
}

export function PageTransition({ children, className }: PageTransitionProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{
        opacity: 1,
        y: 0,
        transition: { duration: 0.22, ease: EASE_SMOOTH_OUT },
      }}
      exit={{
        opacity: 0,
        y: 0,
        transition: { duration: 0.14, ease: EASE_SMOOTH_OUT },
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export interface StaggerItemProps {
  children: ReactNode;
  index?: number;
  className?: string;
}

export function StaggerItem({ children, index = 0, className }: StaggerItemProps) {
  const delay = Math.min(index * MOTION_DURATION.stagger, 0.28);
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, delay, ease: EASE_SMOOTH_OUT }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export interface AmbientArtGlowProps {
  imageUrl?: string | null;
  /** Extracted dynamic accent palette for crisp, visible Spotify-grade gradient wash */
  palette?: AccentPalette;
  className?: string;
  intensity?: 'subtle' | 'medium' | 'vivid';
}

/**
 * Full-bleed Spotify/Apple-grade dynamic color wash that smoothly melts into #09090b.
 * Uses extracted palette colors directly so the accent hue is rich and unmistakable
 * instead of muddy gray blur.
 */
export function AmbientArtGlow({
  imageUrl,
  palette,
  className,
  intensity = 'medium',
}: AmbientArtGlowProps) {
  if (!imageUrl && !palette) return null;

  const topAlpha = intensity === 'vivid' ? 0.56 : intensity === 'medium' ? 0.42 : 0.26;
  const midAlpha = intensity === 'vivid' ? 0.22 : intensity === 'medium' ? 0.15 : 0.08;

  // Built from `accent-fade` variables so the wash glides to a new track's colors.
  const gradientStyle = palette
    ? {
        ...accentFadeVars(
          `rgba(${palette.rgb}, ${topAlpha})`,
          `rgba(${palette.rgb}, ${midAlpha})`,
          palette.wash,
          palette.washMid,
        ),
        background:
          'radial-gradient(ellipse 90% 100% at 15% 0%, var(--accent-fade-1) 0%, var(--accent-fade-2) 48%, rgba(9, 9, 11, 0) 85%), linear-gradient(180deg, var(--accent-fade-3) 0%, var(--accent-fade-4) 42%, #09090b 100%)',
      }
    : undefined;

  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-500',
        className,
      )}
    >
      {gradientStyle ? (
        <div className="accent-fade absolute inset-0" style={gradientStyle} />
      ) : (
        imageUrl && (
          <>
            <img
              src={imageUrl}
              alt=""
              loading="lazy"
              className={cn(
                'h-full w-full scale-125 object-cover blur-3xl saturate-150 transition-opacity duration-500',
                intensity === 'vivid'
                  ? 'opacity-45'
                  : intensity === 'medium'
                    ? 'opacity-35'
                    : 'opacity-22',
              )}
            />
            <div className="absolute inset-0 bg-gradient-to-b from-black/20 via-[#09090b]/60 to-[#09090b]" />
          </>
        )
      )}
    </div>
  );
}
