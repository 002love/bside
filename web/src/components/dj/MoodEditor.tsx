import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ImagePlus, Pipette } from 'lucide-react';
import { isReadyColor, labelFor, MOOD_COLORS, type MoodColors } from '@/components/dj/moodColors';
import { MoodRecord } from '@/components/dj/MoodRecord';
import { moodRequest, type MoodRequest } from '@/components/dj/moodRequest';
import { askProblem, useDjTalk } from '@/components/dj/useDj';
import { JamDialog } from '@/components/jam/JamDialog';
import { changeProblem, tellProblem } from '@/components/library/edit/notice';
import { usePlay } from '@/components/library/usePlay';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { ROOM_ACCENT_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import { usePlayerState } from '@/headless';
import { useIsPhone } from '@/hooks/useIsPhone';
import {
  askDj,
  LONGEST_MOOD_NAME,
  LONGEST_REQUEST,
  moodPictureUrl,
  saveMood,
} from '@/lib/djApi';
import { smallPicture } from '@/lib/smallPicture';
import { cn } from '@/lib/utils';

/** Makes a mood or changes one, see `moodRequest.ts`. */
export function MoodEditor() {
  const asked = moodRequest.use();
  // Another one starts from the beginning, even while the last one is fading out.
  const [shown, setShown] = useState({ asked, number: 0 });
  if (shown.asked !== asked) setShown({ asked, number: shown.number + 1 });
  return (
    <JamDialog open={asked !== null} onClose={moodRequest.close}>
      {asked && <MoodForm key={shown.number} asked={asked} />}
    </JamDialog>
  );
}

const SMALL = 'h-10 text-[14px]';
const SWATCH =
  'relative h-6 w-6 shrink-0 cursor-pointer rounded-full focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none sm:h-7 sm:w-7 before:absolute before:-inset-1.5 before:content-[""]';
const CHOSEN = 'ring-2 ring-white ring-offset-2 ring-offset-[#121217]';
const SIGN =
  'relative inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--ink-secondary)] hover:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-white/60 before:absolute before:-inset-1.5 before:content-[""]';

function MoodForm({ asked }: { asked: MoodRequest }) {
  const { mood } = asked;
  const { data: talk } = useDjTalk();
  const isPhone = useIsPhone();
  const [name, setName] = useState(mood?.name ?? '');
  const [words, setWords] = useState(asked.words);
  const [colors, setColors] = useState<MoodColors>(() =>
    mood ? { color: mood.color, label: mood.label } : freeColors(talk?.moods ?? []),
  );
  const [picture, setPicture] = useState(mood?.picture ?? null);
  /** A picture that was put aside for a color is still there to go back to. */
  const [isPictureOn, setIsPictureOn] = useState(picture !== null);
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const trial = useTrial(words.trim(), setProblem);
  const nameRef = useRef<HTMLInputElement>(null);
  const wordsRef = useRef<HTMLTextAreaElement>(null);
  const wordsId = useId();

  const record = { ...colors, picture: isPictureOn ? picture : null };
  const cleanName = name.trim();
  const cleanWords = words.trim();

  // Whoever closes it while it is being saved still wants to know if that failed.
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    // Says what is missing by going there.
    if (cleanName === '') return nameRef.current?.focus();
    if (cleanWords === '') return wordsRef.current?.focus();
    setIsBusy(true);
    setProblem(null);
    try {
      await saveMood({ id: mood?.id ?? null, name: cleanName, words: cleanWords, ...record });
      if (isOpen.current) moodRequest.close();
    } catch (err) {
      if (!isOpen.current) return tellProblem(err);
      setProblem(changeProblem(err));
      setIsBusy(false);
    }
  };

  const chooseColors = (next: MoodColors) => {
    setColors(next);
    setIsPictureOn(false);
  };
  const choosePicture = async (event: ChangeEvent<HTMLInputElement>) => {
    const field = event.currentTarget;
    const file = field.files?.[0];
    if (!file) return;
    setProblem(null);
    try {
      setPicture(await smallPicture(file));
      setIsPictureOn(true);
    } catch {
      setProblem('bside can not read this picture. Try another one.');
    }
    // The same one again is news too.
    field.value = '';
  };

  const says = trial.says ?? null;
  const title = mood ? 'Edit mood' : 'New mood';
  return (
    <form onSubmit={(event) => void save(event)} aria-busy={isBusy} className="px-6 pt-6 pb-5">
      <div className="flex items-center gap-5 sm:gap-6">
        <MoodRecord
          mood={record}
          isTurning={trial.isOn && trial.isPlaying}
          className="w-[92px] sm:w-[132px] [&>:last-child]:bg-[#121217]"
        />
        <div className="min-w-0 flex-1">
          <Dialog.Title className="text-[14px] text-[var(--ink-secondary)]">{title}</Dialog.Title>
          <Dialog.Description className="sr-only">
            A name, the look of its record, and what the DJ is asked for.
          </Dialog.Description>
          <input
            ref={nameRef}
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={LONGEST_MOOD_NAME}
            autoComplete="off"
            spellCheck={false}
            placeholder="Name"
            aria-label="Name"
            // The keyboard of a phone would hide the rest.
            data-autofocus={isPhone || mood ? undefined : ''}
            className="mt-1 w-full min-w-0 bg-transparent font-display text-[26px] leading-[1.2] font-bold tracking-[-0.03em] text-white outline-none placeholder:text-[var(--ink-muted)]"
          />
        </div>
      </div>

      <div
        role="group"
        aria-label="Look of the record"
        className="mt-6 flex items-center justify-between sm:justify-start sm:gap-3"
      >
        {MOOD_COLORS.map((pair) => (
          <Swatch
            key={pair.name}
            colors={pair}
            label={pair.name}
            isChosen={!isPictureOn && pair.color === colors.color && pair.label === colors.label}
            onChoose={() => chooseColors({ color: pair.color, label: pair.label })}
          />
        ))}
        <OwnColor
          colors={colors}
          isChosen={!isPictureOn && !isReadyColor(colors)}
          onChoose={(color) => chooseColors({ color, label: labelFor(color) })}
        />
        {talk?.takes_pictures && (
          <PictureSlot
            picture={picture}
            isChosen={isPictureOn}
            onReturn={() => setIsPictureOn(true)}
            onFile={(event) => void choosePicture(event)}
          />
        )}
      </div>

      <label htmlFor={wordsId} className="mt-6 block text-[14px] text-[var(--ink-secondary)]">
        What should the DJ play?
      </label>
      <textarea
        ref={wordsRef}
        id={wordsId}
        rows={3}
        value={words}
        onChange={(event) => setWords(event.target.value)}
        maxLength={LONGEST_REQUEST}
        placeholder="Artists, a genre, a place, a feeling"
        className="mt-2 w-full min-w-0 resize-none rounded-[12px] bg-[var(--surface-control)] px-4 py-3 text-[15px] leading-[22px] text-white outline-none placeholder:text-[var(--ink-body)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] max-sm:text-[16px]"
      />
      {problem ? (
        <p role="alert" className="mt-3 text-[14px] leading-5 text-[var(--warning)]">
          {problem}
        </p>
      ) : (
        says && (
          <p role="status" className="mt-3 text-[14px] leading-5 text-pretty text-white">
            {says}
          </p>
        )
      )}
      <div className="mt-5 flex items-center gap-1.5">
        <button
          type="button"
          disabled={cleanWords === '' || trial.isWaiting}
          onClick={trial.press}
          className={cn(ROOM_QUIET_BUTTON, SMALL, 'mr-auto -ml-3')}
        >
          {trial.isWaiting ? (
            'Looking for songs'
          ) : (
            <>
              {trial.isOn && trial.isPlaying ? (
                <PauseIcon className="h-4 w-4" />
              ) : (
                <PlayIcon className="h-4 w-4" />
              )}
              {trial.isOn && trial.isPlaying ? 'Pause' : 'Try it'}
            </>
          )}
        </button>
        <button
          type="button"
          onClick={moodRequest.close}
          className={cn(ROOM_QUIET_BUTTON, SMALL)}
        >
          Cancel
        </button>
        <button
          type="submit"
          // It keeps the focus while it waits, which a disabled button would lose.
          aria-disabled={isBusy}
          className={cn(ROOM_ACCENT_BUTTON, SMALL, isBusy && 'cursor-default opacity-45')}
        >
          Save
        </button>
      </div>
    </form>
  );
}

/** A pair no mood has yet, or the first one. */
function freeColors(moods: readonly MoodColors[]): MoodColors {
  const free = MOOD_COLORS.find(({ color }) => !moods.some((mood) => mood.color === color));
  const { color, label } = free ?? MOOD_COLORS[0];
  return { color, label };
}

/** Playing what is written before it is saved. */
function useTrial(words: string, onProblem: (problem: string | null) => void) {
  const { data: talk } = useDjTalk();
  const { isPlaying, isSong } = usePlay();
  const { togglePlay } = usePlayerState();
  /** What was tried last, and the turn it became. */
  const [tried, setTried] = useState<{ words: string; turn: number | null } | null>(null);
  const turn = tried && talk?.turns.find(({ id }) => id === tried.turn);
  const isSame = tried?.words === words;
  const isWaiting = tried !== null && (tried.turn === null || turn?.is_waiting === true);
  const isOn = isSame && turn?.songs.some((song) => isSong(song.uri)) === true;

  const turnProblem = turn?.problem ?? null;
  useEffect(() => {
    if (turnProblem) onProblem(turnProblem);
  }, [turnProblem, onProblem]);

  const press = () => {
    if (isOn) return void togglePlay();
    onProblem(null);
    setTried({ words, turn: null });
    askDj(words).then(
      ({ turns }) => setTried({ words, turn: turns.at(-1)?.id ?? null }),
      (err: unknown) => {
        setTried(null);
        onProblem(askProblem(err));
      },
    );
  };
  return { press, isWaiting, isOn, isPlaying, says: isSame ? turn?.says : null };
}

function Swatch({
  colors,
  label,
  isChosen,
  onChoose,
}: {
  colors: MoodColors;
  label: string;
  isChosen: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={isChosen}
      title={label}
      onClick={onChoose}
      className={cn(SWATCH, isChosen && CHOSEN)}
      style={{ background: colors.color }}
    >
      <Paper color={colors.label} />
    </button>
  );
}

const Paper = ({ color }: { color: string }) => (
  <span className="absolute inset-[34%] rounded-full" style={{ background: color }} />
);

/** Any color at all. The window to choose it is the one of the system. */
function OwnColor({
  colors,
  isChosen,
  onChoose,
}: {
  colors: MoodColors;
  isChosen: boolean;
  onChoose: (color: string) => void;
}) {
  return (
    <label
      title="Another color"
      className={cn(
        isChosen ? cn(SWATCH, CHOSEN, 'has-[:focus-visible]:ring-offset-4') : SIGN,
      )}
      style={isChosen ? { background: colors.color } : undefined}
    >
      {isChosen ? (
        <Paper color={colors.label} />
      ) : (
        <Pipette aria-hidden="true" className="h-[18px] w-[18px]" />
      )}
      <input
        type="color"
        value={colors.color}
        onChange={(event) => onChoose(event.target.value.toLowerCase())}
        aria-label="Another color"
        className="absolute -inset-1.5 h-[calc(100%+12px)] w-[calc(100%+12px)] cursor-pointer opacity-0"
      />
    </label>
  );
}

/** The first press chooses a picture, and once it is on the record, another press another one. */
function PictureSlot({
  picture,
  isChosen,
  onReturn,
  onFile,
}: {
  picture: string | null;
  isChosen: boolean;
  onReturn: () => void;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const isAside = picture !== null && !isChosen;
  const label = picture === null ? 'Add a picture' : isAside ? 'Your picture' : 'Another picture';
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-pressed={picture === null ? undefined : isChosen}
        title={label}
        onClick={() => (isAside ? onReturn() : fileRef.current?.click())}
        className={picture === null ? SIGN : cn(SWATCH, isChosen && CHOSEN)}
      >
        {picture === null ? (
          <ImagePlus aria-hidden="true" className="h-[18px] w-[18px]" />
        ) : (
          <img
            src={moodPictureUrl(picture)}
            alt=""
            className="h-full w-full rounded-full object-cover"
          />
        )}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        onChange={onFile}
        hidden
        aria-hidden="true"
        tabIndex={-1}
      />
    </>
  );
}
