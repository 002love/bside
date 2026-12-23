import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeviceIcon, VolumeIcon } from './playerIcons';

const device = (type?: string | null) => renderToStaticMarkup(<DeviceIcon deviceType={type} />);

describe('DeviceIcon', () => {
  it('knows Spotify device types in any letter case', () => {
    expect(device('SMARTPHONE')).toBe(device('smartphone'));
    expect(device('chromebook')).toBe(device('computer'));
    expect(device('smartphone')).not.toBe(device('computer'));
  });

  it('shows a speaker for anything it does not know', () => {
    const speaker = device('speaker');
    expect(device('home_thing')).toBe(speaker);
    expect(device(null)).toBe(speaker);
    expect(device()).toBe(speaker);
  });
});

describe('VolumeIcon', () => {
  it('keeps the speaker in place and only changes what comes out of it', () => {
    const paths = ([0, 1, 2] as const).map((level) =>
      renderToStaticMarkup(<VolumeIcon level={level} />).match(/ d="[^"]+"/g),
    );
    expect(new Set(paths.map((p) => p?.[0])).size).toBe(1);
    expect(new Set(paths.map((p) => p?.join())).size).toBe(3);
  });
});
