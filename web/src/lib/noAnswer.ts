/** What to say when nothing came back from bside itself: it was closed, or the way there is gone. */
export const NO_ANSWER = 'bside is not answering. Check that it is still running.';

/** Whether a `fetch` got no answer at all. Browsers say so in words that help nobody. */
export function isNoAnswer(err: unknown): boolean {
  return err instanceof TypeError && /fetch|network|load failed/i.test(err.message);
}

/** What went wrong, in words for the page. */
export function wordsOf(err: unknown, otherwise: string): string {
  if (isNoAnswer(err)) return NO_ANSWER;
  return err instanceof Error && err.message ? err.message : otherwise;
}
