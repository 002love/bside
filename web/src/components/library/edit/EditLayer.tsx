import { createElement } from 'react';
import { moodRequest } from '@/components/dj/moodRequest';
import { ChangeNotice } from '@/components/library/edit/ChangeNotice';
import { question } from '@/components/library/edit/dialogs';
import { folderChoice } from '@/components/library/edit/folderRequest';
import { useOpenedPicker } from '@/components/library/edit/picker';
import { editDialogs } from '@/components/shell/laterParts';

/** Everything that changing the library and the moods opens over the app. There once, right above the player bar. */
export function EditLayer() {
  const requests = [useOpenedPicker(), folderChoice.use(), question.use(), moodRequest.use()];
  // What was asked for stays in those, so a window opens with it even if its file comes later.
  const EditDialogs = editDialogs.use(requests.some((request) => request !== null));
  return (
    <>
      {EditDialogs && createElement(EditDialogs)}
      <ChangeNotice />
    </>
  );
}
