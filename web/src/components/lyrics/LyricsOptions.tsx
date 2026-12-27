import { Pick } from '@/components/settings/fields';
import { SettingsGroup, SettingsRow, SettingsStepper } from '@/components/settings/primitives';
import {
  LYRICS_SIZES,
  describeTiming,
  stepSize,
  stepTiming,
  updateLyricsPrefs,
  useLyricsPrefs,
  useSongMoves,
  type LyricsAlign,
  type LyricsBackground,
  type LyricsLayout,
  type LyricsLook,
  type LyricsOtherLines,
  type SongMood,
} from '@/lib/lyricsPrefs';

const LOOKS = [
  { value: 'lines', label: 'Lines' },
  { value: 'record', label: 'Record' },
] as const satisfies readonly { value: LyricsLook; label: string }[];

const BACKGROUNDS = [
  { value: 'gradient', label: 'Gradient' },
  { value: 'color', label: 'Color' },
  { value: 'black', label: 'Black' },
] as const satisfies readonly { value: LyricsBackground; label: string }[];

const MOVES = [
  { value: 'full', label: 'Full' },
  { value: 'calm', label: 'Calm' },
  { value: 'off', label: 'Off' },
] as const satisfies readonly { value: SongMood; label: string }[];

const LAYOUTS = [
  { value: 'cover', label: 'Cover and text' },
  { value: 'text', label: 'Text only' },
] as const satisfies readonly { value: LyricsLayout; label: string }[];

const ALIGNMENTS = [
  { value: 'start', label: 'Left' },
  { value: 'center', label: 'Center' },
] as const satisfies readonly { value: LyricsAlign; label: string }[];

const OTHER_LINES = [
  { value: 'dim', label: 'Dim' },
  { value: 'hidden', label: 'Hidden' },
] as const satisfies readonly { value: LyricsOtherLines; label: string }[];

/** How lyrics look, for the settings and for the player's popover. */
export function LyricsOptions({
  hasLayout = true,
  isShort = false,
  className,
}: {
  /** Outside the fullscreen player there is no cover to leave out. */
  hasLayout?: boolean;
  /** Only what one changes while looking at the lyrics. */
  isShort?: boolean;
  className?: string;
}) {
  const prefs = useLyricsPrefs();
  const moves = useSongMoves();
  const isLeftOut = prefs.moves === null && moves === 'off';
  return (
    <SettingsGroup className={className}>
      <Pick<LyricsLook>
        label="Look"
        value={prefs.look}
        options={LOOKS}
        onChange={(look) => updateLyricsPrefs({ look })}
      />
      <Pick<LyricsBackground>
        label="Background"
        value={prefs.background}
        options={BACKGROUNDS}
        onChange={(background) => updateLyricsPrefs({ background })}
      />
      <Pick<SongMood>
        label="Moves with the song"
        value={moves}
        options={MOVES}
        onChange={(choice) => updateLyricsPrefs({ moves: choice })}
      >
        {isLeftOut && (
          <p className="text-[13.5px] leading-snug text-[var(--ink-secondary)]">
            Your device asks for less motion, so this is off until you choose.
          </p>
        )}
      </Pick>
      {hasLayout && (
        <Pick<LyricsLayout>
          label="Show"
          value={prefs.layout}
          options={LAYOUTS}
          onChange={(layout) => updateLyricsPrefs({ layout })}
        />
      )}
      <SettingsRow
        label="Text size"
        control={
          <SettingsStepper
            value={`${Math.round(prefs.size * 100)}%`}
            onDecrement={() => updateLyricsPrefs({ size: stepSize(prefs.size, -1) })}
            onIncrement={() => updateLyricsPrefs({ size: stepSize(prefs.size, 1) })}
            canDecrement={prefs.size > LYRICS_SIZES[0]}
            canIncrement={prefs.size < LYRICS_SIZES[LYRICS_SIZES.length - 1]}
            decrementLabel="Smaller text"
            incrementLabel="Larger text"
          />
        }
      />
      {/* On the record there is one line, and it begins next to the sleeve. */}
      {!isShort && prefs.look === 'lines' && (
        <>
          <Pick<LyricsAlign>
            label="Align"
            value={prefs.align}
            options={ALIGNMENTS}
            onChange={(align) => updateLyricsPrefs({ align })}
          />
          <Pick<LyricsOtherLines>
            label="Other lines"
            value={prefs.otherLines}
            options={OTHER_LINES}
            onChange={(otherLines) => updateLyricsPrefs({ otherLines })}
          />
        </>
      )}
      <SettingsRow
        label="Text comes"
        control={
          <SettingsStepper
            value={describeTiming(prefs.offsetMs)}
            onDecrement={() => updateLyricsPrefs({ offsetMs: stepTiming(prefs.offsetMs, -1) })}
            onIncrement={() => updateLyricsPrefs({ offsetMs: stepTiming(prefs.offsetMs, 1) })}
            canDecrement={stepTiming(prefs.offsetMs, -1) !== prefs.offsetMs}
            canIncrement={stepTiming(prefs.offsetMs, 1) !== prefs.offsetMs}
            decrementLabel="Show the text later"
            incrementLabel="Show the text earlier"
            minWidth={104}
          />
        }
      />
    </SettingsGroup>
  );
}
