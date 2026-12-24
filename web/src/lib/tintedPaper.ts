/** The paper of a QR code in the color of the cover, and still light enough for cameras. */
export function tintedPaper(accent: string): string {
  return `color-mix(in srgb, ${accent} 42%, #f3f1f7)`;
}
