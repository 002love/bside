import { PlaylistDialogs } from '@/components/library/edit/PlaylistDialogs';
import { SongPicker } from '@/components/library/edit/SongPicker';

/** What the plus of the mini player opens, each shut until then. */
export function MiniDialogs() {
  return (
    <>
      <SongPicker />
      <PlaylistDialogs />
    </>
  );
}
