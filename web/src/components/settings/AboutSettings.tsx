import { ExternalLink } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import {
  Kbd,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/primitives';
import { settingsButtonClass } from '@/components/settings/shared';
import { UpdateSettings } from '@/components/settings/UpdateSettings';
import { REPO_URL } from '@/lib/project';
import { currentSettingsShortcutLabel } from '@/lib/settingsUi';

const LINKS = [
  {
    label: 'Release notes',
    description: "What's new in each version.",
    href: `${REPO_URL}/releases`,
  },
  {
    label: 'Report a problem',
    description: 'Open an issue on GitHub.',
    href: `${REPO_URL}/issues`,
  },
  {
    label: 'Source code',
    description: 'github.com/002love/bside',
    href: REPO_URL,
  },
] as const;

export function AboutSettings() {
  const settingsKeys = currentSettingsShortcutLabel().split(' ');

  return (
    <div className="space-y-8">
      <div className="flex items-center gap-4 px-1">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[16px] bg-[var(--surface-group)] shadow-[inset_0_0_0_1px_var(--hairline-strong),0_8px_24px_-8px_rgba(232,139,90,0.35)]">
          <BrandMark size={32} animated />
        </div>
        <div className="min-w-0">
          <div className="font-display text-[20px] font-bold text-white">bside</div>
          <div className="mt-0.5 text-[13px] text-[var(--ink-body)]">
            Version <span className="font-mono text-[12.5px] text-white">{__APP_VERSION__}</span>
          </div>
        </div>
      </div>

      <UpdateSettings />

      <SettingsSection title="Keyboard shortcuts">
        <SettingsGroup>
          <SettingsRow
            label="Open settings"
            control={
              <span className="flex items-center gap-1">
                {settingsKeys.map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </span>
            }
          />
          <SettingsRow label="Show or hide filters" control={<Kbd>F</Kbd>} />
          <SettingsRow label="Close a dialog or panel" control={<Kbd>Esc</Kbd>} />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Links">
        <SettingsGroup>
          {LINKS.map((link) => (
            <SettingsRow
              key={link.href}
              label={link.label}
              description={link.description}
              control={
                <a
                  href={link.href}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`${link.label} (opens in a new tab)`}
                  className={settingsButtonClass('ghost', 'w-8 px-0')}
                >
                  <ExternalLink className="h-4 w-4" />
                </a>
              }
            />
          ))}
        </SettingsGroup>
      </SettingsSection>
    </div>
  );
}
