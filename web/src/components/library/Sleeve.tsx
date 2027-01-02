import { memo, type CSSProperties, type ReactNode } from 'react';
import { StageRecord } from '@/components/settings/StageRecord';
import { UserAvatar } from '@/components/UserAvatar';
import { rimAngles, rimPlace, type Fan } from '@/components/library/peopleNow';
import { useLiveColor } from '@/components/library/useLiveColor';

/** So many friends fit on the part of the rim that shows. */
const SEATS = 4;

/** Everything is measured in `--sleeve`, the size of the sleeve, which the page sets. */
const of = (factor: number) => `calc(var(--sleeve) * ${factor})`;
export const RECORD = 0.95;
export const RECORD_LEFT = 0.55;
const FACE = 0.178;

/** The whole of it, with room for the faces even when there are none. The page leaves this much. */
export const SLEEVE_WIDTH = RECORD_LEFT + RECORD + FACE / 2;

const RimFace = memo(function RimFace({
  fan,
  degrees,
  onOpen,
}: {
  fan: Fan;
  degrees: number;
  onOpen: (uri: string) => void;
}) {
  const color = useLiveColor(fan.live);
  const { x, y } = rimPlace(degrees);
  const left = RECORD_LEFT + x * RECORD - FACE / 2;
  const top = (y - 0.5) * RECORD + 0.5 - FACE / 2;
  return (
    <li
      className="absolute top-0 left-0 transition-transform duration-500 ease-out motion-reduce:transition-none"
      style={{
        width: of(FACE),
        height: of(FACE),
        transform: `translate(${of(left)}, ${of(top)})`,
      }}
    >
      <button
        type="button"
        onClick={() => onOpen(fan.uri)}
        aria-label={fan.live ? `Open ${fan.name}, playing now` : `Open ${fan.name}`}
        className="block h-full w-full cursor-pointer rounded-full bg-[var(--bg-canvas)] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-[5px] focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none"
      >
        <span
          className="block h-full w-full rounded-full"
          style={{
            boxShadow: color
              ? `0 0 0 2.5px var(--bg-canvas), 0 0 0 4.5px ${color}`
              : '0 0 0 4px var(--bg-canvas)',
          }}
        >
          <UserAvatar
            name={fan.name}
            imageUrl={fan.imageUrl}
            size="lg"
            className="h-full w-full"
          />
        </span>
      </button>
    </li>
  );
});

function RimMore({ extra, degrees }: { extra: readonly Fan[]; degrees: number }) {
  const { x, y } = rimPlace(degrees);
  const left = RECORD_LEFT + x * RECORD - FACE / 2;
  const top = (y - 0.5) * RECORD + 0.5 - FACE / 2;
  const names = extra.map((fan) => fan.name).join(', ');
  return (
    <li
      className="absolute top-0 left-0 transition-transform duration-500 ease-out motion-reduce:transition-none"
      style={{
        width: of(FACE),
        height: of(FACE),
        transform: `translate(${of(left)}, ${of(top)})`,
      }}
    >
      <span
        title={names}
        aria-label={`${extra.length} more: ${names}`}
        className="flex h-full w-full items-center justify-center rounded-full bg-[var(--surface-raised)] text-[13px] font-semibold text-white shadow-[0_0_0_4px_var(--bg-canvas)] tabular-nums"
      >
        +{extra.length}
      </span>
    </li>
  );
}

/** People on the rim of the record: the first ones, as many as fit there. */
export function RimFaces({
  fans,
  onOpen,
  label = 'Friends who listen',
  showMore = false,
}: {
  fans: readonly Fan[];
  onOpen: (uri: string) => void;
  label?: string;
  /** Show a `+N` badge on the last seat when more people than fit are given. */
  showMore?: boolean;
}) {
  if (fans.length === 0) return null;
  const hasMore = showMore && fans.length > SEATS;
  const seated = hasMore ? fans.slice(0, SEATS - 1) : fans.slice(0, SEATS);
  const extra = hasMore ? fans.slice(SEATS - 1) : [];
  const angles = rimAngles(seated.length + (hasMore ? 1 : 0));
  return (
    <ul aria-label={label}>
      {seated.map((fan, index) => (
        <RimFace key={fan.uri} fan={fan} degrees={angles[index]} onOpen={onOpen} />
      ))}
      {hasMore && <RimMore extra={extra} degrees={angles[seated.length]} />}
    </ul>
  );
}

/** The sleeve with the record coming out of it. */
export function Sleeve({
  front,
  label,
  isTurning,
  rim,
  faces,
}: {
  front: ReactNode;
  label: ReactNode;
  isTurning: boolean;
  /** Something as large as the record, over its rim. */
  rim?: ReactNode;
  /** Who sits on the rim, see `RimFaces`. */
  faces?: ReactNode;
}) {
  const recordStyle: CSSProperties = {
    left: of(RECORD_LEFT),
    top: of((1 - RECORD) / 2),
    width: of(RECORD),
  };
  return (
    <div className="relative shrink-0" style={{ width: of(SLEEVE_WIDTH), height: of(1) }}>
      <div className="absolute" style={recordStyle}>
        <StageRecord
          label={
            <div
              className="record-label-spin relative h-full w-full"
              style={{ animationPlayState: isTurning ? 'running' : 'paused' }}
            >
              {label}
            </div>
          }
        />
      </div>
      <div
        className="absolute top-0 left-0 rounded-[4px] shadow-[14px_0_40px_rgba(0,0,0,0.6)]"
        style={{ width: of(1), height: of(1) }}
      >
        {front}
      </div>
      {rim && (
        <div className="pointer-events-none absolute" style={recordStyle}>
          {rim}
        </div>
      )}
      {faces}
    </div>
  );
}
