import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Headphones,
  Loader2,
  QrCode,
  RotateCw,
  Sparkles,
} from 'lucide-react';
import { FriendsGuide } from '@/components/onboarding/FriendsGuide';
import { PixelEq } from '@/components/PixelEq';
import { EASE_SMOOTH_OUT } from '@/components/ui/motion';
import { useAutostart } from '@/hooks/useAutostart';
import { useSoloist } from '@/hooks/useSoloist';
import type { SpotifySignIn } from '@/hooks/useSpotifySignIn';
import { friendsSentence, greetingName, isFinishedPaste, type FriendsFound } from '@/lib/onboarding';
import { cn } from '@/lib/utils';

const SLOW_SPOTIFY_MS = 15_000;

const PILL_CLASS =
  'tactile-press inline-flex h-14 cursor-pointer items-center justify-center gap-3 rounded-full px-7 text-[17px] font-semibold tracking-[-0.015em] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-4 focus-visible:ring-offset-[#09090b] disabled:pointer-events-none disabled:opacity-60';
const SPOTIFY_PILL_CLASS = cn(PILL_CLASS, 'bg-[#1ed760] text-[#051209] hover:bg-[#3be477]');
export const WHITE_PILL_CLASS = cn(PILL_CLASS, 'bg-white text-[#09090b] hover:bg-white/90');
const QUIET_BUTTON_CLASS =
  'tactile-press inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-full bg-[#1f1f26] px-[18px] text-[15px] font-medium whitespace-nowrap text-white hover:bg-[#2b2b34] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:pointer-events-none disabled:opacity-50';
const QUIET_PILL_CLASS = cn(PILL_CLASS, 'bg-[#1f1f26] text-white hover:bg-[#2b2b34]');
export const START_INPUT_CLASS =
  'h-14 min-w-0 flex-1 rounded-full bg-[#1b1b21] px-6 text-[16px] text-white shadow-[inset_0_0_0_1px_var(--border-strong)] outline-none placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_2px_#ffffff] disabled:opacity-70';
export const TEXT_BUTTON_CLASS =
  'cursor-pointer rounded-[4px] text-left text-[15px] font-medium text-white underline decoration-white/35 underline-offset-4 hover:decoration-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70';

function SpotifyLogo() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0" fill="currentColor" aria-hidden="true">
      <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
    </svg>
  );
}

/** One screen of text: a headline that takes focus, then its content in a short cascade. */
export function Step({
  title,
  isWide = false,
  children,
}: {
  title: string;
  /** With pictures that need the room more than the headline does. */
  isWide?: boolean;
  children: ReactNode[];
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);
  return (
    <motion.div
      initial="hidden"
      animate="shown"
      exit="gone"
      variants={{
        shown: { transition: { staggerChildren: 0.07, delayChildren: 0.05 } },
        gone: { opacity: 0, transition: { duration: 0.18 } },
      }}
    >
      {[
        <h1
          key="title"
          ref={headingRef}
          tabIndex={-1}
          className={cn(
            'font-display leading-[1.02] font-bold tracking-[-0.045em] text-balance text-white outline-none',
            isWide
              ? 'text-[clamp(2.125rem,min(3.9vw,6.4vh),3.75rem)]'
              : 'text-[clamp(2.375rem,min(5.4vw,9vh),4.75rem)] max-[859px]:text-[clamp(2.125rem,9.5vw,3.25rem)]',
          )}
        >
          {title}
        </h1>,
        ...children,
      ].map((child, index) => (
        <motion.div
          key={index}
          variants={{
            hidden: { opacity: 0, y: 18 },
            shown: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EASE_SMOOTH_OUT } },
          }}
        >
          {child}
        </motion.div>
      ))}
    </motion.div>
  );
}

export function Lead({ children }: { children: ReactNode }) {
  return (
    <p className="mt-5 max-w-[30rem] text-[17px] leading-relaxed text-pretty text-[var(--ink-secondary)] lg:text-[18px]">
      {children}
    </p>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mt-4 flex max-w-[30rem] items-start gap-2.5 text-[15px] leading-relaxed text-[#ff9a9e]">
      <AlertCircle className="mt-1 h-4 w-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

export function PrimaryButton({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={cn(WHITE_PILL_CLASS, 'max-[859px]:w-full')} {...props}>
      {children}
      <ArrowRight className="h-5 w-5" />
    </button>
  );
}

/** The second choice next to a PrimaryButton. */
export function SecondaryButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={cn(QUIET_PILL_CLASS, 'max-[859px]:w-full')} {...props} />
  );
}

export function WelcomeStep({
  signIn,
  returning,
  onOpened,
  onServer,
}: {
  signIn: SpotifySignIn;
  returning: boolean;
  onOpened: () => void;
  /** Set where bside can also be the one on a server. */
  onServer?: () => void;
}) {
  const { status } = useSoloist();
  const canPlayHere = status?.available && status.supported && !status.demo;
  const title = returning
    ? 'Back to your friends'
    : canPlayHere
      ? 'Your music and your friends, in one place'
      : 'See what your friends are playing';
  return (
    <Step title={title}>
      {[
        <Lead key="lead">
          {returning
            ? 'Everything recorded so far is still here. Sign in and live activity picks up again.'
            : canPlayHere
              ? 'Play music right in bside with the Spotify app closed. See what your friends are playing and listen along in sync.'
              : 'bside shows who is listening right now, plays along with them in sync, and remembers every song.'}
        </Lead>,
        <div key="action" className="mt-9">
          {signIn.linkError ? (
            <>
              <button type="button" onClick={signIn.retryLink} className={WHITE_PILL_CLASS}>
                <RotateCw className="h-5 w-5" />
                Try again
              </button>
              <Problem>{signIn.linkError}</Problem>
            </>
          ) : signIn.authUrl ? (
            <a
              href={signIn.authUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onOpened}
              className={cn(SPOTIFY_PILL_CLASS, 'max-[859px]:w-full')}
            >
              <SpotifyLogo />
              Continue with Spotify
            </a>
          ) : (
            <button type="button" disabled className={cn(SPOTIFY_PILL_CLASS, 'max-[859px]:w-full')}>
              <Loader2 className="h-6 w-6 animate-spin" />
              Continue with Spotify
            </button>
          )}
        </div>,
        <p key="privacy" className="mt-5 max-w-[26rem] text-[14px] leading-relaxed text-balance text-[var(--ink-secondary)]">
          Needs Spotify Premium. You sign in on Spotify’s own page, bside never sees your password.
        </p>,
        onServer && (
          <p key="server" className="mt-8 text-[15px] text-[var(--ink-secondary)]">
            Is bside on your server already?{' '}
            <button type="button" onClick={onServer} className={TEXT_BUTTON_CLASS}>
              Connect to it
            </button>
          </p>
        ),
      ]}
    </Step>
  );
}

function CopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  // Browsers only offer the clipboard on https and localhost.
  if (!navigator.clipboard) return null;
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(url).then(() => setCopied(true), () => undefined);
      }}
      className={QUIET_BUTTON_CLASS}
    >
      {copied ? <Check className="h-4 w-4 text-[#1ed760]" /> : <Copy className="h-4 w-4" />}
      {copied ? 'Copied' : 'Copy link'}
    </button>
  );
}

function ReopenLink({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={QUIET_BUTTON_CLASS}>
      <RotateCw className="h-4 w-4" />
      Open Spotify again
    </a>
  );
}

export function WaitingStep({
  signIn,
  onStuck,
}: {
  signIn: SpotifySignIn;
  onStuck: () => void;
}) {
  const handleRetry = async () => {
    // Open synchronously inside the click handler so Safari / strict popup blockers don't block it
    // after the async restartSignIn() round-trip.
    const tab = window.open('about:blank', '_blank');
    if (tab) {
      tab.opener = null;
    }
    const next = await signIn.restartSignIn();
    if (!next) {
      if (tab && !tab.closed) tab.close();
      return;
    }
    if (next.authUrl) {
      if (tab && !tab.closed) {
        tab.location.href = next.authUrl;
      } else {
        window.open(next.authUrl, '_blank', 'noopener,noreferrer');
      }
    } else if (tab && !tab.closed) {
      tab.close();
    }
    if (!next.localListenerActive) {
      onStuck();
    }
  };

  if (signIn.lastError) {
    const { code, message } = signIn.lastError;
    const isNeedsPremium = code === 'needs_premium';
    const isAccessDenied = code === 'access_denied';
    const title = isNeedsPremium
      ? 'bside needs Spotify Premium'
      : isAccessDenied
        ? 'Sign-in was canceled'
        : 'Spotify sign-in didn’t finish';
    const lead = isNeedsPremium
      ? 'This account doesn’t have Spotify Premium. Sign in with a Premium account to use bside.'
      : isAccessDenied
        ? 'Nothing was connected because you didn’t press Agree on Spotify. Open Spotify again to continue.'
        : 'Something went wrong while connecting to Spotify. Open Spotify again to try once more.';
    const retryLabel = isNeedsPremium ? 'Try another account' : 'Try again';
    const showDetails = !isNeedsPremium && !isAccessDenied && Boolean(message);

    return (
      <Step title={title}>
        {[
          <div key="error" role={showDetails ? undefined : 'alert'}>
            <Lead>{lead}</Lead>
            {showDetails && <Problem>{message}</Problem>}
          </div>,
          <div key="actions" className="mt-9 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={signIn.restarting}
              onClick={() => void handleRetry()}
              className={cn(SPOTIFY_PILL_CLASS, 'max-[859px]:w-full')}
            >
              {signIn.restarting ? (
                <Loader2 className="h-6 w-6 animate-spin" />
              ) : (
                <SpotifyLogo />
              )}
              {retryLabel}
            </button>
          </div>,
          signIn.linkError && <Problem key="link-error">{signIn.linkError}</Problem>,
        ]}
      </Step>
    );
  }

  return (
    <Step title="Now press Agree on Spotify">
      {[
        <Lead key="lead">
          Spotify just opened in your browser. Once you agree there, come back: this page moves on
          by itself.
        </Lead>,
        <p
          key="status"
          role="status"
          className="mt-9 flex items-center gap-3 text-[16px] font-medium text-white"
        >
          <PixelEq color="#1ed760" className="h-4" />
          Waiting for Spotify
        </p>,
        <div key="actions" className="mt-6 flex flex-wrap gap-3">
          {signIn.authUrl && (
            <>
              <ReopenLink url={signIn.authUrl} />
              <CopyLinkButton url={signIn.authUrl} />
            </>
          )}
        </div>,
        <p key="stuck" className="mt-10 text-[15px] text-[var(--ink-secondary)]">
          Landed on a page that won’t open?{' '}
          <button type="button" onClick={onStuck} className={TEXT_BUTTON_CLASS}>
            Finish it here
          </button>
        </p>,
      ]}
    </Step>
  );
}

/** A small drawing of the browser page people end up on, pointing at the part to copy. */
function BrokenPageDrawing({ address }: { address: string }) {
  return (
    <div
      aria-hidden="true"
      className="mt-7 max-w-[30rem] overflow-hidden rounded-[12px] bg-[#1b1b21] shadow-[inset_0_0_0_1px_var(--hairline-strong)]"
    >
      <div className="flex items-center gap-3 px-3.5 py-3">
        <span className="flex gap-1.5">
          <i className="h-2.5 w-2.5 rounded-full bg-white/20" />
          <i className="h-2.5 w-2.5 rounded-full bg-white/20" />
          <i className="h-2.5 w-2.5 rounded-full bg-white/20" />
        </span>
        <span className="min-w-0 flex-1 truncate rounded-full bg-[#1ed760]/15 px-3.5 py-1.5 text-[14px] text-white shadow-[inset_0_0_0_1.5px_#1ed760]">
          {address}?code=AQDk3…
        </span>
      </div>
      <p className="bg-[#111114] px-4 py-4 text-[14px] text-[var(--ink-secondary)]">
        This site can’t be reached
      </p>
    </div>
  );
}

export function PasteStep({
  signIn,
  remote,
  onBack,
}: {
  signIn: SpotifySignIn;
  /** bside runs on another machine, so this step is the normal way through. */
  remote: boolean;
  onBack: () => void;
}) {
  const [value, setValue] = useState('');
  const { submit, submitting, submitError, clearSubmitError } = signIn;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!submitting) void submit(value);
  };
  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (submitting || !isFinishedPaste(text)) return;
    event.preventDefault();
    setValue(text.trim());
    void submit(text);
  };

  const localPortBusy = !remote && signIn.localListenerActive === false;
  const title = remote || localPortBusy ? 'Agree, then paste the address' : 'Paste the address here';
  const lead = remote
    ? 'bside runs on another computer, so after you press Agree the browser lands on a page that won’t open. That’s fine. Copy the address of that page and paste it here.'
    : localPortBusy
      ? 'Another app is using bside’s local sign-in port, so bside can’t catch Spotify’s reply automatically. After you press Agree, copy the address from the page it lands on and paste it here.'
      : 'The page that won’t open still has what bside needs. Copy its address and paste it here.';

  return (
    <Step title={title}>
      {[
        <Lead key="lead">{lead}</Lead>,
        <BrokenPageDrawing key="drawing" address={signIn.redirectUri.replace(/^https?:\/\//, '')} />,
        <form key="form" onSubmit={handleSubmit} className="mt-6 max-w-[30rem]">
          <div className="flex gap-2.5">
            <input
              type="text"
              aria-label="Address of the page that didn’t open"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                if (submitError) clearSubmitError();
              }}
              onPaste={handlePaste}
              placeholder="Paste the address"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={submitting}
              className={START_INPUT_CLASS}
            />
            <button
              type="submit"
              aria-label="Continue"
              disabled={submitting || !value.trim()}
              className={cn(WHITE_PILL_CLASS, 'w-14 shrink-0 px-0')}
            >
              {submitting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <ArrowRight className="h-5 w-5" />
              )}
            </button>
          </div>
          {submitError && <Problem>{submitError}</Problem>}
        </form>,
        <div key="actions" className="mt-6 flex flex-wrap gap-3">
          <button type="button" onClick={onBack} className={QUIET_BUTTON_CLASS}>
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          {signIn.authUrl && <ReopenLink url={signIn.authUrl} />}
        </div>,
      ]}
    </Step>
  );
}

export function FriendsStep({
  signIn,
  found,
  returning,
  onNext,
}: {
  signIn: SpotifySignIn;
  found: FriendsFound;
  returning: boolean;
  onNext: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_SPOTIFY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const name = greetingName(signIn.profile);
  const searching = found.kind === 'searching';
  const nextLabel = returning ? 'Back to bside' : 'Continue';

  return (
    <Step title={name ? `Hi, ${name}` : 'You’re in'}>
      {[
        <div key="result" aria-live="polite">
          {searching && (
            <p className="mt-6 flex items-center gap-3 text-[17px] text-[var(--ink-secondary)] lg:text-[18px]">
              <PixelEq color="#1ed760" className="h-4" />
              {slow ? 'Still looking, this can take a minute' : 'Looking for your friends'}
            </p>
          )}
          {found.kind === 'trouble' && (
            <Lead>
              Spotify isn’t answering right now. bside keeps trying, and your friends appear as soon
              as it gets through.
            </Lead>
          )}
          {found.kind === 'found' && (
            <Lead>{friendsSentence(found.friends.length, found.playing)}</Lead>
          )}
          {found.kind === 'none' && (
            <>
              <Lead>None of your friends are showing up yet. Two things bring them in:</Lead>
              <div className="mt-8 max-w-[30rem]">
                <FriendsGuide />
              </div>
            </>
          )}
        </div>,
        <div key="action" className="mt-9 min-h-14">
          {(!searching || slow) && <PrimaryButton onClick={onNext}>{nextLabel}</PrimaryButton>}
        </div>,
      ]}
    </Step>
  );
}

const IDEAS = [
  {
    icon: Headphones,
    title: 'Listen along',
    text: 'Press it on a friend’s card to hear the same song at the same moment.',
  },
  {
    icon: QrCode,
    title: 'Start a party',
    text: 'Guests scan a code with their phone and add songs to your queue.',
  },
] as const;

const KEEP_RUNNING = {
  icon: Sparkles,
  title: 'Keep bside running',
  text: 'It remembers songs while it’s open. Your stats, history and taste match fill in over the next few days.',
};

const RUNS_BY_ITSELF = {
  icon: Sparkles,
  title: 'bside runs by itself',
  text: 'It starts with your computer and remembers songs in the background. You can turn that off in Settings. Your stats, history and taste match fill in over the next few days.',
};

export function StartStep({ onDone }: { onDone: () => void }) {
  const { status } = useAutostart();
  const ideas = [...IDEAS, status?.enabled ? RUNS_BY_ITSELF : KEEP_RUNNING];
  return (
    <Step title="Good to know">
      {[
        ...ideas.map(({ icon: Icon, title, text }, index) => (
          <div key={title} className={cn('flex max-w-[30rem] gap-4', index === 0 ? 'mt-9' : 'mt-7')}>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1f1f26] text-white">
              <Icon className="h-5 w-5" />
            </span>
            <div className="min-w-0 pt-0.5">
              <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-white">{title}</h2>
              <p className="mt-1 text-[15px] leading-relaxed text-[var(--ink-secondary)]">{text}</p>
            </div>
          </div>
        )),
        <div key="action" className="mt-10 flex flex-wrap items-center gap-3">
          <PrimaryButton onClick={onDone}>Open bside</PrimaryButton>
        </div>,
      ]}
    </Step>
  );
}
