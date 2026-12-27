import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ClipboardPaste, Loader2 } from 'lucide-react';
import { SettingsButton } from '@/components/settings/primitives';
import { TEXT_INPUT_CLASS } from '@/components/settings/shared';
import type { UseSoloistResult } from '@/hooks/useSoloist';

// Only auto-submit a recognizable Soloist key. Manual entry remains available if
// Spotify changes the format. Never put unrelated clipboard text into the form.
const SOLOIST_KEY = /^spak_[A-Za-z0-9_-]{32}$/;

export function KeyForm({
  soloist,
  inputLabel,
  submitLabel,
  pasteAndPlay = false,
  autoFocus = false,
  large = false,
  onSaved,
  children,
}: {
  soloist: UseSoloistResult;
  inputLabel: string;
  submitLabel: string;
  pasteAndPlay?: boolean;
  autoFocus?: boolean;
  large?: boolean;
  onSaved?: () => void;
  children?: ReactNode;
}) {
  const [apiKey, setApiKey] = useState('');
  const [reading, setReading] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { busy, actionError } = soloist;
  const canRead = pasteAndPlay && typeof navigator.clipboard?.readText === 'function';
  const showPaste = canRead && !apiKey;
  const save = async (cleaned: string) => {
    if (await soloist.saveKey(cleaned, true)) {
      setApiKey('');
      onSaved?.();
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = apiKey.trim();
    if (cleaned && !busy && !reading) void save(cleaned);
  };
  const paste = async () => {
    if (busy || reading || !showPaste) return;
    setReading(true);
    setPasteError(null);
    if (actionError) soloist.clearActionError();
    let text: string;
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch {
      if (!input.current?.isConnected || input.current.value || input.current.disabled) return;
      setPasteError(
        'Clipboard access is unavailable. Paste your Soloist key in the field instead.',
      );
      input.current.focus();
      return;
    } finally {
      setReading(false);
    }
    // The user may have closed setup or pasted manually during a permission prompt.
    if (!input.current?.isConnected || input.current.value || input.current.disabled) return;
    if (!SOLOIST_KEY.test(text)) {
      setPasteError('No Soloist key found. Copy it from Spotify again or paste it in the field.');
      input.current.focus();
      return;
    }
    await save(text);
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <div
        className={large ? 'flex flex-col items-start gap-5' : 'flex flex-col gap-2.5 sm:flex-row'}
      >
        <input
          ref={input}
          type="password"
          aria-label={inputLabel}
          autoFocus={autoFocus}
          value={apiKey}
          onChange={(event) => {
            setApiKey(event.target.value);
            setPasteError(null);
            if (actionError) soloist.clearActionError();
          }}
          placeholder={inputLabel}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={busy}
          className={
            large
              ? 'h-14 w-full rounded-full bg-[#1b1b21] px-6 text-[16px] text-white outline-none focus:ring-2 focus:ring-white/60'
              : TEXT_INPUT_CLASS
          }
        />
        <SettingsButton
          type={showPaste ? 'button' : 'submit'}
          onClick={showPaste ? () => void paste() : undefined}
          variant="accent"
          disabled={busy || reading || (!showPaste && !apiKey.trim())}
          className={
            large
              ? 'h-14 bg-white px-7 text-[17px] text-[#09090b] hover:bg-white/90 max-sm:h-14 max-sm:w-full max-sm:text-[17px]'
              : 'shrink-0'
          }
        >
          {busy || reading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            showPaste && <ClipboardPaste className="size-[1.1em]" aria-hidden />
          )}
          {reading ? 'Reading clipboard…' : showPaste ? 'Paste & Play' : submitLabel}
        </SettingsButton>
      </div>
      {pasteError && (
        <p role="alert" className="text-sm text-[#ff9ea2]">
          {pasteError}
        </p>
      )}
      {pasteAndPlay && !canRead && !apiKey && (
        <p className="text-sm text-[var(--ink-secondary)]">
          Paste your key in the field to continue.
        </p>
      )}
      {children}
    </form>
  );
}
