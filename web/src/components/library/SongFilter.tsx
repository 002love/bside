import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SongFilterProps {
  /** Which songs are looked through, as in `Find in 3am drive`. */
  label: string;
  text: string;
  onChange: (text: string) => void;
}

/** A magnifier that opens into a field, and is one again as soon as nothing is looked for. */
export function SongFilter({ label, text, onChange }: SongFilterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** The focus goes to the field when it opens, and back when it was closed from there. */
  const takesFocus = useRef(false);
  useEffect(() => {
    if (!takesFocus.current) return;
    takesFocus.current = false;
    (isOpen ? inputRef : buttonRef).current?.focus();
  }, [isOpen]);

  const show = (opens: boolean) => {
    takesFocus.current = true;
    setIsOpen(opens);
    if (!opens) onChange('');
  };

  if (!isOpen) {
    return (
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        title="Find a song"
        onClick={() => show(true)}
        className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none"
      >
        <Search aria-hidden="true" className="h-[18px] w-[18px]" />
      </button>
    );
  }
  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        // There is nothing to send. On a phone this puts the keyboard away.
        if (window.matchMedia?.('(pointer: coarse)').matches) inputRef.current?.blur();
      }}
      className="relative h-10 w-56 min-w-0 origin-right motion-safe:animate-[bsideFieldOpen_220ms_var(--ease-smooth-out)] rounded-full bg-[#17171b] focus-within:bg-[#1b1b21] focus-within:ring-1 focus-within:ring-[var(--border-active)]"
    >
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 h-[18px] w-[18px] -translate-y-1/2 text-[var(--ink-secondary)]"
      />
      <input
        ref={inputRef}
        type="text"
        value={text}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          show(false);
        }}
        onBlur={() => {
          if (text.trim() !== '') return;
          onChange('');
          setIsOpen(false);
        }}
        placeholder="Title, artist or album"
        aria-label={label}
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className={cn(
          'h-full w-full min-w-0 rounded-full bg-transparent pl-9 text-[14px] text-ellipsis text-white outline-none placeholder:text-[var(--ink-muted)]',
          text ? 'pr-10' : 'pr-4',
        )}
      />
      {text && (
        <button
          type="button"
          aria-label="Show all songs"
          onClick={() => show(false)}
          className="absolute top-0 right-0 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none focus-visible:ring-inset"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      )}
    </form>
  );
}
