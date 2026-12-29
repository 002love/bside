import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { searchShortcutLabel } from '@/components/shell/searchShortcut';
import {
  SettingsGroup,
  SettingsHint,
  SettingsNotice,
  SettingsRow,
} from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import type { UseHotkeysResult } from '@/hooks/useHotkeys';
import {
  EMPTY_HOTKEY_BINDINGS,
  HOTKEY_ACTIONS,
  formatShortcutParts,
  shortcutFromKeyboardEvent,
  type HotkeyAction,
} from '@/lib/hotkeysApi';
import { currentSettingsShortcutLabel } from '@/lib/settingsUi';
import { cn } from '@/lib/utils';

interface ActionMeta {
  label: string;
  description?: string;
}

const ACTION_META: Record<HotkeyAction, ActionMeta> = {
  play_pause: {
    label: 'Play / Pause',
  },
  next_track: {
    label: 'Next track',
  },
  previous_track: {
    label: 'Previous track',
  },
  toggle_like: {
    label: 'Like / Unlike current song',
    description: 'Saves or removes what is playing now',
  },
  listen_along: {
    label: 'Quick Listen along',
    description: 'Joins a friend who is playing, or stops if active',
  },
  toggle_mini: { label: 'Toggle mini player' },
  toggle_window: {
    label: 'Show / Hide bside',
  },
};

export function ShortcutsSettings({ hotkeys }: { hotkeys: UseHotkeysResult }) {
  const { status, save, setRecording } = hotkeys;
  const { track } = useSettingsSave();
  const [recordingAction, setRecordingAction] = useState<HotkeyAction | null>(null);
  const [focusedAction, setFocusedAction] = useState<HotkeyAction>('play_pause');
  const [actionErrors, setActionErrors] = useState<Partial<Record<HotkeyAction, string>>>({});
  const recordingRef = useRef<HotkeyAction | null>(null);

  const bindings = status?.bindings ?? EMPTY_HOTKEY_BINDINGS;
  const platform = status?.platform ?? 'unknown';
  const hasAnyBinding = HOTKEY_ACTIONS.some((action) => Boolean(bindings[action]));

  const stopRecording = useCallback(
    (resume = true) => {
      if (recordingRef.current === null) return;
      recordingRef.current = null;
      setRecordingAction(null);
      if (resume) void setRecording(false);
    },
    [setRecording],
  );

  const startRecording = useCallback(
    (action: HotkeyAction) => {
      setFocusedAction(action);
      setActionErrors((prev) => {
        if (!prev[action]) return prev;
        const next = { ...prev };
        delete next[action];
        return next;
      });
      if (recordingRef.current === action) {
        stopRecording(true);
        return;
      }
      const wasRecording = recordingRef.current !== null;
      recordingRef.current = action;
      setRecordingAction(action);
      if (!wasRecording) void setRecording(true);
    },
    [setRecording, stopRecording],
  );

  const applyBinding = useCallback(
    (action: HotkeyAction, shortcut: string | null) => {
      const next = { ...bindings, [action]: shortcut };
      const promise = save(next).then((result) => {
        if (result.ok) {
          setActionErrors((prev) => {
            if (!prev[action]) return prev;
            const cleaned = { ...prev };
            delete cleaned[action];
            return cleaned;
          });
          return true;
        }
        setActionErrors((prev) => ({
          ...prev,
          [action]: result.error ?? 'Could not save shortcut.',
        }));
        return false;
      });
      track(promise);
    },
    [bindings, save, track],
  );

  const clearAll = useCallback(() => {
    stopRecording(false);
    setActionErrors({});
    track(save({ ...EMPTY_HOTKEY_BINDINGS }).then((r) => r.ok));
  }, [save, stopRecording, track]);

  // Resume global shortcuts if the user leaves the tab or closes Settings mid-recording.
  useEffect(() => {
    return () => {
      if (recordingRef.current !== null) {
        recordingRef.current = null;
        void setRecording(false);
      }
    };
  }, [setRecording]);

  // Capture keystrokes before Radix Dialog or window-level shortcuts can handle them.
  useEffect(() => {
    if (!recordingAction) return;

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        stopRecording(true);
        return;
      }

      if (
        (event.key === 'Backspace' || event.key === 'Delete') &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        const target = recordingAction;
        stopRecording(false);
        applyBinding(target, null);
        return;
      }

      const captured = shortcutFromKeyboardEvent(event);
      if (captured.pending) return;

      if (!captured.shortcut) {
        setActionErrors((prev) => ({
          ...prev,
          [recordingAction]: captured.error ?? 'Unsupported shortcut.',
        }));
        return;
      }

      const target = recordingAction;
      stopRecording(false);
      applyBinding(target, captured.shortcut);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [applyBinding, recordingAction, stopRecording]);

  if (!status?.available) return null;

  const previewAction = recordingAction ?? focusedAction;
  const previewShortcut = bindings[previewAction];
  const previewParts = previewShortcut ? formatShortcutParts(previewShortcut, platform) : [];

  return (
    <SettingsScene
      title="Shortcuts"
      lead={
        <div className="mb-6 space-y-4">
          <SettingsHint className="text-[15.5px]">
            Work anywhere on your computer, even when bside is hidden. Click an action and press the
            keys you want.
          </SettingsHint>
          {status.platform_note && (
            <SettingsNotice tone="warning">{status.platform_note}</SettingsNotice>
          )}
        </div>
      }
      stage={
        <div className="flex flex-col justify-center px-5 py-8 sm:px-8 lg:px-14">
          <div className="max-w-[440px]">
            <p className="text-[14px] text-[var(--ink-secondary)]">
              {ACTION_META[previewAction].label}
            </p>
            <div className="mt-4 flex min-h-[64px] flex-wrap items-center gap-2.5">
              {recordingAction ? (
                <span className="inline-flex h-12 items-center rounded-[12px] border border-[var(--accent-ember)] bg-[var(--surface-group)] px-5 text-[15px] font-medium text-white">
                  Press a key combination…
                </span>
              ) : previewParts.length > 0 ? (
                previewParts.map((part, idx) => (
                  <kbd
                    key={`${part}-${idx}`}
                    className="inline-flex h-12 min-w-[48px] items-center justify-center rounded-[12px] border border-[var(--hairline)] bg-[var(--surface-group)] px-4 font-sans text-[18px] font-semibold text-white"
                  >
                    {part}
                  </kbd>
                ))
              ) : (
                <span className="text-[15px] text-[var(--ink-muted)]">Not set</span>
              )}
            </div>
            <p className="mt-3 text-[13.5px] text-[var(--ink-muted)]">
              {recordingAction
                ? 'Press Esc to cancel, or Backspace to clear.'
                : 'Empty by default so bside never conflicts with your other apps.'}
            </p>

            <div className="mt-10 border-t border-[var(--hairline)] pt-6">
              <p className="text-[14px] font-medium text-white">In bside</p>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-[13.5px] text-[var(--ink-secondary)]">
                {[
                  ['Space', 'pause'],
                  [searchShortcutLabel(), 'command palette'],
                  ['L', 'lyrics'],
                  ['Shift F', 'fullscreen'],
                  ['Shift M', 'mini player'],
                  ['T', 'text only, in fullscreen'],
                  ['+ −', 'lyrics size'],
                  ['F', 'filters'],
                  [currentSettingsShortcutLabel(), 'settings'],
                  ['Esc', 'close'],
                ].map(([keys, does]) => (
                  <span key={does}>
                    <kbd className="font-sans text-white">{keys}</kbd> {does}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      }
    >
      <SettingsGroup>
        {HOTKEY_ACTIONS.map((action) => {
          const meta = ACTION_META[action];
          const shortcut = bindings[action];
          const parts = shortcut ? formatShortcutParts(shortcut, platform) : [];
          const isRecording = recordingAction === action;
          const errorMessage = actionErrors[action] ?? status.errors[action] ?? null;

          return (
            <SettingsRow
              key={action}
              label={meta.label}
              description={meta.description}
              control={
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={
                      isRecording
                        ? `Recording shortcut for ${meta.label}`
                        : shortcut
                          ? `Change shortcut for ${meta.label}`
                          : `Set shortcut for ${meta.label}`
                    }
                    aria-pressed={isRecording}
                    onMouseEnter={() => setFocusedAction(action)}
                    onFocus={() => setFocusedAction(action)}
                    onClick={() => startRecording(action)}
                    className={cn(
                      'tactile-press inline-flex h-9 min-w-[112px] cursor-pointer items-center justify-center gap-1 rounded-[10px] border px-3 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50',
                      isRecording
                        ? 'border-[var(--accent-ember)] bg-[var(--surface-raised)] text-white'
                        : shortcut
                          ? 'border-[var(--hairline)] bg-[var(--surface-raised)] text-white hover:bg-[#2a2a32]'
                          : 'border-transparent bg-[var(--surface-raised)] text-[var(--ink-secondary)] hover:bg-[#2a2a32] hover:text-white',
                    )}
                  >
                    {isRecording ? (
                      <span>Press keys…</span>
                    ) : parts.length > 0 ? (
                      parts.map((part, idx) => (
                        <kbd key={`${part}-${idx}`} className="font-sans text-[13.5px] text-white">
                          {part}
                        </kbd>
                      ))
                    ) : (
                      <span>Record</span>
                    )}
                  </button>
                  {shortcut && !isRecording && (
                    <button
                      type="button"
                      aria-label={`Clear shortcut for ${meta.label}`}
                      onClick={() => applyBinding(action, null)}
                      className="tactile-press inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              }
            >
              {errorMessage && <SettingsHint tone="danger">{errorMessage}</SettingsHint>}
            </SettingsRow>
          );
        })}
      </SettingsGroup>

      {hasAnyBinding && (
        <div className="mt-4">
          <button type="button" onClick={clearAll} className={TEXT_LINK_CLASS}>
            Clear all shortcuts
          </button>
        </div>
      )}
    </SettingsScene>
  );
}
