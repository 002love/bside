import { useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Lead,
  PrimaryButton,
  Problem,
  Step,
  TEXT_BUTTON_CLASS,
} from '@/components/onboarding/steps';
import { PasswordInput } from '@/components/password/PasswordInput';
import { wordsOf } from '@/lib/noAnswer';
import { changePassword, MIN_PASSWORD_LENGTH } from '@/lib/passwordApi';

/** The first step for people who open a new bside from another device. */
export function PasswordStep({
  onSet,
  onSkip,
}: {
  onSet: () => Promise<void>;
  onSkip: () => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if ([...password].length < MIN_PASSWORD_LENGTH) {
      setProblem(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await changePassword('', password);
      await onSet();
    } catch (err) {
      setProblem(wordsOf(err, 'That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Step title="Choose a password">
      {[
        <Lead key="lead">
          Right now everyone on your network can open bside and control your Spotify. With a
          password, only you can.
        </Lead>,
        <form
          key="form"
          onSubmit={(event) => void handleSubmit(event)}
          className="mt-9 max-w-[30rem]"
        >
          <PasswordInput
            label="New password"
            purpose="new"
            placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
            value={password}
            disabled={busy}
            onChange={(value) => {
              setPassword(value);
              setProblem(null);
            }}
          />
          {problem && <Problem>{problem}</Problem>}
          <div className="mt-6 flex flex-wrap items-center gap-x-7 gap-y-5">
            <PrimaryButton type="submit" disabled={busy}>
              Set password
              {busy && <Loader2 className="h-5 w-5 animate-spin" />}
            </PrimaryButton>
            <button type="button" onClick={onSkip} className={`${TEXT_BUTTON_CLASS} py-2.5`}>
              Skip
            </button>
          </div>
        </form>,
        <p
          key="later"
          className="mt-6 max-w-[26rem] text-[14px] leading-relaxed text-[var(--ink-secondary)]"
        >
          You can set, change or remove it in Settings.
        </p>,
      ]}
    </Step>
  );
}
