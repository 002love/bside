// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from './segmented';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPTIONS = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
] as const;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('SegmentedControl pure-CSS sliding pill', () => {
  it('positions the sliding thumb via CSS custom properties without JS measurement', () => {
    const onChange = vi.fn();
    act(() => {
      root.render(
        <SegmentedControl
          aria-label="Time range"
          value="30"
          options={OPTIONS}
          onChange={onChange}
        />,
      );
    });

    const track = container.querySelector<HTMLElement>('[data-segmented-thumb-track]');
    const thumb = container.querySelector<HTMLElement>('[data-segmented-thumb]');
    expect(track).not.toBeNull();
    expect(thumb).not.toBeNull();
    expect(track?.style.getPropertyValue('--active-idx')).toBe('1');
    expect(track?.style.getPropertyValue('--count')).toBe('4');
    expect(thumb?.className).toContain('transition-transform');

    act(() => {
      root.render(
        <SegmentedControl
          aria-label="Time range"
          value="all"
          options={OPTIONS}
          onChange={onChange}
        />,
      );
    });
    expect(track?.style.getPropertyValue('--active-idx')).toBe('3');
  });

  it('hides the sliding pill gracefully when value is not among options', () => {
    act(() => {
      root.render(
        <SegmentedControl
          aria-label="Scope"
          value="picked"
          options={[
            { value: 'me', label: 'Just you' },
            { value: 'everyone', label: 'Everyone' },
          ]}
          onChange={() => {}}
        />,
      );
    });

    expect(container.querySelector('[data-segmented-thumb-track]')).toBeNull();
  });

  it('does not render a track sliding pill for variant="plain"', () => {
    act(() => {
      root.render(
        <SegmentedControl
          aria-label="Via"
          variant="plain"
          value="7"
          options={OPTIONS}
          onChange={() => {}}
        />,
      );
    });

    expect(container.querySelector('[data-segmented-thumb-track]')).toBeNull();
  });
});
