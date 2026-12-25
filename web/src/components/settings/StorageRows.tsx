import { useEffect, useState } from 'react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHint,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/primitives';
import { useSettingsSave } from '@/components/settings/shared';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { isOnThisComputer } from '@/lib/pictures';
import { formatBytes } from '@/lib/soloistApi';
import {
  clearStorage,
  fetchStorage,
  limitLabel,
  saveStorageLimit,
  songsThatFit,
  type Kept,
  type Storage,
  type StorageKind,
} from '@/lib/storageApi';

/** What bside keeps on the disk to be faster: how much it may be, and the way to be rid of it. */
export function StorageRows() {
  const [storage, setStorage] = useState<Storage | null>(null);
  const [clearing, setClearing] = useState<StorageKind | null>(null);
  const { track } = useSettingsSave();

  useEffect(() => {
    let isOpen = true;
    fetchStorage().then(
      (next) => isOpen && setStorage(next),
      () => undefined,
    );
    return () => {
      isOpen = false;
    };
  }, []);

  if (!storage) return null;
  const { songs, pictures } = storage;
  // From another device the pictures come from Spotify, and this bside keeps none.
  const showsPictures = isOnThisComputer() || pictures.bytes > 0;
  if (!songs && !showsPictures) return null;

  const change = async (next: Promise<Storage>) => {
    try {
      setStorage(await next);
      return true;
    } catch {
      return false;
    }
  };

  const clear = async (what: StorageKind) => {
    setClearing(what);
    const done = await change(clearStorage(what));
    setClearing(null);
    return done;
  };

  const row = (what: StorageKind, label: string, kept: Kept, note?: string) => (
    <SettingsRow
      label={label}
      description={
        <span role="status">{kept.bytes > 0 ? formatBytes(kept.bytes) : 'Nothing yet'}</span>
      }
      control={
        <span className="flex items-center gap-2">
          <Select
            value={String(kept.limit_mb)}
            onValueChange={(value) => track(change(saveStorageLimit(what, Number(value))))}
          >
            <SelectTrigger
              aria-label={`Most that ${label.toLowerCase()} may take`}
              className="h-9 bg-transparent text-[14.5px] font-medium hover:bg-[var(--surface-raised)] focus:bg-transparent focus-visible:ring-2 focus-visible:ring-white/50 max-sm:h-10"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="z-[120]">
              {kept.limits_mb.map((limit) => (
                <SelectItem key={limit} value={String(limit)}>
                  Up to {limitLabel(limit)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <SettingsButton
            aria-label={`Clear ${label.toLowerCase()}`}
            disabled={clearing !== null || kept.bytes === 0}
            onClick={() => track(clear(what))}
          >
            Clear
          </SettingsButton>
        </span>
      }
    >
      {note && <p className="-mt-1 text-[13.5px] text-[var(--ink-secondary)]">{note}</p>}
    </SettingsRow>
  );

  return (
    <div className="mt-9">
      <SettingsSection title="Kept on this computer">
        <SettingsHint className="mb-3">
          So that songs and pages open faster. Clearing it leaves your history, account and
          settings alone.
        </SettingsHint>
        <SettingsGroup>
          {songs && row('songs', 'Songs', songs, songsThatFit(songs.limit_mb))}
          {showsPictures && row('pictures', 'Pictures', pictures)}
        </SettingsGroup>
      </SettingsSection>
    </div>
  );
}
