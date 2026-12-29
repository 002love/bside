import { House, ListMusic, UserRound, Users } from 'lucide-react';
import type { NavKey } from '@/hooks/useAppRouter';

export type SectionKey = 'home' | 'friends' | 'library' | 'you';

export interface Section {
  key: SectionKey;
  label: string;
  icon: typeof House;
  /** Pages inside the section; the first one opens by default. */
  tabs: readonly { value: NavKey; label: string }[];
}

/** The whole navigation. Jam, Listen along and Party queue are reached from what they act on. */
export const SECTIONS: readonly Section[] = [
  { key: 'home', label: 'Home', icon: House, tabs: [{ value: 'home', label: 'Home' }] },
  {
    key: 'friends',
    label: 'Friends',
    icon: Users,
    tabs: [
      { value: 'profiles', label: 'Everyone' },
      { value: 'activity', label: 'Activity' },
    ],
  },
  {
    key: 'library',
    label: 'Library',
    icon: ListMusic,
    tabs: [
      { value: 'library', label: 'All' },
      { value: 'library-playlists', label: 'Playlists' },
      { value: 'library-albums', label: 'Albums' },
      { value: 'library-artists', label: 'Artists' },
      { value: 'podcasts', label: 'Podcasts' },
      { value: 'playlists', label: 'From friends' },
      { value: 'history', label: 'History' },
    ],
  },
  {
    key: 'you',
    label: 'You',
    icon: UserRound,
    tabs: [
      { value: 'overview', label: 'Stats' },
      { value: 'overlap', label: 'Taste match' },
    ],
  },
];

export function sectionOf(tab: NavKey): Section | null {
  return SECTIONS.find((section) => section.tabs.some((t) => t.value === tab)) ?? null;
}

/** The tab of a phone that a page belongs to. In the panel on the left a playlist has its own row. */
export function tabBarSection(tab: NavKey): SectionKey | null {
  if (tab === 'show' || tab === 'artist' || tab === 'album' || tab === 'playlist' || tab === 'radio') return 'library';
  return sectionOf(tab)?.key ?? null;
}

/** Jam and party fill the whole place of the page: no search above them, no panel beside them. */
export function isRoomPage(tab: NavKey): boolean {
  return tab === 'jam' || tab === 'party';
}
