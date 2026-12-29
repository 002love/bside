import type { ReactNode } from 'react';

/**
 * The player's own icons: solid shapes on a 24px grid, 2.2px strokes where a line is needed,
 * all drawn to the same optical size. Use them at 20px or larger in the bar.
 */
export interface PlayerIconProps {
  className?: string;
}

/** Icons of a mode that is on or off: heavier lines when it is on. */
type ModeIconProps = PlayerIconProps & { bold?: boolean };

function Glyph({
  className = 'h-5 w-5',
  bold = false,
  children,
}: ModeIconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="none"
      strokeWidth={bold ? 2.8 : 2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

/** An open line in a glyph that is otherwise filled. */
function Line({ d }: { d: string }) {
  return <path d={d} fill="none" stroke="currentColor" />;
}

/** A filled shape whose corners are softened by a thin outline of the same color. */
function Solid({ d, soften = 1.6 }: { d: string; soften?: number }) {
  return <path d={d} stroke="currentColor" strokeWidth={soften} />;
}

export function SkipSecondsIcon({ forward, ...props }: PlayerIconProps & { forward?: boolean }) {
  return (
    <Glyph {...props}>
      <g transform={forward ? 'translate(24 0) scale(-1 1)' : undefined}>
        <Line d="M5 6.5A9 9 0 1 1 3.2 14M5 2v4.5h4.5" />
      </g>
      <path d="M6.9 10.6 9.2 9v7M16.5 9h-4v3h2a2 2 0 1 1-2 3" fill="none" stroke="currentColor" strokeWidth="1.7" />
    </Glyph>
  );
}

export function PlayIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Solid d="M8.2 5.2v13.6L19 12z" soften={2.4} />
    </Glyph>
  );
}

export function PauseIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <rect x="5.4" y="4" width="4.9" height="16" rx="1.5" />
      <rect x="13.7" y="4" width="4.9" height="16" rx="1.5" />
    </Glyph>
  );
}

export function PreviousIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <rect x="3.6" y="4.6" width="2.9" height="14.8" rx="1.3" />
      <Solid d="M19.2 5.8v12.4L9.4 12z" soften={2.2} />
    </Glyph>
  );
}

export function NextIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <rect x="17.5" y="4.6" width="2.9" height="14.8" rx="1.3" />
      <Solid d="M4.8 5.8v12.4l9.8-6.2z" soften={2.2} />
    </Glyph>
  );
}

export function ShuffleIcon(props: ModeIconProps) {
  return (
    <Glyph {...props}>
      <Line d="M2.8 17.2h2.4c1.8 0 3.4-.9 4.4-2.4l3.5-5.6c1-1.5 2.6-2.4 4.4-2.4h.7" />
      <Line d="M2.8 6.8h2.4c1.7 0 3.2.8 4.2 2.1M13.6 15.4c1 1.1 2.4 1.8 3.9 1.8h.7" />
      <Solid d="M18 4v5.6l3.7-2.8zM18 14.4V20l3.7-2.8z" soften={1.4} />
    </Glyph>
  );
}

/** The upper left line is a star here: Spotify puts songs of its own in between. */
export function SmartShuffleIcon(props: ModeIconProps) {
  return (
    <Glyph {...props}>
      <Line d="M2.8 17.2h2.4c1.8 0 3.4-.9 4.4-2.4l3.5-5.6c1-1.5 2.6-2.4 4.4-2.4h.7M13.6 15.4c1 1.1 2.4 1.8 3.9 1.8h.7" />
      <Solid d="M18 4v5.6l3.7-2.8zM18 14.4V20l3.7-2.8z" soften={1.4} />
      <Solid d="M5.8 2.6c.4 2.4 1.6 3.6 4 4-2.4.4-3.6 1.6-4 4-.4-2.4-1.6-3.6-4-4 2.4-.4 3.6-1.6 4-4z" soften={0.8} />
    </Glyph>
  );
}

/** One song goes while the next one comes. */
export function MixIcon(props: ModeIconProps) {
  return (
    <Glyph {...props}>
      <Line d="M2.5 10v4M5.7 6v12M8.9 9v6M12.1 11v2M15.3 8v8M18.5 4.5v15M21.7 10v4" />
    </Glyph>
  );
}

/** Next to a song that Smart Shuffle put there. */
export function PickIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Solid
        d="M12 3.4c.9 5.2 3.4 7.7 8.6 8.6-5.2.9-7.7 3.4-8.6 8.6-.9-5.2-3.4-7.7-8.6-8.6 5.2-.9 7.7-3.4 8.6-8.6z"
        soften={1.2}
      />
    </Glyph>
  );
}

const REPEAT_LOOP = 'M3.4 12.2v-1.4a4.4 4.4 0 0 1 4.4-4.4h7.8M20.6 11.8v1.4a4.4 4.4 0 0 1-4.4 4.4H8.4';
const REPEAT_HEADS = 'M15.6 3.6v5.6l3.7-2.8zM8.4 14.8v5.6l-3.7-2.8z';

export function RepeatIcon(props: ModeIconProps) {
  return (
    <Glyph {...props}>
      <Line d={REPEAT_LOOP} />
      <Solid d={REPEAT_HEADS} soften={1.4} />
    </Glyph>
  );
}

export function RepeatOneIcon(props: ModeIconProps) {
  return (
    <Glyph {...props}>
      <Line d={REPEAT_LOOP} />
      <Solid d={REPEAT_HEADS} soften={1.4} />
      <path
        d="m10.8 10.7 1.6-1v5"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.9}
      />
    </Glyph>
  );
}

/** A handheld microphone. */
export function LyricsIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <g transform="rotate(45 12 12)">
        <path d="M7.1 6.7V5.3a4.9 4.9 0 0 1 9.8 0v1.4z" />
        <path d="M7.1 8.5h9.8a4.9 4.9 0 0 1-2 3.9l-.8 9.2a1.6 1.6 0 0 1-1.6 1.5h-1a1.6 1.6 0 0 1-1.6-1.5l-.8-9.2a4.9 4.9 0 0 1-2-3.9z" />
      </g>
    </Glyph>
  );
}

/** How the lyrics look: a large and a small letter. */
export function TextSizeIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Line d="M2.6 18.6 7.9 5.2l5.3 13.4M4.5 13.9h6.8M14.9 18.6l3.3-8.2 3.3 8.2M16.1 15.8h4.2" />
    </Glyph>
  );
}

export function HeadphonesIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Line d="M4 15v-2.6a8 8 0 0 1 16 0V15" />
      <rect x="2.9" y="13" width="5.6" height="7.8" rx="2.2" />
      <rect x="15.5" y="13" width="5.6" height="7.8" rx="2.2" />
    </Glyph>
  );
}

/** A track list with the next one marked. */
export function QueueIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Solid d="M4 4.2v5.6l4.6-2.8z" />
      <Line d="M13 7h7.4M3.8 13.2h16.6M3.8 19h16.6" />
    </Glyph>
  );
}

const SPEAKER_CONE =
  'M3.4 9.6v4.8h3.2l4.6 3.9V5.7L6.6 9.6z';

/** `level` 0 is muted, 1 quiet, 2 loud. The cone never moves, only the waves change. */
export function VolumeIcon({ level, ...props }: PlayerIconProps & { level: 0 | 1 | 2 }) {
  return (
    <Glyph {...props}>
      <Solid d={SPEAKER_CONE} soften={2} />
      {level === 0 ? (
        <Line d="m15.8 9.6 4.8 4.8M20.6 9.6l-4.8 4.8" />
      ) : (
        <>
          <Line d="M15.4 9.2a4 4 0 0 1 0 5.6" />
          {level === 2 && <Line d="M18.4 6.2a8.2 8.2 0 0 1 0 11.6" />}
        </>
      )}
    </Glyph>
  );
}

export function MiniIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.5" y="4.5" width="19" height="15" rx="2" fill="none" stroke="currentColor" />
      <rect x="11" y="11" width="8" height="6" rx="1" />
    </Glyph>
  );
}

export function ExpandIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Line d="m13.8 10.2 3.4-3.4M10.2 13.8l-3.4 3.4" />
      <Solid d="M13.4 4.4h6.2v6.2zM10.6 19.6H4.4v-6.2z" />
    </Glyph>
  );
}

export function CollapseIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Line d="m16.4 7.6 3.8-3.8M7.6 16.4l-3.8 3.8" />
      <Solid d="M13.8 4v6.2H20zM10.2 20v-6.2H4z" />
    </Glyph>
  );
}

export function SyncIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Line d="M4.4 11a7.8 7.8 0 0 1 13.4-4.2M19.6 13a7.8 7.8 0 0 1-13.4 4.2" />
      <Solid d="M20.2 3.8v5.4h-5.4zM3.8 20.2v-5.4h5.4z" soften={1.4} />
    </Glyph>
  );
}

export function SlidersIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Line d="M3.6 7.4h6.2M17.8 7.4h2.6M3.6 16.6h2.6M14.2 16.6h6.2" />
      <circle cx="14.4" cy="7.4" r="3.1" />
      <circle cx="9.6" cy="16.6" r="3.1" />
    </Glyph>
  );
}

export function CloseIcon(props: PlayerIconProps) {
  return (
    <Glyph {...props}>
      <Line d="m6.2 6.2 11.6 11.6M17.8 6.2 6.2 17.8" />
    </Glyph>
  );
}

/** Crescent moon for the sleep timer. */
export function SleepTimerIcon(props: ModeIconProps) {
  return (
    <Glyph {...props}>
      <Solid
        d="M15.4 3.4a8.8 8.8 0 1 0 5.2 14.3 7 7 0 0 1-5.2-14.3z"
        soften={1.4}
      />
    </Glyph>
  );
}

const DEVICE_SHAPES = {
  computer: (
    <>
      <path d="M5.6 4h12.8A2.1 2.1 0 0 1 20.5 6.1V15.4H3.5V6.1A2.1 2.1 0 0 1 5.6 4z" />
      <rect x="1.4" y="17.2" width="21.2" height="2.8" rx="1.4" />
    </>
  ),
  phone: (
    <path
      fillRule="evenodd"
      d="M8.6 2h6.8A2.6 2.6 0 0 1 18 4.6v14.8a2.6 2.6 0 0 1-2.6 2.6H8.6A2.6 2.6 0 0 1 6 19.4V4.6A2.6 2.6 0 0 1 8.6 2zm1.9 15.9a1 1 0 0 0 0 2h3a1 1 0 0 0 0-2z"
    />
  ),
  tablet: (
    <path
      fillRule="evenodd"
      d="M6.3 2.5h11.4A2.6 2.6 0 0 1 20.3 5.1v13.8a2.6 2.6 0 0 1-2.6 2.6H6.3a2.6 2.6 0 0 1-2.6-2.6V5.1a2.6 2.6 0 0 1 2.6-2.6zm4.2 15a1 1 0 0 0 0 2h3a1 1 0 0 0 0-2z"
    />
  ),
  speaker: (
    <path
      fillRule="evenodd"
      d="M8 2h8a2.6 2.6 0 0 1 2.6 2.6v14.8A2.6 2.6 0 0 1 16 22H8a2.6 2.6 0 0 1-2.6-2.6V4.6A2.6 2.6 0 0 1 8 2zm4 2.8a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4zm0 5.4a4.3 4.3 0 1 0 0 8.6 4.3 4.3 0 0 0 0-8.6zm0 2.5a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6z"
    />
  ),
  tv: (
    <>
      <rect x="2" y="3.8" width="20" height="13.4" rx="2.2" />
      <rect x="7" y="18.8" width="10" height="2.4" rx="1.2" />
    </>
  ),
  cast: (
    <>
      <path d="M4.7 4h14.6A2.3 2.3 0 0 1 21.6 6.3v11.4a2.3 2.3 0 0 1-2.3 2.3h-5.1A11.8 11.8 0 0 0 2.4 9.3v-3A2.3 2.3 0 0 1 4.7 4z" />
      <path d="M2.4 11.4A9.7 9.7 0 0 1 12 20H9.4a7.1 7.1 0 0 0-7-6zM2.4 16.2A5 5 0 0 1 7.2 20H3.4a1 1 0 0 1-1-1z" />
    </>
  ),
  game: (
    <path
      fillRule="evenodd"
      d="M7.6 5.5h8.8a5.2 5.2 0 0 1 5.1 4.3l1 5.7a2.9 2.9 0 0 1-5.1 2.3l-1.9-2.3h-7l-1.9 2.3a2.9 2.9 0 0 1-5.1-2.3l1-5.7a5.2 5.2 0 0 1 5.1-4.3zm.4 2.3a.9.9 0 0 0-.9.9v.9h-.9a.9.9 0 0 0 0 1.8h.9v.9a.9.9 0 0 0 1.8 0v-.9h.9a.9.9 0 0 0 0-1.8h-.9v-.9a.9.9 0 0 0-.9-.9zm8 1.3a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8z"
    />
  ),
  car: (
    <path
      fillRule="evenodd"
      d="M7.7 4.5h8.6a2.6 2.6 0 0 1 2.5 1.8l1.2 3.7a2.9 2.9 0 0 1 1.7 2.6v6.1a1.5 1.5 0 0 1-3 0v-.9H5.3v.9a1.5 1.5 0 0 1-3 0v-6.1A2.9 2.9 0 0 1 4 10l1.2-3.7a2.6 2.6 0 0 1 2.5-1.8zm.3 2.3-1 3h10l-1-3zm-1.3 5.4a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8zm10.6 0a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8z"
    />
  ),
  watch: (
    <>
      <rect x="5" y="6" width="14" height="12" rx="3" />
      <path d="M8.6 4.4 9 2.6a1.3 1.3 0 0 1 1.3-1h3.4a1.3 1.3 0 0 1 1.3 1l.4 1.8zM8.6 19.6l.4 1.8a1.3 1.3 0 0 0 1.3 1h3.4a1.3 1.3 0 0 0 1.3-1l.4-1.8z" />
    </>
  ),
} satisfies Record<string, ReactNode>;

type DeviceShape = keyof typeof DEVICE_SHAPES;

/** Spotify's device types, grouped by the picture that stands for them. */
const SHAPE_BY_DEVICE_TYPE: Record<string, DeviceShape> = {
  computer: 'computer',
  chromebook: 'computer',
  smartphone: 'phone',
  tablet: 'tablet',
  tv: 'tv',
  stb: 'tv',
  cast_audio: 'cast',
  cast_video: 'cast',
  game_console: 'game',
  automobile: 'car',
  car_thing: 'car',
  smartwatch: 'watch',
};

/** Anything that plays music and has no picture of its own is a speaker. */
function deviceShape(deviceType: string | null | undefined): DeviceShape {
  return SHAPE_BY_DEVICE_TYPE[(deviceType ?? '').toLowerCase()] ?? 'speaker';
}

export function DeviceIcon({
  deviceType,
  ...props
}: PlayerIconProps & { deviceType?: string | null }) {
  return <Glyph {...props}>{DEVICE_SHAPES[deviceShape(deviceType)]}</Glyph>;
}
