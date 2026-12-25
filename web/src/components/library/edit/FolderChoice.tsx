import { folderChoice } from '@/components/library/edit/folderRequest';

/** The list of folders for one playlist or folder. Opened with `askFolder`. */
export function FolderChoice() {
  const request = folderChoice.use();
  if (!request) return null;
  return null;
}
