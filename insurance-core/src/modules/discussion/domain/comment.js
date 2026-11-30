'use strict';

/**
 * The internal discussion of a case: staff write to each other (never to the customer), mention
 * colleagues, attach files. Messages are never edited or deleted: they are part of the case's record.
 * Pure rules: what a message may hold, what a mention e-mail says (no message text, which may hold
 * customer details: only who, which case, and a link).
 */

const MAX_TEXT = 4000;
const MAX_MENTIONS = 10;
const MAX_FILES = 3;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 7 * 1024 * 1024; // the callable carries the files as base64 (10 MB request limit)

// what staff exchange: documents and pictures; checked on their first bytes, not on what the browser says
const FILE_TYPES = Object.freeze({
  'application/pdf': { ext: 'pdf', magic: [[0x25, 0x50, 0x44, 0x46]] },
  'image/jpeg': { ext: 'jpg', magic: [[0xff, 0xd8, 0xff]] },
  'image/png': { ext: 'png', magic: [[0x89, 0x50, 0x4e, 0x47]] },
  'image/webp': { ext: 'webp', magic: [[0x52, 0x49, 0x46, 0x46]] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: 'docx', magic: [[0x50, 0x4b, 0x03, 0x04]] },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { ext: 'xlsx', magic: [[0x50, 0x4b, 0x03, 0x04]] },
});

const startsWith = (bytes, magic) => magic.every((b, i) => bytes[i] === b);
const cleanName = (name, ext) => {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[^\p{L}\p{N} ._()-]/gu, '_').trim().slice(0, 100);
  return base || `fichier.${ext}`;
};

/**
 * Checks a message. files: [{ name, type, data (base64) }]. Returns { ok, value: { text, mentions, files: [{ name, type, bytes }] } }
 * or { ok: false, issue }.
 */
function validateComment({ text, mentions, files }, decodeBase64) {
  const body = typeof text === 'string' ? text.replace(/\r\n/g, '\n').trim() : '';
  const list = Array.isArray(files) ? files : [];
  if (!body && !list.length) return { ok: false, issue: 'COMMENT_EMPTY' };
  if (body.length > MAX_TEXT) return { ok: false, issue: 'COMMENT_TOO_LONG' };
  if (mentions !== undefined && !Array.isArray(mentions)) return { ok: false, issue: 'MENTIONS_INVALID' };
  const who = [...new Set((mentions || []).filter((m) => typeof m === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(m)))];
  if (who.length > MAX_MENTIONS) return { ok: false, issue: 'TOO_MANY_MENTIONS' };
  if (list.length > MAX_FILES) return { ok: false, issue: 'TOO_MANY_FILES' };
  const out = [];
  let total = 0;
  for (const f of list) {
    const spec = f && FILE_TYPES[f.type];
    if (!spec || typeof f.data !== 'string') return { ok: false, issue: 'FILE_TYPE' };
    if (f.data.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4) return { ok: false, issue: 'FILE_TOO_LARGE' };
    let bytes;
    try { bytes = decodeBase64(f.data.replace(/^data:[^,]*,/, '')); } catch { return { ok: false, issue: 'FILE_TYPE' }; }
    if (!bytes || bytes.length < 4 || !spec.magic.some((m) => startsWith(bytes, m))) return { ok: false, issue: 'FILE_TYPE' };
    if (bytes.length > MAX_FILE_BYTES) return { ok: false, issue: 'FILE_TOO_LARGE' };
    total += bytes.length;
    out.push({ name: cleanName(f.name, spec.ext), type: f.type, bytes });
  }
  if (total > MAX_TOTAL_BYTES) return { ok: false, issue: 'FILE_TOO_LARGE' };
  return { ok: true, value: { text: body, mentions: who, files: out } };
}

/** Where a message's file is kept: apart from customer uploads, which expire (conversation retention). */
const filePath = (tenantId, caseId, commentId, index, type) => `discussion/tenants/${tenantId}/cases/${caseId}/${commentId}-${index}.${FILE_TYPES[type].ext}`;

/** What staff see of a message: no storage path. */
const commentView = (c) => ({
  id: c.id, at: c.at, author: c.author, text: c.text, mentions: c.mentions || [],
  files: (c.files || []).map((f, i) => ({ index: i, name: f.name, type: f.type, size: f.size })),
});

const shortId = (id) => String(id).slice(0, 8);

/** The mention e-mail: who, which case, a link. Never the message itself. */
function mentionEmail({ author, insurer, caseId, link, lang = 'fr' }) {
  const name = author.name || author.email || 'Un collègue';
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  if (lang === 'en') {
    const subject = `${name} mentioned you on case ${shortId(caseId)} · ${insurer}`;
    const text = `${name} mentioned you in the internal discussion of case ${shortId(caseId)} (${insurer}).\n\nOpen the case: ${link}\n\nThe message is only shown in the app.`;
    return { subject, text, html: `<p>${esc(name)} mentioned you in the internal discussion of case <strong>${esc(shortId(caseId))}</strong> (${esc(insurer)}).</p><p><a href="${esc(link)}">Open the case</a></p><p style="color:#666">The message is only shown in the app.</p>` };
  }
  const subject = `${name} vous a mentionné · dossier ${shortId(caseId)} · ${insurer}`;
  const text = `${name} vous a mentionné dans la discussion interne du dossier ${shortId(caseId)} (${insurer}).\n\nOuvrir le dossier : ${link}\n\nLe message n’est affiché que dans l’application.`;
  return { subject, text, html: `<p>${esc(name)} vous a mentionné dans la discussion interne du dossier <strong>${esc(shortId(caseId))}</strong> (${esc(insurer)}).</p><p><a href="${esc(link)}">Ouvrir le dossier</a></p><p style="color:#666">Le message n’est affiché que dans l’application.</p>` };
}

module.exports = { MAX_TEXT, MAX_MENTIONS, MAX_FILES, MAX_FILE_BYTES, FILE_TYPES, validateComment, filePath, commentView, mentionEmail };
