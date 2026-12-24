import type { JamLook } from '@/types/jam';

/** More names than this are a number. */
const NAMED = 3;

/** "kiki", "kiki and Theo", "kiki, Theo and lou", "kiki, Theo and 4 others". */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  const shown = names.length <= NAMED ? names : names.slice(0, NAMED - 1);
  const others = names.length - shown.length;
  if (others > 0) return `${shown.join(', ')} and ${others} others`;
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** Names come with straight apostrophes from other computers. */
const curly = (text: string) => text.replaceAll("'", '’');

export function joinTitle(look: JamLook | null): string {
  if (look?.status === 'over') return 'This Jam is over';
  if (look?.status === 'party') return 'This is a party, not a Jam';
  const name = look?.name.trim();
  return name ? `Join ${curly(name)}?` : 'Join this Jam?';
}

/** With whom somebody listens after joining. The title has the host's name already. */
export function togetherWith(look: JamLook): string {
  const others = look.people.filter((person) => !person.is_host);
  const names = (others.length > 0 ? others : look.people).map((person) => person.name);
  if (look.is_playing || (look.track && names.length > 0)) {
    return names.length > 0
      ? `You hear it together with ${listNames(names)}.`
      : 'You hear it at the same time as everyone else.';
  }
  return names.length > 0
    ? `When something plays, you hear it together with ${listNames(names)}.`
    : 'When something plays, everyone hears it at the same time.';
}
