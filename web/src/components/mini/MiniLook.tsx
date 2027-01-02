import type { ComponentProps } from 'react';
import { usePlayerState } from '@/headless';
import { SongCover } from '@/components/SongCover';
import { StageRecord } from '@/components/settings/StageRecord';
import { NextIcon, PauseIcon, PreviousIcon } from '@/components/playerIcons';
import { useTransportPosition, type Seeking } from '@/hooks/usePlaybackTransport';
import { chooseMini, presetKeys, presets, useMiniChoice, type Preset } from '@/lib/miniPlayer';
import type { PlayerTrack } from '@/types/player';
import './mini.css';

/** The record with the ring that follows the song. Only it is drawn again every second. */
function PlayingRecord({
  seeking,
  ...record
}: { seeking: Seeking } & Omit<ComponentProps<typeof StageRecord>, 'progress'>) {
  const { progress } = useTransportPosition(seeking);
  return <StageRecord {...record} progress={progress} />;
}

export function MiniArt({
  preset,
  track,
  playing,
  progress,
}: {
  preset: Preset;
  track: PlayerTrack | null;
  playing: boolean;
  /** How far the song is, from 0 to 1, or what to follow. */
  progress: number | Seeking;
}) {
  const cover = <SongCover uri={track?.uri} src={track?.cover_url} alt="" className="rounded-none" />;
  const record = {
    className: 'mini-disc',
    color: 'var(--mini-color)',
    label: (
      <div
        className="record-label-spin"
        style={{ animationPlayState: playing ? 'running' : 'paused' }}
      >
        {cover}
      </div>
    ),
  };
  return (
    <div className="mini-art" aria-hidden="true">
      {preset === 'vinyl' && <StageRecord {...record} labelSize={48} />}
      {preset === 'sleeve' &&
        (typeof progress === 'number' ? (
          <StageRecord {...record} labelSize={36} progress={progress} />
        ) : (
          <PlayingRecord {...record} labelSize={36} seeking={progress} />
        ))}
      {preset !== 'vinyl' && <div className="mini-cover">{cover}</div>}
    </div>
  );
}

export function MiniLook() {
  const choice = useMiniChoice();
  const { track } = usePlayerState();
  return (
    <section className="mt-9">
      <h3 className="mb-4 text-xl font-semibold text-white">Mini player</h3>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(104px,1fr))] gap-3">
        {presetKeys.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={choice.preset === preset}
            className="group cursor-pointer text-xs text-[var(--ink-secondary)] hover:text-white aria-pressed:text-white"
            onClick={() => chooseMini({ preset })}
          >
            <span className="mb-2 flex h-24 items-center justify-center rounded-lg bg-[var(--surface-group)] group-aria-pressed:ring-2 group-aria-pressed:ring-white">
              <span
                aria-hidden="true"
                className="mini-face"
                data-preset={preset}
                style={{ zoom: 0.25, width: presets[preset].width, height: presets[preset].height }}
              >
                <MiniArt track={track} preset={preset} progress={0.4} playing={false} />
                {preset !== 'cover' && (
                  <>
                    <span className="mini-info">
                      <span className="block h-3 w-24 rounded-sm bg-white" />
                      <span className="mt-2 block h-2 w-14 rounded-sm bg-white/50" />
                    </span>
                    {preset === 'lyrics' && (
                      <span className="absolute top-24 left-5 grid gap-4">
                        <span className="h-4 w-48 bg-white/30" />
                        <span className="h-5 w-72 bg-white" />
                        <span className="h-4 w-56 bg-white/30" />
                      </span>
                    )}
                    <span className="mini-transport">
                      <PreviousIcon />
                      <PauseIcon />
                      <NextIcon />
                    </span>
                  </>
                )}
              </span>
            </span>
            {presets[preset].name}
          </button>
        ))}
      </div>
      <label className="mt-6 flex cursor-pointer items-center gap-3 text-sm text-white">
        <input
          type="checkbox"
          className="size-4 accent-[var(--accent-ember)]"
          checked={choice.keepMain}
          onChange={(event) => chooseMini({ keepMain: event.target.checked })}
        />
        Keep the main window open with the mini player
      </label>
    </section>
  );
}
