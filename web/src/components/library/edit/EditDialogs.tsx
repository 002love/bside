import { MoodEditor } from '@/components/dj/MoodEditor';
import { FolderChoice } from '@/components/library/edit/FolderChoice';
import { PlaylistDialogs } from '@/components/library/edit/PlaylistDialogs';
import { SongPicker } from '@/components/library/edit/SongPicker';

/** The windows of `EditLayer`, each shut until something opens it. */
export function EditDialogs() {
  return (
    <>
      <SongPicker />
      <FolderChoice />
      <PlaylistDialogs />
      <MoodEditor />
    </>
  );
}
