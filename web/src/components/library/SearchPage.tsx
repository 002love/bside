/** What was found for `text`, which is typed into the field at the top of the app. */
export function SearchPage({ text }: { text: string }) {
  return <p className="px-8 text-[14px] text-[var(--ink-secondary)]">{text}</p>;
}
