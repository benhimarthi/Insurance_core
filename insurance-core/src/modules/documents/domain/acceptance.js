'use strict';

const { DOCUMENT_TYPES, requiredTypes } = require('./documentTypes');
const { parseDate } = require('./dates');

/**
 * Acceptance of one reader result. A reader can be wrong without harm: everything it returns is
 * checked here. Failures are customer-fixable ("send it again"):
 *   WRONG_TYPE  not a document this insurer asks for
 *   ILLEGIBLE   confidence below documents.resubmitBelow, a missing or malformed field, impossible dates
 *   EXPIRED     the ID card has expired
 */

function normalizeFields(type, raw) {
  const spec = DOCUMENT_TYPES[type].fields;
  const fields = {};
  const invalid = [];
  for (const [name, def] of Object.entries(spec)) {
    const value = raw ? raw[name] : undefined;
    if (value === undefined || value === null || value === '') {
      if (!def.optional) invalid.push(name);
      continue;
    }
    if (def.type === 'date') {
      if (parseDate(value)) fields[name] = value;
      else invalid.push(name);
    } else if (typeof value === 'string' && value.trim().length > 0 && value.length <= 80) {
      fields[name] = value.trim();
    } else {
      invalid.push(name);
    }
  }
  return { fields, invalid };
}

/** Returns { ok: true, type, fields, confidence } or { ok: false, type, issue, confidence }. */
function acceptDocument(extracted, config, now) {
  const cfg = config.documents;
  const type = extracted && extracted.type;
  const confidence = Math.min(1, Math.max(0, Number(extracted && extracted.confidence) || 0));
  const fail = (issue) => ({ ok: false, type: type || 'unknown', issue, confidence });

  if (!Object.prototype.hasOwnProperty.call(DOCUMENT_TYPES, type) || !requiredTypes(config).includes(type)) return fail('WRONG_TYPE');
  if (confidence < (cfg.resubmitBelow ?? 0.5)) return fail('ILLEGIBLE');

  const { fields, invalid } = normalizeFields(type, extracted.fields);
  if (invalid.length) return fail('ILLEGIBLE');

  if (type === 'national_id') {
    if (parseDate(fields.birthDate) >= now) return fail('ILLEGIBLE');
    if (parseDate(fields.expiryDate) <= now) return fail('EXPIRED');
  }
  if (type === 'vehicle_registration' && parseDate(fields.firstRegistrationDate) > now) return fail('ILLEGIBLE');

  return { ok: true, type, fields, confidence };
}

module.exports = { acceptDocument, normalizeFields };
