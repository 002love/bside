import { Radio } from 'lucide-react';
import type { ContextMenuEntry } from '@/components/ui/ContextMenu';
import { DJ_URI } from '@/types/library';

export function radioEntry(uri: string | null, open: (station: string) => void): ContextMenuEntry[] {
  if (!uri || uri === DJ_URI || !/^spotify:(track|playlist):[a-zA-Z0-9]+$/.test(uri)) return [];
  const station = uri.replace('spotify:', 'spotify:station:');
  return [{
    type: 'item',
    id: 'go-to-radio',
    label: 'Go to radio',
    icon: <Radio />,
    onSelect: () => open(station),
  }];
}
