import type { KeyboardEvent } from 'react';
import { Ellipsis, Plus } from 'lucide-react';
import { DjCoverArt } from '@/components/DjCoverArt';
import { moodActions, moodSubject } from '@/components/dj/moodMenu';
import { MoodRecord } from '@/components/dj/MoodRecord';
import { newMood } from '@/components/dj/moodRequest';
import { SideScroll } from '@/components/dj/SideScroll';
import { rerouteDj, type MoodPlay } from '@/components/dj/useDj';
import { isMenuKey, useEntryMenu, type EntryMenu } from '@/components/library/edit/folderMenu';
import { usePlay } from '@/components/library/usePlay';
import { PixelEq } from '@/components/PixelEq';
import { useLongPress } from '@/hooks/useLongPress';
import { cn } from '@/lib/utils';
import type { DjMood } from '@/types/dj';
import { DJ_URI } from '@/types/library';

interface MoodsProps {
  moods: readonly DjMood[];
  play: MoodPlay;
}

const CELL =
  'group/open flex w-full cursor-pointer flex-col items-center rounded-[8px] select-none [-webkit-touch-callout:none] focus-visible:outline-none';
const RECORD =
  'relative block rounded-full transition-transform duration-200 ease-out group-active/open:scale-[0.97] group-focus-visible/open:ring-2 group-focus-visible/open:ring-white/75 group-focus-visible/open:ring-offset-4 group-focus-visible/open:ring-offset-[var(--bg-canvas)]';

/** Records as large as covers, for a page without a talk. */
export function MoodGrid({ moods, play }: MoodsProps) {
  const menu = useEntryMenu();
  return (
    <>
      <ul
        aria-label="Moods"
        className="grid grid-cols-2 gap-x-5 gap-y-7 @min-[600px]/page:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] @min-[600px]/page:gap-x-8"
      >
        {moods.map((mood) => (
          <li key={mood.id} className="min-w-0">
            <MoodButton mood={mood} isLarge play={play} menu={menu} />
          </li>
        ))}
        <li className="min-w-0">
          <NewMood isLarge />
        </li>
      </ul>
      {menu.menu}
    </>
  );
}

/** The same in one row, above the field. */
export function MoodShelf({ moods, play }: MoodsProps) {
  const menu = useEntryMenu();
  const { isFrom, isDjSpeaking } = usePlay();
  const isDjPicking = isFrom(DJ_URI) && play.turn === null;
  return (
    <>
      {/* The first one has as much room around it as the others, and still starts where the page does. */}
      <SideScroll label="Moods" className="-ml-4 gap-1 pt-1.5">
        <li className="w-[104px] shrink-0">
          <NewMood isLarge={false} />
        </li>
        <li className="w-[104px] shrink-0">
          <LetDjPick
            isOn={isDjPicking}
            isPlaying={play.isPlaying}
            isSpeaking={isDjSpeaking && isDjPicking}
          />
        </li>
        {moods.map((mood) => (
          <li key={mood.id} className="w-[104px] shrink-0">
            <MoodButton mood={mood} isLarge={false} play={play} menu={menu} />
          </li>
        ))}
      </SideScroll>
      {menu.menu}
    </>
  );
}

function MoodButton({
  mood,
  isLarge,
  play: { mood: moodOn, isPlaying, playMood },
  menu,
}: {
  mood: DjMood;
  isLarge: boolean;
  play: MoodPlay;
  menu: EntryMenu;
}) {
  const { name, words } = mood;
  const isOn = moodOn?.id === mood.id;
  const isTurning = isOn && isPlaying;
  const entries = () => moodActions(mood, isTurning, () => playMood(mood));
  const longPress = useLongPress((place) => menu.openAt(place, entries(), moodSubject(mood)));
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!isMenuKey(event)) return;
    event.preventDefault();
    menu.openNextTo(event.currentTarget, entries());
  };
  return (
    <div className="group/mood relative">
      <button
        type="button"
        {...longPress}
        onKeyDown={handleKeyDown}
        onClick={() => playMood(mood)}
        aria-label={`${isTurning ? 'Pause' : 'Play'} ${name}`}
        title={isLarge ? undefined : words}
        className={CELL}
      >
        <span className={cn(RECORD, isLarge ? 'w-[88%]' : 'w-[68px]')}>
          <MoodRecord mood={mood} isTurning={isTurning} />
        </span>
        <span
          className={cn(
            'flex w-full items-center justify-center gap-1.5 px-1 leading-5',
            isLarge ? 'mt-3.5 text-[14px] text-white' : 'mt-2 text-[13px] group-hover/mood:text-white',
            !isLarge && (isOn ? 'text-white' : 'text-[var(--ink-secondary)]'),
          )}
        >
          <span className="truncate">{name}</span>
          {isOn && <PixelEq active={isPlaying} className="h-2.5 shrink-0" />}
        </span>
        {isLarge && (
          <span className="block h-5 w-full truncate text-center text-[13px] leading-5 text-[var(--ink-secondary)]">
            {words}
          </span>
        )}
      </button>
      <button
        type="button"
        // The menu key on the record does the same.
        tabIndex={-1}
        aria-label={`More about ${name}`}
        title="More"
        onClick={(event) => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          menu.openAt({ x: left, y: bottom }, entries(), moodSubject(mood));
        }}
        className="absolute -top-1 right-0 hidden h-8 w-8 cursor-pointer items-center justify-center text-[var(--ink-secondary)] opacity-0 transition-opacity duration-150 group-hover/mood:opacity-100 hover:text-white [@media(hover:hover)]:flex"
      >
        <Ellipsis aria-hidden="true" className="h-[18px] w-[18px]" />
      </button>
    </div>
  );
}

function NewMood({ isLarge }: { isLarge: boolean }) {
  return (
    <button type="button" onClick={() => newMood()} className={cn(CELL, 'group/new')}>
      <span className={cn(RECORD, isLarge ? 'w-[88%]' : 'w-[68px]')}>
        <MoodRecord mood={null} />
        <Plus
          aria-hidden="true"
          strokeWidth={isLarge ? 2 : 2.25}
          className={cn('absolute inset-0 m-auto text-white', isLarge ? 'h-9 w-9' : 'h-5 w-5')}
        />
      </span>
      <span
        className={cn(
          'block leading-5',
          isLarge
            ? 'mt-3.5 text-[14px] text-white'
            : 'mt-2 text-[13px] text-[var(--ink-secondary)] group-hover/new:text-white',
        )}
      >
        New mood
      </span>
    </button>
  );
}

function LetDjPick({
  isOn,
  isPlaying,
  isSpeaking,
}: {
  isOn: boolean;
  isPlaying: boolean;
  isSpeaking: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => void rerouteDj()}
      title="Switch to a different vibe"
      className={cn(CELL, 'group/dj-pick')}
    >
      <span className={cn(RECORD, 'w-[68px] overflow-hidden ring-1 ring-inset ring-white/10')}>
        <DjCoverArt speaking={isSpeaking} className="aspect-square w-full" />
      </span>
      <span
        className={cn(
          'mt-2 flex w-full items-center justify-center gap-1.5 px-1 text-[13px] leading-5 group-hover/dj-pick:text-white',
          isOn ? 'text-white' : 'text-[var(--ink-secondary)]',
        )}
      >
        <span className="truncate">Let DJ pick</span>
        {isOn && <PixelEq active={isPlaying} className="h-2.5 shrink-0" />}
      </span>
    </button>
  );
}
