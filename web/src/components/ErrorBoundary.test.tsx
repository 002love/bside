// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  consoleErrorSpy.mockRestore();
});

function Crasher({ error }: { error: Error | null }) {
  if (error) throw error;
  return <div data-testid="ok">Recovered content</div>;
}

function findButton(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.trim() === label,
  );
}

describe('ErrorBoundary', () => {
  it('renders children when nothing throws', async () => {
    await act(async () => {
      root.render(
        <ErrorBoundary variant="route" resetKey="home">
          <Crasher error={null} />
        </ErrorBoundary>,
      );
    });

    expect(container.textContent).toContain('Recovered content');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('catches route errors and recovers when Try again is clicked', async () => {
    let shouldThrow: Error | null = new Error('Boom');
    const onReset = vi.fn(() => {
      shouldThrow = null;
    });

    function ToggleCrash() {
      return <Crasher error={shouldThrow} />;
    }

    await act(async () => {
      root.render(
        <ErrorBoundary variant="route" resetKey="friends" onReset={onReset}>
          <ToggleCrash />
        </ErrorBoundary>,
      );
    });

    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(findButton('Try again')).toBeDefined();
    expect(findButton('Reload')).toBeDefined();
    expect(consoleErrorSpy).toHaveBeenCalled();

    await act(async () => {
      findButton('Try again')!.click();
    });

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Recovered content');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('automatically resets caught errors when resetKey changes', async () => {
    await act(async () => {
      root.render(
        <ErrorBoundary variant="route" resetKey="friends">
          <Crasher error={new Error('Route crash')} />
        </ErrorBoundary>,
      );
    });

    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    await act(async () => {
      root.render(
        <ErrorBoundary variant="route" resetKey="library">
          <Crasher error={null} />
        </ErrorBoundary>,
      );
    });

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('Recovered content');
  });

  it('invokes onReload when Reload is clicked', async () => {
    const onReload = vi.fn();

    await act(async () => {
      root.render(
        <ErrorBoundary variant="route" resetKey="overview" onReload={onReload}>
          <Crasher error={new Error('Crash')} />
        </ErrorBoundary>,
      );
    });

    await act(async () => {
      findButton('Reload')!.click();
    });

    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('renders only Reload button in root variant', async () => {
    const onReload = vi.fn();

    await act(async () => {
      root.render(
        <ErrorBoundary variant="root" onReload={onReload}>
          <Crasher error={new Error('Fatal crash')} />
        </ErrorBoundary>,
      );
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.className).toContain('min-h-dvh');
    expect(findButton('Try again')).toBeUndefined();
    expect(findButton('Reload')).toBeDefined();

    await act(async () => {
      findButton('Reload')!.click();
    });
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('shows update guidance for chunk load errors', async () => {
    const chunkErr = new TypeError(
      'Failed to fetch dynamically imported module: https://bside.local/assets/OverviewTab.js',
    );

    await act(async () => {
      root.render(
        <ErrorBoundary variant="route" resetKey="overview">
          <Crasher error={chunkErr} />
        </ErrorBoundary>,
      );
    });

    expect(container.textContent).toContain('updated');
    expect(findButton('Reload')).toBeDefined();
    expect(findButton('Try again')).toBeUndefined();
  });
});
