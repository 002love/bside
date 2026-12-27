import { useState, type FormEvent } from 'react';
import { FIELD, INPUT } from '@/components/party/guestStyles';
import { ROOM_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import { DEFAULT_DASHBOARD, browserInvitation, saveDashboard } from '@/lib/jamLink';
import { cn } from '@/lib/utils';

/** For people who open their bside in the browser: this page has to know where. */
export function OwnDashboardForm({
  link,
  suggestion,
  onOpen,
  onForget,
  forgetLabel = 'Use the desktop app',
  onCancel,
}: {
  link: string;
  suggestion: string;
  /** With the address of the invitation in their bside. */
  onOpen: (invitation: string, dashboard: string) => void;
  /** Forgets the address, which leads back to the desktop app. Missing if there is none. */
  onForget?: () => void;
  forgetLabel?: string;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(suggestion);
  const [isInvalid, setIsInvalid] = useState(false);

  const save = (event: FormEvent) => {
    event.preventDefault();
    const invitation = browserInvitation(draft, link);
    setIsInvalid(invitation === null);
    if (!invitation) return;
    const dashboard = new URL(invitation).origin;
    saveDashboard(dashboard);
    onOpen(invitation, dashboard);
  };

  return (
    <form onSubmit={save} className="w-full text-left">
      <label htmlFor="own-dashboard" className="block text-[15px] font-medium text-white">
        Where do you open your bside?
      </label>
      <div className="mt-3 flex items-center gap-2">
        <span className={cn(FIELD, 'min-w-0 flex-1 pr-4')}>
          <input
            id="own-dashboard"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setIsInvalid(false);
            }}
            placeholder={DEFAULT_DASHBOARD}
            aria-invalid={isInvalid}
            className={INPUT}
          />
        </span>
        <button type="submit" disabled={!draft.trim()} className={cn(ROOM_BUTTON, 'h-12')}>
          Open
        </button>
      </div>
      {isInvalid && (
        <p role="alert" className="mt-2 text-[14px] text-[var(--warning)]">
          This is not an address. It looks like {DEFAULT_DASHBOARD}.
        </p>
      )}
      <div className="mt-1 -ml-3 flex flex-wrap items-center">
        {onForget && (
          <button type="button" onClick={onForget} className={ROOM_QUIET_BUTTON}>
            {forgetLabel}
          </button>
        )}
        <button type="button" onClick={onCancel} className={ROOM_QUIET_BUTTON}>
          Cancel
        </button>
      </div>
    </form>
  );
}
