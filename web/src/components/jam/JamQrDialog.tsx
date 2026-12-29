import * as Dialog from '@radix-ui/react-dialog';
import { JamDialog, JamDialogHeader } from '@/components/jam/JamDialog';
import { QrCode } from '@/components/QrCode';
import { tintedPaper } from '@/lib/tintedPaper';
import type { JamProtocol } from '@/types/jam';

export function JamQrDialog({
  open,
  link,
  accent,
  protocol = 'bside',
  onClose,
}: {
  open: boolean;
  link: string;
  accent: string;
  protocol?: JamProtocol;
  onClose: () => void;
}) {
  const isSpotify = protocol === 'spotify';
  return (
    <JamDialog open={open} onClose={onClose}>
      <JamDialogHeader>{isSpotify ? 'Scan to join Spotify Jam' : 'Scan to add songs'}</JamDialogHeader>
      <div className="grid items-center gap-5 px-6 pt-4 pb-7 [@media(max-height:520px)_and_(min-width:460px)]:grid-cols-2">
        <QrCode
          value={link}
          label="QR code for the Jam link"
          paper={tintedPaper(accent)}
          className="mx-auto h-auto w-full max-w-[clamp(144px,100dvh-160px,320px)]"
        />
        <Dialog.Description className="mx-auto max-w-[320px] text-center text-[15px] leading-6 text-[var(--ink-secondary)]">
          {isSpotify
            ? 'Scan with your phone to join this Spotify Jam in Spotify or bside.'
            : 'Your phone opens the queue. To listen along, open the link in bside.'}
        </Dialog.Description>
      </div>
    </JamDialog>
  );
}
