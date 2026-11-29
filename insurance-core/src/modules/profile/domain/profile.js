'use strict';

/**
 * A staff member's profile: one per person (not per insurer), every field optional.
 *   colleagues (same insurer, members:read) see: photo, display name, job title
 *   only the person sees: phone, address, language
 * Empty values clear a field. Values are trimmed and length-limited; nothing is required.
 */

const FIELDS = Object.freeze({
  displayName: { max: 80 },
  jobTitle: { max: 80 },
  phone: { max: 24, pattern: /^\+?[0-9 ()./-]{6,24}$/, message: 'Digits, spaces and + ( ) . - / only, e.g. +212 6 00 00 00 00.' },
  addressLine: { max: 120 },
  city: { max: 60 },
  postalCode: { max: 16, pattern: /^[A-Za-z0-9 -]{2,16}$/, message: 'Letters, digits, spaces and dashes.' },
  country: { max: 60 },
  language: { enum: ['fr', 'en', 'ar'] },
});
const PUBLIC = Object.freeze(['displayName', 'jobTitle']);

/** Only the given fields change; '' or null clears one. Returns { ok, errors: [{ path, message }], value }. */
function validateProfilePatch(input) {
  const errors = [];
  const value = {};
  const i = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  for (const name of Object.keys(i)) {
    if (!Object.prototype.hasOwnProperty.call(FIELDS, name)) { errors.push({ path: name, message: 'Unknown field.' }); continue; }
    const spec = FIELDS[name];
    const raw = i[name];
    if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) { value[name] = null; continue; }
    if (typeof raw !== 'string') { errors.push({ path: name, message: 'Text expected.' }); continue; }
    const v = raw.trim().replace(/\s+/g, ' ');
    if (spec.enum && !spec.enum.includes(v)) { errors.push({ path: name, message: `One of: ${spec.enum.join(', ')}.` }); continue; }
    if (spec.max && v.length > spec.max) { errors.push({ path: name, message: `At most ${spec.max} characters.` }); continue; }
    if (spec.pattern && !spec.pattern.test(v)) { errors.push({ path: name, message: spec.message }); continue; }
    if (/[<>]/.test(v)) { errors.push({ path: name, message: 'The characters < and > are not allowed.' }); continue; }
    value[name] = v;
  }
  return { ok: errors.length === 0, errors, value };
}

/** What the person sees of their own profile. */
function selfView(stored, { email = null } = {}) {
  const p = stored || {};
  const out = { email, photo: p.photo || null, updatedAt: p.updatedAt || null };
  for (const name of Object.keys(FIELDS)) out[name] = p[name] || null;
  return out;
}

/** What colleagues see. */
function colleagueView(uid, stored) {
  const p = stored || {};
  const out = { uid, photo: p.photo || null };
  for (const name of PUBLIC) out[name] = p[name] || null;
  return out;
}

module.exports = { FIELDS, PUBLIC, validateProfilePatch, selfView, colleagueView };
