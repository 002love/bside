import { memo, useMemo } from 'react';
import QRCode from 'qrcode';
import { cn } from '@/lib/utils';

export interface QrCodeProps {
  value: string;
  /** Rendered width and height in CSS pixels. */
  size?: number;
  className?: string;
  label?: string;
  /** Behind the dark modules. Has to stay light, or cameras do not find them. */
  paper?: string;
}

/** Light modules kept around the code so phone cameras can find its edges. */
const QUIET_ZONE = 3;

/**
 * A scannable QR code drawn as one SVG path, so it stays sharp at any size (sidebar tile or a
 * TV across the room). Horizontal runs of dark modules are merged into single rectangles.
 */
export const QrCode = memo(function QrCode({
  value,
  size = 180,
  className,
  label = 'QR code for the party link',
  paper = '#ffffff',
}: QrCodeProps) {
  const drawing = useMemo(() => {
    if (!value) return null;
    try {
      const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const n = modules.size;
      let d = '';
      for (let y = 0; y < n; y += 1) {
        let x = 0;
        while (x < n) {
          if (!modules.get(y, x)) {
            x += 1;
            continue;
          }
          const start = x;
          while (x < n && modules.get(y, x)) x += 1;
          d += `M${start + QUIET_ZONE} ${y + QUIET_ZONE}h${x - start}v1h-${x - start}z`;
        }
      }
      return { d, extent: n + QUIET_ZONE * 2 };
    } catch {
      return null;
    }
  }, [value]);

  const extent = drawing?.extent ?? 33;
  const radius = extent * 0.045;

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${extent} ${extent}`}
      shapeRendering="crispEdges"
      className={cn('block shrink-0', className)}
    >
      <rect width={extent} height={extent} rx={radius} fill={paper} shapeRendering="auto" />
      {drawing && <path d={drawing.d} fill="#09090b" />}
    </svg>
  );
});
