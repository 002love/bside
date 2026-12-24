import { useMemo } from 'react';
import { lookupAvatar } from '@/components/UserAvatar';
import type { RecordFace } from '@/components/lyrics/RecordLyrics';
import { useListenAlongContext } from '@/headless';
import type { AccountProfile, AvatarMap } from '@/types/api';

/** Who is on the label of the record: whoever you listen along with, otherwise you. */
export function useRecordFace(
  profile: AccountProfile | null,
  avatarMap?: AvatarMap,
): RecordFace | null {
  const { active, target } = useListenAlongContext();
  return useMemo(() => {
    if (active && target) {
      const known = target.user_image_url ?? lookupAvatar(avatarMap, target.user_uri, target.user_name);
      return { name: target.user_name, imageUrl: known };
    }
    if (!profile) return null;
    return { name: profile.display_name || profile.username, imageUrl: profile.image_url };
  }, [active, target, profile, avatarMap]);
}
