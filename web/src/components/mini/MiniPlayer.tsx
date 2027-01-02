import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { Minus, PanelsTopLeft, Pin, Plus } from 'lucide-react';
import { ChangeNotice } from '@/components/library/edit/ChangeNotice';
import { question } from '@/components/library/edit/dialogs';
import { tellTrouble } from '@/components/library/edit/notice';
import { PendingEdit } from '@/components/library/edit/PendingEdit';
import { closePicker, useOpenedPicker } from '@/components/library/edit/picker';
import { SaveButton } from '@/components/library/edit/SaveButton';
import { LibraryProvider, type LibraryNav, type LibraryPeople } from '@/components/library/LibraryNav';
import {
  CloseIcon,
  ExpandIcon,
  PreviousIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  ShuffleIcon,
  RepeatIcon,
  RepeatOneIcon,
  VolumeIcon,
} from '@/components/playerIcons';
import { useListenAlongState } from '@/headless';
import { useJam } from '@/hooks/useJam';
import {
  usePlaybackTransport,
  useSeekSlider,
  useTransportPosition,
  type Seeking,
} from '@/hooks/usePlaybackTransport';
import { useSpaceKey } from '@/hooks/useSpaceKey';
import { useCoverAccent } from '@/lib/extractColor';
import { whenIdle } from '@/lib/idle';
import { jamButtons } from '@/lib/jamApi';
import { chooseMini, miniAction, presets, presetKeys, scales, useMiniChoice } from '@/lib/miniPlayer';
import { isMiniHotkey, isTypingTarget } from '@/lib/nowPlaying';
import { createPart } from '@/lib/part';
import { getNextRepeatMode, getNextShuffleMode } from '@/lib/playerApi';
import { useServerGone } from '@/lib/serverReach';
import { formatDuration } from '@/lib/utils';
import { MiniArt } from './MiniLook';
import { MiniLyrics } from './MiniLyrics';

/** Most of the time the window only plays. Their file comes once the player is there. */
const dialogs = createPart(() => import('./MiniDialogs').then((m) => m.MiniDialogs));
const goBack = () => miniAction('main');
const wayland = window.__bsideWayland;
// The same ones every time, or the dialogs would be drawn with the player.
const NAV: LibraryNav = { selfUri: null, refreshTick: 0, open: goBack, showRebuilt: goBack };
const PEOPLE: LibraryPeople = { liveFriends: [], friends: [], avatarMap: {} };

// Serialize native size changes. An older request must never win over the last click.
let resizing = Promise.resolve();
function useWindowLayout(optionsOpen: boolean, pickerOpen: boolean) {
  const { preset, pinned, keepMain, sizes } = useMiniChoice();
  const scale = sizes[preset] ?? 1;
  const { width, height } = presets[preset];
  const shownHeight = optionsOpen ? Math.max(height, 180) : height;
  useEffect(() => {
    const args = {
      preset,
      keepMain,
      pinned: pinned && !wayland,
      width: Math.round(width * scale),
      height: Math.max(pickerOpen ? 450 : 0, Math.round(shownHeight * scale)),
    };
    resizing = resizing
      .then(() => window.__TAURI_INTERNALS__?.invoke('mini_layout', args))
      .catch(() => tellTrouble('Could not resize the mini player.'));
  }, [preset, pinned, keepMain, scale, width, shownHeight, pickerOpen]);
  return { preset, pinned, scale, width, height: shownHeight, sizes };
}

/**
 * The seek bar. It alone carries `--played`: on the whole player it would style every element again
 * each second.
 */
function MiniSlider({ seeking, circular }: { seeking: Seeking; circular: boolean }) {
  const { position, seekHandlers } = useSeekSlider(seeking, circular);
  const { positionMs, durationMs, progress } = position;
  return (
    <div
      className="mini-slider"
      style={{ '--played': progress * 100 + '%' } as CSSProperties}
      role="slider"
      aria-label="Seek position"
      tabIndex={seeking.canSeek ? 0 : -1}
      aria-disabled={!seeking.canSeek}
      aria-valuemin={0}
      aria-valuemax={durationMs}
      aria-valuenow={Math.round(positionMs)}
      aria-valuetext={formatDuration(positionMs)}
      {...seekHandlers}
    />
  );
}

function MiniTime({ seeking, of }: { seeking: Seeking; of: 'position' | 'duration' }) {
  const { positionMs, durationMs } = useTransportPosition(seeking);
  return <span>{formatDuration(of === 'position' ? positionMs : durationMs)}</span>;
}

export default function MiniPlayer() {
  const [options, setOptions] = useState(false);
  const picker = useOpenedPicker();
  const dialog = question.use();
  const cancel = (picker && closePicker) ?? (dialog && question.close);
  const MiniDialogs = dialogs.use(!!cancel);
  useEffect(() => whenIdle(dialogs.preload), []);
  const { preset, pinned, scale, width, height, sizes } = useWindowLayout(
    options,
    !!picker || !!dialog,
  );
  const vinyl = preset === 'vinyl';
  const jam = useJam();
  const room = jam.isOn ? jam.state : null;
  const { canPause, canMove, canChangeModes, areForEveryone } = jamButtons(room);
  const member = room?.role === 'member' && areForEveryone;
  const along = useListenAlongState();
  const {
    player,
    canSeek,
    seeking,
    canPlayPause: canToggle,
    isActivelyPlaying,
    playToggleBusy,
    handlePrevious,
  } = usePlaybackTransport({ canMove });
  const { track, activeDevice, restrictions } = player;
  const gone = useServerGone();
  const palette = useCoverAccent(track?.cover_url, track?.uri);
  const canPlayPause = canToggle && canPause;
  const play = () => void player.togglePlay();
  useSpaceKey(play, canPlayPause && !picker && !dialog);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const focusFrame = useRef(0);
  const closeOptions = useCallback(() => {
    setOptions(false);
    cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() =>
      optionsButton.current?.focus({ preventScroll: true }),
    );
  }, []);
  useEffect(() => () => cancelAnimationFrame(focusFrame.current), []);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || picker || dialog) return;
      if (
        isTypingTarget(event.target) &&
        !(event.target instanceof HTMLInputElement && event.target.type === 'range')
      )
        return;
      if (event.key === 'Escape' && options) closeOptions();
      if (isMiniHotkey(event) && !event.repeat) goBack();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [picker, dialog, options, closeOptions]);
  useEffect(() => {
    if (player.error)
      tellTrouble(
        player.error.code === 'network_error' ? 'bside did not answer.' : player.error.message,
      );
  }, [player.error]);

  const [preview, setPreview] = useState<{ id: string; percent: number } | null>(null);
  const volume = activeDevice?.supports_volume
    ? preview?.id === activeDevice.id
      ? preview.percent
      : activeDevice.volume_percent
    : null;
  const setVolume = (level: number) => {
    if (activeDevice) setPreview({ id: activeDevice.id, percent: Math.max(0, Math.min(100, level)) });
  };
  // Coalesce trackpad events and slider drags. A change of device cancels the gesture.
  const commit = player.setVolume;
  useEffect(() => {
    if (!preview) return;
    const timer = window.setTimeout(() => {
      if (activeDevice?.id === preview.id) void commit(preview.percent, preview.id);
      setPreview(null);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [preview, activeDevice?.id, commit]);
  const shuffle = member
    ? room.shuffle
      ? room.smart_shuffle
        ? 'smart'
        : 'on'
      : 'off'
    : player.shuffleMode;
  const repeat = member ? (room.repeat_mode ?? 'off') : player.repeatMode;
  const dj = (member ? room.context : player.context)?.context_type === 'dj';
  const canSkip = canMove && !!(track || (member && room.track));
  const sizeIndex = scales.indexOf(scale);
  const resize = (step: number) =>
    chooseMini({ sizes: { ...sizes, [preset]: scales[sizeIndex + step] } });
  const slider = <MiniSlider seeking={seeking} circular={vinyl} />;
  const detail = gone ? 'bside is not responding' : track?.all_artists || 'Open bside to choose music';
  const activity = jam.isOn
    ? 'Jam'
    : along.active && along.target
      ? 'With ' + along.target.user_name
      : '';
  return (
    <>
      <main
        className="mini-face"
        data-preset={preset}
        data-empty={!track || gone}
        style={
          {
            width,
            height,
            zoom: scale,
            '--mini-color': palette.accent,
            '--accent-ember': palette.accent,
            '--mini-field': palette.field,
          } as CSSProperties
        }
        onDragStart={(event) => event.preventDefault()}
        onMouseDown={(event) => {
          if (
            event.button !== 0 ||
            (event.target as Element).closest('button,input,[role=slider],[data-scroll]')
          )
            return;
          event.preventDefault();
          miniAction('drag');
        }}
        onWheel={(event) => {
          if (
            volume === null ||
            !event.deltaY ||
            event.ctrlKey ||
            (event.target as Element).closest('[data-scroll]')
          )
            return;
          setVolume(volume - Math.sign(event.deltaY) * 2);
        }}
      >
        <div key={preset} className="mini-content" hidden={options}>
          <MiniArt
            preset={preset}
            track={track}
            playing={isActivelyPlaying && !player.isBuffering && !gone}
            progress={seeking}
          />
          {vinyl && slider}
          <div className="mini-info">
            <div
              className="truncate text-[17px] leading-[21px] font-semibold tracking-tight"
              title={track?.name}
            >
              {track?.name || 'Nothing playing'}
            </div>
            <div
              className="mini-artist mt-0.5 truncate text-[13px] leading-[18px] text-[var(--ink-secondary)]"
              title={detail}
            >
              {activity && <span>{activity} · </span>}
              {detail}
            </div>
          </div>
          {track && (
            <div className="mini-save">
              <SaveButton
                song={{
                  uri: track.uri,
                  name: track.name,
                  artistNames: track.all_artists,
                  coverUrl: track.cover_url,
                }}
              />
            </div>
          )}
          {preset === 'lyrics' && <MiniLyrics />}
          <div className="mini-transport">
            <button
              title="Previous"
              aria-label="Previous"
              disabled={!canSkip && !(canMove && canSeek)}
              onClick={handlePrevious}
            >
              <PreviousIcon />
            </button>
            <button
              title={isActivelyPlaying ? 'Pause' : 'Play'}
              aria-label={isActivelyPlaying ? 'Pause' : 'Play'}
              disabled={!canPlayPause || playToggleBusy}
              onClick={play}
            >
              {isActivelyPlaying ? <PauseIcon className="size-7" /> : <PlayIcon className="size-7" />}
            </button>
            <button
              title="Next"
              aria-label="Next"
              disabled={!canSkip}
              onClick={() => void player.next()}
            >
              <NextIcon />
            </button>
          </div>
          <div className="mini-seek">
            <MiniTime seeking={seeking} of="position" />
            {!vinyl && slider}
            <MiniTime seeking={seeking} of="duration" />
          </div>
          <div className="mini-tools">
            <button
              disabled={wayland}
              title={wayland ? 'Use Keep Above in your window manager' : 'Always on top'}
              aria-label="Always on top"
              aria-pressed={!wayland && pinned}
              onClick={() => chooseMini({ pinned: !pinned })}
            >
              <Pin />
            </button>
            <button
              title="Player options"
              aria-label="Player options"
              ref={optionsButton}
              onClick={() => setOptions(true)}
            >
              <PanelsTopLeft />
            </button>
            <button title="Open bside (Shift+M)" aria-label="Open bside" onClick={goBack}>
              <ExpandIcon />
            </button>
            <button
              title="Close mini player"
              aria-label="Close mini player"
              onClick={() => miniAction('close')}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
        {options && (
          <div className="mini-options">
            <div className="flex items-center justify-between">
              <strong className="text-sm">Mini player</strong>
              <button aria-label="Smaller" disabled={!sizeIndex} onClick={() => resize(-1)}>
                <Minus size={17} />
              </button>
              <span className="text-xs tabular-nums">{scale * 100}%</span>
              <button
                aria-label="Larger"
                disabled={sizeIndex === scales.length - 1}
                onClick={() => resize(1)}
              >
                <Plus size={17} />
              </button>
              <button aria-label="Back to player" autoFocus onClick={closeOptions}>
                <CloseIcon />
              </button>
            </div>
            <div className="flex flex-wrap justify-center gap-x-1">
              {presetKeys.map((key) => (
                <button
                  key={key}
                  className="px-2 text-xs"
                  aria-pressed={preset === key}
                  onClick={() => {
                    chooseMini({ preset: key });
                    closeOptions();
                  }}
                >
                  {presets[key].name}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-center gap-2">
              <button
                aria-label="Shuffle"
                aria-pressed={shuffle !== 'off'}
                disabled={
                  !canChangeModes || dj || !(member || restrictions.can_toggle_shuffle || activeDevice)
                }
                onClick={() =>
                  void player.setShuffle(
                    getNextShuffleMode(
                      shuffle,
                      member ? !!room.can_smart_shuffle : !!restrictions.can_smart_shuffle,
                    ),
                  )
                }
              >
                <ShuffleIcon />
              </button>
              <button
                aria-label="Repeat"
                aria-pressed={repeat !== 'off'}
                disabled={
                  !canChangeModes ||
                  !(
                    member ||
                    restrictions.can_toggle_repeat_context ||
                    restrictions.can_toggle_repeat_track ||
                    activeDevice
                  )
                }
                onClick={() => void player.setRepeat(getNextRepeatMode(repeat))}
              >
                {repeat === 'track' ? <RepeatOneIcon /> : <RepeatIcon />}
              </button>
              <VolumeIcon level={volume ? (volume > 50 ? 2 : 1) : 0} />
              <input
                type="range"
                aria-label="Volume"
                className="w-24 accent-white"
                min={0}
                max={100}
                disabled={volume === null}
                value={volume ?? 0}
                onChange={(event) => setVolume(event.target.valueAsNumber)}
              />
            </div>
          </div>
        )}
      </main>
      <LibraryProvider nav={NAV} people={PEOPLE}>
        {MiniDialogs ? createElement(MiniDialogs) : cancel && <PendingEdit onCancel={cancel} />}
        <ChangeNotice />
      </LibraryProvider>
    </>
  );
}
