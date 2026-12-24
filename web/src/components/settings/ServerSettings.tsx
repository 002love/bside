import { useId, useState, type FormEvent } from 'react';
import { SettingsButton, SettingsHint, SettingsRow } from '@/components/settings/primitives';
import { TEXT_INPUT_CLASS, TEXT_LINK_CLASS } from '@/components/settings/shared';
import { useServerChoice, type UseServerChoiceResult } from '@/hooks/useServerChoice';
import { bareAddress } from '@/lib/addresses';

/** In the desktop app: whether it shows its own bside or the one on a server. */
export function ServerSettings() {
  const server = useServerChoice();
  const { choice, phase } = server;
  if (!choice?.available) return null;
  if (phase === 'restarting') {
    return (
      <SettingsRow
        label={<span role="status">The app starts again</span>}
        description="It is back in a moment."
      />
    );
  }
  return choice.address ? (
    <ConnectedRow {...server} address={choice.address} />
  ) : (
    <ConnectRow {...server} />
  );
}

function ConnectRow({ phase, problem, clearProblem, connect }: UseServerChoiceResult) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  const busy = phase === 'busy';

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && address.trim()) void connect(address);
  };

  return (
    <SettingsRow
      label="Use the bside on your server"
      control={!open && <SettingsButton onClick={() => setOpen(true)}>Connect</SettingsButton>}
    >
      {open && (
        <form onSubmit={handleSubmit} className="max-w-[380px] space-y-3.5">
          <div>
            <label htmlFor={id} className="mb-1.5 block text-[14px] text-[var(--ink-secondary)]">
              The address you open it at in a browser
            </label>
            <input
              id={id}
              type="text"
              inputMode="url"
              autoFocus
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                clearProblem();
              }}
              placeholder="192.168.1.10:8787"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className={TEXT_INPUT_CLASS}
            />
          </div>
          {problem ? (
            <SettingsHint tone="danger">{problem}</SettingsHint>
          ) : (
            <SettingsHint>
              The app then shows what your server recorded and records nothing itself. What is on
              this computer stays, and is back when you disconnect.
            </SettingsHint>
          )}
          <div className="flex items-center gap-4 pt-0.5">
            <SettingsButton type="submit" disabled={busy || !address.trim()}>
              {busy ? 'Connecting' : 'Connect'}
            </SettingsButton>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                clearProblem();
              }}
              className={TEXT_LINK_CLASS}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </SettingsRow>
  );
}

function ConnectedRow({
  address,
  phase,
  problem,
  disconnect,
}: UseServerChoiceResult & { address: string }) {
  const [asking, setAsking] = useState(false);
  return (
    <SettingsRow
      label="Your server"
      description={bareAddress(address)}
      control={
        <span className="flex items-center gap-4">
          {asking && (
            <button type="button" onClick={() => setAsking(false)} className={TEXT_LINK_CLASS}>
              Cancel
            </button>
          )}
          <SettingsButton
            disabled={phase === 'busy'}
            onClick={() => (asking ? void disconnect() : setAsking(true))}
          >
            {asking ? 'Yes, disconnect' : 'Disconnect'}
          </SettingsButton>
        </span>
      }
    >
      {asking && !problem && (
        <SettingsHint>
          The app then runs bside on this computer again, with what it recorded here. Your server
          keeps running as it is.
        </SettingsHint>
      )}
      {problem && <SettingsHint tone="danger">{problem}</SettingsHint>}
    </SettingsRow>
  );
}
