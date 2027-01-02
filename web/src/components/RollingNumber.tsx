import { memo, useMemo } from 'react';
import NumberFlow, { NumberFlowGroup, type Format } from '@number-flow/react';
import { useReducedMotion } from 'motion/react';
import { useIsBehindFullscreen } from '@/hooks/behindFullscreen';
import { cn } from '@/lib/utils';

export interface RollingNumberProps {
  value: string | number;
  className?: string;
  /** Optional formatter when passing a numeric value (defaults to toLocaleString()) */
  format?: (n: number) => string;
}

type Segment =
  | {
      kind: 'number';
      value: number;
      suffix?: string;
      format?: Format;
      key: string;
    }
  | {
      kind: 'text';
      text: string;
      key: string;
    };

// Matches numbers (optional leading minus at start/after whitespace, optional comma grouping,
// optional decimals) plus any immediately-attached short unit suffix like "%", "d", "h", "m".
const NUMBER_TOKEN_RE =
  /((?:(?:^|(?<=\s))-)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)([^\s\d.,;:!?()[\]{}/-]*)/g;

function tokenizeValue(input: string): Segment[] {
  const segments: Segment[] = [];
  const suffixCounts = new Map<string, number>();
  let lastIndex = 0;
  let textIdx = 0;

  NUMBER_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = NUMBER_TOKEN_RE.exec(input)) !== null) {
    const [fullMatch, rawNumber, rawSuffix] = match;
    const matchStart = match.index;

    if (matchStart > lastIndex) {
      segments.push({
        kind: 'text',
        text: input.slice(lastIndex, matchStart),
        key: `t-${textIdx++}`,
      });
    }

    const numericValue = Number(rawNumber.replace(/,/g, ''));
    if (Number.isFinite(numericValue)) {
      const dotIdx = rawNumber.indexOf('.');
      const fractionDigits = dotIdx === -1 ? 0 : rawNumber.length - dotIdx - 1;
      const suffix = rawSuffix || undefined;
      const suffixKey = suffix ?? '_';
      const occurrence = suffixCounts.get(suffixKey) ?? 0;
      suffixCounts.set(suffixKey, occurrence + 1);

      segments.push({
        kind: 'number',
        value: numericValue,
        suffix,
        format:
          fractionDigits > 0
            ? {
                minimumFractionDigits: fractionDigits,
                maximumFractionDigits: fractionDigits,
              }
            : undefined,
        key: `n-${suffixKey}-${occurrence}`,
      });
    } else {
      segments.push({
        kind: 'text',
        text: fullMatch,
        key: `t-${textIdx++}`,
      });
    }

    lastIndex = matchStart + fullMatch.length;
  }

  if (lastIndex < input.length) {
    segments.push({
      kind: 'text',
      text: input.slice(lastIndex),
      key: `t-${textIdx}`,
    });
  }

  return segments;
}

export const RollingNumber = memo(function RollingNumber({
  value,
  className,
  format,
}: RollingNumberProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const isBehindFullscreen = useIsBehindFullscreen();
  const animated = !prefersReducedMotion && !isBehindFullscreen;
  const isPlainNumber = typeof value === 'number' && !format;
  const text = isPlainNumber
    ? ''
    : typeof value === 'number' && format
      ? format(value)
      : String(value);
  const segments = useMemo(() => (isPlainNumber ? null : tokenizeValue(text)), [isPlainNumber, text]);

  if (isPlainNumber) {
    if (!Number.isFinite(value)) {
      return <span className={cn('tabular-nums', className)}>{String(value)}</span>;
    }

    return (
      <NumberFlow
        value={value}
        animated={animated}
        respectMotionPreference
        className={cn('tabular-nums', className)}
      />
    );
  }

  const resolvedSegments = segments ?? [];
  const hasNumber = resolvedSegments.some((seg) => seg.kind === 'number');

  if (!hasNumber) {
    return <span className={cn('tabular-nums', className)}>{text}</span>;
  }

  if (resolvedSegments.length === 1 && resolvedSegments[0].kind === 'number') {
    const seg = resolvedSegments[0];
    return (
      <NumberFlow
        value={seg.value}
        suffix={seg.suffix}
        format={seg.format}
        animated={animated}
        respectMotionPreference
        className={cn('tabular-nums', className)}
      />
    );
  }

  return (
    <NumberFlowGroup>
      <span className={cn('inline-flex items-baseline tabular-nums', className)}>
        {resolvedSegments.map((seg) =>
          seg.kind === 'number' ? (
            <NumberFlow
              key={seg.key}
              value={seg.value}
              suffix={seg.suffix}
              format={seg.format}
              animated={animated}
              respectMotionPreference
            />
          ) : (
            <span key={seg.key} className="whitespace-pre">
              {seg.text.replace(/ /g, '\u00A0')}
            </span>
          ),
        )}
      </span>
    </NumberFlowGroup>
  );
});
