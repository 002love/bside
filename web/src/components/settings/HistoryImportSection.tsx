import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Upload } from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHint,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/primitives';
import { usePublicDemo } from '@/hooks/usePublicDemo';
import {
  startHistoryImport,
  useHistoryImportState,
  type ExtendedImportReport,
} from '@/lib/historyImportApi';
import { isSameMachine } from '@/lib/onboarding';
import { bsideHostname } from '@/lib/server';
import { cn } from '@/lib/utils';

function formatCount(n: number): string {
  return n.toLocaleString();
}

function summaryHeadline(report: ExtendedImportReport): string {
  const fileLabel =
    report.files_processed === 1 ? '1 file' : `${formatCount(report.files_processed)} files`;
  if (report.imported > 0) {
    const playLabel =
      report.imported === 1 ? '1 play added' : `${formatCount(report.imported)} plays added`;
    return `${playLabel} from ${fileLabel}.`;
  }
  if (report.skipped_duplicates > 0) {
    return `No new plays to add — all ${formatCount(report.skipped_duplicates)} matching plays are already in bside.`;
  }
  return `No qualifying track plays found in ${fileLabel}.`;
}

/** Local/server import for Spotify Extended Streaming History `.zip` archives and `.json` files. */
export function HistoryImportSection() {
  const publicDemo = usePublicDemo();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const { phase, activeLabel, report, error } = useHistoryImportState();

  // Never render upload controls in public demo mode.
  if (publicDemo !== false) return null;

  const busy = phase === 'importing';
  const host = bsideHostname();
  const onThisMachine = isSameMachine(host);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    // Clear so re-selecting the same file later still triggers onChange.
    event.target.value = '';
    void startHistoryImport(files);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!busy && !dragging) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const files = Array.from(event.dataTransfer.files);
    void startHistoryImport(files);
  };

  return (
    <div className="mt-9">
      <SettingsSection title="Listening history">
        <SettingsHint className="mb-3">
          {onThisMachine
            ? 'Import your Spotify Extended Streaming History (.zip or .json). Files are processed locally on this computer; existing plays are kept and duplicates are skipped.'
            : `Import your Spotify Extended Streaming History (.zip or .json). Files are sent directly to your bside server at ${host}; existing plays are kept and duplicates are skipped.`}
        </SettingsHint>
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn('transition-colors', dragging && 'bg-white/[0.04]')}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".json,.zip,application/json,application/zip"
            multiple
            aria-label="Choose Spotify Extended Streaming History files"
            className="hidden"
            onChange={handleFileChange}
          />
          <SettingsGroup>
            <SettingsRow
              stack
              label="Import Spotify history"
              description={
                <span className="break-words tabular-nums">
                  {busy
                    ? `Importing ${activeLabel}…`
                    : dragging
                      ? 'Drop .zip or .json files to import'
                      : 'Supports Streaming_History_Audio JSON files, endsong JSON files, or the full .zip'}
                </span>
              }
              control={
                <SettingsButton
                  disabled={busy}
                  onClick={() => inputRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  {busy ? 'Importing…' : report ? 'Import more' : 'Choose files'}
                </SettingsButton>
              }
            >
              {error && <SettingsHint tone="danger">{error}</SettingsHint>}

              <div aria-live="polite" className="empty:hidden">
                {busy && (
                  <p className="text-[13.5px] text-[var(--ink-secondary)] break-words tabular-nums">
                    Reading and importing {activeLabel}…
                  </p>
                )}

                {report && (
                  <div className="space-y-2.5 pt-1">
                    <p className="text-[14px] font-medium text-white tabular-nums">
                      {summaryHeadline(report)}
                    </p>
                    <dl className="grid grid-cols-2 gap-x-8 gap-y-2 border-t border-[var(--hairline)] pt-2.5 text-[13.5px] sm:grid-cols-4">
                      <div>
                        <dt className="text-[var(--ink-secondary)]">Added</dt>
                        <dd className="font-medium text-white tabular-nums">
                          {formatCount(report.imported)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--ink-secondary)]">Already in bside</dt>
                        <dd className="font-medium text-white tabular-nums">
                          {formatCount(report.skipped_duplicates)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--ink-secondary)]">Under 30s</dt>
                        <dd className="font-medium text-[var(--ink-secondary)] tabular-nums">
                          {formatCount(report.skipped_short)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--ink-secondary)]">Non-music</dt>
                        <dd className="font-medium text-[var(--ink-secondary)] tabular-nums">
                          {formatCount(report.skipped_non_track)}
                        </dd>
                      </div>
                    </dl>
                    {report.skipped_invalid > 0 && (
                      <p className="text-[13px] text-[var(--ink-muted)] tabular-nums">
                        {formatCount(report.skipped_invalid)} malformed or undated{' '}
                        {report.skipped_invalid === 1 ? 'entry' : 'entries'} skipped.
                      </p>
                    )}
                    {report.errors.length > 0 && (
                      <div className="space-y-1 pt-0.5">
                        {report.errors.map((msg, idx) => (
                          <SettingsHint key={`${idx}-${msg}`} tone="warning">
                            {msg}
                          </SettingsHint>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </SettingsRow>
          </SettingsGroup>
        </div>
      </SettingsSection>
    </div>
  );
}
