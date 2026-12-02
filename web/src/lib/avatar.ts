/**
 * Getting a profile photo ready to send (#18). The server takes JPEG or PNG
 * up to 600 KB (POST /users/avatar). The phone sends a 600px-wide JPEG; the
 * web sends a 600×600 JPEG cut from the middle of the photo, which looks the
 * same in the round frame both apps show it in.
 */

export const AVATAR_SIZE = 600;
const MAX_BYTES = 600 * 1024;
const QUALITIES = [0.85, 0.7, 0.55];

export class AvatarError extends Error {}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new AvatarError("Couldn't open that image. Choose a JPEG or PNG photo."));
    };
    image.src = url;
  });
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/** A square JPEG under the server's size limit, or an AvatarError saying why not. */
export async function prepareAvatar(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new AvatarError('That file isn’t an image. Choose a JPEG or PNG photo.');
  const image = await loadImage(file);
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  if (side === 0) throw new AvatarError("Couldn't open that image. Choose a JPEG or PNG photo.");

  const size = Math.min(AVATAR_SIZE, side);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new AvatarError("Your browser couldn't prepare the photo. Please try another browser.");
  // A transparent PNG gets a white background rather than black in JPEG.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    image,
    (image.naturalWidth - side) / 2,
    (image.naturalHeight - side) / 2,
    side,
    side,
    0,
    0,
    size,
    size,
  );

  for (const quality of QUALITIES) {
    const blob = await toJpeg(canvas, quality);
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new AvatarError('That photo is too detailed to send. Please try another one.');
}

/** "AB" from a name or an email, as the phone does. */
export function initialsOf(name: string): string {
  const source = name.includes('@') ? (name.split('@')[0] ?? name) : name;
  return (
    source
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0]?.toUpperCase() ?? '')
      .join('') || '?'
  );
}
