import { useEffect, useMemo, useState } from 'react';
import { Check, RefreshCw, Search, X } from 'lucide-react';
import type { FriendOption } from '@/components/FriendMultiSelect';
import { UserAvatar } from '@/components/UserAvatar';
import { Switch } from '@/components/ui/switch';
import { useNotificationSettings } from '@/hooks/useNotificationSettings';
import { cn, formatRelativeTime } from '@/lib/utils';
import {
  STARTED_COOLDOWN_OPTIONS,
  type NotificationSettings,
} from '@/types/notifications';

export interface NotificationSettingsPanelProps {
  friends: FriendOption[];
}

type TestFeedback = 'sent' | 'no-receiver' | null;

const TEST_FEEDBACK_MS = 2500;

function SwitchRow({
  label,
  checked,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 cursor-pointer">
      <span className="text-xs font-medium text-white/90">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </label>
  );
}

function isMuted(settings: NotificationSettings, friend: FriendOption): boolean {
  const uri = friend.user_uri.toLowerCase();
  const name = friend.user_name.toLowerCase();
  return settings.muted_users.some((m) => {
    const lower = m.toLowerCase();
    return lower === uri || lower === name;
  });
}

export function NotificationSettingsPanel({ friends }: NotificationSettingsPanelProps) {
  const { data, error, pendingAction, update, sendTest, syncLiked } =
    useNotificationSettings(true);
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
    return (
      <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
        {error ? error.message : 'Loading notification settings...'}
      </div>
    );
  }

  const { settings, liked } = data;
  const mutedCount = muteCandidates.filter((f) => isMuted(settings, f)).length;

  const toggleMute = (friend: FriendOption) => {
    const uri = friend.user_uri.toLowerCase();
    const name = friend.user_name.toLowerCase();
    const next = isMuted(settings, friend)
      ? settings.muted_users.filter((m) => {
          const lower = m.toLowerCase();
          return lower !== uri && lower !== name;
        })
      : [...settings.muted_users, friend.user_uri];
    void update({ muted_users: next });
  };

  const handleTest = async () => {
    const delivered = await sendTest();
    if (delivered != null) setTestFeedback(delivered ? 'sent' : 'no-receiver');
  };

  const likedSyncing = liked.syncing || pendingAction === 'sync';

  return (
    <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto pr-0.5 pt-0.5">
      {/* Master switch */}
      <div className="space-y-1">
        <SwitchRow
          label="Notifications"
          checked={settings.enabled}
          onCheckedChange={(checked) => void update({ enabled: checked })}
        />
        {!data.delivery_available && (
          <p className="text-[11px] text-[var(--ink-muted)]">Shown by the bside desktop app</p>
        )}
      </div>

      <div
        aria-disabled={!settings.enabled}
        className={cn(
          'space-y-3.5 transition-opacity',
          !settings.enabled && 'pointer-events-none opacity-50',
        )}
      >
        {/* Event types */}
        <div className="space-y-3 border-t border-white/[0.06] pt-3">
          <div className="space-y-2">
            <SwitchRow
              label="Friend starts listening"
              checked={settings.friend_started}
              onCheckedChange={(checked) => void update({ friend_started: checked })}
            />
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] text-[var(--ink-muted)]">Repeat after</span>
              <div
                role="group"
                aria-label="Repeat after"
                className={cn(
                  'grid w-[168px] grid-cols-4 gap-1 rounded-[8px] bg-white/[0.04] p-0.5',
                  !settings.friend_started && 'pointer-events-none opacity-50',
                )}
              >
                {STARTED_COOLDOWN_OPTIONS.map((opt) => {
                  const active = settings.started_cooldown_min === opt.minutes;
                  return (
                    <button
                      key={opt.minutes}
                      type="button"
                      disabled={!settings.friend_started}
                      onClick={() => void update({ started_cooldown_min: opt.minutes })}
                      className={cn(
                        'tactile-press h-6 rounded-[6px] text-[11px] font-medium transition-colors cursor-pointer select-none',
                        active
                          ? 'bg-white/[0.12] text-white'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <SwitchRow
            label="Friend removes a playlist"
            checked={settings.playlist_removed}
            onCheckedChange={(checked) => void update({ playlist_removed: checked })}
          />

          <div className="space-y-1.5">
            <SwitchRow
              label="Friend plays a song you liked"
              checked={settings.liked_track}
              onCheckedChange={(checked) => void update({ liked_track: checked })}
            />
            <div className="flex items-center justify-between gap-3">
              <span className="truncate text-[11px] text-[var(--ink-muted)]">
                Liked Songs · <span className="tabular-nums">{liked.count.toLocaleString()}</span>
                {' · '}
                {liked.synced_at_ms ? `synced ${formatRelativeTime(liked.synced_at_ms).toLowerCase()}` : 'not synced yet'}
              </span>
              <button
                type="button"
                disabled={likedSyncing}
                onClick={() => void syncLiked()}
                className="tactile-press inline-flex shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className={cn('h-3 w-3', likedSyncing && 'animate-spin')} />
                <span>Sync</span>
              </button>
            </div>
            {liked.error && (
              <p className="text-[11px] text-[var(--danger)]">{liked.error}</p>
            )}
          </div>
        </div>

        {/* Muted friends */}
        <div className="space-y-2 border-t border-white/[0.06] pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--ink-muted)]">Mute friends</span>
            {mutedCount > 0 && (
              <span className="text-[11px] tabular-nums text-[var(--ink-muted)]">
                {mutedCount} muted
              </span>
            )}
          </div>

          {muteCandidates.length > 4 && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search friends..."
                className="h-8 w-full rounded-[7px] bg-white/[0.05] pr-7 pl-8 text-xs text-white placeholder:text-[var(--ink-muted)] focus:bg-white/[0.08] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--ink-muted)] transition-colors hover:text-white cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          <div className="max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
            {filteredFriends.length === 0 ? (
              <div className="py-4 text-center text-xs text-[var(--ink-muted)]">
                No friends found
              </div>
            ) : (
              filteredFriends.map((friend) => {
                const muted = isMuted(settings, friend);
                return (
                  <button
                    key={friend.user_uri}
                    type="button"
                    onClick={() => toggleMute(friend)}
                    aria-pressed={muted}
                    className={cn(
                      'group flex w-full items-center gap-2.5 rounded-[7px] px-2 py-1.5 text-left transition-colors cursor-pointer',
                      muted
                        ? 'bg-white/[0.09] text-white'
                        : 'text-[var(--ink-secondary)] hover:bg-white/[0.05] hover:text-white',
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full transition-colors',
                        muted
                          ? 'bg-white text-[#050507]'
                          : 'bg-white/[0.08] text-transparent group-hover:bg-white/[0.14]',
                      )}
                    >
                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                    </span>
                    <UserAvatar
                      name={friend.user_name}
                      imageUrl={friend.image_url}
                      size="sm"
                      isLive={friend.is_live}
                    />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-white">
                      {friend.user_name}
                    </span>
                    {muted && (
                      <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">Muted</span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Test */}
        <div className="space-y-1.5 border-t border-white/[0.06] pt-3">
          <button
            type="button"
            disabled={pendingAction === 'test'}
            onClick={() => void handleTest()}
            className="tactile-press h-8 w-full rounded-[7px] bg-white/[0.08] text-xs font-medium text-white transition-colors hover:bg-white/[0.14] disabled:opacity-50 cursor-pointer"
          >
            {testFeedback === 'sent' ? 'Sent' : 'Send test notification'}
          </button>
          {testFeedback === 'no-receiver' && (
            <p className="text-[11px] text-[var(--ink-muted)]">
              Open the desktop app to receive notifications
            </p>
          )}
        </div>
      </div>

      {error && <p className="text-[11px] text-[var(--danger)]">{error.message}</p>}
    </div>
  );
}
