import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tellTrouble } from '@/components/library/edit/notice';
import { useOptionalJamState } from '@/hooks/jamContext';
import { useListenAlongState, usePlayerState } from '@/headless';
import { jamButtons } from '@/lib/jamApi';

/** Quieter than this, nobody would hear a voice. */
const LEAST_VOLUME = 0.25;

/** What happened to the music for the sample. */
type Music = 'left alone' | 'pausing' | 'paused';

export interface Sample {
  /** The address that is heard now. */
  on: string | null;
  /** Plays it, or stops if it is on. */
  toggle: (url: string) => void;
}

/**
 * Plays one short sample at a time. The music waits for it and goes on after it, unless others hear
 * the same music.
 */
export function useSample(): Sample {
  const player = usePlayerState();
  const jam = useOptionalJamState();
  const isAlong = useListenAlongState().active;
  const [on, setOn] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const music = useRef<Music>('left alone');
  const pause = useRef<Promise<unknown>>(Promise.resolve(null));

  const isMusicOn = player.isPlaying && !player.isPaused;
  const isShared = isAlong || jamButtons(jam).areForEveryone;
  const now = useRef({ player, isMusicOn, isShared });
  useLayoutEffect(() => {
    now.current = { player, isMusicOn, isShared };
  });

  const silence = useCallback(() => {
    const was = audio.current;
    audio.current = null;
    was?.pause();
    setOn(null);
  }, []);

  const finish = useCallback(async () => {
    silence();
    const isLeftAlone = () => music.current === 'left alone';
    if (isLeftAlone()) return;
    const hasPaused = await pause.current;
    // Another sample has begun in the meantime. The music waits for that one now.
    if (audio.current || isLeftAlone()) return;
    music.current = 'left alone';
    if (!hasPaused) return;
    await now.current.player.resume();
  }, [silence]);

  // Whoever starts the music again wants to hear that.
  useEffect(() => {
    if (music.current === 'pausing' && !isMusicOn) music.current = 'paused';
    else if (music.current === 'paused' && isMusicOn) {
      music.current = 'left alone';
      silence();
    }
  }, [isMusicOn, silence]);

  useEffect(() => () => void finish(), [finish]);

  const toggle = useCallback(
    (url: string) => {
      const isOn = audio.current !== null && on === url;
      if (isOn) {
        void finish();
        return;
      }
      silence();
      const sample = new Audio(url);
      const { player, isMusicOn, isShared } = now.current;
      if (player.volumePercent) sample.volume = Math.max(LEAST_VOLUME, player.volumePercent / 100);
      const isCurrent = () => audio.current === sample;
      const fail = () => {
        if (!isCurrent()) return;
        tellTrouble('This voice cannot be played right now.');
        void finish();
      };
      sample.onended = () => {
        if (isCurrent()) void finish();
      };
      sample.onerror = fail;
      audio.current = sample;
      setOn(url);
      // Browsers only allow sound right in the press, so it does not wait for the music to stop.
      sample.play().catch(fail);
      if (isMusicOn && !isShared && music.current === 'left alone') {
        music.current = 'pausing';
        pause.current = player.pause();
      }
    },
    [on, silence, finish],
  );

  return { on, toggle };
}
