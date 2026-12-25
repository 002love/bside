import { describe, expect, it } from 'vitest';
import { SECTIONS, isRoomPage, sectionOf, tabBarSection } from './sections';

describe('sectionOf', () => {
  it('puts every page in the section that lists it', () => {
    for (const section of SECTIONS) {
      for (const tab of section.tabs) expect(sectionOf(tab.value)?.key).toBe(section.key);
    }
    expect(sectionOf('history')?.key).toBe('library');
    expect(sectionOf('overlap')?.key).toBe('you');
  });

  it('has no section for pages opened from a friend or the player', () => {
    expect(sectionOf('listen-along')).toBeNull();
    expect(sectionOf('party')).toBeNull();
  });

  it('counts an artist, an album and a playlist to the library, for the tabs of a phone only', () => {
    for (const page of ['artist', 'album', 'playlist', 'library-albums'] as const) {
      expect(tabBarSection(page)).toBe('library');
    }
    expect(sectionOf('album')).toBeNull();
    expect(tabBarSection('search')).toBeNull();
    expect(tabBarSection('overlap')).toBe('you');
  });

  it('knows the pages that fill the whole room', () => {
    expect(isRoomPage('jam')).toBe(true);
    expect(isRoomPage('party')).toBe(true);
    expect(isRoomPage('listen-along')).toBe(false);
  });

  it('lists each page once', () => {
    const pages = SECTIONS.flatMap((section) => section.tabs.map((tab) => tab.value));
    expect(new Set(pages).size).toBe(pages.length);
  });
});
