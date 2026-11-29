'use strict';

/**
 * The profile photo: a small square image, cropped and resized in the browser (256 px), sent as a
 * data URL. Checked here by its real content (magic bytes), not by what it claims to be, and kept
 * small so it can live in the profile document and be shown anywhere (img-src allows data:).
 */
const MAX_BYTES = 150 * 1024;
const TYPES = Object.freeze({
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF,
  'image/png': (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47,
  'image/webp': (b) => b.length > 12 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP',
});

/**
 * dataUrl: "data:image/jpeg;base64,...". decode: (base64) -> byte array (a port: no Buffer in the domain).
 * Returns { ok: true, dataUrl } or { ok: false, issue: 'PHOTO_TYPE' | 'PHOTO_TOO_LARGE' | 'PHOTO_INVALID' }.
 */
function checkPhoto(dataUrl, decode) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(dataUrl || ''));
  if (!m) return { ok: false, issue: 'PHOTO_TYPE' };
  const [, type, b64] = m;
  if (b64.length * 0.75 > MAX_BYTES + 4) return { ok: false, issue: 'PHOTO_TOO_LARGE' };
  let bytes;
  try { bytes = decode(b64); } catch { return { ok: false, issue: 'PHOTO_INVALID' }; }
  if (!bytes || bytes.length === 0) return { ok: false, issue: 'PHOTO_INVALID' };
  if (bytes.length > MAX_BYTES) return { ok: false, issue: 'PHOTO_TOO_LARGE' };
  if (!TYPES[type](bytes)) return { ok: false, issue: 'PHOTO_INVALID' }; // not really what it claims to be
  return { ok: true, dataUrl: `data:${type};base64,${b64}` };
}

module.exports = { MAX_BYTES, checkPhoto };
