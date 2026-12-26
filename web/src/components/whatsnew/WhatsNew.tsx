import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Play, X } from 'lucide-react';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { REPO_URL } from '@/lib/project';
import {
  compareVersions,
  formatReleaseDate,
  parseReleaseNotes,
  pickOtherVersions,
  type InlineToken,
  type MediaItem,
  type NoteBlock,
  type NoteSection,
} from '@/lib/releaseNotes';
import { cn } from '@/lib/utils';
import type { ReleaseNote } from '@/types/updates';

const LOADING_DELAY_MS = 300;
const LINK_CLASS =
  'rounded-[4px] font-medium text-white underline decoration-white/35 underline-offset-4 hover:decoration-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';

export interface WhatsNewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The release version to display first when the page opens. */
  version: string;
  /** The version this copy updated from, shown below the title for the updated release. */
  updatedFrom?: string | null;
  /** The version this copy is currently running. */
  currentVersion: string;
  releases: readonly ReleaseNote[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}

/**
 * Full-window release notes page, matching the shell of Settings.
 * Text on the left, pictures on the right, one scroll.
 */
export function WhatsNew({
  open,
  onOpenChange,
  version,
  updatedFrom,
  currentVersion,
  releases,
  loading,
  failed,
  onRetry,
}: WhatsNewProps) {
  const [activeVersion, setActiveVersion] = useState(version);
  const [scrolled, setScrolled] = useState(false);
  const [showLoading, setShowLoading] = useState(false);
  const [failedMedia, setFailedMedia] = useState<ReadonlySet<string>>(() => new Set());
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      setActiveVersion(version);
      setScrolled(false);
      setFailedMedia(new Set());
    }
  }, [open, version]);

  useEffect(() => {
    if (!open || !loading) {
      setShowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setShowLoading(true), LOADING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [open, loading]);

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    let isScrolled = el.scrollTop > 2;
    setScrolled((prev) => (prev === isScrolled ? prev : isScrolled));
    const onScroll = () => {
      const next = el.scrollTop > 2;
      if (next === isScrolled) return;
      isScrolled = next;
      setScrolled(next);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [open, activeVersion]);

  const activeRelease = useMemo(
    () => releases.find((item) => item.version === activeVersion) ?? null,
    [releases, activeVersion],
  );
  const parsed = useMemo(
    () => (activeRelease ? parseReleaseNotes(activeRelease.body) : null),
    [activeRelease],
  );
  const otherVersions = useMemo(
    () => pickOtherVersions(releases, activeVersion, updatedFrom),
    [releases, activeVersion, updatedFrom],
  );

  const handleSelectVersion = useCallback((nextVersion: string) => {
    setActiveVersion(nextVersion);
    setScrolled(false);
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const handleMediaError = useCallback((src: string) => {
    setFailedMedia((prev) => {
      if (prev.has(src)) return prev;
      const next = new Set(prev);
      next.add(src);
      return next;
    });
  }, []);

  const showUpdatedFrom =
    Boolean(updatedFrom) &&
    activeVersion === version &&
    compareVersions(activeVersion, currentVersion) <= 0 &&
    compareVersions(activeVersion, updatedFrom!) > 0;

  const dateText = formatReleaseDate(activeRelease?.published_at);
  const subtitle = showUpdatedFrom
    ? dateText
      ? `${dateText}. You had ${updatedFrom} before.`
      : `You had ${updatedFrom} before.`
    : dateText;

  const firstMediaSrc = parsed?.firstPictureUrl ?? null;
  const tagUrl = activeRelease?.url ?? `${REPO_URL}/releases/tag/v${activeVersion}`;

  let body: ReactNode;
  if (loading && !activeRelease) {
    body = showLoading ? (
      <p role="status" className="mt-12 text-[15px] text-[var(--ink-secondary)]">
        Getting the notes
      </p>
    ) : null;
  } else if (!activeRelease && failed) {
    body = (
      <div className="mt-10 max-w-[540px]">
        <p className="text-[15px] leading-relaxed text-[var(--ink-secondary)]">
          GitHub isn’t answering, so there is nothing to read yet.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 text-[15px]">
          <button
            type="button"
            onClick={onRetry}
            className="tactile-press cursor-pointer rounded-[4px] font-medium text-white underline decoration-white/35 underline-offset-4 hover:decoration-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
          >
            Try again
          </button>
          <a
            href={tagUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Read them on GitHub (opens in a new tab)"
            className={LINK_CLASS}
          >
            Read them on GitHub
          </a>
        </div>
      </div>
    );
  } else if (!parsed || !parsed.hasNotes) {
    body = (
      <p className="mt-10 max-w-[540px] text-[15px] leading-relaxed text-[var(--ink-secondary)]">
        Nobody wrote anything down for this one.
      </p>
    );
  } else {
    body = (
      <div className="mt-10 flex flex-col gap-12 lg:mt-14 lg:gap-[72px]">
        {parsed.sections.map((section, index) => (
          <ReleaseSection
            key={`${activeVersion}-${section.heading ?? 'intro'}-${index}`}
            section={section}
            firstMediaSrc={firstMediaSrc}
            failedMedia={failedMedia}
            onMediaError={handleMediaError}
          />
        ))}
      </div>
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={(event) => {
                returnFocusRef.current =
                  document.activeElement instanceof HTMLElement ? document.activeElement : null;
                event.preventDefault();
                scrollRef.current?.focus({ preventScroll: true });
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const active = document.activeElement;
                const focusIsFree =
                  !active ||
                  active === document.body ||
                  Boolean(contentRef.current?.contains(active));
                if (focusIsFree && returnFocusRef.current?.isConnected) {
                  returnFocusRef.current.focus({ preventScroll: true });
                }
                returnFocusRef.current = null;
              }}
            >
              <motion.div
                ref={contentRef}
                initial={{ opacity: 0, y: 14 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                }}
                exit={{
                  opacity: 0,
                  y: 14,
                  transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
                }}
                className="edge-x fixed inset-0 z-[84] bg-[var(--bg-canvas)] text-white outline-none [--whatsnew-bar:56px] lg:[--whatsnew-bar:76px]"
              >
                <header
                  className={cn(
                    'absolute top-0 right-[env(safe-area-inset-right)] left-[env(safe-area-inset-left)] z-20 flex h-[var(--whatsnew-bar)] items-center justify-end pr-2 pl-2 transition-colors duration-200 lg:pr-6 lg:pl-[22px]',
                    scrolled && 'bg-[var(--bg-canvas)] shadow-[0_1px_0_var(--hairline)]',
                  )}
                >
                  <Dialog.Close
                    aria-label="Close"
                    className="tactile-press inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
                  >
                    <X className="h-6 w-6" aria-hidden="true" />
                  </Dialog.Close>
                </header>

                <div
                  ref={scrollRef}
                  tabIndex={-1}
                  className="edge-b h-full overflow-x-hidden overflow-y-auto overscroll-contain pt-[var(--whatsnew-bar)] outline-none"
                >
                  <article className="w-full px-5 pt-2 pb-16 sm:px-8 lg:px-9 lg:pt-4">
                    <Dialog.Title className="font-display text-[32px] leading-[1.08] font-bold tracking-[-0.04em] text-white lg:text-[46px]">
                      New in {activeVersion}
                    </Dialog.Title>
                    {subtitle && (
                      <p className="mt-2.5 text-[15px] leading-relaxed text-[var(--ink-secondary)]">
                        {subtitle}
                      </p>
                    )}

                    {body}

                    <footer className="mt-16 border-t border-[var(--hairline)] pt-10 lg:mt-20">
                      {otherVersions.length > 0 && (
                        <>
                          <h2 className="text-[18px] leading-[1.3] font-semibold tracking-[-0.02em] text-white">
                            Other versions
                          </h2>
                          <ul className="mt-4 max-w-[760px] space-y-0.5">
                            {otherVersions.map(({ release, summary }) => (
                              <li key={release.version}>
                                <button
                                  type="button"
                                  onClick={() => handleSelectVersion(release.version)}
                                  className="-mx-3 flex min-h-[44px] w-[calc(100%+24px)] cursor-pointer items-baseline gap-6 rounded-[8px] px-3 py-2.5 text-left transition-colors hover:bg-white/[0.055] focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
                                >
                                  <span className="w-16 shrink-0 text-[14px] text-[var(--ink-secondary)] tabular-nums">
                                    {release.version}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-white">
                                    {summary}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                      <div className={otherVersions.length > 0 ? 'mt-5' : undefined}>
                        <a
                          href={`${REPO_URL}/releases`}
                          target="_blank"
                          rel="noreferrer"
                          aria-label="All versions on GitHub (opens in a new tab)"
                          className={cn(LINK_CLASS, 'inline-flex min-h-[40px] items-center text-[15px]')}
                        >
                          All versions on GitHub
                        </a>
                      </div>
                    </footer>
                  </article>
                </div>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

function ReleaseSection({
  section,
  firstMediaSrc,
  failedMedia,
  onMediaError,
}: {
  section: NoteSection;
  firstMediaSrc: string | null;
  failedMedia: ReadonlySet<string>;
  onMediaError: (src: string) => void;
}) {
  const visibleMedia = section.media.filter((item) => !failedMedia.has(item.src));
  const hasMedia = visibleMedia.length > 0;
  const isCompact = !hasMedia && section.kind === 'compact';

  const headingEl = section.heading ? (
    <h2
      className={
        isCompact
          ? 'text-[18px] leading-[1.3] font-semibold tracking-[-0.02em] text-white'
          : 'font-display text-[26px] leading-[1.16] font-bold tracking-[-0.03em] text-white'
      }
    >
      {section.heading}
    </h2>
  ) : null;

  const proseEl =
    section.blocks.length > 0 ? (
      <div className="space-y-4">
        {section.blocks.map((block, index) => (
          <NoteBlockView key={index} block={block} />
        ))}
      </div>
    ) : null;

  if (hasMedia) {
    const leftContent = (
      <div className="space-y-4">
        {headingEl}
        {proseEl}
      </div>
    );
    return (
      <section className="grid grid-cols-1 gap-y-6 lg:grid-cols-[minmax(0,min(400px,32vw))_minmax(0,1fr)] lg:items-start lg:gap-x-14">
        {visibleMedia.length >= 2 ? <Standing>{leftContent}</Standing> : leftContent}
        <div className="flex flex-col gap-6">
          {visibleMedia.map((item) => (
            <ReleaseMedia
              key={item.src}
              item={item}
              eager={item.src === firstMediaSrc}
              onError={() => onMediaError(item.src)}
            />
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="grid grid-cols-1 gap-y-3 lg:grid-cols-[minmax(0,min(400px,32vw))_minmax(0,1fr)] lg:items-start lg:gap-x-14">
      <div>{headingEl}</div>
      <div className="max-w-[640px]">{proseEl}</div>
    </section>
  );
}

/**
 * Stays in place while two or more pictures next to it scroll by. If the text is taller than the
 * viewport, it travels along until its bottom reaches the bottom of the screen.
 */
function Standing({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => node.style.setProperty('--standing-h', `${node.offsetHeight}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className="lg:sticky lg:top-[min(24px,calc(100dvh-var(--whatsnew-bar)-var(--standing-h,0px)-24px))] lg:self-start"
    >
      {children}
    </div>
  );
}

function ReleaseMedia({
  item,
  eager,
  onError,
}: {
  item: MediaItem;
  eager: boolean;
  onError: () => void;
}) {
  const [ratio, setRatio] = useState<number | null>(null);
  const style = {
    aspectRatio: ratio ? String(ratio) : '16 / 10',
  } as CSSProperties;

  if (item.kind === 'video') {
    return <ReleaseVideo item={item} onError={onError} />;
  }

  return (
    <div
      style={style}
      className="w-full max-w-[min(100%,calc((100dvh-180px)*1.6))] overflow-hidden rounded-[12px] bg-[var(--surface-group)] shadow-[0_0_0_1px_var(--hairline-strong)]"
    >
      <img
        src={item.src}
        alt={item.alt}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={(event) => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          if (naturalWidth > 0 && naturalHeight > 0) {
            setRatio(naturalWidth / naturalHeight);
          }
        }}
        onError={onError}
        className="block h-full w-full object-contain"
      />
    </div>
  );
}

function ReleaseVideo({ item, onError }: { item: MediaItem; onError: () => void }) {
  const reduceMotion = useReducedMotion();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || reduceMotion) return;
    if (typeof IntersectionObserver === 'undefined') {
      void video.play().catch(() => {});
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          void video.play().catch(() => {});
        } else {
          video.pause();
        }
      },
      { threshold: 0.25 },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [reduceMotion]);

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  return (
    <div
      style={{ aspectRatio: ratio ? String(ratio) : '16 / 10' }}
      className="relative w-full max-w-[min(100%,calc((100dvh-180px)*1.6))] overflow-hidden rounded-[12px] bg-[var(--surface-group)] shadow-[0_0_0_1px_var(--hairline-strong)]"
    >
      <video
        ref={videoRef}
        src={item.src}
        muted
        loop
        playsInline
        preload="metadata"
        aria-label={item.alt || undefined}
        onLoadedMetadata={(event) => {
          const { videoWidth, videoHeight } = event.currentTarget;
          if (videoWidth > 0 && videoHeight > 0) {
            setRatio(videoWidth / videoHeight);
          }
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={onError}
        className="block h-full w-full object-contain"
      />
      {reduceMotion && !playing && (
        <button
          type="button"
          onClick={handleTogglePlay}
          aria-label="Play video"
          className="tactile-press absolute inset-0 flex cursor-pointer items-center justify-center bg-black/35 text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none focus-visible:ring-inset"
        >
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-white text-black">
            <Play className="ml-0.5 h-5 w-5 fill-current" aria-hidden="true" />
          </span>
        </button>
      )}
    </div>
  );
}

function NoteBlockView({ block }: { block: NoteBlock }) {
  switch (block.type) {
    case 'subheading':
      return <h3 className="pt-1 text-[15px] font-semibold text-white">{block.text}</h3>;
    case 'paragraph':
      return (
        <p className="text-[15px] leading-relaxed text-[var(--ink-secondary)]">
          <InlineTokens tokens={block.tokens} />
        </p>
      );
    case 'list':
      return (
        <ul className="list-disc space-y-2.5 pl-5 text-[15px] leading-relaxed text-[var(--ink-secondary)] marker:text-[var(--ink-muted)]">
          {block.items.map((item, idx) => (
            <li key={idx}>
              <InlineTokens tokens={item} />
            </li>
          ))}
        </ul>
      );
    case 'code':
      return (
        <pre className="overflow-x-auto rounded-[10px] bg-[var(--surface-group)] p-4 font-mono text-[13px] leading-relaxed text-white shadow-[0_0_0_1px_var(--hairline)]">
          <code>{block.text}</code>
        </pre>
      );
    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[14px]">
            <thead>
              <tr className="border-b border-[var(--hairline-strong)]">
                {block.headers.map((cell, idx) => (
                  <th
                    key={idx}
                    className="py-2 pr-4 font-semibold text-white first:pl-0 last:pr-0"
                  >
                    <InlineTokens tokens={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="border-b border-[var(--hairline)] last:border-b-0">
                  {row.map((cell, cellIdx) => (
                    <td
                      key={cellIdx}
                      className="py-2.5 pr-4 text-[var(--ink-secondary)] tabular-nums first:pl-0 last:pr-0"
                    >
                      <InlineTokens tokens={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

function InlineTokens({ tokens }: { tokens: readonly InlineToken[] }) {
  return (
    <>
      {tokens.map((token, idx) => {
        switch (token.type) {
          case 'text':
            return <span key={idx}>{token.text}</span>;
          case 'bold':
            return (
              <strong key={idx} className="font-semibold text-white">
                {token.text}
              </strong>
            );
          case 'code':
            return (
              <code
                key={idx}
                className="rounded-[5px] bg-[var(--surface-raised)] px-1.5 py-0.5 font-mono text-[13px] text-white"
              >
                {token.text}
              </code>
            );
          case 'link':
            return (
              <a
                key={idx}
                href={token.href}
                target="_blank"
                rel="noreferrer"
                className={LINK_CLASS}
              >
                {token.text}
              </a>
            );
        }
      })}
    </>
  );
}
