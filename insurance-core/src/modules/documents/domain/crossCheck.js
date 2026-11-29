'use strict';

const { checksOf } = require('../../../shared/product');
const { parseDate, yearsBetween } = require('./dates');
const { nameSimilarity } = require('./names');

/**
 * Once every required document is accepted, the product definition's `checks` compare them with the
 * answers and with each other. Mismatches are never rejections: they become flags that send the case to
 * an underwriter (a driver can legitimately differ from the owner). Thresholds come from the rules.
 *   yearsMatch  years since a document date vs a numeric answer, within a tolerance
 *   namesMatch  two names from documents, any word order, at least a similarity
 * A check whose documents or answer are absent is skipped (e.g. a document the insurer does not require).
 */

const getPath = (obj, path) => String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const thresholdOf = (spec, config) => {
  const v = spec && spec.rule !== undefined ? getPath(config, spec.rule) : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : spec && spec.default;
};
const fill = (message, values) => String(message).replace(/\{(answer|found)\}/g, (_, k) => String(values[k]));

function crossCheck(input, docs, config, now) {
  const flags = [];
  for (const c of checksOf(config)) {
    if (c.type === 'yearsMatch') {
      const doc = docs[c.document];
      const declared = getPath(input, c.answer);
      const date = doc && doc.fields ? parseDate(doc.fields[c.field]) : null;
      if (!date || typeof declared !== 'number') continue;
      const found = yearsBetween(date, now);
      if (Math.abs(found - declared) > thresholdOf(c.tolerance, config)) flags.push({ code: c.code, message: fill(c.message, { answer: declared, found }) });
    } else if (c.type === 'namesMatch') {
      const a = docs[c.a.document]; const b = docs[c.b.document];
      if (!a || !b) continue;
      if (nameSimilarity(a.fields[c.a.field], b.fields[c.b.field]) < thresholdOf(c.minSimilarity, config)) {
        flags.push({ code: c.code, message: fill(c.message, { answer: '', found: '' }) });
      }
    }
  }
  return flags;
}

module.exports = { crossCheck };
