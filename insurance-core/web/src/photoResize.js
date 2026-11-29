/**
 * The profile photo is prepared in the browser: centre-cropped to a square, resized to 256 px and
 * re-encoded as JPEG, so what is sent is small (well under the server's 150 KB limit) and carries no
 * camera metadata (location, device): re-encoding through a canvas drops it.
 */
export const PHOTO_SIZE = 256;
const MAX_BYTES = 140 * 1024;

export async function photoToDataUrl(file) {
  if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('PHOTO_TYPE');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('PHOTO_INVALID'));
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error('PHOTO_INVALID');
    const canvas = document.createElement('canvas');
    canvas.width = PHOTO_SIZE; canvas.height = PHOTO_SIZE;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
    for (const q of [0.86, 0.75, 0.6]) {
      const data = canvas.toDataURL('image/jpeg', q);
      if ((data.length - 23) * 0.75 <= MAX_BYTES) return data;
    }
    throw new Error('PHOTO_TOO_LARGE');
  } finally {
    URL.revokeObjectURL(url);
  }
}
