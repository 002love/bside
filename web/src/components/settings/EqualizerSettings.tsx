import { useId, useRef, useState, type PointerEvent } from 'react';
import { SettingsButton, SettingsHint, SettingsSwitchRow } from './primitives';
import { TEXT_INPUT_CLASS, TEXT_LINK_CLASS, useSettingsSave } from './shared';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { presets } from '@/lib/equalizerPresets';
import type { Equalizer, SoloistSettingsPatch, SoloistStateSnapshot } from '@/lib/soloistApi';

const frequencies = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000];
const gainLabel = (v: number) => (v > 0 ? '+' : '') + v / 10 + ' dB';

function Curve({ bands, change }: { bands: number[]; change: (bands: number[]) => void }) {
  const gradient = useId();
  const [active, setActive] = useState<number | null>(null);
  const y = (i: number) => 120 - bands[i];
  const path =
    bands.reduce((line, _, i) => {
      const x = 10 * i + 5;
      return i ? line + ` C${x - 5} ${y(i - 1)} ${x - 5} ${y(i)} ${x} ${y(i)}` : `M0 ${y(0)} H5`;
    }, '') + ' H100';

  function adjust(i: number, value: number) {
    const next = Math.max(-120, Math.min(120, Math.round(value)));
    if (bands[i] !== next) change(bands.map((v, j) => (i === j ? next : v)));
  }

  function drag(i: number, event: PointerEvent<HTMLButtonElement>) {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    adjust(i, 120 - ((event.clientY - top) / height) * 240);
  }

  return (
    <div className="select-none">
      <div className="mb-3 flex h-5 items-center justify-between text-xs tabular-nums text-[var(--ink-secondary)]">
        <span>+12 dB</span>
        {active !== null && (
          <span className="font-medium text-white">
            {frequencies[active]} Hz · {gainLabel(bands[active])}
          </span>
        )}
      </div>
      <div className="relative grid h-36 grid-cols-10">
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full text-[var(--accent-ember)]"
          viewBox="0 0 100 240"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".22" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0, 60, 120, 180, 240].map((h) => (
            <path
              key={h}
              d={`M0 ${h} H100`}
              stroke="white"
              opacity={h === 120 ? 0.26 : 0.1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={path + ' V240 H0 Z'} fill={`url(#${gradient})`} />
          <path
            d={path}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {frequencies.map((hz, i) => (
          <button
            key={hz}
            type="button"
            role="slider"
            aria-label={hz + ' Hz'}
            aria-orientation="vertical"
            aria-valuemin={-12}
            aria-valuemax={12}
            aria-valuenow={bands[i] / 10}
            aria-valuetext={gainLabel(bands[i])}
            className="group relative h-full touch-none cursor-ns-resize outline-none"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setActive(i);
              drag(i, e);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(i, e);
            }}
            onLostPointerCapture={() => setActive(null)}
            onDoubleClick={() => adjust(i, 0)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 1 : 5;
              const values: Record<string, number> = {
                ArrowUp: bands[i] + step,
                ArrowRight: bands[i] + step,
                ArrowDown: bands[i] - step,
                ArrowLeft: bands[i] - step,
                Home: -120,
                End: 120,
                Enter: 0,
              };
              if (!Object.hasOwn(values, e.key)) return;
              e.preventDefault();
              setActive(i);
              adjust(i, values[e.key]);
            }}
          >
            <span className="absolute inset-y-0 left-1/2 w-px bg-white/[0.065]" />
            <span
              style={{ top: y(i) / 2.4 + '%' }}
              className="absolute left-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-sm group-hover:scale-125 group-focus-visible:ring-4 group-focus-visible:ring-[var(--accent-ember)] group-active:scale-125"
            />
          </button>
        ))}
      </div>
      <div className="mt-3 grid grid-cols-10 text-center text-[11px] tabular-nums text-[var(--ink-secondary)]">
        {frequencies.map((hz) => (
          <span key={hz}>{hz >= 1000 ? hz / 1000 + 'k' : hz}</span>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-[var(--ink-muted)]">
        <span>−12 dB</span>
        <span>Hz</span>
      </div>
    </div>
  );
}

interface Props {
  status: SoloistStateSnapshot;
  value: Equalizer;
  update: (patch: SoloistSettingsPatch) => Promise<boolean>;
}

export function EqualizerSettings({ status, value, update }: Props) {
  const { track } = useSettingsSave();
  const [draft, setDraft] = useState<Equalizer | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const pending = useRef<SoloistSettingsPatch | null>(null);
  const saving = useRef(false);
  const eq = draft ?? value;
  const custom = status.settings.equalizer_presets ?? {};
  const options = new Map([...Object.entries(custom), ...Object.entries(presets)]);
  const selected = [...options].find(([, bands]) => bands.every((v, i) => v === eq.bands[i]))?.[0];
  const exclusive = status.settings.exclusive;
  const isMac = status.platform.includes('Mac');
  const label = name?.trim() ?? '';

  // A drag may outpace disk writes. Keep one request in flight and send
  // only the newest curve next, even if the dialog has since closed.
  async function flush() {
    saving.current = true;
    let ok = true;
    while (pending.current) {
      const patch = pending.current;
      pending.current = null;
      ok = await update(patch);
      if (pending.current) await new Promise((resolve) => setTimeout(resolve, 40));
    }
    saving.current = false;
    setDraft(null);
    return ok;
  }

  function save(next: Equalizer, saved?: Record<string, number[]>) {
    setDraft(next);
    setConfirm(false);
    pending.current = {
      ...pending.current,
      equalizer: next,
      ...(saved && { equalizer_presets: saved }),
    };
    if (!saving.current) track(flush());
  }

  const hint = exclusive
    ? 'Turn off “Only bside on these speakers” to shape the sound.'
    : !eq.enabled && isMac && !status.demo
      ? 'macOS will ask for system audio access. Only the built-in player is processed.'
      : eq.enabled && status.eq_status === 'failed'
        ? isMac
          ? 'Playing without EQ. Check system audio access and try another output at 44.1 kHz or higher.'
          : 'Playing without EQ. Check PipeWire, then switch the equalizer off and on.'
        : eq.enabled && status.eq_status === 'waiting' && isMac
          ? 'Play a song and allow system audio recording for bside in System Settings.'
          : undefined;

  return (
    <SettingsSwitchRow
      label="Equalizer"
      description={hint}
      checked={eq.enabled && !exclusive}
      disabled={exclusive}
      onCheckedChange={(enabled) => save({ ...eq, enabled })}
    >
      {eq.enabled && !exclusive && (
        <div className="space-y-3 pb-2">
          <div className="flex items-center justify-between gap-3">
            <Select
              value={selected ?? ''}
              onValueChange={(key) => {
                const bands = options.get(key);
                if (bands) save({ ...eq, bands });
              }}
            >
              <SelectTrigger
                aria-label="Equalizer preset"
                className="h-9 min-w-0 max-w-[75%] text-sm"
              >
                <span className="truncate">
                  <SelectValue placeholder="Custom" />
                </span>
              </SelectTrigger>
              <SelectContent className="z-[120]">
                {[...options.keys()].map((key) => (
                  <SelectItem key={key} value={key}>
                    {key}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button
              type="button"
              className={TEXT_LINK_CLASS}
              onClick={() => save({ ...eq, bands: presets.Flat })}
            >
              Reset
            </button>
          </div>
          <Curve bands={eq.bands} change={(bands) => save({ ...eq, bands })} />
          {name !== null ? (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!label || options.has(label)) return;
                save(eq, { ...custom, [label]: eq.bands });
                setName(null);
              }}
            >
              <input
                autoFocus
                aria-label="Preset name"
                className={TEXT_INPUT_CLASS}
                value={name}
                placeholder="Preset name"
                maxLength={48}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setName(null);
                  }
                }}
              />
              {options.has(label) && <SettingsHint>That name is already in use.</SettingsHint>}
              <div className="flex gap-2">
                <SettingsButton
                  type="submit"
                  variant="accent"
                  disabled={!label || options.has(label)}
                >
                  Save
                </SettingsButton>
                <SettingsButton type="button" onClick={() => setName(null)}>
                  Cancel
                </SettingsButton>
              </div>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                className={TEXT_LINK_CLASS}
                disabled={Object.keys(custom).length >= 64}
                onClick={() => {
                  setName('');
                  setConfirm(false);
                }}
              >
                Save as preset
              </button>
              {selected && Object.hasOwn(custom, selected) && (
                <button
                  type="button"
                  className={TEXT_LINK_CLASS}
                  onClick={() => {
                    if (!confirm) return setConfirm(true);
                    const next = { ...custom };
                    delete next[selected];
                    save(eq, next);
                  }}
                >
                  {confirm ? 'Confirm delete' : 'Delete preset'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </SettingsSwitchRow>
  );
}
