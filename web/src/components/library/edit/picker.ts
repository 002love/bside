import { createOpened } from '@/components/library/edit/opened';

export interface PickerRequest {
  songUri: string;
  songName: string;
  /** For the top of the list on phones, as far as the place it was opened from knows them. */
  artistNames?: string | null;
  coverUrl?: string | null;
  /** What it opens next to: a button, or the place in the window where a menu was. */
  anchor: HTMLElement | { x: number; y: number };
}

export interface OpenedPicker extends PickerRequest {
  /** Another one each time it opens. */
  id: number;
}

const picker = createOpened<OpenedPicker>();
let current: OpenedPicker | null = null;
let lastId = 0;

/**
 * Opens the list of playlists to put a song into or take it out of. A second press on the same
 * button closes it.
 */
export function openPicker(request: PickerRequest): void {
  if (current?.anchor === request.anchor && current.songUri === request.songUri) {
    closePicker();
    return;
  }
  current = { ...request, id: (lastId += 1) };
  picker.open(current);
}

export function closePicker(): void {
  current = null;
  picker.close();
}

export const isPickerOpen = (id: number): boolean => current?.id === id;
export const useOpenedPicker = picker.use;
