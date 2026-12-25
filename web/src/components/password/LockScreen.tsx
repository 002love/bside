import { useState, type FormEvent } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import { RecordStage } from '@/components/onboarding/RecordStage';
import { StartScreen } from '@/components/onboarding/StartScreen';
import { Lead, Problem, Step, TEXT_BUTTON_CLASS, WHITE_PILL_CLASS } from '@/components/onboarding/steps';
import { PasswordInput } from '@/components/password/PasswordInput';
import { useServerChoice } from '@/hooks/useServerChoice';
import { bareAddress } from '@/lib/addresses';
import { wordsOf } from '@/lib/noAnswer';
import { unlockDashboard } from '@/lib/passwordApi';
import { connectedServer } from '@/lib/server';
import { cn } from '@/lib/utils';

/** The only thing people see until they enter the password. */
export function LockScreen({ onUnlocked }: { onUnlocked: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const server = connectedServer();

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setProblem(null);
    try {
      await unlockDashboard(password);
      await onUnlocked();
    } catch (err) {
      setProblem(wordsOf(err, 'That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StartScreen
      label="bside is locked"
      stage={<RecordStage side="a" profile={null} friends={[]} glow="146, 122, 255" />}
    >
      <Step title="Enter your password">
        {[
          <Lead key="lead">
            {server
              ? `The bside at ${bareAddress(server)} is protected. You only do this once in this app.`
              : 'This bside is protected. You only do this once in this browser.'}
          </Lead>,
          <form
            key="form"
            onSubmit={(event) => void handleSubmit(event)}
            className="mt-9 max-w-[30rem]"
          >
            <div className="flex gap-2.5">
              <PasswordInput
                label="Password"
                purpose="current"
                value={password}
                disabled={busy}
                autoFocus
                onChange={(value) => {
                  setPassword(value);
                  setProblem(null);
                }}
              />
              <button
                type="submit"
                aria-label="Unlock"
                disabled={busy || !password}
                className={cn(WHITE_PILL_CLASS, 'w-14 shrink-0 px-0')}
              >
                {busy ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <ArrowRight className="h-5 w-5" />
                )}
              </button>
            </div>
            {problem && <Problem>{problem}</Problem>}
          </form>,
          <p
            key="forgot"
            className="mt-6 max-w-[30rem] text-[15px] leading-relaxed text-[var(--ink-secondary)]"
          >
            Forgot it? Run{' '}
            <code className="font-mono text-[14px] whitespace-nowrap text-white">
              bside password reset
            </code>{' '}
            on the computer that runs bside, then reload this page.
          </p>,
          server && <LeaveServerButton key="leave" />,
        ]}
      </Step>
    </StartScreen>
  );
}

/** The settings are behind the password, so the way back to this computer has to be here too. */
function LeaveServerButton() {
  const { phase, problem, disconnect } = useServerChoice();
  return (
    <div className="mt-8">
      <button
        type="button"
        disabled={phase !== 'idle'}
        onClick={() => void disconnect()}
        className={TEXT_BUTTON_CLASS}
      >
        {phase === 'restarting' ? 'The app starts again' : 'Use bside on this computer'}
      </button>
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}
