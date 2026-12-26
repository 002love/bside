import type { ReactNode } from 'react';
import { CircleArrowUp, Newspaper, X } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useUpdates } from '@/hooks/useUpdates';
import { installPercent } from '@/lib/updatesApi';
import { cn } from '@/lib/utils';
import type { UpdateStatus } from '@/types/updates';

const CONTROL_CLASS =
  'tactile-press inline-flex shrink-0 cursor-pointer items-center justify-center rounded-[8px] hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';

function noticeText({ latest, install }: UpdateStatus): string {
  switch (install.phase) {
    case 'idle':
      return `${latest} is out`;
    case 'downloading':
      return `Updating to ${latest}`;
    case 'installing':
      return 'Restarting';
    case 'failed':
      return 'Update failed';
  }
}

/**
 * One quiet line about a new version (until installed or hidden), or after an update about what is
 * new (until opened, hidden, or seven days old). A newer version always wins. In the strip and in
 * the row above the pages it is an icon.
 */
export function UpdateNotice({
  layout,
  onOpenAbout,
  onOpenNotes,
}: {
  layout: 'sidebar' | 'strip' | 'row' | 'bar';
  /** Opens the page in settings with the command to run. */
  onOpenAbout: () => void;
  /** Opens the full-window release notes page directly. */
  onOpenNotes?: (version: string) => void;
}) {
  const { status, quietNotesVersion, install, dismiss, markNotesSeen } = useUpdates();
  const shown = status?.available && !status.dismissed ? status : null;
  const notesVersion = !shown && onOpenNotes ? quietNotesVersion : null;
  const phase = shown?.install.phase;
  const isInstalling = phase === 'downloading' || phase === 'installing';
  const error = shown?.install.phase === 'failed' ? shown.install.error : null;

  if (layout === 'strip' || layout === 'row') {
    const side = layout === 'strip' ? 'right' : 'bottom';
    if (shown) return <IconNotice status={shown} side={side} onOpenAbout={onOpenAbout} />;
    if (notesVersion && onOpenNotes) {
      return (
        <NotesIconNotice
          version={notesVersion}
          side={side}
          onOpen={() => onOpenNotes(notesVersion)}
        />
      );
    }
    return null;
  }

  const isSidebar = layout === 'sidebar';
  const controlClass = cn(CONTROL_CLASS, isSidebar ? 'h-8' : 'h-10');

  if (!shown && notesVersion && onOpenNotes) {
    return (
      <div
        className={cn(
          'animate-fade-up flex min-w-0 shrink-0 items-center text-[13px] text-[var(--ink-secondary)]',
          isSidebar && 'px-2.5 pb-1.5',
        )}
      >
        <span role="status" className="sr-only">
          bside was updated to {notesVersion}
        </span>
        <button
          type="button"
          onClick={() => onOpenNotes(notesVersion)}
          aria-haspopup="dialog"
          className={cn(
            controlClass,
            'min-w-0 truncate px-2.5 text-left text-[13px] text-[var(--ink-secondary)] hover:text-white',
            isSidebar && 'flex-1 justify-start',
          )}
        >
          New in {notesVersion}
        </button>
        <button
          type="button"
          onClick={() => void markNotesSeen()}
          aria-label="Hide"
          title="Hide"
          className={cn(
            controlClass,
            'text-[var(--ink-muted)] hover:text-white',
            isSidebar ? 'w-7' : 'w-10',
          )}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    );
  }

  const actionClass = cn(controlClass, 'px-2 text-[13px] font-medium text-white');

  let action: ReactNode = null;
  if (shown && isInstalling) {
    action = (
      <span className="shrink-0 px-2 text-[13px] text-[var(--ink-secondary)] tabular-nums">
        {installPercent(shown.install)}
      </span>
    );
  } else if (shown?.method === 'app') {
    action = (
      <button type="button" onClick={() => void install()} className={actionClass}>
        {phase === 'failed' ? 'Try again' : 'Update'}
      </button>
    );
  } else if (shown?.method === 'command') {
    action = (
      <button
        type="button"
        onClick={onOpenAbout}
        aria-haspopup="dialog"
        aria-label="See how to update"
        className={actionClass}
      >
        See how
      </button>
    );
  } else if (shown?.notes_url) {
    action = (
      <a
        href={shown.notes_url}
        target="_blank"
        rel="noreferrer"
        aria-label="Download (opens in a new tab)"
        className={actionClass}
      >
        Download
      </a>
    );
  }

  return (
    <div
      className={cn(
        'flex min-w-0 shrink-0 items-center text-[13px] text-[var(--ink-secondary)]',
        shown && 'animate-fade-up',
        isSidebar && 'flex-wrap px-2.5',
        isSidebar && shown && (error ? 'pb-2.5' : 'pb-1.5'),
      )}
    >
      {/* Always there, so that screen readers notice when the text appears. The percentage stays
          outside: they would read out every step. */}
      <div role="status" className={cn(isSidebar ? 'min-w-0 flex-1 truncate pl-2.5' : 'shrink-0')}>
        {phase === 'idle' && <span className="sr-only">bside </span>}
        {shown && noticeText(shown)}
      </div>
      <div
        role="status"
        title={error ?? undefined}
        className={cn(
          'text-[12px]',
          isSidebar
            ? 'order-last line-clamp-3 basis-full px-2.5 leading-snug break-words'
            : 'min-w-0 truncate pl-2',
        )}
      >
        {error}
      </div>
      {action}
      {shown && !isInstalling && (
        <button
          type="button"
          onClick={() => void dismiss()}
          aria-label="Hide until the next version"
          title="Hide until the next version"
          className={cn(
            controlClass,
            'text-[var(--ink-muted)] hover:text-white',
            isSidebar ? 'w-7' : 'w-10',
          )}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** The settings it opens say what to do. */
function IconNotice({
  status,
  side,
  onOpenAbout,
}: {
  status: UpdateStatus;
  side: 'right' | 'bottom';
  onOpenAbout: () => void;
}) {
  const text = status.install.phase === 'idle' ? `bside ${noticeText(status)}` : noticeText(status);
  const percent = installPercent(status.install);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onOpenAbout}
          aria-haspopup="dialog"
          aria-label={text}
          className="tactile-press-icon inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
        >
          {percent ? (
            <span className="text-[12px] tabular-nums">{percent}</span>
          ) : (
            <CircleArrowUp aria-hidden="true" className="h-5 w-5" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side={side} className="text-[13px]">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/** Opens the release notes page directly from the strip or top row. */
function NotesIconNotice({
  version,
  side,
  onOpen,
}: {
  version: string;
  side: 'right' | 'bottom';
  onOpen: () => void;
}) {
  const label = `New in ${version}`;
  return (
    <>
      <span role="status" className="sr-only">
        bside was updated to {version}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onOpen}
            aria-haspopup="dialog"
            aria-label={label}
            className="tactile-press-icon inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
          >
            <Newspaper aria-hidden="true" className="h-5 w-5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side={side} className="text-[13px]">
          {label}
        </TooltipContent>
      </Tooltip>
    </>
  );
}
