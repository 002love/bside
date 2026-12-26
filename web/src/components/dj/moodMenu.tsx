import { Pause, Pencil, Play, Trash2 } from 'lucide-react';
import { MoodRecord } from '@/components/dj/MoodRecord';
import { editMood } from '@/components/dj/moodRequest';
import { askDeleteMood } from '@/components/library/edit/dialogs';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import type { SheetSubject } from '@/components/ui/MenuSheet';
import type { DjMood } from '@/types/dj';

/** What can be done with a mood, in every menu of one. */
export function moodActions(mood: DjMood, isOn: boolean, onPlay: () => void): ContextMenuEntry[] {
  return [
    {
      type: 'item',
      id: 'play-pause',
      label: isOn ? 'Pause' : 'Play',
      icon: isOn ? <Pause className="fill-current" /> : <Play className="fill-current" />,
      onSelect: onPlay,
    },
    {
      type: 'item',
      id: 'edit',
      label: 'Edit',
      icon: <Pencil />,
      onSelect: () => editMood(mood),
    },
    { type: 'divider', id: 'before-delete' },
    {
      type: 'item',
      id: 'delete',
      label: 'Delete mood',
      icon: <Trash2 />,
      destructive: true,
      onSelect: () => askDeleteMood(mood),
    },
  ];
}

/** What phones show on top of its menu. */
export const moodSubject = (mood: DjMood): SheetSubject => ({
  name: mood.name,
  detail: mood.words,
  art: <MoodRecord mood={mood} isSmall className="w-full" />,
});
