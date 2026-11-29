'use strict';

const { questionsFor, productOf } = require('../../../shared/product');

/**
 * The questions are DATA: the product definition in the insurer's rules (`product`), or the platform's
 * template for the line (config/products/motor.json). This file only knows question types: how to
 * check an answer and how to word the question. See src/shared/product.js for the format.
 */

// ---------- helpers ----------

function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]] = value;
}

/** Never trust extractor output (rules or LLM): check type, range and allowed values. */
function validateValue(q, raw) {
  switch (q.type) {
    case 'number': {
      const n = typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false };
      if (n < q.min || n > q.max) return { ok: false };
      if (q.integer && !Number.isInteger(n)) return { ok: false };
      return { ok: true, value: n };
    }
    case 'boolean':
      return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false };
    case 'enum':
      return q.choices.some((c) => c.value === raw) ? { ok: true, value: raw } : { ok: false };
    case 'text': {
      const s = typeof raw === 'string' ? raw.trim() : '';
      return s.length >= 1 && s.length <= (q.maxLength || 60) ? { ok: true, value: s } : { ok: false };
    }
    default:
      return { ok: false };
  }
}

function formatQuestion(q, lang) {
  let text = q.ask[lang] || q.ask.fr;
  if (q.type === 'enum') {
    text += '\n' + q.choices.map((c, i) => `${i + 1}) ${c.labels[lang] || c.labels.fr}`).join('\n');
  }
  return text;
}

/** Fail fast if a tenant config requires a field that no question collects. */
function assertQuestionsCoverConfig(config) {
  const covered = new Set();
  for (const q of questionsFor(config)) {
    covered.add(q.path);
    for (const d of q.derived) covered.add(d.id);
  }
  const missing = config.requiredFields.filter((f) => !covered.has(f));
  if (missing.length) throw new Error(`No question collects these required fields: ${missing.join(', ')}`);
}

module.exports = { questionsFor, productOf, getPath, setPath, validateValue, formatQuestion, assertQuestionsCoverConfig };
