import { useEffect, useMemo, useState } from 'react';
import { Bell, BellOff, Check, Heart, Loader2, RefreshCw, Search, X } from 'lucide-react';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { UserAvatar } from '@/components/UserAvatar';
import {
  SettingsButton,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl } from '@/components/ui/segmented';
import { useNotificationSettings } from '@/hooks/useNotificationSettings';
import { isUserMuted, toggleMutedUser } from '@/lib/settingsUi';
import { cn, formatRelativeTime } from '@/lib/utils';
import { STARTED_COOLDOWN_OPTIONS, type NotificationSettingsPatch } from '@/types/notifications';

type TestFeedback = 'sent' | 'no-receiver' | null;

const TEST_FEEDBACK_MS = 2600;
const SEARCH_THRESHOLD = 6;

function LoadingSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading notification settings">
      {[2, 3].map((rows, i) => (
        <div key={i} className="space-y-2.5">
          <div className="mx-1 h-3 w-28 rounded-full bg-[var(--surface-raised)]" />
          <SettingsGroup>
            {Array.from({ length: rows }).map((_, r) => (
              <div key={r} className="flex items-center justify-between gap-6 px-4 py-4">
                <div className="space-y-2">
                  <div className="h-3 w-44 rounded-full bg-[var(--surface-raised)]" />
                  <div className="h-2.5 w-64 max-w-[40vw] rounded-full bg-[var(--surface-raised)]/70" />
                </div>
                <div className="h-[22px] w-[38px] rounded-full bg-[var(--surface-raised)]" />
              </div>
            ))}
          </SettingsGroup>
        </div>
      ))}
    </div>
  );
}

export function NotificationSettings({ friends }: { friends: FriendOption[] }) {
  const { data, error, pendingAction, update, sendTest, syncLiked } =
    useNotificationSettings(true);
  const { track } = useSettingsSave();
  const [query, setQuery] = useState('');
  const [testFeedback, setTestFeedback] = useState<TestFeedback>(null);

  useEffect(() => {
    if (!testFeedback) return;
    const timer = window.setTimeout(() => setTestFeedback(null), TEST_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [testFeedback]);

  const muteCandidates = useMemo(() => friends.filter((f) => !f.is_self), [friends]);
  const filteredFriends = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return muteCandidates;
    return muteCandidates.filter((f) => f.user_name.toLowerCase().includes(q));
  }, [muteCandidates, query]);

  if (!data) {
    return error ? (
      <SettingsNotice tone="danger">
        Couldn&apos;t load notification settings. {error.message}
      </SettingsNotice>
    ) : (
      <LoadingSkeleton />
    );
  }

  const { settings, liked } = data;
  const save = (patch: NotificationSettingsPatch) => track(update(patch));
  const mutedCount = muteCandidates.filter((f) => isUserMuted(settings.muted_users, f)).length;
  const likedSyncing = liked.syncing || pendingAction === 'sync';

  const handleTest = async () => {
    const delivered = await sendTest();
    if (delivered != null) setTestFeedback(delivered ? 'sent' : 'no-receiver');
  };

  return (
    <div className="space-y-8">
      {!data.delivery_available && (
        <SettingsNotice tone="info">
          Notifications are shown by the bside desktop app. Keep it running to get them on this
          computer.
        </SettingsNotice>
      )}

      <SettingsGroup>
        <SettingsSwitchRow
          label="Desktop notifications"
          description="Get a heads-up when your friends do something worth knowing about."
          checked={settings.enabled}
          onCheckedChange={(checked) => save({ enabled: checked })}
        />
      </SettingsGroup>

      <SettingsSection title="Notify me when">
        <SettingsGroup disabled={!settings.enabled}>
          <SettingsSwitchRow
            label="A friend starts listening"
            description="Once per listening session, then again only after the quiet period."
            checked={settings.friend_started}
            onCheckedChange={(checked) => save({ friend_started: checked })}
          >
            <div
              className={cn(
                'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[10px] bg-[var(--surface-nav)]/60 py-2 pr-2 pl-3 shadow-[inset_0_0_0_1px_var(--hairline)] transition-opacity',
                !settings.friend_started && 'pointer-events-none opacity-45',
              )}
            >
              <span className="text-[12.5px] text-[var(--ink-body)]">Quiet period</span>
              <SegmentedControl
                aria-label="Quiet period before repeating"
                size="sm"
                className="w-[232px]"
                disabled={!settings.friend_started}
                value={settings.started_cooldown_min}
                options={STARTED_COOLDOWN_OPTIONS.map((o) => ({
                  value: o.minutes,
                  label: o.label,
                }))}
                onChange={(minutes) => save({ started_cooldown_min: minutes })}
              />
            </div>
          </SettingsSwitchRow>

          <SettingsSwitchRow
            label="A friend removes a playlist"
            description="When a playlist disappears from a friend's public profile."
            checked={settings.playlist_removed}
            onCheckedChange={(checked) => save({ playlist_removed: checked })}
          />

          <SettingsSwitchRow
            label="A friend plays a song you've liked"
            description="Matched against your Liked Songs on Spotify."
            checked={settings.liked_track}
            onCheckedChange={(checked) => save({ liked_track: checked })}
          >
            <div className="flex items-center justify-between gap-3 rounded-[10px] bg-[var(--surface-nav)]/60 py-2 pr-2 pl-3 shadow-[inset_0_0_0_1px_var(--hairline)]">
              <div className="flex min-w-0 items-center gap-2.5 text-[12.5px]">
                <Heart className="h-3.5 w-3.5 shrink-0 fill-[var(--spotify)] text-[var(--spotify)]" />
                <span className="truncate text-[var(--ink-body)]">
                  <span className="font-medium text-white tabular-nums">
                    {liked.count.toLocaleString()}
                  </span>{' '}
                  Liked Songs
                  <span className="mx-1.5 text-[var(--ink-muted)]">·</span>
                  {likedSyncing
                    ? 'Syncing…'
                    : liked.synced_at_ms
                      ? `synced ${formatRelativeTime(liked.synced_at_ms).toLowerCase()}`
                      : 'not synced yet'}
                </span>
              </div>
              <SettingsButton
                variant="ghost"
                className="h-7 px-2.5 text-[12px]"
                disabled={likedSyncing}
                onClick={() => void syncLiked()}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', likedSyncing && 'animate-spin')} />
                Sync now
              </SettingsButton>
            </div>
            {liked.error && (
              <p className="mt-2 text-[12px] text-[var(--danger)]">{liked.error}</p>
            )}
          </SettingsSwitchRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="Muted friends"
        description="You won't hear about anything muted friends do."
        aside={
          mutedCount > 0 && <span className="tabular-nums">{mutedCount} muted</span>
        }
        className={cn(!settings.enabled && 'pointer-events-none opacity-45')}
      >
        {muteCandidates.length > SEARCH_THRESHOLD && (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search friends"
              aria-label="Search friends to mute"
              className="h-9 w-full rounded-[10px] bg-[var(--surface-group)] pr-9 pl-9 text-[13px] text-white shadow-[inset_0_0_0_1px_var(--hairline)] transition-shadow placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_var(--hairline-strong),0_0_0_3px_rgba(255,255,255,0.06)] focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute top-1/2 right-2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[6px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        <SettingsGroup>
          {filteredFriends.length === 0 ? (
            <p className="px-4 py-6 text-center text-[12.5px] text-[var(--ink-body)]">
              {muteCandidates.length === 0
                ? 'Friends show up here once bside has seen them listen.'
                : `No friends match “${query.trim()}”`}
            </p>
          ) : (
            filteredFriends.map((friend) => {
              const muted = isUserMuted(settings.muted_users, friend);
              return (
                <div
                  key={friend.user_uri}
                  className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.02]"
                >
                  <UserAvatar
                    name={friend.user_name}
                    imageUrl={friend.image_url}
                    size="md"
                    isLive={friend.is_live}
                  />
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate text-[13px] font-medium transition-colors',
                      muted ? 'text-[var(--ink-body)]' : 'text-white',
                    )}
                  >
                    {friend.user_name}
                  </span>
                  <button
                    type="button"
                    aria-pressed={muted}
                    aria-label={`${muted ? 'Unmute' : 'Mute'} ${friend.user_name}`}
                    onClick={() =>
                      save({ muted_users: toggleMutedUser(settings.muted_users, friend) })
                    }
                    className={cn(
                      'tactile-press inline-flex h-7 w-[92px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] text-[12px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
                      muted
                        ? 'bg-[var(--danger-soft)] text-[#ff9ea2] shadow-[inset_0_0_0_1px_rgba(240,106,112,0.25)] hover:bg-[rgba(240,106,112,0.22)]'
                        : 'text-[var(--ink-body)] shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised)] hover:text-white',
                    )}
                  >
                    {muted ? (
                      <BellOff className="h-3.5 w-3.5" />
                    ) : (
                      <Bell className="h-3.5 w-3.5" />
                    )}
                    {muted ? 'Muted' : 'Mute'}
                  </button>
                </div>
              );
            })
          )}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Check delivery">
        <SettingsGroup disabled={!settings.enabled}>
          <SettingsRow
            label="Send a test notification"
            description="Make sure notifications reach this computer."
            control={
              <SettingsButton
                disabled={pendingAction === 'test'}
                onClick={() => void handleTest()}
                className="min-w-[96px]"
              >
                {pendingAction === 'test' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : testFeedback === 'sent' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[var(--accent-sage)]" />
                    Sent
                  </>
                ) : (
                  'Send test'
                )}
              </SettingsButton>
            }
          />
        </SettingsGroup>
        {testFeedback === 'no-receiver' && (
          <SettingsNotice tone="warning">
            No desktop app picked it up. Open bside on your computer to receive notifications.
          </SettingsNotice>
        )}
      </SettingsSection>

      {error && <SettingsNotice tone="danger">{error.message}</SettingsNotice>}
    </div>
  );
}
