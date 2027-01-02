/** The page of the mini player's window, `/mini`. It has the player and nothing of the dashboard. */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { ErrorBoundary } from './components/ErrorBoundary';
import MiniPlayer from './components/mini/MiniPlayer';
import { PasswordGate } from './components/password/PasswordGate';
import { PlaybackProvider } from './headless';
import { restoreAppAccent } from './hooks/useAppAccent';
import { isMini } from './lib/miniPlayer';
import { ignoreStrayFiles } from './lib/strayFiles';

if (isMini()) {
  restoreAppAccent();
  ignoreStrayFiles();
  // `App` has the same for an app from before this page, which opens `/` in the window.
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary variant="root">
        <PasswordGate>
          <PlaybackProvider>
            <MiniPlayer />
          </PlaybackProvider>
        </PasswordGate>
      </ErrorBoundary>
    </StrictMode>,
  );
} else {
  // Without the desktop app there is no window that it could move and close.
  window.location.replace('/');
}
