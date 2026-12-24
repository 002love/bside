import { describe, expect, it } from 'vitest';
import { detectSystem, newestInstallers } from './download';

const release = (tag: string, endings: string[], state = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  assets: endings.map((ending) => ({
    name: `bside-${tag}${ending}`,
    browser_download_url: `https://example.com/${tag}/bside-${tag}${ending}`,
  })),
  ...state,
});
const SETUP = '-x86_64-windows-setup.exe';
const DMG = '-aarch64-macos.dmg';

describe('newestInstallers', () => {
  it('takes the installers and leaves the other files alone', () => {
    const files = newestInstallers([
      release('v1.0.0', [
        '-x86_64-linux.tar.gz',
        '-x86_64-linux.deb',
        '-x86_64-linux.rpm',
        '-x86_64-linux.AppImage',
        '-x86_64-linux.pkg.tar.zst',
        '-x86_64-linux-desktop.tar.gz',
        '-aarch64-macos.tar.gz',
        DMG,
        '-x86_64-macos.dmg',
        '-x86_64-windows.msi',
        SETUP,
      ]),
    ]);
    expect(Object.fromEntries(Object.entries(files).map(([id, file]) => [id, file.name]))).toEqual({
      windows: 'bside-v1.0.0-x86_64-windows-setup.exe',
      'mac-arm': 'bside-v1.0.0-aarch64-macos.dmg',
      'mac-intel': 'bside-v1.0.0-x86_64-macos.dmg',
      deb: 'bside-v1.0.0-x86_64-linux.deb',
      rpm: 'bside-v1.0.0-x86_64-linux.rpm',
      arch: 'bside-v1.0.0-x86_64-linux.pkg.tar.zst',
      appimage: 'bside-v1.0.0-x86_64-linux.AppImage',
    });
  });

  it('keeps the last Mac file while a new release has none yet', () => {
    const files = newestInstallers([release('v0.9.0', [SETUP, DMG]), release('v0.10.0', [SETUP])]);
    expect(files.windows?.url).toContain('/v0.10.0/');
    expect(files['mac-arm']?.url).toContain('/v0.9.0/');
  });

  it('skips releases that are not finished', () => {
    const files = newestInstallers([
      release('v3.0.0', [SETUP], { draft: true }),
      release('v2.0.0', [SETUP], { prerelease: true }),
      release('v1.0.0', [SETUP]),
    ]);
    expect(files.windows?.url).toContain('/v1.0.0/');
  });
});

describe('detectSystem', () => {
  const on = (userAgent: string, maxTouchPoints = 0) =>
    detectSystem({ userAgent, maxTouchPoints } as Navigator);

  it('knows the systems with an installer', () => {
    expect(on('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows');
    expect(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac');
    expect(on('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    expect(on('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)')).toBeNull();
  });

  it('tells phones and tablets from computers', () => {
    expect(on('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', 5)).toBe('phone');
    expect(on('Mozilla/5.0 (Linux; Android 16; Pixel 9)', 5)).toBe('phone');
    expect(on('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('phone');
  });
});
