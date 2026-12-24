import { useState, useSyncExternalStore } from 'react';
import { Share } from 'lucide-react';
import { SettingsButton, SettingsHint, SettingsRow } from '@/components/settings/primitives';
import { TEXT_LINK_CLASS } from '@/components/settings/shared';
import { usePublicDemo } from '@/hooks/usePublicDemo';
import {
  hasInstallOffer,
  homeScreenWay,
  install,
  onInstallOffer,
  thisDevice,
} from '@/lib/homeScreen';
import { REPO_URL } from '@/lib/project';

const GUIDE_URL = `${REPO_URL}/blob/main/docs/access.md#on-your-phone`;

/** On a phone: how bside gets an icon there and opens like an app. */
export function HomeScreenRow() {
  const isOffered = useSyncExternalStore(onInstallOffer, hasInstallOffer);
  const [device] = useState(thisDevice);
  const [isDone, setIsDone] = useState(false);
  // The demo is somebody else's bside.
  const publicDemo = usePublicDemo();

  const way = homeScreenWay(device, isOffered);
  if (way === null || publicDemo !== false) return null;

  if (isDone) {
    return <SettingsRow label="bside is on your home screen" description="Open it from there" />;
  }
  return (
    <SettingsRow
      label="Put bside on your home screen"
      description="It opens like an app, without the browser around it"
      control={
        way === 'button' && (
          <SettingsButton onClick={() => void install().then(setIsDone)}>Add</SettingsButton>
        )
      }
    >
      {way === 'share' && (
        <SettingsHint>
          Press{' '}
          <Share aria-hidden="true" className="mx-0.5 inline h-[17px] w-[17px] -translate-y-0.5 text-white" />{' '}
          <span className="text-white">Share</span>, then{' '}
          <span className="text-white">Add to Home Screen</span>. If you see no Share, it is behind
          the three dots.
        </SettingsHint>
      )}
      {way === 'menu' && (
        <SettingsHint>
          Open the menu of the browser and press{' '}
          <span className="text-white">Add to Home screen</span>.
        </SettingsHint>
      )}
      {way === 'shortcut' && (
        <SettingsHint>
          For that, this phone needs an address with https.{' '}
          <a
            href={GUIDE_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="How to get one (opens in a new tab)"
            className={TEXT_LINK_CLASS}
          >
            How to get one
          </a>
        </SettingsHint>
      )}
    </SettingsRow>
  );
}
