'use strict';

/** The insurer's document: a real PDF, small enough for one request (the callable carries it as base64). */
const MAX_PDF_BYTES = 7 * 1024 * 1024;

function checkPdf(base64, decodeBase64) {
  if (typeof base64 !== 'string' || !base64) return { ok: false, issue: 'PDF_REQUIRED' };
  const clean = base64.replace(/^data:application\/pdf;base64,/, '');
  if (clean.length > Math.ceil(MAX_PDF_BYTES / 3) * 4 + 4) return { ok: false, issue: 'PDF_TOO_LARGE' };
  let bytes;
  try { bytes = decodeBase64(clean); } catch { return { ok: false, issue: 'PDF_INVALID' }; }
  if (!bytes || bytes.length < 8) return { ok: false, issue: 'PDF_INVALID' };
  if (bytes.length > MAX_PDF_BYTES) return { ok: false, issue: 'PDF_TOO_LARGE' };
  const head = String.fromCharCode(...bytes.slice(0, 5));
  if (head !== '%PDF-') return { ok: false, issue: 'PDF_INVALID' };
  return { ok: true, bytes };
}

module.exports = { MAX_PDF_BYTES, checkPdf };
