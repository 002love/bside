import { useEffect, useState, type ReactNode } from 'react';
import { CopyButton } from '@/components/settings/CopyButton';
import { DiscordRow } from '@/components/settings/DiscordRow';
import { HomeScreenRow } from '@/components/settings/HomeScreenRow';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHint,
  SettingsRow,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import {
  TEXT_LINK_CLASS,
  settingsButtonClass,
  useSettingsSave,
} from '@/components/settings/shared';
import { StageRecord } from '@/components/settings/StageRecord';
import { StorageRows } from '@/components/settings/StorageRows';
import { useAutostart } from '@/hooks/useAutostart';
import { useEmbedSettings } from '@/hooks/useEmbedSettings';
import { useUpdates } from '@/hooks/useUpdates';
import { REPO_URL } from '@/lib/project';
import { searchShortcutLabel } from '@/components/shell/searchShortcut';
import { currentSettingsShortcutLabel } from '@/lib/settingsUi';
import { installPercent } from '@/lib/updatesApi';
import { formatRelativeTime } from '@/lib/utils';
import type { UpdateStatus } from '@/types/updates';

const BIG_BUTTON_CLASS = 'h-12 px-6 text-[16px] max-sm:h-12';

function ExternalTextLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={`${children} (opens in a new tab)`}
      className={TEXT_LINK_CLASS}
    >
      {children}
    </a>
  );
}

/** This bside: its version, the way to a newer one, and what does not belong to any other page. */
export function AboutSettings({
  onOpenNotes,
}: {
  onOpenNotes?: (version: string) => void;
}) {
  const { status, refresh, update } = useUpdates();
  const { track } = useSettingsSave();
  const version = status?.current ?? __APP_VERSION__;

  // The app itself asks only rarely, and the server may have looked since.
  useEffect(() => void refresh(), [refresh]);

  const phase = status?.install.phase;
  const progress =
    status?.install.phase === 'downloading' ? (status.install.progress ?? 0) : null;
  let title = `bside ${version}`;
  if (phase === 'installing') title = 'Restarting';
  else if (phase === 'downloading') title = `Getting ${status?.latest}`;
  else if (status?.available) title = `${status.latest} is out`;

  return (
    <SettingsScene
      title={<span role="status">{title}</span>}
      stageFirst
      lead={
        status &&
        !status.check_locked && <NewVersion status={status} onOpenNotes={onOpenNotes} />
      }
      stage={
        <div className="overflow-clip max-lg:relative max-lg:h-[230px] lg:absolute lg:inset-0">
          <StageRecord
            progress={progress}
            color="var(--accent-ember)"
            spinning={phase === 'installing'}
            className="absolute top-1/2 h-[max(108vh,860px)] -translate-y-1/2 max-lg:left-1/2 max-lg:h-[440px] max-lg:-translate-x-1/2 lg:left-[13%]"
            label={
              <span className="absolute inset-0 bg-[var(--accent-ember)] font-semibold text-[var(--ink-on-accent)]">
                <span className="absolute inset-x-0 top-[15%] text-center text-[26px] leading-none font-bold tracking-[-0.05em] lg:text-[38px]">
                  bside
                </span>
                <span className="absolute top-1/2 left-[13%] -translate-y-1/2 text-[12px] lg:text-[17px]">
                  Side B
                </span>
                <span className="absolute top-1/2 right-[13%] -translate-y-1/2 text-[12px] lg:text-[17px]">
                  33⅓
                </span>
                <span className="absolute inset-x-0 bottom-[15%] text-center text-[20px] leading-none font-bold tracking-[-0.03em] lg:text-[30px]">
                  {status?.available ? status.latest : version}
                </span>
              </span>
            }
          />
        </div>
      }
    >
      <SettingsGroup>
        <HomeScreenRow />
        {status && !status.check_locked && (
          <SettingsSwitchRow
            label="Look for new versions automatically"
            checked={status.check_enabled}
            onCheckedChange={(check_enabled) => track(update({ check_enabled }))}
          />
        )}
        <AutostartRow />
        <DiscordRow />
        <AccessTokenRow />
        {/* Phones have no keys to press. */}
        <div className="pointer-coarse:hidden">
          <SettingsRow
            label="Shortcuts"
            control={
              <span className="flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-[var(--ink-secondary)]">
                {[
                  ['Space', 'pause'],
                  [searchShortcutLabel(), 'command palette'],
                  ['L', 'lyrics'],
                  ['Shift F', 'fullscreen'],
                  ['T', 'text only, in fullscreen'],
                  ['+ −', 'size of the lyrics'],
                  ['F', 'filters'],
                  [currentSettingsShortcutLabel(), 'settings'],
                  ['Esc', 'close'],
                ].map(([keys, does]) => (
                  <span key={does}>
                    <kbd className="font-sans text-white">{keys}</kbd> {does}
                  </span>
                ))}
              </span>
            }
          />
        </div>
      </SettingsGroup>
      <StorageRows />
      <div className="mt-5 flex flex-wrap gap-x-7 gap-y-4">
        <ExternalTextLink href={`${REPO_URL}/issues`}>Report a problem</ExternalTextLink>
        <ExternalTextLink href={REPO_URL}>Source code</ExternalTextLink>
      </div>
    </SettingsScene>
  );
}

/** What there is to do about a newer version, or that there is none. */
function NewVersion({
  status,
  onOpenNotes,
}: {
  status: UpdateStatus;
  onOpenNotes?: (version: string) => void;
}) {
  const { install } = useUpdates();
  const { method, command, latest, current, available, notes_url } = status;
  const { phase } = status.install;
  const notesVersion = available && latest ? latest : current;
  const notes = onOpenNotes ? (
    <button
      type="button"
      onClick={() => onOpenNotes(notesVersion)}
      aria-haspopup="dialog"
      className={TEXT_LINK_CLASS}
    >
      Everything new
    </button>
  ) : (
    notes_url && <ExternalTextLink href={notes_url}>Everything new</ExternalTextLink>
  );

  let content: ReactNode;
  if (phase === 'downloading') {
    content = (
      <SettingsHint className="text-[16px]">
        {installPercent(status.install) ?? 'Downloading'}. bside restarts when it is done.
      </SettingsHint>
    );
  } else if (phase === 'installing') {
    content = <SettingsHint className="text-[16px]">bside is back in a moment.</SettingsHint>;
  } else if (!available) {
    content = <UpToDate status={status} notes={onOpenNotes ? notes : latest === current && notes} />;
  } else if (method === 'command' && command) {
    content = (
      <>
        <SettingsHint className="text-[16px]">
          You have {current}. Run this on the computer bside runs on:
        </SettingsHint>
        <code className="mt-3 block font-mono text-[14px] break-words text-white select-all">
          {command}
        </code>
        <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-4">
          <CopyButton text={command} label="Copy" />
          {notes}
        </div>
      </>
    );
  } else {
    content = (
      <>
        {phase === 'failed' && (
          <SettingsHint tone="danger" className="mb-4 break-words">
            That did not work. {status.install.phase === 'failed' && status.install.error}
          </SettingsHint>
        )}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
          {method === 'app' ? (
            <SettingsButton
              variant="accent"
              className={BIG_BUTTON_CLASS}
              onClick={() => void install()}
            >
              {phase === 'failed' ? 'Try again' : `Update from ${current}`}
            </SettingsButton>
          ) : (
            notes_url && (
              <a
                href={notes_url}
                target="_blank"
                rel="noreferrer"
                aria-label="Download (opens in a new tab)"
                className={settingsButtonClass('accent', BIG_BUTTON_CLASS)}
              >
                Download
              </a>
            )
          )}
          {notes}
        </div>
      </>
    );
  }
  return <div className="mb-9">{content}</div>;
}

function UpToDate({ status, notes }: { status: UpdateStatus; notes: ReactNode }) {
  const { check } = useUpdates();
  const [isLooking, setIsLooking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const handleLook = async () => {
    setIsLooking(true);
    setProblem(await check());
    setIsLooking(false);
  };

  return (
    <>
      <p role="status" className="text-[16px] leading-relaxed text-[var(--ink-secondary)]">
        {isLooking
          ? 'Looking for a newer one'
          : status.checked_at_ms
            ? `The newest there is. Looked ${formatRelativeTime(status.checked_at_ms).toLowerCase()}.`
            : 'Not looked for a newer one yet.'}
      </p>
      {problem && !isLooking && (
        <SettingsHint tone="danger" className="mt-1.5">
          {problem}
        </SettingsHint>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-4">
        <SettingsButton disabled={isLooking} onClick={() => void handleLook()}>
          Look now
        </SettingsButton>
        {notes}
      </div>
    </>
  );
}

/** In the desktop app: whether it is there again after a restart of the computer. */
function AutostartRow() {
  const { status, change } = useAutostart();
  const { track } = useSettingsSave();
  if (!status?.available) return null;
  return (
    <SettingsSwitchRow
      label="Start bside with your computer"
      description="Without a window, so it doesn’t miss what your friends play"
      checked={status.enabled}
      onCheckedChange={(enabled) => track(change(enabled))}
    />
  );
}

/** The key other programs use to control this bside. */
function AccessTokenRow() {
  const { data, error, pendingTokenAction, revealedToken, generateToken, revokeToken } =
    useEmbedSettings(true);
  const { track } = useSettingsSave();
  const busy = pendingTokenAction !== null;

  let control: ReactNode = null;
  if (data?.api_token_source === 'env_or_cli') {
    control = (
      <span className="text-[14px] text-[var(--ink-secondary)]">Set when bside was started</span>
    );
  } else if (data) {
    control = (
      <span className="flex items-center gap-4">
        {data.api_token_configured && (
          <button
            type="button"
            disabled={busy}
            onClick={() => track(revokeToken())}
            className={TEXT_LINK_CLASS}
          >
            Remove
          </button>
        )}
        <SettingsButton disabled={busy} onClick={() => track(generateToken())}>
          {data.api_token_configured ? 'New token' : 'Make a token'}
        </SettingsButton>
      </span>
    );
  }

  return (
    <SettingsRow label="Access for other apps" control={control}>
      {revealedToken ? (
        <>
          <SettingsHint>Copy it now, it is not shown again. It opens everything, like a password.</SettingsHint>
          <code className="mt-2 block font-mono text-[13px] break-all text-white select-all">
            {revealedToken}
          </code>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <CopyButton text={revealedToken} label="Copy token" />
          </div>
        </>
      ) : (
        data?.api_token_source === 'settings' && (
          <SettingsHint>
            In use: <span className="font-mono text-[13px]">{data.api_token_preview}</span>
          </SettingsHint>
        )
      )}
      {error && <SettingsHint tone="danger">{error.message}</SettingsHint>}
    </SettingsRow>
  );
}
