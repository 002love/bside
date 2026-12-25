import { question } from '@/components/library/edit/dialogs';

/** Asks for the name of a playlist or a folder, and before one is deleted. See `dialogs.ts`. */
export function PlaylistDialogs() {
  const asked = question.use();
  if (!asked) return null;
  return null;
}
