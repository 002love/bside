import { useState } from 'react';
import { Check, Link2 } from 'lucide-react';
import { listNames } from '@/components/jam/jamWords';
import { OwnDashboardForm } from '@/components/jam/OwnDashboardForm';
import { ROOM_BUTTON } from '@/components/room/buttons';
import { copyText } from '@/lib/clipboard';
import { browserInvitation, linkOfThisPage, saveDashboard, savedDashboard } from '@/lib/jamLink';

const QUIET_BUTTON =
  'tactile-press inline-flex h-11 cursor-pointer items-center gap-2 text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white';

/**
 * On the page of a Jam in the browser. It cannot play music, and nobody should wait for it to
 * start.
 */
export function ListenToo({
  people,
  onListen,
  go = (address) => window.location.assign(address),
}: {
  people: { id: number; name: string }[];
  /** Back to the way into their bside. Missing on phones, which have no app for that. */
  onListen?: () => void;
  go?: (address: string) => void;
}) {
  const link = linkOfThisPage();
  const [dashboard, setDashboard] = useState(savedDashboard);
  const [isAsking, setIsAsking] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  // Some open a bside at home from their phone.
  const inBrowser = browserInvitation(dashboard, link);

  const copy = async () => {
    if (!(await copyText(link))) return;
    setIsCopied(true);
    window.setTimeout(() => setIsCopied(false), 1_600);
  };

  return (
    <section aria-label="Listen too" className="border-y border-[var(--hairline)] py-4">
      {people.length > 0 && (
        <p className="mb-1 text-[15px] font-medium text-white">
          {listNames(people.map((person) => person.name))} {people.length === 1 ? 'is' : 'are'}{' '}
          listening{people.length > 1 && ' together'}.
        </p>
      )}
      <p className="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
        Music doesn&rsquo;t play on this page.{' '}
        {onListen || inBrowser
          ? 'To hear it too, join with your own bside.'
          : 'To hear it too, open this link on a computer with bside.'}
      </p>

      {isAsking ? (
        <div className="mt-4 -mb-2">
          <OwnDashboardForm
            link={link}
            suggestion={dashboard}
            onOpen={(invitation, address) => {
              setDashboard(address);
              setIsAsking(false);
              go(invitation);
            }}
            forgetLabel="Forget it"
            onForget={
              inBrowser
                ? () => {
                    saveDashboard('');
                    setDashboard('');
                    setIsAsking(false);
                  }
                : undefined
            }
            onCancel={() => setIsAsking(false)}
          />
        </div>
      ) : onListen ? (
        <button type="button" onClick={onListen} className={`${ROOM_BUTTON} mt-3`}>
          Listen in bside
        </button>
      ) : (
        <div className="-mb-2 flex flex-wrap items-center gap-x-5">
          {inBrowser && (
            <button
              type="button"
              onClick={() => go(inBrowser)}
              className={`${QUIET_BUTTON} !text-white`}
            >
              Listen in bside
            </button>
          )}
          <button type="button" onClick={() => setIsAsking(true)} className={QUIET_BUTTON}>
            {inBrowser ? `Opens ${new URL(inBrowser).host}. Change` : 'I use bside in a browser'}
          </button>
          <button type="button" onClick={() => void copy()} className={QUIET_BUTTON}>
            {isCopied ? <Check className="size-4" /> : <Link2 className="size-4" />}
            {isCopied ? 'Copied' : 'Copy link'}
          </button>
        </div>
      )}
    </section>
  );
}
