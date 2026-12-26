import { MoodEditor } from '@/components/dj/MoodEditor';
import { ChangeNotice } from '@/components/library/edit/ChangeNotice';
import { FolderChoice } from '@/components/library/edit/FolderChoice';
import { PlaylistDialogs } from '@/components/library/edit/PlaylistDialogs';
import { SongPicker } from '@/components/library/edit/SongPicker';

/** Everything that changing the library and the moods opens over the app. There once, right above the player bar. */
export function EditLayer() {
  return (
    <>
      <SongPicker />
      <FolderChoice />
      <PlaylistDialogs />
      <MoodEditor />
      <ChangeNotice />
    </>
  );
}
