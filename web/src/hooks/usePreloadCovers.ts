import { useEffect } from 'react';
import type { CoverUrlVariant } from '@/lib/coverUrl';
import { preloadCovers } from '@/lib/extractColor';

/**
 * Loads and decodes covers the UI may switch to soon, and extracts their accent
 * colors, so when one of them comes on screen its art and color are already
 * there. Requests go through the shared image cache: each URL is fetched once.
 */
export function usePreloadCovers(
  urls: ReadonlyArray<string | null | undefined>,
  variant: CoverUrlVariant = 'full',
): void {
  const key = urls.filter(Boolean).join('\n');
  useEffect(() => {
    if (!key) return;
    return preloadCovers(key.split('\n'), variant);
  }, [key, variant]);
}
