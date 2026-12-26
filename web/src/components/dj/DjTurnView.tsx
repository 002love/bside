import { useEffect, useRef, type MouseEvent } from 'react';
import { DjCoverArt } from '@/components/DjCoverArt';
import { newMood } from '@/components/dj/moodRequest';
import { SideScroll } from '@/components/dj/SideScroll';
import { moodOfTurn, tellDj } from '@/components/dj/useDj';
import { askNewPlaylist } from '@/components/library/edit/dialogs';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { TextButton } from '@/components/library/Section';
import { ThingArt } from '@/components/library/ThingArt';
import { usePlay } from '@/components/library/usePlay';
import { PixelEq } from '@/components/PixelEq';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { useTrackContextMenu } from '@/components/ui/ContextMenu';
import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { DjMood, DjTurn } from '@/types/dj';
import type { Song } from '@/types/library';

const SAYS = 'font-display font-bold tracking-[-0.03em] text-balance break-words';
const SAID = 'text-[20px] leading-[1.3] text-[var(--ink-muted)]';
const SAYS_NOW = 'text-[27px] leading-[1.18] @min-[600px]/page:text-[36px]';
/** As many letters as a playlist can have in its name. */
const LONGEST_NAME = 100;
/** So many letters are no longer a headline. */
const LONG = 120;
const SAYS_MUCH = 'text-[22px] leading-[1.25] @min-[600px]/page:text-[27px]';

/**
 * What somebody asked for, and what the DJ made of it, with everything it says in the order it says
 * it. What it said last is large.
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
  const { avatarMap } = useLibraryPeople();
  const { isDjSpeaking } = usePlay();
  const face = selfUri ? avatarMap[selfUri] : undefined;
  const { asked, says, announces = null, songs, closes = null, problem, is_waiting: isWaiting } = turn;
  const mood = moodOfTurn(turn, moods);
  const isSearching = isWaiting && says === null && songs.length === 0;
  const isLoadingSongs = isWaiting && songs.length === 0;
  const isSpeaking = isLast && (isWaiting || isDjSpeaking);
  const words = announces ?? says ?? (isSearching ? 'Looking for songs' : songs.length > 0 ? null : problem);
  const wordsBefore = announces !== null ? says : null;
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
                  ? cn(
                      words.length > LONG || (problem && says === null) ? SAYS_MUCH : SAYS_NOW,
                      isSearching ? 'text-[var(--ink-muted)]' : 'text-white',
                    )
                  : SAID,
              )}
            >
              {words}
            </p>
          )}
          {problemNote !== null && (
            <p className="mt-2 text-[15px] leading-6 text-[var(--ink-secondary)]">{problemNote}</p>
          )}
        </div>
        {isLoadingSongs ? (
          <EmptyCovers />
        ) : (
          songs.length > 0 && <Covers songs={songs} isLarge={isLast} hasWords={words !== null} />
        )}
        <div aria-live={isLast ? 'polite' : undefined}>
          {closes !== null && (
            <p className={cn(SAYS, SAID, isLast ? 'mt-5 text-white' : 'mt-3')}>{closes}</p>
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

const COVER = 104;

function Covers({
  songs,
  isLarge,
  hasWords,
}: {
  songs: readonly Song[];
  isLarge: boolean;
  hasWords: boolean;
}) {
  const { isSong, isPlaying, playSong } = usePlay();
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
      onPlay: () => playSong(song.uri, null),
    });
  return (
    <>
      <div className={cn(isLarge ? hasWords && 'mt-5' : 'mt-3')}>
        <SideScroll label="Songs" scrollerRef={scroller} className="relative gap-2">
          {songs.map((song, index) => (
            <li key={`${song.uri} ${index}`} className="shrink-0">
              <Cover
                song={song}
                isLarge={isLarge}
                isOn={index === current}
                isPlaying={isPlaying}
                onPlay={() => playSong(song.uri, null)}
                onMenu={(event) => openMenu(event, song)}
              />
            </li>
          ))}
        </SideScroll>
      </div>
      {contextMenu}
    </>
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
