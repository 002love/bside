import { createContext, useContext } from 'react';

/** True while `NowPlayingFullscreen` completely covers the underlying app frame. */
export const BehindFullscreenContext = createContext(false);

export const BehindFullscreenProvider = BehindFullscreenContext.Provider;

/** Whether the caller is rendered inside the background frame hidden behind fullscreen now-playing. */
export function useIsBehindFullscreen(): boolean {
  return useContext(BehindFullscreenContext);
}
