import { useState } from 'react';
import { isJamLink } from '@/lib/jamLink';
import { cn } from '@/lib/utils';

/** Where a link to a Jam goes. As soon as there is one, `onLink` gets it. */
export function JamLinkField({
  id,
  onLink,
  hasFocus = false,
  className,
}: {
  id: string;
  onLink: (link: string) => void;
  /** Gets the focus when its window opens. */
  hasFocus?: boolean;
  className?: string;
}) {
  const [text, setText] = useState('');
  const [isWrong, setIsWrong] = useState(false);

  const change = (next: string, wasPasted: boolean) => {
    if (isJamLink(next)) {
      setText('');
      setIsWrong(false);
      onLink(next.trim());
      return;
    }
    setText(next);
    setIsWrong(wasPasted && next.trim() !== '');
  };

  return (
    <form
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        setIsWrong(text.trim() !== '');
      }}
    >
      <input
        id={id}
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        data-autofocus={hasFocus || undefined}
        value={text}
        onChange={(event) => {
          const { inputType } = event.nativeEvent as InputEvent;
          change(event.target.value, inputType === 'insertFromPaste');
        }}
        placeholder="Paste a bside or Spotify Jam link"
        aria-invalid={isWrong}
        aria-describedby={`${id}-hint`}
        className={cn(
          'h-11 w-full min-w-0 rounded-full bg-[var(--surface-control)] px-5 text-[15px] text-white outline-none placeholder:text-[var(--ink-secondary)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] max-sm:text-[16px]',
          isWrong && 'shadow-[inset_0_0_0_1px_var(--warning)]',
        )}
      />
      <p id={`${id}-hint`} role="status" className="mt-2.5 min-h-5 px-5 text-[13px] leading-5">
        {isWrong && (
          <span className="text-[var(--warning)]">
            This is not a link to a Jam. Paste a bside Jam link or a Spotify Jam link.
          </span>
        )}
      </p>
    </form>
  );
}
