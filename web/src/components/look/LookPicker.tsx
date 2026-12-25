import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import { Check, Minus, Plus } from 'lucide-react';
import { LookMiniature } from '@/components/look/LookMiniature';
import { lookSongs } from '@/components/look/lookSongs';
import { setAppLook, useAppLook, type AppLook } from '@/lib/appLook';
import { cn } from '@/lib/utils';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

interface LookWords {
  look: AppLook;
  name: string;
  /** Who it is for. */
  fit: string;
  good: readonly string[];
  less: string;
}

const LOOKS: readonly LookWords[] = [
  {
    look: 'panels',
    name: 'Panels',
    fit: 'Everything at hand. Made for wide screens and long playlists.',
    good: [
      'Playlists and folders are always on the left',
      'Queue, friends and history stay open on the right',
    ],
    less: 'Less room for the page in between',
  },
  {
    look: 'record',
    name: 'Big record',
    fit: 'Music first. Made for covers, on a laptop or across the room.',
    good: [
      'A record half as wide as the window, with the songs next to it',
      'Friends who are playing are on top of every page',
    ],
    less: 'Playlists are in Library, and the queue opens over the page',
  },
];

/** The other look starts as the panels too, and shows what goes and what grows. */
const CHANGES_AFTER_MS = 650;

/**
 * Both looks side by side, with the music of your friends. `beside` is the height that everything
 * else on the page takes, so that both fit without scrolling.
 */
export function LookPicker({
  profile,
  liveFriends,
  beside,
}: {
  profile: AccountProfile | null;
  liveFriends: readonly LiveFriendItem[];
  beside: number;
}) {
  const chosen = useAppLook();
  const group = useId();
  const songs = useMemo(() => lookSongs(liveFriends), [liveFriends]);
  const [hasChanged, setHasChanged] = useState(false);
  const [pointed, setPointed] = useState<AppLook | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setHasChanged(true), CHANGES_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div
      role="radiogroup"
      aria-label="Layout"
      // The words get a line each, also where the picture is narrower.
      className="grid grid-cols-[repeat(2,min(50%-22px,max(var(--picture),28rem)))] gap-x-11"
      style={
        {
          '--picture': `clamp(300px, (100dvh - ${beside}px) * 1.6, 1200px)`,
        } as CSSProperties
      }
    >
      {LOOKS.map(({ look, name, fit, good, less }) => {
        const isChosen = look === chosen;
        return (
          <label
            key={look}
            onPointerEnter={() => setPointed(look)}
            onPointerLeave={() => setPointed(null)}
            className="group/look flex cursor-pointer flex-col select-none"
          >
            <input
              type="radio"
              name={group}
              checked={isChosen}
              onChange={() => setAppLook(look)}
              aria-labelledby={`${group}-${look}`}
              aria-describedby={`${group}-${look}-fit`}
              className="peer sr-only"
            />
            <span
              className={cn(
                'block w-full max-w-[var(--picture)] rounded-[14px] transition-[box-shadow,opacity,scale] duration-300 ease-[var(--ease-smooth-out)] motion-reduce:transition-none',
                'peer-focus-visible:ring-2 peer-focus-visible:ring-white/60 peer-focus-visible:ring-offset-[10px] peer-focus-visible:ring-offset-[var(--bg-canvas)]',
                isChosen
                  ? 'shadow-[0_0_0_5px_var(--bg-canvas),0_0_0_7.5px_#fff]'
                  : 'opacity-80 shadow-[0_0_0_1px_var(--hairline-strong)] group-hover/look:scale-[1.012] group-hover/look:opacity-100',
              )}
            >
              <LookMiniature
                look={hasChanged ? look : 'panels'}
                people={songs.people}
                covers={songs.covers}
                profile={profile}
                isTurning={isChosen || pointed === look}
              />
            </span>
            <span
              id={`${group}-${look}`}
              className="mt-6 flex items-center gap-2.5 text-[24px] leading-tight font-bold tracking-[-0.03em] text-white"
            >
              {name}
              <Check
                aria-hidden="true"
                strokeWidth={3}
                className={cn(
                  'h-5 w-5 text-[var(--accent-ember)] transition-opacity duration-200',
                  !isChosen && 'opacity-0',
                )}
              />
            </span>
            <span
              id={`${group}-${look}-fit`}
              className="mt-1.5 text-[15px] leading-relaxed text-pretty text-[var(--ink-body)]"
            >
              {fit}
            </span>
            <ul className="mt-3 space-y-1.5 text-[14px] leading-[1.45] text-[var(--ink-secondary)]">
              {good.map((text) => (
                <li key={text} className="flex gap-2.5">
                  <Plus className="mt-0.5 h-4 w-4 shrink-0 text-white" aria-label="Good:" />
                  {text}
                </li>
              ))}
              <li className="flex gap-2.5">
                <Minus className="mt-0.5 h-4 w-4 shrink-0" aria-label="Less good:" />
                {less}
              </li>
            </ul>
          </label>
        );
      })}
    </div>
  );
}
