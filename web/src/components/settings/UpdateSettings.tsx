import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, Loader2 } from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { settingsButtonClass, useSettingsSave } from '@/components/settings/shared';
import { useUpdates } from '@/hooks/useUpdates';
import { installPercent } from '@/lib/updatesApi';
import { formatRelativeTime } from '@/lib/utils';
import type { UpdateStatus } from '@/types/updates';

const COPIED_MS = 1800;
/** A link inside a line of text, with room for a thumb around it. */
const LINK_CLASS =
  "font-medium text-white underline decoration-white/30 underline-offset-[3px] hover:decoration-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 max-sm:relative max-sm:after:absolute max-sm:after:-inset-x-2 max-sm:after:-inset-y-3 max-sm:after:content-['']";

/**
 * Everything about new versions: which one is out, how to get it, and the daily look on GitHub.
 * Shows nothing when this bside never looks.
 */
export function UpdateSettings() {
  const { status, refresh, update, check, install } = useUpdates();
  const { track } = useSettingsSave();
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<{ error: string | null } | null>(null);

  // The app itself asks only rarely, and the server may have looked since.
  useEffect(() => void refresh(), [refresh]);

  if (!status || status.check_locked) return null;

  const isInstalling =
    status.install.phase === 'downloading' || status.install.phase === 'installing';

  const handleCheck = async () => {
    setChecking(true);
    setCheckResult(null);
    const error = await check();
    setCheckResult({ error });
    setChecking(false);
  };

  return (
    <SettingsSection title="Updates">
      <SettingsGroup>
        <VersionRow status={status} onInstall={() => void install()} />
        <SettingsRow
          label={
            status.checked_at_ms
              ? `Last looked ${formatRelativeTime(status.checked_at_ms).toLowerCase()}`
              : 'Not looked yet'
          }
          description={
            <span role="status">
              {checkResult?.error ? (
                <span className="text-[var(--danger)]">{checkResult.error}</span>
              ) : (
                checkResult && (status.available ? `${status.latest} is out` : 'Nothing newer is out')
              )}
            </span>
          }
          control={
            <SettingsButton
              disabled={checking || isInstalling}
              onClick={() => void handleCheck()}
              className="min-w-[96px] max-sm:h-10"
            >
              {checking ? (
                <Loader2 aria-label="Looking" className="h-3.5 w-3.5 animate-spin" />
              ) : (
                'Check now'
              )}
            </SettingsButton>
          }
        />
        <SettingsSwitchRow
          label="Look for new versions"
          description="bside asks GitHub once a day and sends nothing about your listening."
          checked={status.check_enabled}
          onCheckedChange={(checked) => track(update({ check_enabled: checked }))}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}

/** Which version is out and the way to get it, or that there is nothing to do. */
function VersionRow({ status, onInstall }: { status: UpdateStatus; onInstall: () => void }) {
  const { current, latest, available, notes_url, method, command, install } = status;
  const notes = notes_url && (
    <a
      href={notes_url}
      target="_blank"
      rel="noreferrer"
      aria-label="What's new (opens in a new tab)"
      className={LINK_CLASS}
    >
      What&apos;s new
    </a>
  );

  let label: string;
  let description: ReactNode;
  let control: ReactNode = null;
  let details: ReactNode = null;
  if (!available) {
    label = latest ? 'bside is up to date' : `You have bside ${current}`;
    description = latest === current && notes;
  } else if (install.phase === 'downloading') {
    label = `Updating to ${latest}`;
    description = 'bside restarts when it is done.';
    control = (
      <span className="text-[13px] text-[var(--ink-body)] tabular-nums">
        {installPercent(install)}
      </span>
    );
  } else if (install.phase === 'installing') {
    label = 'Restarting';
    description = 'bside is back in a moment.';
  } else {
    label = `bside ${latest} is out`;
    description = (
      <>
        You have {current}. {notes}
      </>
    );
    if (install.phase === 'failed') {
      details = (
        <p role="status" className="text-[12.5px] leading-snug break-words text-[var(--danger)]">
          Update failed. {install.error}
        </p>
      );
    } else if (method === 'command' && command) {
      details = <CommandToRun command={command} />;
    }
    if (method === 'app') {
      control = (
        <SettingsButton onClick={onInstall} className="min-w-[96px] max-sm:h-10">
          {install.phase === 'failed' ? 'Try again' : 'Update'}
        </SettingsButton>
      );
    } else if (method === 'download' && notes_url) {
      control = (
        <a
          href={notes_url}
          target="_blank"
          rel="noreferrer"
          aria-label="Download (opens in a new tab)"
          className={settingsButtonClass('default', 'min-w-[96px] max-sm:h-10')}
        >
          Download
        </a>
      );
    }
  }

  return (
    <SettingsRow
      label={<span role="status">{label}</span>}
      description={description}
      control={control}
    >
      {details}
    </SettingsRow>
  );
}

function CommandToRun({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <>
      <p className="text-[12.5px] leading-snug text-[var(--ink-body)]">
        To update, run this in a terminal on the computer bside runs on:
      </p>
      <div className="mt-1.5 flex items-center justify-between gap-6">
        <code className="min-w-0 font-mono text-[13px] break-words text-white select-all">
          {command}
        </code>
        {/* Browsers only offer the clipboard on https and localhost. */}
        {navigator.clipboard && (
          <SettingsButton
            onClick={() => {
              navigator.clipboard.writeText(command).then(
                () => setCopied(true),
                () => undefined,
              );
            }}
            className="min-w-[96px] shrink-0 max-sm:h-10"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-[var(--accent-sage)]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copied ? 'Copied' : 'Copy'}
          </SettingsButton>
        )}
      </div>
    </>
  );
}
