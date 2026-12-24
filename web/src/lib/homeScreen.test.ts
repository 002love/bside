import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  hasInstallOffer,
  homeScreenWay,
  install,
  keepInstallOffer,
  onInstallOffer,
  thisDevice,
  type Device,
} from '@/lib/homeScreen';

const ANDROID: Device = { isApp: false, isTouch: true, isApple: false, isSecure: true };
const IPHONE: Device = { ...ANDROID, isApple: true };

describe('homeScreenWay', () => {
  it('is nothing on a computer and inside the app', () => {
    expect(homeScreenWay({ ...ANDROID, isTouch: false }, true)).toBeNull();
    expect(homeScreenWay({ ...ANDROID, isApp: true }, true)).toBeNull();
    expect(homeScreenWay({ ...IPHONE, isApp: true }, false)).toBeNull();
  });

  it('is the button while the browser offers it', () => {
    expect(homeScreenWay(ANDROID, true)).toBe('button');
    expect(homeScreenWay(ANDROID, false)).toBe('menu');
  });

  it('needs https everywhere but on an iPhone', () => {
    expect(homeScreenWay({ ...ANDROID, isSecure: false }, false)).toBe('shortcut');
    expect(homeScreenWay({ ...IPHONE, isSecure: false }, false)).toBe('share');
  });
});

describe('thisDevice', () => {
  const visit = (userAgent: string, maxTouchPoints: number, isStandalone = false) => {
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
    vi.stubGlobal('window', {
      isSecureContext: false,
      matchMedia: (query: string) => ({
        matches: query.includes('standalone') ? isStandalone : maxTouchPoints > 0,
      }),
    });
    return thisDevice();
  };

  it('tells an iPad from a Mac, which it says it is', () => {
    const safari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15';
    expect(visit(safari, 5).isApple).toBe(true);
    expect(visit(safari, 0).isApple).toBe(false);
  });

  it('knows when it was opened from the home screen', () => {
    expect(visit('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', 5, true)).toEqual({
      isApp: true,
      isTouch: true,
      isApple: true,
      isSecure: false,
    });
  });
});

describe('the offer of the browser', () => {
  it('is kept, asked once and gone after the answer', async () => {
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    keepInstallOffer();
    expect(hasInstallOffer()).toBe(false);
    expect(await install()).toBe(false);

    const heard = vi.fn();
    const stop = onInstallOffer(heard);
    const prompt = vi.fn(async () => ({ outcome: 'accepted' as const }));
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
    page.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(hasInstallOffer()).toBe(true);

    expect(await install()).toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(hasInstallOffer()).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe('the manifest', () => {
  const inPublic = (name: string) => path.resolve(__dirname, '../../public', `.${name}`);
  const manifest = JSON.parse(readFileSync(inPublic('/manifest.webmanifest'), 'utf8')) as {
    icons: { src: string; sizes: string; purpose?: string }[];
    background_color: string;
  };
  /** The size a PNG says it has. */
  const sizeOf = (name: string) => {
    const png = readFileSync(inPublic(name));
    return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
  };

  it('names icons that exist in the size it says', () => {
    for (const icon of manifest.icons) expect(sizeOf(icon.src)).toBe(icon.sizes);
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(
      expect.arrayContaining(['192x192', '512x512']),
    );
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
  });

  it('is linked from the page, with the color of the page', () => {
    const page = readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
    for (const [, name] of page.matchAll(/href="(\/[\w.-]+)"/g)) {
      expect(existsSync(inPublic(name)), name).toBe(true);
    }
    expect(page).toContain('rel="manifest"');
    expect(page).toContain(`name="theme-color" content="${manifest.background_color}"`);
  });
});
