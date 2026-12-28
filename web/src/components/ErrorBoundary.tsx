import { Component, type ErrorInfo, type ReactNode } from 'react';
import { BrandMark } from '@/components/BrandMark';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Changing this value clears a caught error automatically (e.g. on route change). */
  resetKey?: string | number | null;
  /** `root` fills the viewport with Reload only; `route` fills the page slot with Try again + Reload. */
  variant?: 'root' | 'route';
  title?: string;
  description?: string;
  onReset?: () => void;
  onReload?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed/i;

function isChunkLoadError(error: Error): boolean {
  return error.name === 'ChunkLoadError' || CHUNK_ERROR_RE.test(error.message);
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[bside] Uncaught render error:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleReset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
    } else {
      window.location.reload();
    }
  };

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;

    const variant = this.props.variant ?? 'route';
    const isRoot = variant === 'root';
    const chunkError = isChunkLoadError(error);

    const heading =
      this.props.title ??
      (isRoot
        ? 'Something went wrong'
        : chunkError
          ? 'Page couldn\u2019t be loaded'
          : 'Couldn\u2019t open this page');

    const body =
      this.props.description ??
      (chunkError
        ? 'bside may have been updated since you opened this tab. Reload to get the latest version.'
        : isRoot
          ? 'bside ran into an unexpected error. Reload the page to continue.'
          : 'An unexpected error happened while rendering this view. Try again or reload the page.');

    return (
      <div
        role="alert"
        className={cn(
          'flex w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-6 text-center text-[var(--ink-primary)]',
          isRoot ? 'min-h-dvh py-12' : 'min-h-0 flex-1 py-16',
        )}
      >
        {isRoot && <BrandMark size={36} className="mb-6 opacity-90" />}
        {isRoot ? (
          <h1 className="font-display text-[20px] font-semibold tracking-[-0.025em] text-balance text-white">
            {heading}
          </h1>
        ) : (
          <h2 className="font-display text-[20px] font-semibold tracking-[-0.025em] text-balance text-white">
            {heading}
          </h2>
        )}
        <p className="mt-2 max-w-sm text-[14px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
          {body}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          {isRoot || chunkError ? (
            <Button
              type="button"
              variant="primary"
              size={isRoot ? 'lg' : 'md'}
              onClick={this.handleReload}
            >
              Reload
            </Button>
          ) : (
            <>
              <Button type="button" variant="primary" size="md" onClick={this.handleReset}>
                Try again
              </Button>
              <Button type="button" variant="secondary" size="md" onClick={this.handleReload}>
                Reload
              </Button>
            </>
          )}
        </div>
      </div>
    );
  }
}
