import { peekPalette, useCoverAccent } from '@/lib/extractColor';

/**
 * The color of a page, from its cover. Gray until the cover has been read: a made-up color
 * would show first and then jump to the real one. `null` without a cover.
 */
export function useThingColor(coverUrl: string | null | undefined, uri: string): string | null {
  const palette = useCoverAccent(coverUrl, uri);
  if (!coverUrl) return null;
  return peekPalette(coverUrl) === undefined ? 'var(--ink-secondary)' : palette.accent;
}
