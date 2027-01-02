import { useSyncExternalStore } from 'react';
import { useReducedMotion } from '@/lib/glide';

/** The whole text scrolling by, or one line at a time on a record as large as the room. */
export type LyricsLook = 'lines' | 'record';
/** Behind the fullscreen player and the lyrics. The first two are made of the cover's own colors. */
export type LyricsBackground = 'gradient' | 'color' | 'black';
export type LyricsLayout = 'cover' | 'text';
export type LyricsAlign = 'start' | 'center';
/** The lines that are not being sung. */
export type LyricsOtherLines = 'dim' | 'hidden';

/** How much the background, the cover and the record move with the song. */
export type SongMood = 'full' | 'calm' | 'off';

/** How lyrics look on this screen. Each device keeps its own, as a phone needs another size than a TV. */
export interface LyricsPrefs {
  look: LyricsLook;
  background: LyricsBackground;
  /** `null` until the listener chooses. Then it is up to the system, see `useSongMoves`. */
  moves: SongMood | null;
  /** In the fullscreen player: next to the cover, or alone on the screen. */
  layout: LyricsLayout;
  /** 1 is what bside would choose for the space there is. */
  size: number;
  align: LyricsAlign;
  otherLines: LyricsOtherLines;
  /** How much earlier the text comes. Below 0 it waits, which Bluetooth speakers need. */
  offsetMs: number;
}

export const DEFAULT_LYRICS_PREFS: LyricsPrefs = {
  look: 'lines',
  background: 'gradient',
  moves: null,
  layout: 'cover',
  size: 1,
  align: 'start',
  otherLines: 'dim',
  offsetMs: 0,
};

export const LYRICS_SIZES: readonly number[] = [0.7, 0.85, 1, 1.2, 1.4, 1.7, 2];
const OFFSET_STEP_MS = 100;
const MAX_OFFSET_MS = 5_000;
const STORAGE_KEY = 'bside:lyrics';

function oneOf<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function clampOffset(ms: number): number {
  return Math.min(MAX_OFFSET_MS, Math.max(-MAX_OFFSET_MS, Math.round(ms)));
}

export function parseLyricsPrefs(raw: string | null): LyricsPrefs {
  let saved: Partial<Record<keyof LyricsPrefs | 'mood', unknown>>;
  try {
    saved = (raw && (JSON.parse(raw) as typeof saved)) || {};
  } catch {
    saved = {};
  }
  const fallback = DEFAULT_LYRICS_PREFS;
  return {
    look: oneOf<LyricsLook>(saved.look, ['lines', 'record'], fallback.look),
    background: oneOf<LyricsBackground>(
      saved.background,
      ['gradient', 'color', 'black'],
      fallback.background,
    ),
    // As `mood`, 'full' was also written down for those who never chose it.
    moves:
      saved.mood === 'calm' || saved.mood === 'off'
        ? saved.mood
        : oneOf<SongMood | null>(saved.moves, ['full', 'calm', 'off'], fallback.moves),
    layout: oneOf<LyricsLayout>(saved.layout, ['cover', 'text'], fallback.layout),
    size: oneOf(saved.size, LYRICS_SIZES, fallback.size),
    align: oneOf<LyricsAlign>(saved.align, ['start', 'center'], fallback.align),
    otherLines: oneOf<LyricsOtherLines>(saved.otherLines, ['dim', 'hidden'], fallback.otherLines),
    offsetMs:
      typeof saved.offsetMs === 'number' && Number.isFinite(saved.offsetMs)
        ? clampOffset(saved.offsetMs)
        : fallback.offsetMs,
  };
}

function read(): LyricsPrefs {
  try {
    return parseLyricsPrefs(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage can be blocked: everything works, but only until bside is closed.
    return DEFAULT_LYRICS_PREFS;
  }
}

let prefs: LyricsPrefs | null = null;
const listeners = new Set<() => void>();

export function getLyricsPrefs(): LyricsPrefs {
  prefs ??= read();
  return prefs;
}

export function updateLyricsPrefs(patch: Partial<LyricsPrefs>) {
  const current = getLyricsPrefs();
  const next = { ...current, ...patch };
  if ((Object.keys(patch) as (keyof LyricsPrefs)[]).every((key) => next[key] === current[key])) {
    return;
  }
  prefs = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // See `read`.
  }
  listeners.forEach((listener) => listener());
}

export function subscribeLyricsPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The settings page, the player and its popover all show the same values. */
export function useLyricsPrefs(): LyricsPrefs {
  return useSyncExternalStore(subscribeLyricsPrefs, getLyricsPrefs);
}

/**
 * How much moves with the song. Whoever asked their system for less motion starts without it, but
 * what they choose here counts.
 */
export function useSongMoves(): SongMood {
  const isReduced = useReducedMotion();
  return useLyricsPrefs().moves ?? (isReduced ? 'off' : 'full');
}

export function stepSize(size: number, direction: 1 | -1): number {
  const index = LYRICS_SIZES.indexOf(size) + direction;
  return LYRICS_SIZES[Math.min(LYRICS_SIZES.length - 1, Math.max(0, index))];
}

export function stepTiming(offsetMs: number, direction: 1 | -1): number {
  return clampOffset(offsetMs + direction * OFFSET_STEP_MS);
}

export function describeTiming(offsetMs: number): string {
  if (offsetMs === 0) return 'On time';
  const seconds = (Math.abs(offsetMs) / 1000).toFixed(1);
  return `${seconds} s ${offsetMs > 0 ? 'earlier' : 'later'}`;
}
