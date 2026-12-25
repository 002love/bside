import { describe, expect, it } from 'vitest';
import { readSidePanel } from './useSidePanel';

describe('readSidePanel', () => {
  it('comes back as it was left', () => {
    expect(readSidePanel('open history')).toEqual({ isOpen: true, tab: 'history' });
    expect(readSidePanel('closed friends')).toEqual({ isOpen: false, tab: 'friends' });
  });

  it('starts closed, on the queue', () => {
    expect(readSidePanel(null)).toEqual({ isOpen: false, tab: 'queue' });
    expect(readSidePanel('open jam')).toEqual({ isOpen: false, tab: 'queue' });
  });
});
