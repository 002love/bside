/** The two colors of a record. */
export interface MoodColors {
  color: string;
  label: string;
}

export const MOOD_COLORS: readonly (MoodColors & { name: string })[] = [
  { name: 'Purple', color: '#4a1a7a', label: '#ff8a3d' },
  { name: 'Red', color: '#d4301f', label: '#ffd93d' },
  { name: 'Amber', color: '#e39a26', label: '#8c1f45' },
  { name: 'Cream', color: '#e8dbb9', label: '#3a78d0' },
  { name: 'Green', color: '#1b7a40', label: '#f7bfe0' },
  { name: 'Teal', color: '#0f5a56', label: '#e6f3c5' },
  { name: 'Slate', color: '#4d6076', label: '#a7d6ff' },
  { name: 'Pink', color: '#d8327f', label: '#35e3d4' },
];

/** Whether it is one of the ready ones. */
export const isReadyColor = ({ color, label }: MoodColors): boolean =>
  MOOD_COLORS.some((pair) => pair.color === color && pair.label === label);

function toHsl(hex: string): [hue: number, saturation: number, lightness: number] {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const most = Math.max(r, g, b);
  const least = Math.min(r, g, b);
  const lightness = (most + least) / 2;
  const range = most - least;
  if (range === 0) return [0, 0, lightness];
  const saturation = range / (1 - Math.abs(2 * lightness - 1));
  const sector =
    most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return [sector * 60, saturation, lightness];
}

function toHex(hue: number, saturation: number, lightness: number): string {
  const part = (shift: number) => {
    const k = (shift + hue / 30) % 12;
    const most = saturation * Math.min(lightness, 1 - lightness);
    const value = lightness - most * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${part(0)}${part(8)}${part(4)}`;
}

/** A label that stands out on a record in any color: from across the color wheel, light on dark. */
export function labelFor(color: string): string {
  const [hue, saturation, lightness] = toHsl(color);
  // Without a color of its own, any label goes with it. This one is warm.
  const across = saturation < 0.08 ? 28 : (hue + 165) % 360;
  return toHex(across, 0.82, lightness > 0.55 ? 0.34 : 0.7);
}
