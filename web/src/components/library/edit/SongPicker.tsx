import { picker } from '@/components/library/edit/picker';

/** The list of playlists for one song. Opened with `openPicker`. */
export function SongPicker() {
  const request = picker.use();
  if (!request) return null;
  return null;
}
