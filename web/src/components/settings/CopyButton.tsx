import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { SettingsButton } from '@/components/settings/primitives';
import { TEXT_LINK_CLASS } from '@/components/settings/shared';
import { copyText } from '@/lib/clipboard';

const FEEDBACK_MS = 1800;

/** Copies `text`. When the browser does not allow it, shows the text to copy by hand. */
export function CopyButton({
  text,
  label,
  look = 'button',
  disabled = false,
}: {
  text: string | null;
  label: string;
  look?: 'button' | 'link';
  disabled?: boolean;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<'copied' | 'refused' | null>(null);

  useEffect(() => {
    if (result !== 'copied') return;
    const timer = window.setTimeout(() => setResult(null), FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [result]);

  const props = {
    disabled: disabled || text === null,
    onClick: async () => {
      if (text === null) return;
      const ok = await copyText(text, ref.current?.parentElement ?? undefined);
      setResult(ok ? 'copied' : 'refused');
    },
    children: (
      <>
        {look === 'button' &&
          (result === 'copied' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />)}
        {result === 'copied' ? 'Copied' : label}
      </>
    ),
  };

  return (
    <>
      {look === 'button' ? (
        <SettingsButton ref={ref} {...props} />
      ) : (
        <button ref={ref} type="button" className={TEXT_LINK_CLASS} {...props} />
      )}
      {result === 'refused' && text !== null && (
        <pre className="order-last w-full overflow-x-auto rounded-[10px] bg-[var(--surface-raised)] px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-white select-all">
          {text}
        </pre>
      )}
    </>
  );
}
