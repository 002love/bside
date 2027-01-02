import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { DjCoverArt } from '@/components/DjCoverArt';
import { newMood } from '@/components/dj/moodRequest';
import { SideScroll } from '@/components/dj/SideScroll';
import { moodOfTurn, tellDj } from '@/components/dj/useDj';
import { useVoice, type Voice } from '@/components/dj/useVoice';
import { namedAt, wordsOf, type Said } from '@/components/dj/voice';
import { askNewPlaylist } from '@/components/library/edit/dialogs';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useAvatarMap } from '@/components/library/libraryContexts';
import { TextButton } from '@/components/library/Section';
import { ThingArt } from '@/components/library/ThingArt';
import { usePlay } from '@/components/library/usePlay';
import { PixelEq } from '@/components/PixelEq';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { UserAvatar } from '@/components/UserAvatar';
import { usePlayerPositionNow } from '@/headless';
import { cn } from '@/lib/utils';
import type { DjMood, DjTurn } from '@/types/dj';
import { DJ_URI, type Song } from '@/types/library';

const SAYS = 'font-display font-bold tracking-[-0.03em] text-balance break-words';
const NORMAL = 'text-[20px] leading-[1.3]';
const SAID = cn(NORMAL, 'text-[var(--ink-muted)]');
const SAYS_NOW = 'text-[27px] leading-[1.18] @min-[600px]/page:text-[36px]';
/** As many letters as a playlist can have in its name. */
const LONGEST_NAME = 100;
/** So many letters are no longer a headline. */
const LONG = 120;
const SAYS_MUCH = 'text-[22px] leading-[1.25] @min-[600px]/page:text-[27px]';

function lineSize(text: string) {
  return text.length > LONG ? SAYS_MUCH : SAYS_NOW;
}

// Delay only the shrink so a new clip can immediately take over.
function speechLine(text: string, speaking: boolean) {
  if (speaking) return cn(lineSize(text), 'text-white');
  return cn(
    SAID,
    'motion-safe:transition-[font-size,line-height] motion-safe:delay-[1750ms] motion-safe:duration-300 motion-safe:ease-out',
  );
}

/**
 * What somebody asked for, and what the DJ made of it, with everything it says in the order it says
 * it.
 */
export function DjTurnView({
  turn,
  isLast,
  moods,
}: {
  turn: DjTurn;
  isLast: boolean;
  moods: readonly DjMood[];
}) {
  const { selfUri } = useLibraryNav();
  const avatarMap = useAvatarMap();
  const { isDjSpeaking } = usePlay();
  const face = selfUri ? avatarMap[selfUri] : undefined;
  const { asked, says, announces = null, songs, closes = null, problem, is_waiting: isWaiting } = turn;
  const mood = moodOfTurn(turn, moods);
  const isSearching = isWaiting && says === null && songs.length === 0;
  const isLoadingSongs = isWaiting && songs.length === 0;
  const isSpeaking = isLast && (isWaiting || isDjSpeaking);
  const spoken = useVoice(turn);
  const voice = isLast ? spoken.voice : null;
  // Keep a finished line out of the waiting state between clips.
  const [saidLast, setSaidLast] = useState<Said | null>(null);
  if (voice && voice.said !== saidLast) setSaidLast(voice.said);
  // One thing at a time: the next one comes up when the DJ gets to it.
  const announced = voice?.said === 'says' ? null : announces;
  const words = announced ?? says ?? (isSearching ? 'Looking for songs' : songs.length > 0 ? null : problem);
  const wordsBefore = announced !== null ? says : null;
  const isSaying = voice !== null && voice.said !== 'closes';
  const isAboutToSay =
    isLast &&
    isWaiting &&
    voice === null &&
    (announced !== null ? saidLast !== 'announces' : says !== null && saidLast === null);
  const problemNote = says !== null && songs.length === 0 ? problem : null;
  return (
    <article className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-4 gap-y-4">
      {asked !== null && (
        <>
          <UserAvatar
            name={face?.name ?? 'You'}
            imageUrl={face?.imageUrl ?? null}
            size="sm"
            className="h-7 w-7"
          />
          <p
            className={cn(
              'flex min-h-7 items-center text-[15px] leading-[22px] break-words',
              isLast ? 'text-white' : 'text-[var(--ink-secondary)]',
            )}
          >
            <span className="min-w-0">{asked}</span>
          </p>
        </>
      )}
      <DjCoverArt simplified speaking={isSpeaking} className="mt-1 h-7 w-7 rounded-[4px]" />
      <div className="min-w-0">
        <div aria-live={isLast ? 'polite' : undefined}>
          {wordsBefore !== null && <p className={cn(SAYS, SAID, 'mb-1.5')}>{wordsBefore}</p>}
          {words !== null && (
            <p
              className={cn(
                SAYS,
                isLast
                  ? isSearching
                    ? cn(lineSize(words), 'text-[var(--ink-muted)]')
                    : problem && says === null
                      ? cn(SAYS_MUCH, 'text-white')
                      : speechLine(words, isAboutToSay || isSaying)
                  : SAID,
              )}
            >
              {isLast ? (
                <SpokenWords
                  key={words}
                  text={words}
                  voice={isSaying ? voice : null}
                  isAhead={isAboutToSay}
                />
              ) : (
                words
              )}
            </p>
          )}
          {problemNote !== null && (
            <p className="mt-2 text-[15px] leading-6 text-[var(--ink-secondary)]">{problemNote}</p>
          )}
        </div>
        {isLoadingSongs ? (
          <EmptyCovers />
        ) : (
          songs.length > 0 && (
            <Covers
              songs={songs}
              isLarge={isLast}
              hasWords={words !== null}
              voice={voice}
              isDimmed={isAboutToSay || (isLast && spoken.isTalking)}
            />
          )
        )}
        <div aria-live={isLast ? 'polite' : undefined}>
          {closes !== null && (
            <p
              className={cn(
                SAYS,
                isLast
                  ? cn('mt-5', speechLine(closes, voice?.said === 'closes'))
                  : cn('mt-3', SAID),
              )}
            >
              {isLast ? (
                <SpokenWords text={closes} voice={voice?.said === 'closes' ? voice : null} />
              ) : (
                closes
              )}
            </p>
          )}
        </div>
        {isLast && !isLoadingSongs && (
          <div className="mt-4 flex flex-wrap gap-x-7 gap-y-2">
            {problem && asked !== null && (
              <TextButton onClick={() => tellDj(asked, turn.mood_id)}>Try again</TextButton>
            )}
            {!mood && asked !== null && (
              <TextButton onClick={() => newMood(asked)}>Keep as a mood</TextButton>
            )}
            {songs.length > 0 && (
              <TextButton
                onClick={() =>
                  askNewPlaylist({
                    name: mood?.name ?? (asked ?? announces ?? says ?? 'DJ').slice(0, LONGEST_NAME),
                    mix: songs.map((song) => song.uri),
                  })
                }
              >
                Save as a playlist
              </TextButton>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

/** Words that light up one after another while the DJ says them. */
function SpokenWords({
  text,
  voice,
  isAhead = false,
}: {
  text: string;
  voice: Voice | null;
  /** The DJ is about to say it. */
  isAhead?: boolean;
}) {
  const at = usePlaceInClip(voice);
  return (
    <span className={cn('transition-colors duration-300', isAhead && 'dj-ahead')}>
      {wordsOf(text).map((word, index) => (
        <Fragment key={index}>
          {index > 0 && ' '}
          <span
            className={voice ? 'dj-word' : undefined}
            style={voice ? startsIn(voice, index, at) : undefined}
          >
            {word}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** Where the clip is when this comes up. From there on the page counts by itself. */
function usePlaceInClip(voice: Voice | null): number {
  const positionNow = usePlayerPositionNow();
  const starts = voice?.starts;
  return useMemo(() => (starts ? positionNow() : 0), [starts, positionNow]);
}

/** Less than 0 for what was said before it came up. */
const startsIn = (voice: Voice, word: number, at: number): CSSProperties => ({
  animationDelay: `${voice.starts[word] - at}ms`,
  animationPlayState: voice.isPaused ? 'paused' : 'running',
});

const COVER = 104;
/** The covers come up again one after another, but nobody waits for the last one. */
const WAVE_MS = 60;
const LONGEST_WAVE = 10;

function Covers({
  songs,
  isLarge,
  hasWords,
  voice,
  isDimmed,
}: {
  songs: readonly Song[];
  isLarge: boolean;
  hasWords: boolean;
  voice: Voice | null;
  /** The DJ speaks, or is about to. */
  isDimmed: boolean;
}) {
  const { isSong, isFrom, isPlaying, playSong } = usePlay();
  const { openTrackMenu, contextMenu } = useTrackContextMenu();
  const scroller = useRef<HTMLUListElement>(null);
  const current = songs.findIndex((song) => isSong(song.uri));

  // Keeps the song that plays in sight, with the one before it.
  useEffect(() => {
    const cover = scroller.current?.children[Math.max(0, current - 1)] as HTMLElement | undefined;
    if (!isLarge || current < 0 || !cover) return;
    scroller.current?.scrollTo?.({ left: cover.offsetLeft, behavior: 'smooth' });
  }, [isLarge, current]);

  const openMenu = (event: MouseEvent, song: Song) =>
    openTrackMenu(event, {
      trackUri: song.uri,
      trackName: song.name,
      coverUrl: song.cover_url,
      artists: song.artists,
      album: song.album,
      onPlay: () => playSong(song.uri, DJ_URI),
    });
  return (
    <>
      <div className={cn(isLarge ? hasWords && 'mt-5' : 'mt-3')}>
        <SideScroll label="Songs" scrollerRef={scroller} className="relative gap-2">
          {songs.map((song, index) => (
            <Light
              key={`${song.uri} ${index}`}
              index={index}
              voice={voice}
              named={voice ? namedAt(voice.words, song) : -1}
              isDimmed={isDimmed}
              hasPlayed={isLarge && index < current && isFrom(DJ_URI)}
            >
              <Cover
                song={song}
                isLarge={isLarge}
                isOn={index === current}
                isPlaying={isPlaying}
                onPlay={() => playSong(song.uri, DJ_URI)}
                onMenu={(event) => openMenu(event, song)}
              />
            </Light>
          ))}
        </SideScroll>
      </div>
      {contextMenu}
    </>
  );
}

/** While the DJ speaks, only what it names is bright. After that, all but what has played. */
function Light({
  index,
  voice,
  named,
  isDimmed,
  hasPlayed,
  children,
}: {
  index: number;
  voice: Voice | null;
  /** The word that names the song. -1 if there is none. */
  named: number;
  isDimmed: boolean;
  hasPlayed: boolean;
  children: ReactNode;
}) {
  const at = usePlaceInClip(voice);
  const dark = hasPlayed ? 'dj-cover-played' : isDimmed && 'dj-cover-dim';
  const style = {
    '--wave': `${Math.min(index, LONGEST_WAVE) * WAVE_MS}ms`,
    ...(voice && named >= 0 ? startsIn(voice, named, at) : null),
  } as CSSProperties;
  return (
    <li className={cn('dj-cover shrink-0', named >= 0 ? 'dj-cover-named' : dark)} style={style}>
      {children}
    </li>
  );
}

function Cover({
  song,
  isLarge,
  isOn,
  isPlaying,
  onPlay,
  onMenu,
}: {
  song: Song;
  isLarge: boolean;
  /** The player has it. */
  isOn: boolean;
  isPlaying: boolean;
  onPlay: () => void;
  onMenu: (event: MouseEvent) => void;
}) {
  const artists = song.artists.map((artist) => artist.name).join(', ');
  const isPlayingThis = isOn && isPlaying;
  const Icon = isPlayingThis ? PauseIcon : PlayIcon;
  return (
    <button
      type="button"
      onClick={onPlay}
      onContextMenu={onMenu}
      aria-label={`${isPlayingThis ? 'Pause' : 'Play'} ${song.name} by ${artists}`}
      title={`${song.name}, ${artists}`}
      style={{ width: isLarge ? COVER : 44 }}
      className="group/cover block cursor-pointer text-left focus-visible:outline-none"
    >
      <span className="relative block">
        <ThingArt
          kind="album"
          imageUrl={song.cover_url}
          isStill
          className="aspect-square w-full"
        />
        {/* The row would cut off a ring around it. */}
        <span className="absolute inset-0 flex items-center justify-center rounded-[4px] bg-black/50 text-white opacity-0 transition-opacity duration-150 group-hover/cover:opacity-100 group-focus-visible/cover:opacity-100 group-focus-visible/cover:shadow-[inset_0_0_0_2px_#fff]">
          <Icon className={isLarge ? 'h-9 w-9' : 'h-5 w-5'} />
        </span>
      </span>
      {isLarge && (
        <>
          <span className="mt-2 flex items-center gap-1.5 text-[13px] leading-5 text-white">
            <span className="truncate">{song.name}</span>
            {isOn && <PixelEq active={isPlaying} className="h-3 shrink-0" />}
          </span>
          <span className="block truncate text-[13px] leading-5 text-[var(--ink-secondary)]">
            {artists}
          </span>
        </>
      )}
    </button>
  );
}

/** Where the songs will be. */
function EmptyCovers() {
  return (
    <div aria-hidden="true" className="mt-5 flex gap-2 overflow-hidden">
      {[1, 0.8, 0.6, 0.45, 0.3, 0.2].map((opacity) => (
        <div key={opacity} style={{ opacity, width: COVER }} className="shrink-0">
          <div className="aspect-square rounded-[4px] bg-[#131317]" />
          <div className="mt-[13px] h-2.5 w-3/5 rounded-full bg-[#1b1b21]" />
          <div className="mt-2.5 mb-[5px] h-2.5 w-2/5 rounded-full bg-[#131317]" />
        </div>
      ))}
    </div>
  );
}
