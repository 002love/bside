import { useMatches } from '@/components/jam/useMatches';

/** The window is as narrow as a phone: menus and lists come up as a `Sheet` instead of beside it. */
export const useIsPhone = (): boolean => useMatches('(max-width: 639px)');
