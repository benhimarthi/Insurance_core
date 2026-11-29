/**
 * The profile photo is prepared in the browser: centre-cropped to a square, resized to 256 px and
 * re-encoded as JPEG, so what is sent is small (well under the server's 150 KB limit) and carries no
 * camera metadata (location, device): re-encoding through a canvas drops it.
 *
 * Decoding never uses a blob: URL: the site's Content-Security-Policy allows images only from 'self'
 * and data:, so a blob: image is blocked. createImageBitmap reads the file directly (and applies the
 * photo's orientation); older browsers fall back to a data: URL, which the policy allows.
 */
export const PHOTO_SIZE = 256;
const MAX_BYTES = 140 * 1024;

const readAsDataUrl = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('PHOTO_UNSUPPORTED'));
  r.readAsDataURL(file);
});

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, width: bmp.width, height: bmp.height, done: () => bmp.close && bmp.close() };
    } catch { /* format the bitmap decoder does not know: try the image element */ }
  }
  const src = await readAsDataUrl(file);
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('PHOTO_UNSUPPORTED')); // e.g. HEIC on a browser that cannot show it
    i.src = src;
  });
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => {} };
}

export async function photoToDataUrl(file) {
  if (!file || (file.type && !/^image\//.test(file.type))) throw new Error('PHOTO_TYPE');
  const pic = await decode(file);
  try {
    const side = Math.min(pic.width, pic.height);
    if (!side) throw new Error('PHOTO_UNSUPPORTED');
    const canvas = document.createElement('canvas');
    canvas.width = PHOTO_SIZE; canvas.height = PHOTO_SIZE;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(pic.source, (pic.width - side) / 2, (pic.height - side) / 2, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
    for (const q of [0.86, 0.75, 0.6]) {
      const data = canvas.toDataURL('image/jpeg', q);
      if ((data.length - 23) * 0.75 <= MAX_BYTES) return data;
    }
    throw new Error('PHOTO_TOO_LARGE');
  } finally {
    pic.done();
  }
}
