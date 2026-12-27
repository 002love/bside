import * as Dialog from '@radix-ui/react-dialog';
import { JamDialog, JamDialogHeader } from '@/components/jam/JamDialog';
import { QrCode } from '@/components/QrCode';
import { tintedPaper } from '@/lib/tintedPaper';

export function JamQrDialog({
  open,
  link,
  accent,
  onClose,
}: {
  open: boolean;
  link: string;
  accent: string;
  onClose: () => void;
}) {
  return (
    <JamDialog open={open} onClose={onClose}>
      <JamDialogHeader>Scan to add songs</JamDialogHeader>
      <div className="grid items-center gap-5 px-6 pt-4 pb-7 [@media(max-height:520px)_and_(min-width:460px)]:grid-cols-2">
        <QrCode
          value={link}
          label="QR code for the Jam link"
          paper={tintedPaper(accent)}
          className="mx-auto h-auto w-full max-w-[clamp(144px,100dvh-160px,320px)]"
        />
        <Dialog.Description className="mx-auto max-w-[320px] text-center text-[15px] leading-6 text-[var(--ink-secondary)]">
          Your phone opens the queue. To listen along, open the link in bside.
        </Dialog.Description>
      </div>
    </JamDialog>
  );
}
