import { useId, useState, type FormEvent } from 'react';
import { Loader2, Lock } from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/primitives';
import { TEXT_INPUT_CLASS, useSettingsSave } from '@/components/settings/shared';
import { usePassword } from '@/hooks/usePassword';
import { changePassword, lockDashboard, MIN_PASSWORD_LENGTH } from '@/lib/passwordApi';
import { cn } from '@/lib/utils';

type Form = 'closed' | 'change' | 'remove';

function Field({
  label,
  autoComplete,
  value,
  onChange,
}: {
  label: string;
  autoComplete: 'current-password' | 'new-password';
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[12.5px] text-[var(--ink-body)]">
        {label}
      </label>
      <input
        id={id}
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        className={cn(TEXT_INPUT_CLASS, 'h-9 font-sans text-[13px] sm:w-full')}
      />
    </div>
  );
}

/** Set, change or remove the password of this bside. Nothing in the desktop app, which has none. */
export function PasswordSettings() {
  const { status, refresh } = usePassword();
  const { track } = useSettingsSave();
  const [form, setForm] = useState<Form>('closed');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (!status.available) return null;

  const openForm = (target: Form) => {
    setForm(target);
    setCurrent('');
    setNext('');
    setProblem(null);
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    const saved = action().then(refresh);
    track(
      saved.then(
        () => true,
        () => false,
      ),
    );
    try {
      await saved;
      openForm('closed');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (form === 'change' && [...next].length < MIN_PASSWORD_LENGTH) {
      setProblem(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    void run(() => changePassword(current, form === 'remove' ? null : next));
  };

  return (
    <SettingsSection title="Password">
      <SettingsGroup>
        <SettingsRow
          label="Password for this bside"
          description={
            status.enabled
              ? 'Every browser has to enter it once. A new password signs out all the others.'
              : 'Without one, everyone who can open this address can control your Spotify.'
          }
          control={
            form === 'closed' && (
              <div className="flex items-center gap-1.5">
                {status.enabled && (
                  <SettingsButton variant="ghost" onClick={() => openForm('remove')}>
                    Remove
                  </SettingsButton>
                )}
                <SettingsButton onClick={() => openForm('change')}>
                  {status.enabled ? 'Change' : 'Set password'}
                </SettingsButton>
              </div>
            )
          }
        >
          {form !== 'closed' && (
            <form onSubmit={handleSubmit} className="max-w-[360px] space-y-3">
              <input
                type="text"
                name="username"
                autoComplete="username"
                value="bside"
                readOnly
                hidden
              />
              {status.enabled && (
                <Field
                  label="Current password"
                  autoComplete="current-password"
                  value={current}
                  onChange={setCurrent}
                />
              )}
              {form === 'change' && (
                <Field
                  label={`New password, at least ${MIN_PASSWORD_LENGTH} characters`}
                  autoComplete="new-password"
                  value={next}
                  onChange={setNext}
                />
              )}
              <div className="flex gap-1.5 pt-0.5">
                <SettingsButton
                  type="submit"
                  variant={form === 'remove' ? 'danger' : 'default'}
                  disabled={busy || (status.enabled && !current) || (form === 'change' && !next)}
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {form === 'remove' ? 'Remove password' : 'Save password'}
                </SettingsButton>
                <SettingsButton variant="ghost" disabled={busy} onClick={() => openForm('closed')}>
                  Cancel
                </SettingsButton>
              </div>
            </form>
          )}
        </SettingsRow>
        {status.enabled && (
          <SettingsRow
            label="Lock this browser"
            description="Asks for the password again here. Other browsers stay signed in."
            control={
              <SettingsButton disabled={busy} onClick={() => void run(lockDashboard)}>
                <Lock className="h-3.5 w-3.5 text-[var(--ink-body)]" />
                Lock
              </SettingsButton>
            }
          />
        )}
      </SettingsGroup>
      {problem && <SettingsNotice tone="danger">{problem}</SettingsNotice>}
    </SettingsSection>
  );
}
