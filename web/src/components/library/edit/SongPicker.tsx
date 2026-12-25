import { useEffect, useRef, useState } from 'react';
import {
  closePicker,
  useOpenedPicker,
  type OpenedPicker,
} from '@/components/library/edit/picker';
import { PickerList } from '@/components/library/edit/PickerList';
import { placePicker } from '@/components/library/edit/pickerPlace';
import { ThingArt } from '@/components/library/ThingArt';
import { SheetHeader } from '@/components/ui/MenuSheet';
import { PopoverSurface } from '@/components/ui/popover';
import { Sheet } from '@/components/ui/Sheet';
import { useIsPhone } from '@/hooks/useIsPhone';

const WIDTH = 300;

/** The list of playlists for one song. Opened with `openPicker`. */
export function SongPicker() {
  const request = useOpenedPicker();
  const isPhone = useIsPhone();
  // The last one stays until it has faded out.
  const [shown, setShown] = useState(request);
  if (request && request !== shown) setShown(request);
  const Place = isPhone ? FromBelow : Surface;
  return shown && <Place key={shown.id} request={shown} isOpen={request !== null} />;
}

interface PlaceProps {
  request: OpenedPicker;
  isOpen: boolean;
}

function FromBelow({ request, isOpen }: PlaceProps) {
  const { songName, artistNames, coverUrl } = request;
  return (
    <Sheet
      open={isOpen}
      onClose={closePicker}
      title={`Playlists for ${songName}`}
      header={
        <SheetHeader
          name={songName}
          detail={artistNames}
          art={coverUrl && <ThingArt kind="album" imageUrl={coverUrl} className="h-full w-full" />}
        />
      }
      isTall
    >
      <PickerList request={request} isBig />
    </Sheet>
  );
}

function Surface({ request, isOpen }: PlaceProps) {
  const { anchor, songName } = request;
  const [place] = useState(() => placePicker(anchor));
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const list = listRef.current;
    const before = anchor instanceof HTMLElement ? anchor : document.activeElement;
    return () => {
      const now = document.activeElement;
      // Whatever opened instead of it may have the focus already.
      const isFree = !now || now === document.body || list?.contains(now);
      if (isFree && before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [isOpen, anchor]);

  return (
    <PopoverSurface
      {...place}
      open={isOpen}
      onClose={closePicker}
      preferredWidth={WIDTH}
      role="dialog"
      aria-label={`Playlists for ${songName}`}
      // Above dialogs that list songs.
      className="z-[96] flex flex-col overflow-hidden bg-[var(--bg-popover)]!"
    >
      <PickerList ref={listRef} request={request} />
    </PopoverSurface>
  );
}
