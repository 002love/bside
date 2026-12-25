/** Stays above everything while bside itself does not answer. */
export function GoneStrip() {
  return (
    <p
      role="alert"
      className="flex min-h-10 shrink-0 items-center justify-center bg-[var(--surface-raised)] px-[max(env(safe-area-inset-left),1.25rem)] py-2 text-center text-[14px] text-[var(--ink-secondary)]"
    >
      <span>
        <span className="font-semibold text-[var(--ink-primary)]">bside is not answering.</span>{' '}
        Start it again and this page goes on by itself.
      </span>
    </p>
  );
}
