import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

/** The large password field of the start screens. */
export function PasswordInput({
  label,
  purpose,
  value,
  onChange,
  placeholder = label,
  disabled = false,
  autoFocus = false,
}: {
  label: string;
  /** Tells password managers whether to fill one in or to suggest one. */
  purpose: 'current' | 'new';
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // After the headline, which takes the focus when a step opens.
  useEffect(() => {
    if (!autoFocus) return;
    const timer = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);

  return (
    <div className="relative min-w-0 flex-1">
      {/* Password managers save an entry under a name. */}
      <input type="text" name="username" autoComplete="username" value="bside" readOnly hidden />
      <input
        ref={inputRef}
        type={shown ? 'text' : 'password'}
        name="password"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete={purpose === 'new' ? 'new-password' : 'current-password'}
        autoCapitalize="off"
        spellCheck={false}
        disabled={disabled}
        className="h-14 w-full rounded-full bg-[#1b1b21] pr-14 pl-6 text-[16px] text-white shadow-[inset_0_0_0_1px_var(--border-strong)] outline-none placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_2px_#ffffff] disabled:opacity-70"
      />
      <button
        type="button"
        aria-label={shown ? 'Hide password' : 'Show password'}
        onClick={() => setShown((prev) => !prev)}
        className="absolute top-1.5 right-1.5 inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        {shown ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
      </button>
    </div>
  );
}
