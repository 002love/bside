import { useId, useState, type FormEvent } from 'react';
import { SettingsButton, SettingsHint, SettingsRow } from '@/components/settings/primitives';
import { TEXT_INPUT_CLASS, TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { usePassword } from '@/hooks/usePassword';
import { wordsOf } from '@/lib/noAnswer';
import { changePassword, lockDashboard, MIN_PASSWORD_LENGTH } from '@/lib/passwordApi';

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
      <label htmlFor={id} className="mb-1.5 block text-[14px] text-[var(--ink-secondary)]">
        {label}
      </label>
      <input
        id={id}
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        className={TEXT_INPUT_CLASS}
      />
    </div>
  );
}

/** Rows to set, change or remove the password. None in the desktop app, which has no password. */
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
      setProblem(wordsOf(err, 'That did not work. Try again.'));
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
    <>
      <SettingsRow
        label="Password"
        control={
          form === 'closed' && (
            <span className="flex items-center gap-4">
              {status.enabled && (
                <button type="button" onClick={() => openForm('remove')} className={TEXT_LINK_CLASS}>
                  Remove
                </button>
              )}
              <SettingsButton onClick={() => openForm('change')}>
                {status.enabled ? 'Change' : 'Set password'}
              </SettingsButton>
            </span>
          )
        }
      >
        {form === 'closed' ? (
          !status.enabled && (
            <SettingsHint>
              Without one, everyone who can open this address can control your Spotify.
            </SettingsHint>
          )
        ) : (
          <form onSubmit={handleSubmit} className="max-w-[380px] space-y-3.5">
            <input type="text" name="username" autoComplete="username" value="bside" readOnly hidden />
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
            {form === 'change' && status.enabled && (
              <SettingsHint>A new password signs out every other browser.</SettingsHint>
            )}
            <div className="flex items-center gap-4 pt-0.5">
              <SettingsButton
                type="submit"
                variant={form === 'remove' ? 'danger' : 'default'}
                disabled={busy || (status.enabled && !current) || (form === 'change' && !next)}
              >
                {form === 'remove' ? 'Remove password' : 'Save password'}
              </SettingsButton>
              <button
                type="button"
                disabled={busy}
                onClick={() => openForm('closed')}
                className={TEXT_LINK_CLASS}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {problem && (
          <SettingsHint tone="danger" className="mt-3">
            {problem}
          </SettingsHint>
        )}
      </SettingsRow>
      {status.enabled && (
        <SettingsRow
          label="This browser"
          control={
            <SettingsButton disabled={busy} onClick={() => void run(lockDashboard)}>
              Lock
            </SettingsButton>
          }
        />
      )}
    </>
  );
}
