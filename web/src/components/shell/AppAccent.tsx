import { usePlayerState } from '@/headless';
import { useAppAccent } from '@/hooks/useAppAccent';

/** Colors the app after the track in the player. A component of its own, so that nothing else renders for it. */
export function AppAccent() {
  useAppAccent(usePlayerState().track?.cover_url);
  return null;
}
