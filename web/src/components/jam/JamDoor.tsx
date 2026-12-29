import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { isFramed } from '@/components/jam/framed';
import { JAM_DIALOG_TITLE, JamDialog } from '@/components/jam/JamDialog';
import { JamInvitation } from '@/components/jam/JamInvitation';
import { JamLinkField } from '@/components/jam/JamLinkField';
import { useJamLook } from '@/components/jam/useJamLook';
import { ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import type { UseJamResult } from '@/hooks/useJam';
import { useCoverAccent } from '@/lib/extractColor';
import { isJamLink, isSameJam } from '@/lib/jamLink';
import { isEditableTarget } from '@/lib/settingsUi';
import type { AccountProfile } from '@/types/api';
import type { JamState } from '@/types/jam';

/** The Jam somebody may join, or `link: null` while they still have to say which one. */
export interface JamInvite {
  link: string | null;
}

export interface JamDoorProps {
  jam: UseJamResult;
  profile: AccountProfile | null;
  invite: JamInvite | null;
  /** Something else has to be done first, such as signing in. */
  isBlocked: boolean;
  onInvite: (invite: JamInvite) => void;
  /** They are in the Jam: show it. */
  onEnter: () => void;
  onClose: () => void;
}

/**
 * The window that asks before somebody joins a Jam, over whatever page is open. It comes with the
 * link of an invitation, or when somebody pastes one.
 */
export function JamDoor({
  jam,
  profile,
  invite,
  isBlocked,
  onInvite,
  onEnter,
  onClose,
}: JamDoorProps) {
  const { state } = jam;
  const [isBusy, setIsBusy] = useState(false);
  const link = invite?.link ?? null;
  const isThere = isSameJam(state?.link ?? null, link);
  const canOpen = !isBlocked && !isFramed();

  // The link to the Jam they are in already just shows that one.
  useEffect(() => {
    if (isThere && !isBusy) onEnter();
  }, [isThere, isBusy, onEnter]);

  useEffect(() => {
    if (!canOpen || isBusy) return;
    const handlePaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const pasted = event.clipboardData?.getData('text/plain').trim() ?? '';
      if (!isJamLink(pasted)) return;
      event.preventDefault();
      onInvite({ link: pasted });
    };
    document.addEventListener('paste', handlePaste);
    return () => document.removeEventListener('paste', handlePaste);
  }, [canOpen, isBusy, onInvite]);

  const close = () => {
    if (isBusy) return;
    if (jam.error) jam.clearError();
    onClose();
  };
  const own = { name: profile?.display_name ?? null, imageUrl: profile?.image_url ?? null };

  return (
    <JamDialog
      open={canOpen && state !== null && invite !== null && (!isThere || isBusy)}
      onClose={close}
    >
      {link !== null && state !== null ? (
        <Invitation
          key={link}
          jam={jam}
          state={state}
          link={link}
          own={own}
          onBusy={setIsBusy}
          onIn={() => {
            setIsBusy(false);
            onEnter();
          }}
          onDone={close}
        />
      ) : (
        <div className="px-6 pt-8 pb-6 text-center sm:px-10 sm:pb-8">
          <Dialog.Title className={JAM_DIALOG_TITLE}>Join a friend&rsquo;s Jam</Dialog.Title>
          <Dialog.Description className="mt-3 text-[16px] leading-6 text-[var(--ink-secondary)]">
            Ask them for a bside or Spotify Jam link and paste it here.
          </Dialog.Description>
          <label htmlFor="jam-door-link" className="sr-only">
            Link to the Jam
          </label>
          <JamLinkField
            id="jam-door-link"
            hasFocus
            onLink={(next) => onInvite({ link: next })}
            className="mt-6"
          />
          <button type="button" onClick={close} className={ROOM_QUIET_BUTTON}>
            Not now
          </button>
        </div>
      )}
    </JamDialog>
  );
}

function Invitation(props: {
  jam: UseJamResult;
  state: JamState;
  link: string;
  own: { name: string | null; imageUrl: string | null };
  onBusy: (isBusy: boolean) => void;
  onIn: () => void;
  onDone: () => void;
}) {
  const look = useJamLook(props.link);
  const track = look?.track ?? null;
  const cover = useCoverAccent(track?.cover_url, track?.uri || 'jam').accent;
  // The color is the one of the song they are asked to hear, not of the one that plays here.
  const accent = track ? cover : 'var(--accent-ember)';
  return (
    <div style={track ? { ['--accent-ember' as string]: cover } : undefined}>
      <JamInvitation {...props} look={look} accent={accent} />
    </div>
  );
}
