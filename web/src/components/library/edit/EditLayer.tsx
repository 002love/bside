import { createElement } from 'react';
import { moodRequest } from '@/components/dj/moodRequest';
import { ChangeNotice } from '@/components/library/edit/ChangeNotice';
import { question } from '@/components/library/edit/dialogs';
import { folderChoice } from '@/components/library/edit/folderRequest';
import { PendingEdit } from '@/components/library/edit/PendingEdit';
import { closePicker, useOpenedPicker } from '@/components/library/edit/picker';
import { editDialogs } from '@/components/shell/laterParts';

/** Everything that changing the library and the moods opens over the app. There once, right above the player bar. */
export function EditLayer() {
  const cancel = [
    useOpenedPicker() && closePicker,
    folderChoice.use() && folderChoice.close,
    question.use() && question.close,
    moodRequest.use() && moodRequest.close,
  ].find((close) => close !== null);
  const EditDialogs = editDialogs.use(!!cancel);
  return (
    <>
      {EditDialogs ? createElement(EditDialogs) : cancel && <PendingEdit onCancel={cancel} />}
      <ChangeNotice />
    </>
  );
}
