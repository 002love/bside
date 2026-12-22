/** Whose numbers the You section shows: yours, everyone's, or only the people picked. */
export type StatsScope = 'me' | 'everyone' | string[];

/** The people to limit the numbers to; empty means everyone. */
export function scopeUsers(scope: StatsScope, selfUri: string | null): string[] {
  if (Array.isArray(scope)) return scope;
  return scope === 'me' && selfUri ? [selfUri] : [];
}

/** The reverse of `scopeUsers`, so a pick that equals a preset lights up that preset. */
export function scopeFromUsers(users: string[], selfUri: string | null): StatsScope {
  if (users.length === 0) return 'everyone';
  return users.length === 1 && users[0] === selfUri ? 'me' : users;
}
