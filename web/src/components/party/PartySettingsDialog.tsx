import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { RefreshCw, X } from 'lucide-react';
import { PartyRoomSettings } from '@/components/party/PartyRoomSettings';
import {
  SettingsButton,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/primitives';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import type { UsePartyHostResult } from '@/hooks/usePartyHost';
import { cn } from '@/lib/utils';
import type { PartyHostState } from '@/types/party';

export interface PartySettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  party: UsePartyHostResult;
  state: PartyHostState;
  devices: { id: string; name: string }[];
  defaultRoomName: string;
}

/** Room settings for a running party. Every change applies at once, like the app's settings. */
export function PartySettingsDialog({
  open,
  onOpenChange,
  party,
  state,
  devices,
  defaultRoomName,
}: PartySettingsDialogProps) {
  const saving = party.pendingAction === 'settings';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <motion.div
                className="fixed inset-0 z-[80] bg-black/65 backdrop-blur-[6px]"
                initial={{ opacity: 0 }}
                animate={{
                  opacity: 1,
                  transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                }}
                exit={{
                  opacity: 0,
                  transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
                }}
              />
            </Dialog.Overlay>
            <div className="pointer-events-none fixed inset-0 z-[81] flex items-end justify-center sm:items-center sm:p-6">
              <Dialog.Content forceMount asChild aria-describedby={undefined}>
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{
                    opacity: 1,
                    y: 0,
                    transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                  }}
                  exit={{
                    opacity: 0,
                    y: 12,
                    transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
                  }}
                  className={cn(
                    'pointer-events-auto flex max-h-[calc(100dvh-24px)] w-full flex-col overflow-hidden bg-[var(--surface-overlay)] text-white shadow-[var(--shadow-modal)] ring-1 ring-white/[0.09] outline-none',
                    'rounded-t-[20px] sm:max-h-[min(760px,calc(100dvh-48px))] sm:w-[560px] sm:rounded-[18px]',
                  )}
                >
                  <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] px-5 py-4">
                    <Dialog.Title className="font-display text-[17px] font-bold text-white">
                      Room settings
                    </Dialog.Title>
                    <div className="flex items-center gap-3">
                      <span
                        aria-live="polite"
                        className={cn(
                          'text-[12px] text-[var(--ink-body)] transition-opacity duration-200',
                          saving ? 'opacity-100' : 'opacity-0',
                        )}
                      >
                        Saving…
                      </span>
                      <Dialog.Close
                        aria-label="Close room settings"
                        className="tactile-press inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25"
                      >
                        <X className="h-4 w-4" />
                      </Dialog.Close>
                    </div>
                  </div>

                  <RoomSettingsBody
                    party={party}
                    state={state}
                    devices={devices}
                    defaultRoomName={defaultRoomName}
                  />
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

/**
 * Mounted while the dialog is open, so the name and link fields start from the saved values each
 * time it opens and are saved on blur or Enter.
 */
function RoomSettingsBody({
  party,
  state,
  devices,
  defaultRoomName,
}: Omit<PartySettingsDialogProps, 'open' | 'onOpenChange'>) {
  const { settings } = state;
  const [roomName, setRoomName] = useState(settings.room_name ?? '');
  const [publicUrl, setPublicUrl] = useState(settings.public_url ?? '');

  const commitRoomName = () => {
    const next = roomName.trim();
    if (next !== (settings.room_name ?? '')) {
      void party.updateSettings({ room_name: next || null });
    }
  };
  const commitPublicUrl = () => {
    const next = publicUrl.trim();
    if (next !== (settings.public_url ?? '')) {
      void party.updateSettings({ public_url: next || null });
    }
  };

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pt-5 pb-6">
      <PartyRoomSettings
        rules={settings}
        onRulesChange={(patch) => void party.updateSettings(patch)}
        roomName={roomName}
        onRoomNameChange={setRoomName}
        onRoomNameCommit={commitRoomName}
        roomNamePlaceholder={defaultRoomName}
        publicUrl={publicUrl}
        onPublicUrlChange={setPublicUrl}
        onPublicUrlCommit={commitPublicUrl}
        useRelay={settings.use_relay}
        onUseRelayChange={(use_relay) => void party.updateSettings({ use_relay })}
        relay={state.relay}
        network={state.network}
        devices={devices}
        deviceId={settings.device_id}
        onDeviceChange={(id) => void party.updateSettings({ device_id: id })}
      />

      <SettingsSection title="Link">
        <SettingsGroup>
          <SettingsRow
            label="Make a new link"
            description="The current QR code and link stop working. Guests scan the new one to get back in."
            control={
              <SettingsButton
                onClick={() => void party.regenerateCode()}
                disabled={party.pendingAction !== null}
              >
                <RefreshCw
                  className={cn(
                    'h-3.5 w-3.5',
                    party.pendingAction === 'regenerate' && 'animate-spin',
                  )}
                />
                New link
              </SettingsButton>
            }
          />
        </SettingsGroup>
      </SettingsSection>
    </div>
  );
}
