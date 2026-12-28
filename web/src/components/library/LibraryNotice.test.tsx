// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryNotice } from './LibraryNotice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

const render = (node: React.ReactNode) => act(async () => root.render(node));
const button = () => host.querySelector('button');
const text = () => host.textContent?.trim() ?? '';

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('LibraryNotice', () => {
  it('counts down on 429 busy, disables Try again, and auto-retries once at 0', async () => {
    const onRetry = vi.fn();
    await render(<LibraryNotice error="busy" retryAfterSecs={3} onRetry={onRetry} />);

    expect(text()).toContain('Spotify asks for a moment. Retrying in 3s.');
    expect(button()?.disabled).toBe(true);

    // Clicking disabled button must not fire onRetry early.
    await act(async () => button()?.click());
    expect(onRetry).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTime(1000));
    expect(text()).toContain('Spotify asks for a moment. Retrying in 2s.');
    expect(button()?.disabled).toBe(true);

    await act(async () => vi.advanceTimersByTime(1000));
    expect(text()).toContain('Spotify asks for a moment. Retrying in 1s.');
    expect(button()?.disabled).toBe(true);
    expect(onRetry).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTime(1000));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(button()?.disabled).toBe(false);
    expect(text()).toContain('Spotify asks for a moment.');
    expect(text()).not.toContain('Retrying in');

    // Further time passing must not fire onRetry again.
    await act(async () => vi.advanceTimersByTime(5000));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows "Try again in Ns." when onRetry is not provided', async () => {
    await render(<LibraryNotice error="busy" retryAfterSecs={2} />);
    expect(text()).toBe('Spotify asks for a moment. Try again in 2s.');
    expect(button()).toBeNull();

    await act(async () => vi.advanceTimersByTime(1000));
    expect(text()).toBe('Spotify asks for a moment. Try again in 1s.');

    await act(async () => vi.advanceTimersByTime(1000));
    expect(text()).toBe('Spotify asks for a moment.');
  });

  it('keeps existing behavior when retryAfterSecs is omitted or error is not busy', async () => {
    const onRetry = vi.fn();
    await render(<LibraryNotice error="busy" onRetry={onRetry} />);
    expect(text()).toBe('Spotify asks for a moment.Try again');
    expect(button()?.disabled).toBe(false);
    await act(async () => button()?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);

    await render(<LibraryNotice error="spotify_failed" retryAfterSecs={5} onRetry={onRetry} />);
    expect(text()).toBe('Spotify did not answer.Try again');
    expect(button()?.disabled).toBe(false);
  });

  it('cleans up the countdown timer on unmount without calling onRetry', async () => {
    const onRetry = vi.fn();
    await render(<LibraryNotice error="busy" retryAfterSecs={2} onRetry={onRetry} />);
    await act(async () => root.unmount());
    await act(async () => vi.advanceTimersByTime(5000));
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('resets or stops the timer when error or retryAfterSecs changes', async () => {
    const onRetry = vi.fn();
    await render(<LibraryNotice error="busy" retryAfterSecs={3} onRetry={onRetry} />);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(text()).toContain('Retrying in 2s.');

    // Changing retryAfterSecs restarts from the new value.
    await render(<LibraryNotice error="busy" retryAfterSecs={5} onRetry={onRetry} />);
    expect(text()).toContain('Retrying in 5s.');

    // Changing error away from busy clears the countdown and does not fire onRetry.
    await render(<LibraryNotice error="spotify_failed" retryAfterSecs={5} onRetry={onRetry} />);
    expect(text()).toBe('Spotify did not answer.Try again');
    expect(button()?.disabled).toBe(false);
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('does not restart the countdown when a new inline onRetry reference is passed', async () => {
    const first = vi.fn();
    const second = vi.fn();
    await render(<LibraryNotice error="busy" retryAfterSecs={3} onRetry={first} />);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(text()).toContain('Retrying in 2s.');

    await render(<LibraryNotice error="busy" retryAfterSecs={3} onRetry={second} />);
    expect(text()).toContain('Retrying in 2s.');

    await act(async () => vi.advanceTimersByTime(2000));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
