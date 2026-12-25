import { describe, expect, it } from 'vitest';
import { AUDIO_QUALITY_OPTIONS, formatBytes, qualityOption } from '@/lib/soloistApi';

describe('soloistApi helpers', () => {
  it('returns the matching quality option and defaults to Very high', () => {
    expect(qualityOption('lossless').spec).toContain('FLAC');
    expect(qualityOption('very_high').spec).toBe('320 kbps');
    expect(AUDIO_QUALITY_OPTIONS).toHaveLength(4);
  });

  it('formats byte counts cleanly', () => {
    expect(formatBytes(0)).toBe('0 MB');
    expect(formatBytes(512 * 1024)).toBe('512 KB');
    expect(formatBytes(11.1 * 1024 * 1024)).toBe('11.1 MB');
    expect(formatBytes(214.2 * 1024 * 1024)).toBe('214 MB');
    expect(formatBytes(1.26 * 1024 * 1024 * 1024)).toBe('1.3 GB');
  });
});
