/** The page a relay serves at `/p/<code>`: only the party, without the dashboard. */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { PartyGuestPage } from '@/components/PartyGuestPage';
import { relayPartyGuest } from '@/lib/partyGuest';

const code = window.location.pathname.split('/')[2] ?? '';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PartyGuestPage api={relayPartyGuest(code)} />
  </StrictMode>,
);
