/** Drops the server's cached Spotify credentials. Resolves `true` once the server confirms. */
export async function signOutOfSpotify(): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/logout', { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

export function spotifyProfileUrl(username: string): string {
  return `https://open.spotify.com/user/${encodeURIComponent(username)}`;
}
