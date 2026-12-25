// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAppLook } from '@/lib/appLook';

describe('the look of the app', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  it('has panels unless something else was chosen', () => {
    expect(parseAppLook(null)).toBe('panels');
    expect(parseAppLook('record')).toBe('record');
    expect(parseAppLook('from a later version')).toBe('panels');
  });

  it('is there again the next time bside is opened', async () => {
    const { setAppLook } = await import('@/lib/appLook');
    setAppLook('record');
    expect(window.localStorage.getItem('bside:look')).toBe('record');
  });
});
