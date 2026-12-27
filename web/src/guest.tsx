/** The page a relay serves at `/p/<code>`: only the party or Jam, without the dashboard. */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { RelayGuestPage } from '@/components/RelayGuestPage';

const code = window.location.pathname.split('/')[2] ?? '';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RelayGuestPage code={code} />
  </StrictMode>,
);
