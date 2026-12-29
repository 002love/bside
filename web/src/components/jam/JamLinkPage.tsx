import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { BrandMark } from '@/components/BrandMark';
import { JoinStage } from '@/components/jam/JoinStage';
import { OwnDashboardForm } from '@/components/jam/OwnDashboardForm';
import { WhatPlays } from '@/components/jam/WhatPlays';
import { GuestFooter } from '@/components/party/GuestFooter';
import { ROOM_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import { useCoverAccent } from '@/lib/extractColor';
import {
  DEFAULT_DASHBOARD,
  browserInvitation,
  desktopInvitation,
  linkOfThisPage,
  saveDashboard,
  savedDashboard,
} from '@/lib/jamLink';
import { cn } from '@/lib/utils';
import type { JamLook } from '@/types/jam';

const DownloadDialog = lazy(() =>
  import('@/components/demo/DownloadDialog').then((m) => ({ default: m.DownloadDialog })),
);

/** The browser asks, and the app takes a moment to start. After this, something is missing. */
const OPENS_WITHIN_MS = 6_000;
const OPENED_KEY = 'bside:jam-opened';

/**
 * Whether bside may open by itself: once for every Jam and tab, so that a reload or the way back
 * does not throw anybody out again.
 */
function isFirstTime(link: string): boolean {
  try {
    if (window.sessionStorage.getItem(OPENED_KEY) === link) return false;
    window.sessionStorage.setItem(OPENED_KEY, link);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a computer shows behind the link of a Jam. It opens bside by itself. No page can find out
 * whether bside is installed or has come up, so everything else is there from the start.
 */
export function JamLinkPage({
  look,
  isAsked,
  onStay,
  go = (address) => window.location.assign(address),
}: {
  look: JamLook | null;
  /** Somebody pressed a button to get here. */
  isAsked: boolean;
  /** They would rather have the page in the browser. */
  onStay: () => void;
  go?: (address: string) => void;
}) {
  const link = linkOfThisPage();
  const [dashboard, setDashboard] = useState(savedDashboard);
  const [isTyping, setIsTyping] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  /** Counts the tries. */
  const [tries, setTries] = useState(0);
  const [isOpening, setIsOpening] = useState(false);
  const inBrowser = browserInvitation(dashboard, link);
  const { accent } = useCoverAccent(look?.track?.cover_url, look?.track?.uri || 'party-queue');

  const open = (address = inBrowser ?? desktopInvitation(link)) => {
    setTries((count) => count + 1);
    setIsOpening(true);
    go(address);
  };

  const openRef = useRef(open);
  const isAskedRef = useRef(isAsked);
  useEffect(() => {
    openRef.current = open;
  });
  useEffect(() => {
    // Not from a tab in the background, where the browser's question would come out of nowhere.
    const openOnce = () => {
      if (document.visibilityState !== 'visible') return;
      if (isFirstTime(link) || isAskedRef.current) openRef.current();
      isAskedRef.current = false;
    };
    openOnce();
    document.addEventListener('visibilitychange', openOnce);
    return () => document.removeEventListener('visibilitychange', openOnce);
  }, [link]);

  useEffect(() => {
    if (tries === 0) return;
    const timer = window.setTimeout(() => setIsOpening(false), OPENS_WITHIN_MS);
    return () => window.clearTimeout(timer);
  }, [tries]);

  const name = look?.name.replaceAll("'", '’');
  useEffect(() => {
    document.title = `${name || 'Jam'} — bside`;
  }, [name]);

  return (
    <div className="edge-x edge-b min-h-dvh bg-[var(--bg-canvas)] text-white">
      <div className="mx-auto flex min-h-dvh max-w-[460px] animate-[bsideFadeIn_240ms_ease-out] flex-col px-5 py-6">
        <header className="flex items-center gap-2">
          <BrandMark size={24} />
          <span className="text-[16px] font-semibold tracking-[-0.02em]">bside</span>
        </header>
        <main className="my-auto pb-6 text-center">
          <JoinStage look={look} accent={accent} ownName={null} />
          <h1 className="font-display text-[30px] leading-tight font-bold [overflow-wrap:anywhere]">
            {name || 'A Jam'}
          </h1>
          <div className="mt-3 min-h-12 text-[16px] leading-6 text-pretty text-[var(--ink-secondary)]">
            {look ? (
              <WhatPlays look={look} />
            ) : (
              'You hear the same song as the others, at the same time, and share one queue.'
            )}
          </div>

          <p
            role="status"
            className="mt-5 flex min-h-11 flex-wrap items-center justify-center text-[15px] text-white"
          >
            {isOpening ? (
              inBrowser ? (
                `Opening ${new URL(inBrowser).host}…`
              ) : (
                'Opening bside… If your browser asks, allow it.'
              )
            ) : (
              <>
                {tries > 0 && <span>bside didn’t open?</span>}
                <button
                  type="button"
                  onClick={() => open()}
                  className={cn(
                    ROOM_QUIET_BUTTON,
                    '!text-white underline-offset-4 hover:underline',
                  )}
                >
                  {tries > 0 ? 'Try again' : 'Open bside'}
                </button>
              </>
            )}
          </p>

          <div className="mt-3 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setInstallOpen(true)}
              className={cn(ROOM_BUTTON, 'h-[50px]')}
            >
              Install bside
            </button>
            <button type="button" onClick={onStay} className={cn(ROOM_BUTTON, 'h-[50px]')}>
              Continue in browser
            </button>
          </div>
          <p className="mt-4 text-[14px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
            The music plays in bside and needs Spotify Premium. In the browser you can add songs and
            read the lyrics.
          </p>

          <div className="mt-3">
            {isTyping ? (
              <OwnDashboardForm
                link={link}
                suggestion={dashboard || DEFAULT_DASHBOARD}
                onOpen={(invitation, address) => {
                  setDashboard(address);
                  setIsTyping(false);
                  open(invitation);
                }}
                onForget={
                  inBrowser
                    ? () => {
                        saveDashboard('');
                        setDashboard('');
                        setIsTyping(false);
                      }
                    : undefined
                }
                onCancel={() => setIsTyping(false)}
              />
            ) : (
              <button type="button" onClick={() => setIsTyping(true)} className={ROOM_QUIET_BUTTON}>
                {inBrowser
                  ? `Opens ${new URL(inBrowser).host}. Change`
                  : 'I use bside in a browser'}
              </button>
            )}
          </div>
        </main>
        <GuestFooter className="pt-2" />
      </div>
      {installOpen && (
        <Suspense fallback={null}>
          <DownloadDialog
            open={installOpen}
            onClose={() => setInstallOpen(false)}
            onOpenApp={() => {
              setInstallOpen(false);
              open();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
