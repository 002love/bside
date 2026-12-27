import { useEffect, useState } from 'react';
import { JamLinkPage } from '@/components/jam/JamLinkPage';
import { PartyGuestPage } from '@/components/PartyGuestPage';
import { detectSystem } from '@/lib/download';
import { PartyApiError } from '@/lib/partyApi';
import { relayPartyGuest } from '@/lib/partyGuest';
import { lookBehindCode } from '@/lib/relayLook';
import type { JamLook } from '@/types/jam';

/** The party is worth more than knowing what it is, so nobody waits long for that. */
const PATIENCE_MS = 4_000;
/** Songs end and people come while somebody reads. */
const AGAIN_MS = 15_000;
const STAYS_KEY = 'bside:jam-in-browser';

/** Whether they chose the browser in this tab, so that a reload leaves them where they are. */
function staysInBrowser(code: string): boolean {
  try {
    return window.sessionStorage.getItem(STAYS_KEY) === code;
  } catch {
    return false;
  }
}

function rememberStay(code: string | null) {
  try {
    if (code) window.sessionStorage.setItem(STAYS_KEY, code);
    else window.sessionStorage.removeItem(STAYS_KEY);
  } catch {
    // Then a reload asks them again.
  }
}

/**
 * The page behind the link a relay gives out. At a party that is the queue. A Jam is for listening
 * together, so on a computer the way into bside comes first. Phones have no bside to open.
 */
export function RelayGuestPage({ code }: { code: string }) {
  const [api] = useState(() => relayPartyGuest(code));
  const [canHaveApp] = useState(() => {
    const system = detectSystem();
    return system !== null && system !== 'phone';
  });
  const [step, setStep] = useState<'looking' | 'door' | 'inside'>(() =>
    canHaveApp && !staysInBrowser(code) ? 'looking' : 'inside',
  );
  const [look, setLook] = useState<JamLook | null>(null);
  const [isAsked, setIsAsked] = useState(false);

  useEffect(() => {
    if (step !== 'looking') return;
    const controller = new AbortController();
    const patience = window.setTimeout(() => controller.abort(), PATIENCE_MS);
    let isGone = false;
    // Whatever is wrong with the room or the relay, the page inside can tell.
    void lookBehindCode(code, controller.signal)
      .catch(() => null)
      .then((found) => {
        window.clearTimeout(patience);
        if (isGone) return;
        setLook(found);
        setStep(found ? 'door' : 'inside');
      });
    return () => {
      isGone = true;
      window.clearTimeout(patience);
      controller.abort();
    };
  }, [step, code]);

  useEffect(() => {
    if (step !== 'door') return;
    const controller = new AbortController();
    const lookAgain = () => {
      if (document.hidden) return;
      lookBehindCode(code, controller.signal).then(
        (found) => found && setLook(found),
        (err: unknown) => {
          // The page inside tells that it is over. Anything else changes nothing: what they see
          // was true a moment ago.
          const isOver = err instanceof PartyApiError && err.code === 'room_not_found';
          if (isOver && !controller.signal.aborted) setStep('inside');
        },
      );
    };
    const timer = window.setInterval(lookAgain, AGAIN_MS);
    // They may have been in bside for an hour.
    document.addEventListener('visibilitychange', lookAgain);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', lookAgain);
      controller.abort();
    };
  }, [step, code]);

  if (step === 'looking') {
    return <div className="min-h-dvh bg-[var(--bg-canvas)]" aria-busy="true" />;
  }
  if (step === 'door') {
    return (
      <JamLinkPage
        look={look}
        isAsked={isAsked}
        onStay={() => {
          rememberStay(code);
          setStep('inside');
        }}
      />
    );
  }
  return (
    <PartyGuestPage
      api={api}
      wasJam={look !== null}
      onListen={
        canHaveApp
          ? () => {
              rememberStay(null);
              setIsAsked(true);
              setStep('door');
            }
          : undefined
      }
    />
  );
}
