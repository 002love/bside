import { useEffect, useRef, type KeyboardEvent } from 'react';
import { Search, X } from 'lucide-react';
import { searchShortcutLabel } from '@/components/shell/searchShortcut';
import { cn } from '@/lib/utils';

export interface SearchFieldProps {
  /** What the address says is searched for. */
  text: string;
  onSearch: (text: string) => void;
  /** Somebody pressed the search icon: the field takes the focus and says so. */
  isWanted: boolean;
  onFocused: () => void;
  onOpenPalette?: () => void;
  className?: string;
}

/** The one search field of the app. What is typed goes to the search page at once. */
export function SearchField({
  text,
  onSearch,
  isWanted,
  onFocused,
  onOpenPalette,
  className,
}: SearchFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  // Not a layout effect: a dialog that closes at the same time holds the focus until then.
  useEffect(() => {
    if (!isWanted) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    onFocused();
  }, [isWanted, onFocused]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.currentTarget.blur();
  };

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        // There is nothing to send. On a phone this puts the keyboard away.
        if (window.matchMedia?.('(pointer: coarse)').matches) inputRef.current?.blur();
      }}
      className={cn(
        'group/search relative flex h-10 min-w-0 items-center rounded-full bg-[var(--surface-control)] text-[14px] transition-colors focus-within:bg-[var(--surface-control-hover)] focus-within:ring-1 focus-within:ring-[var(--border-active)] hover:bg-[var(--surface-control-hover)]',
        className,
      )}
    >
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-4 h-[18px] w-[18px] text-[var(--ink-body)]"
      />
      <input
        ref={inputRef}
        type="text"
        value={text}
        onChange={(event) => onSearch(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Songs, artists, albums, friends"
        aria-label="Search for songs, artists, albums and friends"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className="h-full w-full min-w-0 rounded-full bg-transparent pr-14 pl-[46px] text-ellipsis text-white outline-none placeholder:text-[var(--ink-body)]"
      />
      {text ? (
        <button
          type="button"
          onClick={() => {
            onSearch('');
            inputRef.current?.focus();
          }}
          aria-label="Clear the search"
          className="tactile-press-icon absolute right-1 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
        >
          <X className="h-4 w-4" />
        </button>
      ) : (
        onOpenPalette && (
          <button
            type="button"
            onClick={onOpenPalette}
            aria-label="Open command palette"
            title="Open command palette"
            className="tactile-press absolute right-1 h-10 cursor-pointer px-3 text-[12px] text-[var(--ink-secondary)] hover:text-white pointer-coarse:hidden"
          >
            <kbd className="font-body">{searchShortcutLabel()}</kbd>
          </button>
        )
      )}
    </form>
  );
}
