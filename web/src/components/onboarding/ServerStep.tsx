import { useState, type FormEvent } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import {
  Lead,
  Problem,
  START_INPUT_CLASS,
  Step,
  TEXT_BUTTON_CLASS,
  WHITE_PILL_CLASS,
} from '@/components/onboarding/steps';
import type { UseServerChoiceResult } from '@/hooks/useServerChoice';
import { cn } from '@/lib/utils';

/** For people who install the app and already have bside on a server. */
export function ServerStep({
  server,
  onBack,
}: {
  server: UseServerChoiceResult;
  onBack: () => void;
}) {
  const { phase, problem, clearProblem, connect } = server;
  const [address, setAddress] = useState('');
  const busy = phase !== 'idle';

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && address.trim()) void connect(address);
  };

  return (
    <Step title="Where is your bside?">
      {[
        <Lead key="lead">
          Enter the address you open it at in a browser. The app then shows the same friends and
          the same history.
        </Lead>,
        <form key="form" onSubmit={handleSubmit} className="mt-9 max-w-[30rem]">
          <div className="flex gap-2.5">
            <input
              type="text"
              inputMode="url"
              aria-label="Address of your bside"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                clearProblem();
              }}
              placeholder="192.168.1.10:8787"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={busy}
              className={START_INPUT_CLASS}
            />
            <button
              type="submit"
              aria-label="Connect"
              disabled={busy || !address.trim()}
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
          {phase === 'restarting' && (
            <p role="status" className="mt-4 text-[15px] text-white">
              Found it. The app starts again.
            </p>
          )}
        </form>,
        <p key="back" className="mt-8">
          <button type="button" disabled={busy} onClick={onBack} className={TEXT_BUTTON_CLASS}>
            Use bside on this computer
          </button>
        </p>,
      ]}
    </Step>
  );
}
