import { useEffect, useRef, useState, type FormEvent } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { BrandMark } from '@/components/BrandMark';
import { JamLabel } from '@/components/jam/JamLabel';
import { GuestAvatar } from '@/components/party/GuestAvatar';
import { GuestFooter } from '@/components/party/GuestFooter';
import { fitAboveKeyboard } from '@/components/party/fitAboveKeyboard';
import { FIELD, GUEST_COLORS, INPUT, PRIMARY } from '@/components/party/guestStyles';
import { StageRecord } from '@/components/settings/StageRecord';
import { EASE_SMOOTH_OUT } from '@/components/ui/motion';
import { cn } from '@/lib/utils';

/** The first thing somebody new sees: who are you? */
export function GuestWelcome({
  roomName,
  isJam = false,
  coverUrl,
  isPlaying,
  awayReason,
  onJoin,
}: {
  roomName: string;
  /** They do not hear a Jam here, so they do not join it either. */
  isJam?: boolean;
  coverUrl: string | null | undefined;
  isPlaying: boolean;
  awayReason: string | null;
  onJoin: (name: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = draft.trim();
  const isStill = useReducedMotion();

  const join = async (event: FormEvent) => {
    event.preventDefault();
    if (!name || saving || awayReason !== null) return;
    setSaving(true);
    setError(null);
    try {
      await onJoin(name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t join right now.');
      setSaving(false);
    }
  };

  return (
    // While a keyboard is up, all of it fits above it, so that the face is seen as it changes.
    <div
      ref={fitAboveKeyboard}
      className="group edge-x edge-b flex min-h-dvh flex-col bg-[var(--bg-canvas)] text-white data-keyboard:fixed data-keyboard:inset-x-0 data-keyboard:top-[var(--guest-top)] data-keyboard:h-[var(--guest-height)] data-keyboard:min-h-0 data-keyboard:overflow-y-auto"
    >
      <main className="mx-auto flex w-full max-w-xl flex-1 animate-[bsideFadeIn_240ms_ease-out] flex-col items-center px-5 pt-[max(env(safe-area-inset-top),18px)] pb-10 group-data-keyboard:py-3 short:flex-row short:gap-8 short:pt-6">
        <div className="flex w-full flex-col items-center short:w-[40%]">
          <div className="flex max-w-full items-center gap-2 self-start group-data-keyboard:hidden short:self-center">
            <BrandMark size={24} />
            <p className="truncate text-[16px] font-semibold tracking-[-0.02em]">{roomName}</p>
          </div>
          <div className="relative mt-[7svh] w-[min(62%,28svh,14rem)] group-data-keyboard:mt-0 group-data-keyboard:w-[clamp(4rem,calc(var(--guest-height)-13rem),11rem)] short:mt-5 short:w-[min(80%,50svh)] short:group-data-keyboard:w-[clamp(4rem,calc(var(--guest-height)-2rem),8rem)]">
            <StageRecord
              label={<JamLabel coverUrl={coverUrl} isTurning={isPlaying} />}
              spinning={isPlaying}
            />
            {name && (
              // A new one with every letter, each with a little hop.
              <motion.div
                key={name}
                className="absolute inset-[18%] rounded-full ring-4 ring-[#0d0d11]"
                initial={isStill ? false : { scale: 0.88, rotate: -5 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: 'spring', stiffness: 520, damping: 17 }}
              >
                <GuestAvatar name={name} blinks className="size-full" />
              </motion.div>
            )}
          </div>
        </div>
        <form onSubmit={join} className="mt-8 w-full group-data-keyboard:mt-3 short:mt-0">
          <h1 className="text-center font-display text-[30px] leading-tight font-bold group-data-keyboard:text-[24px] short:text-left short:group-data-keyboard:sr-only">
            What’s your name?
          </h1>
          <p className="mt-2 text-center text-[15px] text-[var(--ink-secondary)] group-data-keyboard:hidden short:text-left">
            It shows next to the songs you add.
          </p>
          <label className={cn(FIELD, 'mt-6 px-5 group-data-keyboard:mt-3 short:mt-4')}>
            <input
              type="text"
              aria-label="Your name"
              placeholder="Your name"
              maxLength={32}
              autoComplete="nickname"
              enterKeyHint="go"
              value={draft}
              readOnly={saving}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
              className={cn(INPUT, 'text-center short:text-left')}
            />
          </label>
          <button
            type="submit"
            disabled={!name || saving || awayReason !== null}
            className={cn(PRIMARY, 'mt-3 group-data-keyboard:mt-2')}
          >
            {saving ? 'Joining…' : isJam ? 'Continue' : 'Join the party'}
          </button>
          {(error ?? awayReason) && (
            <p role="alert" className="mt-3 text-center text-[14px] text-[var(--warning)]">
              {error ?? awayReason}
            </p>
          )}
        </form>
      </main>
      <GuestFooter className="pb-6 group-data-keyboard:hidden" />
    </div>
  );
}

/** Notes and dots that fly off all around. Every other one flies a little further. */
const PIECES = Array.from({ length: 16 }, (_, index) => {
  const angle = (index / 16) * Math.PI * 2 - Math.PI / 2;
  const far = index % 2 ? 132 : 100;
  return {
    x: Math.cos(angle) * far,
    y: Math.sin(angle) * far,
    color: GUEST_COLORS[index % GUEST_COLORS.length],
    note: index % 4 === 1,
    size: index % 2 ? 6 : 10,
    turn: index % 3 ? 24 : -24,
  };
});
const GREETING_MS = 1700;
const FLIGHT_MS = 520;

/** Where the face has to go to land on the one in the page, seen from where it is. */
function wayHome(from: DOMRect | undefined) {
  const to = document.querySelector('[data-guest-me]')?.getBoundingClientRect();
  if (!from?.width || !to?.width) return { x: 0, y: 0, scale: 1 };
  return {
    x: to.x + to.width / 2 - (from.x + from.width / 2),
    y: to.y + to.height / 2 - (from.y + from.height / 2),
    scale: to.width / from.width,
  };
}

/**
 * The moment somebody is in. The page is already there underneath, so that the guest's face can
 * fly to its place in it. It goes by itself, or with a tap.
 */
export function GuestGreeting({ name, onDone }: { name: string; onDone: () => void }) {
  const isStill = useReducedMotion();
  const circle = useRef<HTMLDivElement>(null);
  const [flight, setFlight] = useState<ReturnType<typeof wayHome> | null>(null);
  const leave = () =>
    setFlight(
      (was) => was ?? wayHome(isStill ? undefined : circle.current?.getBoundingClientRect()),
    );
  const actions = useRef({ leave, onDone });
  useEffect(() => {
    actions.current = { leave, onDone };
  });

  useEffect(() => {
    // Phones that can, give a little bump.
    navigator.vibrate?.([12, 40, 18]);
    const timer = window.setTimeout(() => actions.current.leave(), GREETING_MS);
    return () => window.clearTimeout(timer);
  }, []);
  // By the clock and not when an animation says so, which it may never do.
  const isLeaving = flight !== null;
  useEffect(() => {
    if (!isLeaving) return;
    const timer = window.setTimeout(() => actions.current.onDone(), FLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [isLeaving]);

  const rise = (delay: number) => ({
    initial: isStill ? { opacity: 0 } : { opacity: 0, y: 14 },
    animate: isLeaving ? { opacity: 0, y: 0 } : { opacity: 1, y: 0 },
    // Gone before the page shows through, so that the two are never read over each other.
    transition: isLeaving ? { duration: 0.1 } : { delay, duration: 0.4, ease: EASE_SMOOTH_OUT },
  });

  return (
    <div
      onClick={leave}
      className={cn(
        'fixed inset-0 z-50 flex cursor-pointer flex-col items-center justify-center overflow-hidden px-8 text-center text-white',
        isLeaving && 'pointer-events-none',
      )}
    >
      <motion.div
        aria-hidden="true"
        className="absolute inset-0 bg-[var(--bg-canvas)]"
        animate={{ opacity: isLeaving ? 0 : 1 }}
        transition={{ duration: FLIGHT_MS / 1000, ease: 'easeInOut' }}
      />
      <div ref={circle} className="relative size-28">
        {!isStill && (
          <div className="absolute inset-0 flex items-center justify-center">
            <motion.span
              aria-hidden="true"
              className="absolute inset-0 rounded-full border-2 border-white/40"
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 2.4, opacity: [0, 0.7, 0] }}
              transition={{ delay: 0.1, duration: 0.9, ease: 'easeOut' }}
            />
            {PIECES.map((piece, index) => (
              <motion.span
                key={index}
                aria-hidden="true"
                className="absolute text-[20px] leading-none"
                style={{ color: piece.color }}
                initial={{ x: 0, y: 0, scale: 0, opacity: 0 }}
                animate={{
                  x: piece.x,
                  y: piece.y,
                  rotate: piece.turn,
                  scale: [0, 1.2, 1, 0.4],
                  opacity: [0, 1, 1, 0],
                }}
                transition={{ delay: 0.12, duration: 1.1, ease: EASE_SMOOTH_OUT }}
              >
                {piece.note ? (
                  '♪'
                ) : (
                  <span
                    className="block rounded-full"
                    style={{ width: piece.size, height: piece.size, background: piece.color }}
                  />
                )}
              </motion.span>
            ))}
          </div>
        )}
        <motion.div
          className="relative"
          animate={flight ?? { x: 0, y: 0, scale: 1 }}
          transition={{ duration: FLIGHT_MS / 1000, ease: EASE_SMOOTH_OUT }}
        >
          <motion.div
            initial={isStill ? { opacity: 0 } : { scale: 0, rotate: -30 }}
            animate={{ opacity: 1, scale: 1, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 16 }}
          >
            <GuestAvatar name={name} blinks className="size-28" />
          </motion.div>
        </motion.div>
      </div>
      <div role="status" className="relative">
        <motion.p
          {...rise(0.22)}
          className="mt-8 font-display text-[34px] leading-tight font-bold [overflow-wrap:anywhere]"
        >
          Hi, {name}!
        </motion.p>
        <motion.p {...rise(0.38)} className="mt-2 text-[16px] text-[var(--ink-secondary)]">
          You’re in. Add something good.
        </motion.p>
      </div>
    </div>
  );
}
