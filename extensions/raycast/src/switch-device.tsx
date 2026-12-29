import {
  Action,
  ActionPanel,
  Color,
  Icon,
  Keyboard,
  List,
  openExtensionPreferences,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import {
  createBsideClient,
  describeBsideError,
  showBsideErrorToast,
} from "./api/raycast";
import type { PlayerDevice } from "./api/types";
import { deviceIcon, formatDeviceType } from "./lib/format";

const VOLUME_PRESETS = [0, 25, 50, 75, 100];

export default function Command() {
  const { data, isLoading, error, revalidate } = useCachedPromise(
    async () => createBsideClient().getDevices(),
    [],
    { keepPreviousData: true },
  );

  async function transferTo(device: PlayerDevice, play: boolean) {
    try {
      await createBsideClient().transferDevice(device.id, play);
      await showHUD(`Switched playback to ${device.name}`);
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(err, `Failed to switch to ${device.name}`);
    }
  }

  async function setDeviceVolume(device: PlayerDevice, volumePercent: number) {
    try {
      await createBsideClient().setVolume(volumePercent, device.id);
      await showToast({
        style: Toast.Style.Success,
        title: `${device.name}: ${volumePercent}%`,
      });
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(err, "Failed to change volume");
    }
  }

  const devices = data?.devices ?? [];
  const activeDeviceId = data?.active_device_id ?? null;

  return (
    <List
      isLoading={isLoading}
      searchBarPlaceholder="Filter Spotify Connect devices..."
    >
      {error && devices.length === 0 ? (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title={describeBsideError(error).title}
          description={describeBsideError(error).message}
          actions={
            <ActionPanel>
              <Action
                title="Retry"
                icon={Icon.ArrowClockwise}
                onAction={() => void revalidate()}
              />
              <Action
                title="Open Extension Preferences"
                icon={Icon.Gear}
                onAction={() => void openExtensionPreferences()}
              />
            </ActionPanel>
          }
        />
      ) : !isLoading && devices.length === 0 ? (
        <List.EmptyView
          icon={Icon.SpeakerOff}
          title="No Spotify Connect Devices Found"
          description="Open Spotify or bside Soloist on any device, then refresh."
          actions={
            <ActionPanel>
              <Action
                title="Refresh Devices"
                icon={Icon.ArrowClockwise}
                onAction={() => void revalidate()}
              />
            </ActionPanel>
          }
        />
      ) : (
        <List.Section
          title="Spotify Connect Devices"
          subtitle={`${devices.length}`}
        >
          {devices.map((device) => {
            const isActive = device.is_active || device.id === activeDeviceId;
            const accessories: List.Item.Accessory[] = [];
            if (device.supports_volume) {
              accessories.push({
                text: `${device.volume_percent}%`,
                icon: Icon.SpeakerOn,
              });
            }
            if (device.is_restricted) {
              accessories.push({
                tag: { value: "Restricted", color: Color.Orange },
              });
            }
            if (device.is_offline) {
              accessories.push({
                tag: { value: "Offline", color: Color.SecondaryText },
              });
            }
            if (isActive) {
              accessories.push({
                tag: { value: "Active", color: Color.Green },
              });
            }

            return (
              <List.Item
                key={device.id}
                icon={{
                  source: deviceIcon(device.device_type),
                  tintColor: isActive ? Color.Green : undefined,
                }}
                title={device.name}
                subtitle={formatDeviceType(device.device_type)}
                accessories={accessories}
                actions={
                  <ActionPanel>
                    <Action
                      title={
                        isActive ? "Keep Active & Play" : "Transfer & Play"
                      }
                      icon={Icon.Play}
                      onAction={() => void transferTo(device, true)}
                    />
                    <Action
                      title="Transfer Without Playing"
                      icon={Icon.ArrowRight}
                      shortcut={{ modifiers: ["cmd"], key: "t" }}
                      onAction={() => void transferTo(device, false)}
                    />
                    {device.supports_volume && (
                      <ActionPanel.Submenu
                        title="Set Volume"
                        icon={Icon.SpeakerOn}
                      >
                        {VOLUME_PRESETS.map((vol) => (
                          <Action
                            key={vol}
                            title={vol === 0 ? "Mute (0%)" : `${vol}%`}
                            onAction={() => void setDeviceVolume(device, vol)}
                          />
                        ))}
                      </ActionPanel.Submenu>
                    )}
                    <Action
                      title="Refresh Devices"
                      icon={Icon.ArrowClockwise}
                      shortcut={Keyboard.Shortcut.Common.Refresh}
                      onAction={() => void revalidate()}
                    />
                    <Action
                      title="Open Extension Preferences"
                      icon={Icon.Gear}
                      onAction={() => void openExtensionPreferences()}
                    />
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}
    </List>
  );
}
