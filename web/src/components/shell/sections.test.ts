import { describe, expect, it } from 'vitest';
import { SECTIONS, sectionOf } from './sections';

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

  it('lists each page once', () => {
    const pages = SECTIONS.flatMap((section) => section.tabs.map((tab) => tab.value));
    expect(new Set(pages).size).toBe(pages.length);
  });
});
