import { applyEdit, type SongEdit } from '@/components/library/songEdits';
import { joinParts, orderMark } from '@/components/library/songParts';
import type { ListPart, Song } from '@/types/library';

/*
 * A long list comes in parts, and a change moves songs from one part to the next. Parts from before
 * and after a change do not fit together, so a list that has changed is read anew behind the one on
 * the screen and takes its place in one go.
 */

/** A list as it was at one time. All parts of it have the same order. */
export interface Reading {
  id: string;
  /** How often the list had been changed in bside when it was read. */
  touched: number;
  first: ListPart<Song>;
  /** By where they start. Without the first one. */
  parts: ReadonlyMap<number, readonly Song[]>;
}

export interface OpenEdit {
  id: number;
  edit: SongEdit;
  /** The number of changes a list needs to have it. Null while Spotify has not answered. */
  doneAt: number | null;
}

export interface Readings {
  shown: Reading | null;
  /** After a change, until it has all parts that are shown. */
  next: Reading | null;
  /** What is shown on top of the list, because it was read before that. */
  edits: readonly OpenEdit[];
}

export const NO_READINGS: Readings = { shown: null, next: null, edits: [] };

const NO_PARTS: Reading['parts'] = new Map();

/** Takes over the new list once nothing that is on the screen would go missing. */
function settle(state: Readings): Readings {
  const { shown, next, edits } = state;
  if (!next) return state;
  const { touched, first, parts } = next;
  const lacksEdits = edits.some(({ doneAt }) => doneAt === null || doneAt > touched);
  const lacksParts = [...(shown?.parts.keys() ?? [])].some(
    (offset) => offset < first.total && !parts.has(offset),
  );
  return lacksEdits || lacksParts ? state : { shown: next, next: null, edits: [] };
}

/** The first part was read, when the list had been changed `touched` times. */
export function readFirst(state: Readings, first: ListPart<Song>, touched: number): Readings {
  const id = `${touched} ${orderMark(first)}`;
  const { shown, next } = state;
  if (shown?.id === id) return { ...state, shown: { ...shown, first }, next: null };
  const parts = next?.id === id ? next.parts : NO_PARTS;
  return settle({ ...state, next: { id, touched, first, parts } });
}

/** Another part was read, for the list with this `id`. */
export function readPart(
  state: Readings,
  id: string,
  offset: number,
  songs: readonly Song[],
): Readings {
  const withPart = (reading: Reading) => ({
    ...reading,
    parts: new Map(reading.parts).set(offset, songs),
  });
  if (state.shown?.id === id) return { ...state, shown: withPart(state.shown) };
  if (state.next?.id === id) return settle({ ...state, next: withPart(state.next) });
  return state;
}

/** Shows a change, or changes the one with this `id`. */
export function putEdit(state: Readings, id: number, edit: SongEdit): Readings {
  const edits = state.edits.filter((open) => open.id !== id);
  return { ...state, edits: [...edits, { id, edit, doneAt: null }] };
}

/** Spotify has the change. It stays until a list with it was read. */
export function finishEdit(state: Readings, id: number, touched: number): Readings {
  const edits = state.edits.map((open) => (open.id === id ? { ...open, doneAt: touched } : open));
  return settle({ ...state, edits });
}

/** Spotify refused the change. */
export function dropEdit(state: Readings, id: number): Readings {
  return settle({ ...state, edits: state.edits.filter((open) => open.id !== id) });
}

const lacksTuning = (song: Song) =>
  !song.bpm && !song.key && song.uri.startsWith('spotify:track:');

/**
 * Where the parts start in which songs have no tempo and key, though others of the list do. The
 * server does not wait long for that. The first part is read again often enough anyway.
 */
export function untunedParts({ first, parts }: Reading): number[] {
  const all = [first.items, ...parts.values()];
  if (!all.some((songs) => songs.some((song) => song.bpm || song.key))) return [];
  return [...parts].filter(([, songs]) => songs.some(lacksTuning)).map(([offset]) => offset);
}

/** The songs to show, `null` for what is not loaded. */
export function songsOf({ shown, edits }: Readings): readonly (Song | null)[] | null {
  if (!shown) return null;
  const songs = joinParts(new Map(shown.parts).set(0, shown.first.items), shown.first.total);
  return edits.reduce<readonly (Song | null)[]>((rows, { edit }) => applyEdit(rows, edit), songs);
}
