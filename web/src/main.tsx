import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { restoreAppAccent } from './hooks/useAppAccent';
import { extractGuestPartyCode } from './hooks/useAppRouter';
import { keepInstallOffer } from './lib/homeScreen';

restoreAppAccent();
keepInstallOffer();
// The app opens on the dashboard, which guests of a party can't use.
if (extractGuestPartyCode(window.location.pathname)) {
  document.querySelector('link[rel="manifest"]')?.remove();
}

// Prevent missed OS file drops outside dropzones from navigating away from bside.
const preventUnhandledFileDrop = (event: DragEvent) => {
  if (event.dataTransfer?.types.includes('Files')) {
    event.preventDefault();
  }
};
window.addEventListener('dragover', preventUnhandledFileDrop);
window.addEventListener('drop', preventUnhandledFileDrop);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary variant="root">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
