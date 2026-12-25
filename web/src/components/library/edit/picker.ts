import { createOpened } from '@/components/library/edit/opened';

export interface PickerRequest {
  songUri: string;
  songName: string;
  /** What it opens next to: a button, or the place in the window where a menu was. */
  anchor: HTMLElement | { x: number; y: number };
}

export const picker = createOpened<PickerRequest>();

/** Opens the list of playlists to put a song into or take it out of. */
export const openPicker = picker.open;
