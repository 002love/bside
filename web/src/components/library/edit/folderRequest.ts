import { createOpened } from '@/components/library/edit/opened';

export interface FolderChoiceRequest {
  /** A playlist or a folder, as `entryId` gives it. */
  item: string;
  name: string;
}

export const folderChoice = createOpened<FolderChoiceRequest>();

/** Asks for the folder to move something into, for those who cannot or do not want to drag. */
export const askFolder = folderChoice.open;
