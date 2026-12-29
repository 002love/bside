import { createContext, useContext } from 'react';
import type { JamState } from '@/types/jam';

export const JamStateContext = createContext<JamState | null>(null);

/** Active Jam state when rendered inside the app shell, or `null` otherwise. */
export function useOptionalJamState(): JamState | null {
  return useContext(JamStateContext);
}
