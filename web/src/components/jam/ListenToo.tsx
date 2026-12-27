import { useState, type FormEvent } from 'react';
import { Check, Link2 } from 'lucide-react';
import { copyText } from '@/lib/clipboard';
import { DEFAULT_DASHBOARD, browserInvitation, desktopInvitation } from '@/lib/jamLink';
import { INSTALL_URL } from '@/lib/project';

const DASHBOARD_KEY = 'bside:own-dashboard';

function readDashboard(): string {
  try {
    return window.localStorage.getItem(DASHBOARD_KEY) ?? '';
  } catch {
    return '';
  }
}

function rememberDashboard(address: string) {
  try {
    if (address) window.localStorage.setItem(DASHBOARD_KEY, address);
    else window.localStorage.removeItem(DASHBOARD_KEY);
  } catch {
    // Private mode: then they type it again the next time.
  }
}

const QUIET_BUTTON =
  'tactile-press inline-flex h-10 cursor-pointer items-center gap-2 text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white';

/**
 * The way from the page behind a Jam's link into somebody's own bside. This page cannot play
 * music, and nobody should wait for it to start.
 */
export function ListenToo({
  people,
  accent,
}: {
  people: { id: number; name: string }[];
  accent: string;
}) {
  const link = window.location.origin + window.location.pathname;
  /** Where they open bside in the browser. Empty for the desktop app. */
  const [dashboard, setDashboard] = useState(readDashboard);
  const [draft, setDraft] = useState<string | null>(null);
  const [isInvalid, setIsInvalid] = useState(false);
  const [hasTriedApp, setHasTriedApp] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  // There is no app for phones, but some open a bside at home from there.
  const [isPhone] = useState(() => window.matchMedia?.('(pointer: coarse)').matches ?? false);

  const names = people.slice(0, 3).map((person) => person.name);
  const others = people.length - names.length;
  const who = [...names, ...(others > 0 ? [`${others} more`] : [])].join(', ');
  const inBrowser = browserInvitation(dashboard, link);

  const copy = async () => {
    if (!(await copyText(link))) return;
    setIsCopied(true);
    window.setTimeout(() => setIsCopied(false), 1_600);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    const invitation = browserInvitation(draft ?? '', link);
    setIsInvalid(invitation === null);
    if (!invitation) return;
    const address = new URL(invitation).origin;
    rememberDashboard(address);
    setDashboard(address);
    setDraft(null);
    window.location.assign(invitation);
  };

  const switchToApp = () => {
    rememberDashboard('');
    setDashboard('');
    setDraft(null);
    setIsInvalid(false);
  };

  return (
    <section aria-label="Listen too" className="border-b border-[var(--hairline)] py-5">
      {who && (
        <p className="mb-1 text-[15px] font-medium text-white">
          {who} {people.length === 1 ? 'is' : 'are'} listening together.
        </p>
      )}
      <p className="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
        Music doesn&rsquo;t play on this page, you can only add songs here.{' '}
        {isPhone && !inBrowser
          ? 'To hear them too, open this link on a computer with bside.'
          : 'To hear them too, join with your own bside.'}
      </p>

      {draft === null ? (
        <>
          {(inBrowser || !isPhone) && (
            <a
              href={inBrowser ?? desktopInvitation(link)}
              onClick={() => setHasTriedApp(!inBrowser)}
              style={{ backgroundColor: accent, color: 'var(--ink-on-accent)' }}
              className="tactile-press mt-4 inline-flex h-11 items-center rounded-[11px] px-5 text-[14px] font-semibold"
            >
              Listen in bside
            </a>
          )}
          {hasTriedApp && !inBrowser && (
            <p role="status" className="mt-3 text-[14px] leading-relaxed text-white">
              Nothing opened?{' '}
              <a
                href={INSTALL_URL}
                target="_blank"
                rel="noreferrer"
                className="font-medium underline decoration-white/30 underline-offset-[3px]"
              >
                Get the newest bside app
              </a>{' '}
              and press the button again.
            </p>
          )}
          <div className="mt-2 -mb-2 flex flex-wrap items-center gap-x-5">
            <button
              type="button"
              onClick={() => setDraft(dashboard || (isPhone ? '' : DEFAULT_DASHBOARD))}
              className={QUIET_BUTTON}
            >
              {inBrowser ? `Opens ${new URL(inBrowser).host}. Change` : 'I use bside in a browser'}
            </button>
            <button type="button" onClick={() => void copy()} className={QUIET_BUTTON}>
              {isCopied ? <Check className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
              {isCopied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={save} className="mt-4">
          <label htmlFor="own-dashboard" className="block text-[14px] font-medium text-white">
            Where do you open your bside?
          </label>
          <div className="mt-2 flex items-center gap-2">
            <input
              id="own-dashboard"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setIsInvalid(false);
              }}
              placeholder={DEFAULT_DASHBOARD}
              aria-invalid={isInvalid}
              className="h-11 min-w-0 flex-1 rounded-full bg-[var(--surface-control)] px-4 text-[16px] text-white transition-colors outline-none placeholder:text-[var(--ink-body)] hover:bg-[var(--surface-control-hover)] focus:bg-[var(--surface-control-hover)] focus:ring-1 focus:ring-[var(--border-active)]"
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              style={{ backgroundColor: accent, color: 'var(--ink-on-accent)' }}
              className="tactile-press h-11 shrink-0 cursor-pointer rounded-full px-5 text-[14px] font-semibold disabled:opacity-45"
            >
              Open
            </button>
          </div>
          {isInvalid && (
            <p role="alert" className="mt-2 text-[13px] text-[var(--warning)]">
              This is not an address. It looks like {DEFAULT_DASHBOARD}.
            </p>
          )}
          <div className="mt-1 -mb-2 flex flex-wrap items-center gap-x-5">
            {dashboard && !isPhone && (
              <button type="button" onClick={switchToApp} className={QUIET_BUTTON}>
                Use the desktop app
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                setIsInvalid(false);
              }}
              className={QUIET_BUTTON}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
