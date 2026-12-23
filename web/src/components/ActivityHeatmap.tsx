import { useMemo } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn, formatTotalTime } from '@/lib/utils';
import type { DailyPlayCount, StatsSummary } from '@/types/api';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const HEAT_SWATCHES = [
  'var(--heat-0)',
  'var(--heat-1)',
  'var(--heat-2)',
  'var(--heat-3)',
  'var(--heat-4)',
] as const;

export interface ActivityHeatmapProps {
  stats: StatsSummary;
  days: number | null;
}

function parseLocalDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(d: Date, delta: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta);
}

/** 0 = Mon .. 6 = Sun */
function mondayWeekday(d: Date): number {
  return (d.getDay() + 6) % 7;
}

function formatFullDate(d: Date): string {
  return d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatShortDate(d: Date): string {
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

function formatMonthShort(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short' });
}

function formatAvg(val: number): string {
  if (val <= 0) return '0';
  if (val >= 10) return Math.round(val).toLocaleString();
  return val.toFixed(1);
}

function formatHourRange(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00–${String((hour + 1) % 24).padStart(2, '0')}:00`;
}

function heatLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || max <= 0) return 0;
  const ratio = count / max;
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.75) return 3;
  return 4;
}

function heatCellColor(count: number, max: number): string {
  return HEAT_SWATCHES[heatLevel(count, max)];
}

function HeatLegend({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]',
        className,
      )}
    >
      <span>Less</span>
      {HEAT_SWATCHES.map((color, idx) => (
        <span
          key={idx}
          className="h-3 w-3 rounded-[3px] ring-1 ring-inset ring-white/[0.06]"
          style={{ backgroundColor: color }}
        />
      ))}
      <span>More</span>
    </div>
  );
}

function SummaryMetric({
  label,
  value,
  subtext,
}: {
  label: string;
  value: string;
  subtext?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium text-[var(--ink-muted)]">{label}</div>
      <div className="mt-1 truncate text-[15px] font-semibold tracking-[-0.02em] text-white tabular-nums">
        {value}
      </div>
      {subtext && (
        <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)] tabular-nums">
          {subtext}
        </div>
      )}
    </div>
  );
}

function findPeakHour(hourly: number[]): { hour: number; plays: number } {
  let bestHour = 0;
  let bestPlays = 0;
  for (let h = 0; h < hourly.length; h++) {
    if (hourly[h] > bestPlays) {
      bestPlays = hourly[h];
      bestHour = h;
    }
  }
  return { hour: bestHour, plays: bestPlays };
}

function buildDailyMap(dailyPlays: DailyPlayCount[] | undefined): Map<string, DailyPlayCount> {
  const map = new Map<string, DailyPlayCount>();
  if (!dailyPlays) return map;
  for (const item of dailyPlays) {
    map.set(item.date, item);
  }
  return map;
}

/* -------------------------------------------------------------------------- */
/*  7d Mode — Compact 7 days × 24 hours matrix                                */
/* -------------------------------------------------------------------------- */

function SevenDayHeatmap({ stats }: { stats: StatsSummary }) {
  const { rows, maxCell, totalPlays, peakHour, busiestRow } = useMemo(() => {
    const hasRecent = Boolean(stats.recent_hourly_grid && stats.recent_hourly_grid.length > 0);

    const normalizedRows = hasRecent
      ? stats.recent_hourly_grid!.map((row) => {
          const d = parseLocalDate(row.date);
          const dayName = WEEKDAYS[row.weekday] ?? WEEKDAYS[mondayWeekday(d)];
          const hours = Array.from({ length: 24 }, (_, h) => row.hours[h] ?? 0);
          return {
            key: row.date,
            label: `${dayName} ${d.getDate()}`,
            tooltipTitle: formatFullDate(d),
            hours,
            total: hours.reduce((acc, v) => acc + v, 0),
          };
        })
      : WEEKDAYS.map((day, dIdx) => {
          const hours = Array.from({ length: 24 }, (_, h) => stats.heatmap_grid[dIdx]?.[h] ?? 0);
          return {
            key: day,
            label: day,
            tooltipTitle: day,
            hours,
            total: hours.reduce((acc, v) => acc + v, 0),
          };
        });

    let max = 0;
    let total = 0;
    const hourSums = Array<number>(24).fill(0);
    let topRow = normalizedRows[0] ?? null;

    for (const row of normalizedRows) {
      total += row.total;
      if (!topRow || row.total > topRow.total) {
        topRow = row;
      }
      for (let h = 0; h < 24; h++) {
        const val = row.hours[h];
        if (val > max) max = val;
        hourSums[h] += val;
      }
    }

    return {
      rows: normalizedRows,
      maxCell: max,
      totalPlays: total,
      peakHour: findPeakHour(hourSums),
      busiestRow: topRow,
    };
  }, [stats]);

  return (
    <div className="grid grid-cols-1 gap-8 xl:grid-cols-[auto_1fr] xl:items-start">
      {/* Compact fixed-proportion 7×24 grid (never stretches on ultrawide) */}
      <div className="min-w-0">
        <div className="mb-3 flex items-center justify-between gap-4">
          <span className="text-xs font-medium text-[var(--ink-secondary)]">
            Last 7 days by hour
          </span>
          <HeatLegend />
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="inline-block">
            {/* Hour header */}
            <div className="mb-1.5 flex items-center gap-1 font-mono text-[10px] text-[var(--ink-muted)]">
              <div className="w-[54px] shrink-0" />
              {HOURS.map((h) => (
                <div key={h} className="w-6 shrink-0 text-center">
                  {h % 3 === 0 ? String(h).padStart(2, '0') : ''}
                </div>
              ))}
            </div>

            {/* Day rows */}
            <div className="space-y-1">
              {rows.map((row) => (
                <div key={row.key} className="flex items-center gap-1">
                  <span className="w-[54px] shrink-0 truncate pr-1 text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
                    {row.label}
                  </span>
                  {HOURS.map((h) => {
                    const count = row.hours[h] ?? 0;
                    return (
                      <Tooltip key={h}>
                        <TooltipTrigger asChild>
                          <div
                            className="h-6 w-6 shrink-0 rounded-[4px] ring-1 ring-inset ring-white/[0.05] transition-transform duration-150 ease-out hover:z-10 hover:scale-[1.15] hover:ring-white/30"
                            style={{ backgroundColor: heatCellColor(count, maxCell) }}
                          />
                        </TooltipTrigger>
                        <TooltipContent>
                          <div className="text-xs font-medium text-white">
                            {row.tooltipTitle} ·{' '}
                            <span className="font-mono">{formatHourRange(h)}</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--accent-ember)] tabular-nums">
                            {count.toLocaleString()} {count === 1 ? 'play' : 'plays'}
                          </div>
                        </TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Hairline-separated 7-day summary */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-5 border-t border-white/[0.07] pt-5 sm:grid-cols-4 xl:grid-cols-1 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-8">
        <SummaryMetric
          label="Peak hour"
          value={peakHour.plays > 0 ? formatHourRange(peakHour.hour) : '—'}
          subtext={
            peakHour.plays > 0
              ? `${peakHour.plays.toLocaleString()} ${peakHour.plays === 1 ? 'play' : 'plays'}`
              : 'No plays yet'
          }
        />
        <SummaryMetric
          label="Busiest day"
          value={busiestRow && busiestRow.total > 0 ? busiestRow.label : '—'}
          subtext={
            busiestRow && busiestRow.total > 0
              ? `${busiestRow.total.toLocaleString()} ${busiestRow.total === 1 ? 'play' : 'plays'}`
              : undefined
          }
        />
        <SummaryMetric
          label="Total in 7d"
          value={`${totalPlays.toLocaleString()} ${totalPlays === 1 ? 'play' : 'plays'}`}
          subtext={`${formatAvg(totalPlays / 7)} avg / day`}
        />
        <SummaryMetric
          label="Current streak"
          value={`${stats.current_streak_days}d`}
          subtext={`Best ${stats.longest_streak_days}d`}
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  30d Mode — Mon–Sun Calendar Grid + Breakdown Panel + 24h Sparkbar         */
/* -------------------------------------------------------------------------- */

interface CalendarCell {
  iso: string;
  date: Date;
  inRange: boolean;
  isToday: boolean;
  showMonth: boolean;
  plays: number;
  listenedMs: number;
}

function ThirtyDayHeatmap({ stats }: { stats: StatsSummary }) {
  const { cells, maxPlays, busiestDay, totalPlays, activeDays, peakHour, maxHourly } =
    useMemo(() => {
      const dailyMap = buildDailyMap(stats.daily_plays);
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const todayIso = toIsoDate(today);
      const start = addDays(today, -29);
      const gridStart = addDays(start, -mondayWeekday(start));
      const gridEnd = addDays(today, 6 - mondayWeekday(today));

      const built: CalendarCell[] = [];
      let max = 0;
      let sum = 0;
      let active = 0;
      let busiest: { date: Date; plays: number; listenedMs: number } | null = null;
      let seenFirstInRange = false;

      for (let cursor = gridStart; cursor <= gridEnd; cursor = addDays(cursor, 1)) {
        const iso = toIsoDate(cursor);
        const inRange = cursor >= start && cursor <= today;
        const entry = inRange ? dailyMap.get(iso) : undefined;
        const plays = entry?.plays ?? 0;
        const listenedMs = entry?.listened_ms ?? 0;

        if (inRange) {
          sum += plays;
          if (plays > 0) active += 1;
          if (plays > max) max = plays;
          if (!busiest || plays > busiest.plays) {
            busiest = { date: new Date(cursor), plays, listenedMs };
          }
        }

        const showMonth = inRange && (!seenFirstInRange || cursor.getDate() === 1);
        if (inRange) seenFirstInRange = true;

        built.push({
          iso,
          date: new Date(cursor),
          inRange,
          isToday: iso === todayIso,
          showMonth,
          plays,
          listenedMs,
        });
      }

      const hourlyMax = Math.max(1, ...stats.hourly);

      return {
        cells: built,
        maxPlays: max,
        busiestDay: busiest,
        totalPlays: sum,
        activeDays: active,
        peakHour: findPeakHour(stats.hourly),
        maxHourly: hourlyMax,
      };
    }, [stats]);

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,440px)_1fr] lg:items-start">
      {/* Left: Mon–Sun Calendar Grid */}
      <div>
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-[var(--ink-secondary)]">
            30-day calendar
          </span>
          <HeatLegend />
        </div>

        <div className="mb-1.5 grid grid-cols-7 gap-1.5">
          {WEEKDAYS.map((day) => (
            <div
              key={day}
              className="text-center text-[11px] font-medium text-[var(--ink-muted)]"
            >
              {day}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {cells.map((cell) => {
            if (!cell.inRange) {
              return <div key={cell.iso} className="aspect-square" aria-hidden="true" />;
            }

            const level = heatLevel(cell.plays, maxPlays);
            const isBright = level === 4;

            return (
              <Tooltip key={cell.iso}>
                <TooltipTrigger asChild>
                  <div
                    className={cn(
                      'relative flex aspect-square flex-col items-center justify-center rounded-[6px] ring-1 ring-inset transition-transform duration-150 ease-out hover:z-10 hover:scale-[1.08] hover:ring-white/35',
                      cell.isToday ? 'ring-white/30' : 'ring-white/[0.06]',
                    )}
                    style={{ backgroundColor: HEAT_SWATCHES[level] }}
                  >
                    {cell.showMonth && (
                      <span
                        className={cn(
                          'text-[9px] font-medium leading-none',
                          isBright
                            ? 'text-[var(--ink-on-accent)]/75'
                            : level === 3
                              ? 'text-[var(--heat-ink-3)]/75'
                              : 'text-[var(--ink-muted)]',
                        )}
                      >
                        {formatMonthShort(cell.date)}
                      </span>
                    )}
                    <span
                      className={cn(
                        'text-[12px] leading-tight tabular-nums',
                        cell.showMonth && 'mt-0.5',
                        isBright
                          ? 'font-semibold text-[var(--ink-on-accent)]'
                          : level === 3
                            ? 'font-medium text-[var(--heat-ink-3)]'
                            : level === 2
                              ? 'font-medium text-white'
                              : 'font-normal text-[var(--ink-secondary)]',
                      )}
                    >
                      {cell.date.getDate()}
                    </span>
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  <div className="text-xs font-medium text-white">
                    {formatFullDate(cell.date)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--accent-ember)] tabular-nums">
                    {cell.plays.toLocaleString()} {cell.plays === 1 ? 'play' : 'plays'}
                    {cell.listenedMs > 0 ? ` · ${formatTotalTime(cell.listenedMs)}` : ''}
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>

      {/* Right: Hairline-separated 30-day breakdown panel */}
      <div className="flex flex-col justify-between gap-6 border-t border-white/[0.07] pt-6 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
        <div className="grid grid-cols-2 gap-x-8 gap-y-5">
          <SummaryMetric
            label="Busiest day"
            value={
              busiestDay && busiestDay.plays > 0 ? formatShortDate(busiestDay.date) : '—'
            }
            subtext={
              busiestDay && busiestDay.plays > 0
                ? `${busiestDay.plays.toLocaleString()} ${busiestDay.plays === 1 ? 'play' : 'plays'}${
                    busiestDay.listenedMs > 0
                      ? ` · ${formatTotalTime(busiestDay.listenedMs)}`
                      : ''
                  }`
                : 'No plays recorded'
            }
          />
          <SummaryMetric
            label="Daily average"
            value={`${formatAvg(totalPlays / 30)} plays`}
            subtext={`${totalPlays.toLocaleString()} plays in 30d`}
          />
          <SummaryMetric
            label="Active days"
            value={`${activeDays} / 30 days`}
            subtext={`${Math.round((activeDays / 30) * 100)}% of window`}
          />
          <SummaryMetric
            label="Current streak"
            value={`${stats.current_streak_days}d`}
            subtext={`Best streak ${stats.longest_streak_days}d`}
          />
        </div>

        {/* Sleek mini 24h peak-hours sparkbar */}
        <div className="border-t border-white/[0.07] pt-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--ink-secondary)]">
              24-hour peak rhythm
            </span>
            <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
              {peakHour.plays > 0
                ? `Peak ${formatHourRange(peakHour.hour)}`
                : 'No hourly data'}
            </span>
          </div>

          <div className="flex h-16 items-end gap-[3px]">
            {HOURS.map((h) => {
              const count = stats.hourly[h] ?? 0;
              const pct = count > 0 ? Math.max(10, Math.round((count / maxHourly) * 100)) : 4;
              const isPeak = count > 0 && h === peakHour.hour;
              return (
                <Tooltip key={h}>
                  <TooltipTrigger asChild>
                    <div className="group flex h-full flex-1 items-end">
                      <div
                        className={cn(
                          'w-full rounded-t-[2px] transition-opacity duration-150 group-hover:opacity-100',
                          count === 0
                            ? 'bg-white/[0.06]'
                            : isPeak
                              ? 'bg-[var(--accent-ember)]'
                              : 'bg-[var(--accent-ember)]/65 opacity-85',
                        )}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <div className="font-mono text-xs font-medium text-white">
                      {formatHourRange(h)}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--accent-ember)] tabular-nums">
                      {count.toLocaleString()} {count === 1 ? 'play' : 'plays'}
                    </div>
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>

          <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>23</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Shared GitHub-style Contribution Grid Builder (90d & All Time)            */
/* -------------------------------------------------------------------------- */

interface ContributionDay {
  iso: string;
  date: Date;
  inRange: boolean;
  plays: number;
  listenedMs: number;
}

interface ContributionWeek {
  key: string;
  days: ContributionDay[]; // length 7 (Mon..Sun)
  monthLabel: string | null;
}

function buildContributionGrid(
  startDate: Date,
  endDate: Date,
  dailyMap: Map<string, DailyPlayCount>,
): {
  weeks: ContributionWeek[];
  maxPlays: number;
  totalPlays: number;
  activeDays: number;
  spanDays: number;
  busiestDay: { date: Date; plays: number; listenedMs: number } | null;
} {
  const gridStart = addDays(startDate, -mondayWeekday(startDate));
  const gridEnd = addDays(endDate, 6 - mondayWeekday(endDate));

  const weeks: ContributionWeek[] = [];
  let maxPlays = 0;
  let totalPlays = 0;
  let activeDays = 0;
  let spanDays = 0;
  let busiestDay: { date: Date; plays: number; listenedMs: number } | null = null;

  let cursor = gridStart;
  while (cursor <= gridEnd) {
    const weekStartIso = toIsoDate(cursor);
    const days: ContributionDay[] = [];

    for (let i = 0; i < 7; i++) {
      const d = addDays(cursor, i);
      const iso = toIsoDate(d);
      const inRange = d >= startDate && d <= endDate;
      const entry = inRange ? dailyMap.get(iso) : undefined;
      const plays = entry?.plays ?? 0;
      const listenedMs = entry?.listened_ms ?? 0;

      if (inRange) {
        spanDays += 1;
        totalPlays += plays;
        if (plays > 0) activeDays += 1;
        if (plays > maxPlays) maxPlays = plays;
        if (!busiestDay || plays > busiestDay.plays) {
          busiestDay = { date: d, plays, listenedMs };
        }
      }

      days.push({ iso, date: d, inRange, plays, listenedMs });
    }

    weeks.push({ key: weekStartIso, days, monthLabel: null });
    cursor = addDays(cursor, 7);
  }

  // Assign month labels cleanly above the first column where each month appears
  let lastLabeledMonth = -1;
  let lastLabeledCol = -10;
  for (let col = 0; col < weeks.length; col++) {
    const inRangeDays = weeks[col].days.filter((d) => d.inRange);
    if (inRangeDays.length === 0) continue;

    // Prefer the day that is the 1st of a month, otherwise the first in-range day of col 0
    const firstOfMonth = inRangeDays.find((d) => d.date.getDate() === 1);
    const anchor = firstOfMonth ?? (col === 0 ? inRangeDays[0] : null);
    if (!anchor) continue;

    const month = anchor.date.getMonth();
    if (month !== lastLabeledMonth) {
      // Avoid cramming two labels on adjacent columns (e.g. col 0 partial week + col 1 new month)
      if (col - lastLabeledCol < 2 && lastLabeledCol >= 0) {
        weeks[lastLabeledCol].monthLabel = null;
      }
      weeks[col].monthLabel = formatMonthShort(anchor.date);
      lastLabeledMonth = month;
      lastLabeledCol = col;
    }
  }

  return { weeks, maxPlays, totalPlays, activeDays, spanDays, busiestDay };
}

/* -------------------------------------------------------------------------- */
/*  90d Mode — GitHub-style 7 × ~13-14 week contribution graph + summary      */
/* -------------------------------------------------------------------------- */

function NinetyDayHeatmap({ stats }: { stats: StatsSummary }) {
  const { weeks, maxPlays, totalPlays, activeDays, busiestDay, peakHour } = useMemo(() => {
    const dailyMap = buildDailyMap(stats.daily_plays);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const start = addDays(today, -89);
    const grid = buildContributionGrid(start, today, dailyMap);
    return {
      ...grid,
      peakHour: findPeakHour(stats.hourly),
    };
  }, [stats]);

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[auto_1fr] lg:items-start">
      {/* Left: Contribution graph */}
      <div className="min-w-0">
        <div className="mb-3 flex items-center justify-between gap-4">
          <span className="text-xs font-medium text-[var(--ink-secondary)]">
            Last 90 days
          </span>
          <HeatLegend />
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="inline-flex flex-col">
            {/* Month labels */}
            <div className="mb-1.5 flex items-center gap-[4px] pl-9">
              {weeks.map((week) => (
                <div
                  key={week.key}
                  className="w-[15px] shrink-0 overflow-visible text-[11px] font-medium whitespace-nowrap text-[var(--ink-muted)] sm:w-[17px]"
                >
                  {week.monthLabel ?? ''}
                </div>
              ))}
            </div>

            {/* 7 weekday rows × week columns */}
            <div className="flex items-start">
              <div className="mr-2 flex w-7 shrink-0 flex-col gap-[4px] text-[10px] font-medium text-[var(--ink-muted)]">
                {WEEKDAYS.map((day, rowIdx) => (
                  <div
                    key={day}
                    className="flex h-[15px] items-center leading-none sm:h-[17px]"
                  >
                    {rowIdx === 0 || rowIdx === 2 || rowIdx === 4 ? day : ''}
                  </div>
                ))}
              </div>

              <div className="flex gap-[4px]">
                {weeks.map((week) => (
                  <div key={week.key} className="flex flex-col gap-[4px]">
                    {week.days.map((day) => {
                      if (!day.inRange) {
                        return (
                          <div
                            key={day.iso}
                            className="h-[15px] w-[15px] sm:h-[17px] sm:w-[17px]"
                            aria-hidden="true"
                          />
                        );
                      }
                      return (
                        <Tooltip key={day.iso}>
                          <TooltipTrigger asChild>
                            <div
                              className="h-[15px] w-[15px] rounded-[3px] ring-1 ring-inset ring-white/[0.05] transition-transform duration-150 ease-out hover:z-10 hover:scale-[1.2] hover:ring-white/30 sm:h-[17px] sm:w-[17px]"
                              style={{
                                backgroundColor: heatCellColor(day.plays, maxPlays),
                              }}
                            />
                          </TooltipTrigger>
                          <TooltipContent>
                            <div className="text-xs font-medium text-white">
                              {formatFullDate(day.date)}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--accent-ember)] tabular-nums">
                              {day.plays.toLocaleString()}{' '}
                              {day.plays === 1 ? 'play' : 'plays'}
                              {day.listenedMs > 0
                                ? ` · ${formatTotalTime(day.listenedMs)}`
                                : ''}
                            </div>
                          </TooltipContent>
                        </Tooltip>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right: Hairline-separated 90-day summary column */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-5 border-t border-white/[0.07] pt-5 sm:grid-cols-4 lg:grid-cols-2 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
        <SummaryMetric
          label="Busiest day"
          value={
            busiestDay && busiestDay.plays > 0 ? formatShortDate(busiestDay.date) : '—'
          }
          subtext={
            busiestDay && busiestDay.plays > 0
              ? `${busiestDay.plays.toLocaleString()} ${busiestDay.plays === 1 ? 'play' : 'plays'}`
              : 'No plays recorded'
          }
        />
        <SummaryMetric
          label="Daily average"
          value={`${formatAvg(totalPlays / 90)} plays`}
          subtext={`${totalPlays.toLocaleString()} plays in 90d`}
        />
        <SummaryMetric
          label="Active days"
          value={`${activeDays} / 90 days`}
          subtext={`${Math.round((activeDays / 90) * 100)}% of window`}
        />
        <SummaryMetric
          label="Peak hour"
          value={peakHour.plays > 0 ? formatHourRange(peakHour.hour) : '—'}
          subtext={
            peakHour.plays > 0
              ? `${peakHour.plays.toLocaleString()} ${peakHour.plays === 1 ? 'play' : 'plays'}`
              : undefined
          }
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  All Time Mode — Full GitHub-style Contribution Heatmap + Summary Footer   */
/* -------------------------------------------------------------------------- */

function AllTimeHeatmap({ stats }: { stats: StatsSummary }) {
  const { weeks, maxPlays, totalPlays, spanDays, busiestEver, truncatedToYear } =
    useMemo(() => {
      const dailyMap = buildDailyMap(stats.daily_plays);
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

      // Earliest recorded date across daily_plays or first_played_ms
      let earliestDate: Date | null = null;
      let busiestOverall: { date: Date; plays: number; listenedMs: number } | null = null;

      if (stats.daily_plays && stats.daily_plays.length > 0) {
        for (const item of stats.daily_plays) {
          const d = parseLocalDate(item.date);
          if (!earliestDate || d < earliestDate) earliestDate = d;
          if (!busiestOverall || item.plays > busiestOverall.plays) {
            busiestOverall = { date: d, plays: item.plays, listenedMs: item.listened_ms };
          }
        }
      } else if (stats.first_played_ms != null) {
        const d = new Date(stats.first_played_ms);
        earliestDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      }

      const minStart = addDays(today, -(26 * 7 - 1));
      const maxStart = addDays(today, -(53 * 7 - 1));

      let startDate = minStart;
      let truncated = false;

      if (earliestDate) {
        if (earliestDate < maxStart) {
          startDate = maxStart;
          truncated = true;
        } else if (earliestDate < minStart) {
          startDate = earliestDate;
        }
      }

      const grid = buildContributionGrid(startDate, today, dailyMap);

      return {
        ...grid,
        busiestEver: busiestOverall ?? grid.busiestDay,
        truncatedToYear: truncated,
      };
    }, [stats]);

  const dailyAvg =
    stats.active_days > 0
      ? stats.total_plays / Math.max(1, spanDays)
      : totalPlays / Math.max(1, spanDays);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-[var(--ink-secondary)]">
          {truncatedToYear
            ? 'Showing the last 53 weeks of recorded history'
            : `${weeks.length} weeks of recorded activity`}
        </span>
        <HeatLegend />
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="inline-flex flex-col">
          {/* Month labels */}
          <div className="mb-1.5 flex items-center gap-[3px] pl-9">
            {weeks.map((week) => (
              <div
                key={week.key}
                className="w-[12px] shrink-0 overflow-visible text-[11px] font-medium whitespace-nowrap text-[var(--ink-muted)] xl:w-[13px]"
              >
                {week.monthLabel ?? ''}
              </div>
            ))}
          </div>

          {/* 7 weekday rows × week columns */}
          <div className="flex items-start">
            <div className="mr-2 flex w-7 shrink-0 flex-col gap-[3px] text-[10px] font-medium text-[var(--ink-muted)]">
              {WEEKDAYS.map((day, rowIdx) => (
                <div
                  key={day}
                  className="flex h-[12px] items-center leading-none xl:h-[13px]"
                >
                  {rowIdx === 0 || rowIdx === 2 || rowIdx === 4 ? day : ''}
                </div>
              ))}
            </div>

            <div className="flex gap-[3px]">
              {weeks.map((week) => (
                <div key={week.key} className="flex flex-col gap-[3px]">
                  {week.days.map((day) => {
                    if (!day.inRange) {
                      return (
                        <div
                          key={day.iso}
                          className="h-[12px] w-[12px] xl:h-[13px] xl:w-[13px]"
                          aria-hidden="true"
                        />
                      );
                    }
                    return (
                      <Tooltip key={day.iso}>
                        <TooltipTrigger asChild>
                          <div
                            className="h-[12px] w-[12px] rounded-[2.5px] ring-1 ring-inset ring-white/[0.05] transition-transform duration-150 ease-out hover:z-10 hover:scale-[1.25] hover:ring-white/30 xl:h-[13px] xl:w-[13px]"
                            style={{
                              backgroundColor: heatCellColor(day.plays, maxPlays),
                            }}
                          />
                        </TooltipTrigger>
                        <TooltipContent>
                          <div className="text-xs font-medium text-white">
                            {formatFullDate(day.date)}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--accent-ember)] tabular-nums">
                            {day.plays.toLocaleString()}{' '}
                            {day.plays === 1 ? 'play' : 'plays'}
                            {day.listenedMs > 0
                              ? ` · ${formatTotalTime(day.listenedMs)}`
                              : ''}
                          </div>
                        </TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Subtle hairline-separated summary footer */}
      <div className="grid grid-cols-2 gap-x-8 gap-y-4 border-t border-white/[0.07] pt-5 sm:grid-cols-4">
        <SummaryMetric
          label="Total active days"
          value={`${stats.active_days.toLocaleString()} ${
            stats.active_days === 1 ? 'day' : 'days'
          }`}
        />
        <SummaryMetric
          label="Busiest day ever"
          value={
            busiestEver && busiestEver.plays > 0
              ? formatShortDate(busiestEver.date)
              : '—'
          }
          subtext={
            busiestEver && busiestEver.plays > 0
              ? `${busiestEver.plays.toLocaleString()} ${
                  busiestEver.plays === 1 ? 'play' : 'plays'
                }${
                  busiestEver.listenedMs > 0
                    ? ` · ${formatTotalTime(busiestEver.listenedMs)}`
                    : ''
                }`
              : undefined
          }
        />
        <SummaryMetric
          label="Daily avg"
          value={`${formatAvg(dailyAvg)} plays`}
          subtext={
            stats.active_days > 0
              ? `${formatAvg(stats.total_plays / stats.active_days)} / active day`
              : undefined
          }
        />
        <SummaryMetric
          label="Longest streak"
          value={`${stats.longest_streak_days}d`}
          subtext={
            stats.current_streak_days > 0
              ? `Current ${stats.current_streak_days}d`
              : undefined
          }
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Public Component                                                          */
/* -------------------------------------------------------------------------- */

export function ActivityHeatmap({ stats, days }: ActivityHeatmapProps) {
  if (days === 7) {
    return <SevenDayHeatmap stats={stats} />;
  }
  if (days === 30) {
    return <ThirtyDayHeatmap stats={stats} />;
  }
  if (days === 90) {
    return <NinetyDayHeatmap stats={stats} />;
  }
  return <AllTimeHeatmap stats={stats} />;
}
