import { useEffect, useState, type ReactNode } from 'react';
import { BellOff, Search } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { UserAvatar } from '@/components/UserAvatar';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHint,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { TEXT_INPUT_CLASS, TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { useNotificationSettings } from '@/hooks/useNotificationSettings';
import { isUserMuted, toggleMutedUser } from '@/lib/settingsUi';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { LiveFriendItem } from '@/types/api';
import {
  STARTED_COOLDOWN_OPTIONS,
  type NotificationSettingsPatch,
  type NotificationSettingsResponse,
} from '@/types/notifications';

const TEST_FEEDBACK_MS = 4000;
/** Two rows of faces; the rest is a click away. */
const FACES_SHOWN = 10;

const TITLE = 'Notifications';

export interface NotificationSettingsProps {
  friends: FriendOption[];
  liveFriends: readonly LiveFriendItem[];
}

export function NotificationSettings({ friends, liveFriends }: NotificationSettingsProps) {
  const notifications = useNotificationSettings(true);
  const { data, error } = notifications;

  if (!data) {
    return (
      <SettingsScene
        title={TITLE}
        lead={
          error && (
            <SettingsHint tone="danger">
              Couldn&apos;t load these settings. {error.message}
            </SettingsHint>
          )
        }
        stage={null}
      >
        {null}
      </SettingsScene>
    );
  }
  return (
    <LoadedSettings
      {...notifications}
      data={data}
      friends={friends.filter((f) => !f.is_self)}
      liveFriends={liveFriends}
    />
  );
}

function LoadedSettings({
  data,
  error,
  pendingAction,
  update,
  sendTest,
  syncLiked,
  friends,
  liveFriends,
}: Omit<ReturnType<typeof useNotificationSettings>, 'data'> & {
  data: NotificationSettingsResponse;
} & NotificationSettingsProps) {
  const { track } = useSettingsSave();
  const { settings, liked } = data;
  const [testResult, setTestResult] = useState<'sent' | 'no-receiver' | null>(null);
  // The examples stay the same while the page is open, whoever starts or stops playing.
  const [candidates] = useState(() => liveFriends.filter((f) => f.track_name));

  useEffect(() => {
    if (testResult !== 'sent') return;
    const timer = window.setTimeout(() => setTestResult(null), TEST_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [testResult]);

  const save = (patch: NotificationSettingsPatch) => track(update(patch));
  const isLikedSyncing = liked.syncing || pendingAction === 'sync';

  const [first, second = first] = candidates.filter((f) => !isUserMuted(settings.muted_users, f));
  const firstName = first?.user_name ?? 'A friend';
  const line = (friend: LiveFriendItem | undefined) =>
    friend ? `${friend.track_name} — ${friend.all_artists}` : 'Song — Artist';
  const other =
    friends.find(
      (f) =>
        !isUserMuted(settings.muted_users, f) &&
        f.user_uri !== first?.user_uri &&
        f.user_uri !== second?.user_uri,
    )?.user_name ?? 'A friend';

  const handleTest = async () => {
    const delivered = await sendTest();
    if (delivered !== null) setTestResult(delivered ? 'sent' : 'no-receiver');
  };

  return (
    <SettingsScene
      title={TITLE}
      lead={
        <SettingsGroup>
          <SettingsSwitchRow
            label="Show them"
            description={
              !data.delivery_available &&
              'They come from the bside desktop app, so keep it running on this computer.'
            }
            checked={settings.enabled}
            onCheckedChange={(enabled) => save({ enabled })}
          />
        </SettingsGroup>
      }
      stage={
        <div
          className={cn(
            'grid w-full max-w-[680px] content-center gap-8 self-center px-5 py-9 transition-opacity duration-200 sm:px-8 lg:mx-auto lg:py-0',
            !settings.enabled && 'opacity-40',
          )}
        >
          <Example
            title={`${firstName} is listening`}
            body={line(first)}
            switchLabel="A friend starts listening"
            checked={settings.friend_started}
            disabled={!settings.enabled}
            onCheckedChange={(friend_started) => save({ friend_started })}
          >
            <span className="mr-auto">Same friend again after</span>
            <SegmentedControl
              aria-label="Same friend again after"
              variant="plain"
              disabled={!settings.enabled || !settings.friend_started}
              value={settings.started_cooldown_min}
              options={STARTED_COOLDOWN_OPTIONS.map((o) => ({ value: o.minutes, label: o.label }))}
              onChange={(started_cooldown_min) => save({ started_cooldown_min })}
            />
          </Example>
          <Example
            title={`${second?.user_name ?? 'A friend'} is playing a song you liked`}
            body={line(second)}
            switchLabel="A friend plays a song you liked"
            checked={settings.liked_track}
            disabled={!settings.enabled}
            onCheckedChange={(liked_track) => save({ liked_track })}
          >
            <span className={cn('mr-auto', liked.error && 'text-[#ff9ea2]')}>
              {liked.error ??
                `${liked.count.toLocaleString()} songs, ${
                  isLikedSyncing
                    ? 'syncing'
                    : liked.synced_at_ms
                      ? `synced ${formatRelativeTime(liked.synced_at_ms).toLowerCase()}`
                      : 'not synced yet'
                }`}
            </span>
            <button
              type="button"
              disabled={isLikedSyncing}
              onClick={() => void syncLiked()}
              className={TEXT_LINK_CLASS}
            >
              Sync now
            </button>
          </Example>
          <Example
            title={`${other} removed a playlist`}
            body={'"Late Night" is gone from their profile'}
            switchLabel="A friend removes a playlist"
            checked={settings.playlist_removed}
            disabled={!settings.enabled}
            onCheckedChange={(playlist_removed) => save({ playlist_removed })}
          />
        </div>
      }
    >
      <div
        className={cn(
          'transition-opacity duration-200',
          !settings.enabled && 'pointer-events-none opacity-40',
        )}
      >
        <MutedFriends
          friends={friends}
          muted={settings.muted_users}
          onChange={(muted_users) => save({ muted_users })}
        />
        <div className="mt-7 flex flex-wrap items-center gap-x-4 gap-y-2">
          <SettingsButton disabled={pendingAction === 'test'} onClick={() => void handleTest()}>
            Send a test
          </SettingsButton>
          <span role="status" className="text-[14px] text-[var(--ink-secondary)]">
            {testResult === 'sent' && 'Sent. It should be on your screen now.'}
            {testResult === 'no-receiver' && 'Open the bside desktop app first, then try again.'}
          </span>
        </div>
      </div>
      {error && (
        <SettingsHint tone="danger" className="mt-4">
          {error.message}
        </SettingsHint>
      )}
    </SettingsScene>
  );
}

/** A notification as it will look, with the switch for its kind next to it. */
function Example({
  title,
  body,
  switchLabel,
  checked,
  disabled,
  onCheckedChange,
  children,
}: {
  title: string;
  body: string;
  switchLabel: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 sm:gap-x-8">
      <div
        aria-hidden="true"
        className={cn(
          'flex items-center gap-3 rounded-[18px] bg-[#26262d] px-4 py-3.5 transition-opacity duration-200',
          !checked && 'opacity-35',
        )}
      >
        <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[9px] bg-black">
          <BrandMark size={28} />
        </span>
        <div className="min-w-0 flex-1 text-[14px] leading-[1.35]">
          <p className="truncate font-semibold text-white">{title}</p>
          <p className="truncate text-[#d6d6de]">{body}</p>
        </div>
        <span className="self-start text-[13px] text-[var(--ink-secondary)] max-sm:hidden">
          now
        </span>
      </div>
      <Switch
        size="md"
        aria-label={switchLabel}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
      {children && (
        <div
          className={cn(
            'flex min-h-10 flex-wrap items-center justify-end gap-x-4 pt-1.5 pl-4 text-[14px] text-[var(--ink-secondary)] transition-opacity duration-200',
            !checked && 'opacity-45',
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function MutedFriends({
  friends,
  muted,
  onChange,
}: {
  friends: FriendOption[];
  muted: string[];
  onChange: (muted: string[]) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  // Muted friends come first, but nobody changes places under the pointer.
  const [initiallyMuted] = useState(muted);

  const ordered = [
    ...friends.filter((f) => isUserMuted(initiallyMuted, f)),
    ...friends.filter((f) => !isUserMuted(initiallyMuted, f)),
  ];
  const wanted = query.trim().toLowerCase();
  const found = ordered.filter((f) => f.user_name.toLowerCase().includes(wanted));
  const shown = showAll ? found : ordered.slice(0, FACES_SHOWN);

  return (
    <section aria-labelledby="never-about" className="pt-5 lg:pt-4">
      <h3 id="never-about" className="text-[15.5px] text-white">
        Never about
      </h3>
      {friends.length === 0 && (
        <SettingsHint className="mt-2">
          Your friends show up here once bside has seen them listen.
        </SettingsHint>
      )}
      {showAll && (
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a friend"
            aria-label="Find a friend"
            className={cn(TEXT_INPUT_CLASS, 'pl-10')}
          />
        </div>
      )}
      <div className="mt-4 grid grid-cols-5 gap-x-2 gap-y-4">
        {shown.map((friend) => {
          const isMuted = isUserMuted(muted, friend);
          return (
            <button
              key={friend.user_uri}
              type="button"
              aria-pressed={isMuted}
              aria-label={`Never about ${friend.user_name}`}
              onClick={() => onChange(toggleMutedUser(muted, friend))}
              className={cn(
                'group flex min-w-0 cursor-pointer flex-col items-center gap-2 rounded-[8px] text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
                isMuted ? 'text-white' : 'text-[var(--ink-secondary)] hover:text-white',
              )}
            >
              <span className="relative">
                <UserAvatar
                  name={friend.user_name}
                  imageUrl={friend.image_url}
                  size="xl"
                  className={cn(
                    'h-[60px] w-[60px] transition-[opacity,filter] duration-200',
                    isMuted ? 'opacity-30 grayscale' : 'group-hover:opacity-80',
                  )}
                />
                {isMuted && <BellOff className="absolute inset-0 m-auto h-5 w-5 text-white" />}
              </span>
              <span className="w-full truncate text-center">{friend.user_name}</span>
            </button>
          );
        })}
      </div>
      {showAll && found.length === 0 && (
        <SettingsHint>Nobody is called “{query.trim()}”.</SettingsHint>
      )}
      {!showAll && ordered.length > FACES_SHOWN && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className={cn(TEXT_LINK_CLASS, 'mt-5')}
        >
          All {ordered.length} friends
        </button>
      )}
    </section>
  );
}
