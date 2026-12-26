/** As wide and high as the server keeps it. */
const SIDE = 512;
const QUALITY = 0.88;

/**
 * The middle of a picture as a small square, for a record. Photos from a phone are many megabytes,
 * and turned on their side: the browser turns them back. Rejects if it is not a picture it can read.
 */
export async function smallPicture(file: Blob): Promise<string> {
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const side = Math.min(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = SIDE;
    canvas.height = SIDE;
    const pen = canvas.getContext('2d');
    if (!pen || side === 0) throw new Error('No picture');
    // Behind pictures one can see through.
    pen.fillStyle = '#1b1b21';
    pen.fillRect(0, 0, SIDE, SIDE);
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, SIDE, SIDE);
    return canvas.toDataURL('image/jpeg', QUALITY);
  } finally {
    URL.revokeObjectURL(address);
  }
}
