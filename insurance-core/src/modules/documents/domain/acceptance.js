'use strict';

const { catalogueOf, requiredTypes } = require('./documentTypes');
const { parseDate } = require('./dates');

/**
 * Acceptance of one reader result, from the document's description in the product definition:
 * its fields (text, date, number; required unless optional) and the rules on its dates. A reader can
 * be wrong without harm: everything it returns is checked here. Failures are customer-fixable:
 *   WRONG_TYPE  not a document this insurer asks for
 *   ILLEGIBLE   confidence below documents.resubmitBelow, a missing or malformed field, an impossible date
 *   EXPIRED     a date ruled "notExpired" is today or before (e.g. an expired ID card)
 */

function normalizeFields(spec, raw) {
  const fields = {};
  const invalid = [];
  for (const def of spec.fields) {
    const value = raw ? raw[def.name] : undefined;
    if (value === undefined || value === null || value === '') {
      if (!def.optional) invalid.push(def.name);
      continue;
    }
    if (def.type === 'date') {
      if (parseDate(value)) fields[def.name] = value;
      else invalid.push(def.name);
    } else if (def.type === 'number') {
      const n = typeof value === 'number' ? value : Number(String(value).replace(/[\s,]/g, ''));
      if (Number.isFinite(n)) fields[def.name] = n;
      else invalid.push(def.name);
    } else if (typeof value === 'string' && value.trim().length > 0 && value.length <= 80) {
      fields[def.name] = value.trim();
    } else {
      invalid.push(def.name);
    }
  }
  return { fields, invalid };
}

/** The first date rule broken, in field order: the issue, or null. */
function dateIssue(spec, fields, now) {
  for (const def of spec.fields) {
    if (def.type !== 'date' || !def.rule || !(def.name in fields)) continue;
    const d = parseDate(fields[def.name]);
    if (def.rule === 'past' && d >= now) return 'ILLEGIBLE';
    if (def.rule === 'notFuture' && d > now) return 'ILLEGIBLE';
    if (def.rule === 'notExpired' && d <= now) return 'EXPIRED';
  }
  return null;
}

/** Returns { ok: true, type, fields, confidence } or { ok: false, type, issue, confidence }. */
function acceptDocument(extracted, config, now) {
  const cfg = config.documents;
  const type = extracted && extracted.type;
  const confidence = Math.min(1, Math.max(0, Number(extracted && extracted.confidence) || 0));
  const fail = (issue) => ({ ok: false, type: type || 'unknown', issue, confidence });

  const spec = typeof type === 'string' ? catalogueOf(config).get(type) : undefined;
  if (!spec || !requiredTypes(config).includes(type)) return fail('WRONG_TYPE');
  if (confidence < (cfg.resubmitBelow ?? 0.5)) return fail('ILLEGIBLE');

  const { fields, invalid } = normalizeFields(spec, extracted.fields);
  if (invalid.length) return fail('ILLEGIBLE');
  const issue = dateIssue(spec, fields, now);
  if (issue) return fail(issue);

  return { ok: true, type, fields, confidence };
}

module.exports = { acceptDocument, normalizeFields };
