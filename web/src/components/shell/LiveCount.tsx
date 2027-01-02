import { createElement } from 'react';
import { rollingNumber } from '@/components/shell/laterParts';

/** How many friends play. It rolls to the next number once the code for that has come, after the start. */
export function LiveCount({ value }: { value: number }) {
  const RollingNumber = rollingNumber.use(false);
  if (RollingNumber) return createElement(RollingNumber, { value });
  // The line and the room above and below it are those of the rolling one, so that it stays in place.
  return (
    <span className="inline-block py-[calc(2*round(0.125em,1px))] leading-none tabular-nums">
      {value.toLocaleString()}
    </span>
  );
}
