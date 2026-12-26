import { useRef, useState, type FormEvent } from 'react';
import { ArrowUp } from 'lucide-react';
import { askProblem } from '@/components/dj/useDj';
import { askDj, LONGEST_REQUEST } from '@/lib/djApi';
import { cn } from '@/lib/utils';

/** Where one writes to the DJ. What was written stays if it did not get there. */
export function AskField() {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const isSending = useRef(false);
  const words = text.trim();

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (words === '' || isSending.current) return;
    isSending.current = true;
    setProblem(null);
    setText('');
    try {
      await askDj(words);
    } catch (err) {
      setText((now) => now || words);
      setProblem(askProblem(err));
    } finally {
      isSending.current = false;
    }
  };

  return (
    <form onSubmit={(event) => void send(event)}>
      {problem && (
        <p role="alert" className="mb-2 px-5 text-[14px] text-[var(--warning)]">
          {problem}
        </p>
      )}
      <div className="relative flex h-12 items-center rounded-full bg-[var(--surface-control)] transition-colors focus-within:bg-[var(--surface-control-hover)] focus-within:ring-1 focus-within:ring-[var(--border-active)] hover:bg-[var(--surface-control-hover)]">
        <input
          type="text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={LONGEST_REQUEST}
          enterKeyHint="send"
          autoComplete="off"
          placeholder="Tell the DJ what to play"
          aria-label="Tell the DJ what to play"
          className="h-full w-full min-w-0 rounded-full bg-transparent pr-14 pl-5 text-[16px] text-white outline-none placeholder:text-[var(--ink-body)]"
        />
        <button
          type="submit"
          aria-label="Send"
          title="Send"
          disabled={words === ''}
          className={cn(
            'absolute right-0.5 inline-flex h-11 w-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none',
            words ? 'cursor-pointer text-white' : 'text-[var(--ink-muted)]',
          )}
        >
          <ArrowUp aria-hidden="true" className="h-5 w-5" strokeWidth={2.5} />
        </button>
      </div>
    </form>
  );
}
