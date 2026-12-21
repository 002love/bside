import { useState } from 'react';
import { findUsualHours, formatHour, formatUsualHours, isUsualHour } from '@/components/friend/friendStats';
import { SectionHeading } from '@/components/friend/parts';
import { cn } from '@/lib/utils';

export interface HourChartProps {
  title: string;
  hourly: number[];
  accentColor: string;
}

function plays(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'play' : 'plays'}`;
}

/** Plays per hour of the day. The hours holding most of them take the accent color. */
export function HourChart({ title, hourly, accentColor }: HourChartProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const usual = findUsualHours(hourly);
  const max = Math.max(1, ...hourly);

  const readout =
    hovered != null
      ? `${formatHour(hovered)} to ${formatHour(hovered + 1)}: ${plays(hourly[hovered])}`
      : usual
        ? `Mostly ${formatUsualHours(usual)}`
        : 'Spread through the day';

  return (
    <section className="relative min-w-0">
      <SectionHeading title={title} />
      <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)] tabular-nums">{readout}</p>

      <div aria-hidden="true" onPointerLeave={() => setHovered(null)} className="mt-4">
        <div className="flex h-36 border-b lg:h-64 border-white/[0.14]">
          {hourly.map((count, hour) => (
            <div
              key={hour}
              onPointerEnter={() => setHovered(hour)}
              onPointerDown={() => setHovered(hour)}
              className="flex min-w-0 flex-1 items-end px-px"
            >
              <div
                style={{
                  height: count > 0 ? `max(3px, ${(count / max) * 100}%)` : 0,
                  backgroundColor: isUsualHour(usual, hour) ? accentColor : undefined,
                }}
                className={cn(
                  'w-full rounded-t-[4px] bg-white/30 transition-opacity duration-150',
                  hovered != null && hovered !== hour && 'opacity-55',
                )}
              />
            </div>
          ))}
        </div>
        <div className="mt-1.5 grid grid-cols-4 text-[12px] text-[var(--ink-secondary)] tabular-nums">
          {[0, 6, 12, 18].map((hour) => (
            <span key={hour}>{formatHour(hour)}</span>
          ))}
        </div>
      </div>

      {/* Tables ignore the clipping `sr-only` relies on, so it goes on a wrapper. */}
      <div className="sr-only">
        <table>
          <caption>Plays by hour of the day</caption>
          <tbody>
            {hourly.map((count, hour) => (
              <tr key={hour}>
                <th scope="row">{formatHour(hour)}</th>
                <td>{plays(count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
