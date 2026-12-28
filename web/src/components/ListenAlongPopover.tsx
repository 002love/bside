import { memo, type RefObject } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { InfoTooltip } from '@/components/InfoTooltip';
import { PixelEq } from '@/components/PixelEq';
import { HeadphonesIcon, PauseIcon, SyncIcon } from '@/components/playerIcons';
import { PopoverSurface } from '@/components/ui/popover';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import * as headless from '@/headless';
import type { ListenAlongProgress, UseListenAlongStateResult } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import { formatListenAlongStatus } from '@/lib/listenAlongUi';
import { cn, formatDuration } from '@/lib/utils';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

const HAS_SPLIT_LISTEN_ALONG_HOOKS =
  Object.prototype.hasOwnProperty.call(headless, 'useListenAlongState') &&
  Object.prototype.hasOwnProperty.call(headless, 'useListenAlongProgress');

function useListenAlongProgressSafe(): ListenAlongProgress {
  if (HAS_SPLIT_LISTEN_ALONG_HOOKS) {
    return headless.useListenAlongProgress();
  }
  const ctx = headless.useListenAlongContext();
  return {
    estimatedHostPositionMs: ctx.estimatedHostPositionMs ?? null,
    hostProgress: ctx.hostProgress ?? null,
  };
}

/** Isolated 500ms clock consumer inside the Listen Along popover. */
const ActiveHostProgress = memo(function ActiveHostProgress({
  durationMs,
  accentColor,
}: {
  durationMs: number;
  accentColor: string;
}) {
  const { estimatedHostPositionMs, hostProgress } = useListenAlongProgressSafe();
  if (hostProgress == null) return null;
  return (
    <div className="space-y-1">
      <div className="h-[2px] w-full overflow-hidden rounded-full bg-white/[0.12]">
        <div
          className="h-full w-full origin-left rounded-full transition-[transform,background-color] duration-500 ease-linear"
          style={{
            transform: `scaleX(${hostProgress})`,
            backgroundColor: accentColor,
          }}
        />
      </div>
      <div className="flex justify-between text-[12px] tabular-nums text-[var(--ink-muted)]">
        <span>
          {estimatedHostPositionMs != null ? formatDuration(estimatedHostPositionMs) : '--:--'}
        </span>
        <span>{formatDuration(durationMs)}</span>
      </div>
    </div>
  );
});

const LiveHostOption = memo(function LiveHostOption({
  friend,
  avatarUrl,
  disabled,
  onSelect,
}: {
  friend: LiveFriendItem;
  avatarUrl: string | null;
  disabled: boolean;
  onSelect: () => void;
}) {
  const palette = useCoverAccent(friend.cover_url, friend.track_uri || friend.track_name);
  const songLine = [friend.track_name, friend.all_artists].filter(Boolean).join(' · ');

  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      className="group tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left transition-colors hover:bg-white/[0.06] focus-visible:bg-white/[0.06] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
    >
      <UserAvatar
        name={friend.user_name}
        imageUrl={avatarUrl}
        size="md"
        isLive
        ringColor={palette.accent}
        disableCrossfade
        className="h-9 w-9 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium leading-[1.3] text-white">
          {friend.user_name}
        </div>
        <div className="mt-0.5 truncate text-[12px] leading-[1.3] text-[var(--ink-secondary)]">
          {songLine}
        </div>
      </div>
      {friend.cover_url ? (
        <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-[6px] ring-1 ring-inset ring-white/10">
          <CoverArt
            src={friend.cover_url}
            alt={friend.track_name}
            size="sm"
            disableCrossfade
            className="h-full w-full rounded-none ring-0"
          />
          <span
            aria-hidden="true"
            className="absolute inset-0 flex items-center justify-center bg-black/60 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            <HeadphonesIcon className="h-4 w-4" />
          </span>
        </div>
      ) : (
        <HeadphonesIcon className="h-[18px] w-[18px] shrink-0 text-[var(--ink-muted)] transition-colors group-hover:text-white group-focus-visible:text-white" />
      )}
    </button>
  );
});

export interface ListenAlongPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  sideOffset: number;
  listenAlong: UseListenAlongStateResult;
  liveHosts: readonly LiveFriendItem[];
  avatarMap: AvatarMap;
  hostAvatarUrl: string | null;
  hostAccent: string;
  onOpenFriend?: (userUri: string) => void;
  onOpenSettings?: () => void;
}

export const ListenAlongPopover = memo(function ListenAlongPopover({
  open,
  onClose,
  anchorRef,
  sideOffset,
  listenAlong,
  liveHosts,
  avatarMap,
  hostAvatarUrl,
  hostAccent,
  onOpenFriend,
  onOpenSettings,
}: ListenAlongPopoverProps) {
  const target = listenAlong.active ? listenAlong.target : null;
  const statusInfo = formatListenAlongStatus(
    listenAlong.status,
    listenAlong.driftMs,
    listenAlong.state?.last_error ?? null,
  );
  const pickableHosts = target
    ? liveHosts.filter((friend) => friend.user_uri !== target.user_uri)
    : liveHosts;

  return (
    <PopoverSurface
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      sideOffset={sideOffset}
      preferredWidth={304}
      align="end"
      aria-label="Listen along"
      className="flex flex-col overflow-hidden"
    >
      {open && (
        <>
          <div className="px-4 pt-3.5 pb-1.5">
            <span className="text-[13px] font-semibold tracking-tight text-white">
              Listen along
            </span>
          </div>

          <div className="max-h-[360px] overflow-y-auto px-2 pb-2.5">
            {target && (
              <div className="mb-1.5 space-y-2.5 rounded-[10px] bg-[var(--surface-group)] p-2.5">
                <div className="flex items-center justify-between gap-2">
                  {onOpenFriend ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenFriend(target.user_uri);
                      }}
                      title={`Open ${target.user_name}`}
                      className="tactile-press flex min-w-0 cursor-pointer items-center gap-2 text-left hover:underline"
                    >
                      <UserAvatar
                        name={target.user_name}
                        imageUrl={hostAvatarUrl}
                        size="sm"
                        isLive={target.playing}
                        ringColor={hostAccent}
                      />
                      <span className="truncate text-xs font-semibold text-white">
                        {target.user_name}
                      </span>
                    </button>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2">
                      <UserAvatar
                        name={target.user_name}
                        imageUrl={hostAvatarUrl}
                        size="sm"
                        isLive={target.playing}
                        ringColor={hostAccent}
                      />
                      <span className="truncate text-xs font-semibold text-white">
                        {target.user_name}
                      </span>
                    </div>
                  )}
                  {listenAlong.status === 'synced' ? (
                    <span
                      className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium"
                      style={{ color: hostAccent }}
                    >
                      <PixelEq active={target.playing} color={hostAccent} className="h-2.5 shrink-0" />
                      Synced
                    </span>
                  ) : (
                    <span
                      className={cn(
                        'shrink-0 text-[12px] tabular-nums',
                        statusInfo.tone === 'warning' && 'text-[var(--warning)]',
                        statusInfo.tone === 'danger' && 'text-[var(--danger)]',
                        (statusInfo.tone === 'accent' || statusInfo.tone === 'default') &&
                          'text-[var(--ink-secondary)]',
                      )}
                    >
                      {statusInfo.shortLabel}
                    </span>
                  )}
                </div>

                {target.track_name ? (
                  <div className="flex items-center gap-2.5">
                    <CoverArt
                      src={target.cover_url}
                      alt={target.track_name}
                      size="sm"
                      className="h-9 w-9 shrink-0 rounded-[6px]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-white">
                        {target.track_name}
                      </div>
                      <div className="truncate text-[12px] text-[var(--ink-secondary)]">
                        {target.all_artists}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-[12px] text-[var(--ink-secondary)]">
                    Waiting for {target.user_name} to play…
                  </div>
                )}

                {target.playing && target.duration_ms != null && (
                  <ActiveHostProgress
                    durationMs={target.duration_ms}
                    accentColor={hostAccent}
                  />
                )}

                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void listenAlong.resync()}
                    disabled={listenAlong.pendingAction === 'resync'}
                    className={cn(
                      'tactile-press inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[8px] text-[12px] transition-colors disabled:opacity-50',
                      listenAlong.diverged || listenAlong.status === 'error'
                        ? 'bg-[var(--warning)] font-semibold text-[#09090b] hover:bg-[#f5c470]'
                        : 'bg-[var(--surface-raised)] font-medium text-white hover:bg-[var(--surface-raised-hover)]',
                    )}
                  >
                    <SyncIcon
                      className={cn(
                        'h-4 w-4',
                        listenAlong.pendingAction === 'resync' && 'animate-spin',
                      )}
                    />
                    <span>{listenAlong.diverged ? 'Rejoin' : 'Resync'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      void listenAlong.stop();
                    }}
                    disabled={listenAlong.pendingAction === 'stop'}
                    className="tactile-press inline-flex h-8 cursor-pointer items-center justify-center rounded-[8px] bg-[var(--surface-raised)] px-3 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised-hover)] hover:text-white disabled:opacity-50"
                  >
                    Stop
                  </button>
                  <InfoTooltip content="Stop and pause playback" side="top">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        void listenAlong.stop({ pause_playback: true });
                      }}
                      disabled={listenAlong.pendingAction === 'stop'}
                      aria-label="Stop and pause playback"
                      className="tactile-press-icon inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] bg-[var(--surface-raised)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised-hover)] hover:text-white disabled:opacity-50"
                    >
                      <PauseIcon className="h-4 w-4" />
                    </button>
                  </InfoTooltip>
                </div>
              </div>
            )}

            {pickableHosts.length > 0 ? (
              <div>
                {target && (
                  <div className="px-2.5 pt-1.5 pb-1 text-[12px] font-medium text-[var(--ink-muted)]">
                    Also playing
                  </div>
                )}
                <div className="space-y-0.5">
                  {pickableHosts.map((friend) => (
                    <LiveHostOption
                      key={friend.user_uri}
                      friend={friend}
                      avatarUrl={
                        friend.user_image_url ??
                        lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
                      }
                      disabled={listenAlong.pendingAction === 'start'}
                      onSelect={() => {
                        onClose();
                        void listenAlong.toggle(friend.user_uri);
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : (
              !target && (
                <div className="space-y-1 px-2.5 py-5 text-center">
                  <div className="text-xs font-medium text-white/85">
                    No friends playing right now
                  </div>
                  <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    You can also start Listen along from any friend&apos;s page.
                  </p>
                </div>
              )
            )}

            {onOpenSettings && (
              <div className="mt-1.5 border-t border-[var(--hairline)] pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="tactile-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-left text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  <span>Listen along settings</span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </PopoverSurface>
  );
});
