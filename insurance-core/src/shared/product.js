'use strict';

/**
 * Product definitions: what the assistant asks for one insurance line (car, home, ...), as DATA.
 * The code is business-agnostic: it knows question TYPES, not insurance products. A definition lives
 * in the insurer's rules (`product`), or falls back to the platform's template for its line
 * (config/products/<line>.json).
 *
 * product: {
 *   line, questions: [{ id, type, ask: { fr, en?, darija? }, ... }], derived?: [{ id, from, lookup, fallbackKey?, default? }]
 * }
 * question types:
 *   number  { min, max, integer? }          "38 ans", "120 000 dh", "aucun" (0)
 *   yesno   {}                              oui / non / yes / no / إيه / لا
 *   choice  { choices: [{ value, labels: { fr, en?, darija? }, keywords?: [] }] }
 *   text    { maxLength? (default 60) }
 * derived: a field computed from an answer through a table of the rules, e.g. the city's risk zone:
 *   value = rules[lookup][normalized answer] ?? rules[lookup][fallbackKey] ?? default
 *
 * Shared by the tenants module (validates a definition before it is saved) and the conversation
 * module (asks the questions). Pure: no I/O.
 */

const TEMPLATES = Object.freeze({ motor: require('../../config/products/motor.json') });
const TYPES = Object.freeze(['number', 'yesno', 'choice', 'text']);
const LANGS = Object.freeze(['fr', 'en', 'darija']);
const ID = /^[a-z][A-Za-z0-9]{0,39}(\.[a-z][A-Za-z0-9]{0,39}){0,3}$/;
const VALUE = /^[a-z0-9_]{1,40}$/;
const MAX_QUESTIONS = 60;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/** The definition used for a config: its own, else the platform's template for its line. */
function productOf(config) {
  if (config && isObj(config.product)) return config.product;
  return TEMPLATES[(config && config.line) || 'motor'] || TEMPLATES.motor;
}

/** Folds case, accents and Arabic digits, for table lookups ("Rabat", "rabat", "RABAT"). */
function normalizeKey(s) {
  return String(s == null ? '' : s)
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase().trim();
}

function checkLabels(labels, path, err) {
  if (!isObj(labels)) { err(path, 'must give the text in each language: { "fr": "...", "en": "..." }'); return; }
  if (!isText(labels.fr, 300)) err(`${path}.fr`, 'the French text is required (1 to 300 characters)');
  for (const [k, v] of Object.entries(labels)) {
    if (!LANGS.includes(k)) err(`${path}.${k}`, `unknown language (use ${LANGS.join(', ')})`);
    else if (k !== 'fr' && v !== undefined && !isText(v, 300)) err(`${path}.${k}`, 'must be a text of 1 to 300 characters');
  }
}

/**
 * Checks a definition. config: the rest of the rules (tables used by `derived`, requiredFields).
 * Returns [{ path, message }] (paths start with "product.").
 */
function validateProduct(product, config = {}) {
  const errors = [];
  const err = (path, message) => errors.push({ path: `product${path ? `.${path}` : ''}`, message });
  if (!isObj(product)) { err('', 'must be an object with "questions"'); return errors; }
  if (!Array.isArray(product.questions) || product.questions.length === 0) { err('questions', 'must be a non-empty list'); return errors; }
  if (product.questions.length > MAX_QUESTIONS) err('questions', `at most ${MAX_QUESTIONS} questions`);
  const ids = new Set();
  product.questions.forEach((q, i) => {
    const at = `questions[${i}]`;
    if (!isObj(q)) { err(at, 'must be an object'); return; }
    if (!ID.test(q.id || '')) err(`${at}.id`, 'a field name such as "driver.age" (letters and digits, dots between parts)');
    else if (ids.has(q.id)) err(`${at}.id`, `"${q.id}" is asked twice`);
    else ids.add(q.id);
    if (!TYPES.includes(q.type)) { err(`${at}.type`, `one of ${TYPES.join(', ')}`); return; }
    checkLabels(q.ask, `${at}.ask`, err);
    if (q.type === 'number') {
      if (!Number.isFinite(q.min) || !Number.isFinite(q.max) || q.min >= q.max) err(`${at}.min`, 'min and max are numbers, min below max');
      if (q.integer !== undefined && typeof q.integer !== 'boolean') err(`${at}.integer`, 'true or false');
    }
    if (q.type === 'text' && q.maxLength !== undefined && !(Number.isInteger(q.maxLength) && q.maxLength >= 1 && q.maxLength <= 200)) {
      err(`${at}.maxLength`, 'a whole number from 1 to 200');
    }
    if (q.type === 'choice') {
      if (!Array.isArray(q.choices) || q.choices.length < 2 || q.choices.length > 30) { err(`${at}.choices`, 'from 2 to 30 choices'); return; }
      const values = new Set();
      q.choices.forEach((c, j) => {
        const cat = `${at}.choices[${j}]`;
        if (!isObj(c)) { err(cat, 'must be an object'); return; }
        if (!VALUE.test(c.value || '')) err(`${cat}.value`, 'lowercase letters, digits and _ (e.g. "tous_risques")');
        else if (values.has(c.value)) err(`${cat}.value`, `"${c.value}" appears twice`);
        else values.add(c.value);
        checkLabels(c.labels, `${cat}.labels`, err);
        if (c.keywords !== undefined && !(Array.isArray(c.keywords) && c.keywords.length <= 30 && c.keywords.every((k) => isText(k, 60)))) {
          err(`${cat}.keywords`, 'a list of words or short phrases (at most 30)');
        }
      });
    }
  });
  const derivedIds = new Set();
  if (product.derived !== undefined) {
    if (!Array.isArray(product.derived)) err('derived', 'must be a list');
    else product.derived.forEach((d, i) => {
      const at = `derived[${i}]`;
      if (!isObj(d)) { err(at, 'must be an object'); return; }
      if (!ID.test(d.id || '')) err(`${at}.id`, 'a field name such as "location.riskZone"');
      else if (ids.has(d.id) || derivedIds.has(d.id)) err(`${at}.id`, `"${d.id}" is already a question or a derived field`);
      else derivedIds.add(d.id);
      if (!ids.has(d.from)) err(`${at}.from`, 'must be the id of one of the questions');
      if (typeof d.lookup !== 'string' || !isObj(config[d.lookup])) err(`${at}.lookup`, 'must name a table of the rules (e.g. "zoneMap")');
      if (d.default !== undefined && !isText(d.default, 60)) err(`${at}.default`, 'a short text');
    });
  }
  if (Array.isArray(config.requiredFields)) {
    const covered = new Set([...ids, ...derivedIds]);
    config.requiredFields.forEach((f) => { if (!covered.has(f)) err('questions', `no question collects the required field "${f}"`); });
  }
  return errors;
}

const TYPE_FOR_FLOW = { number: 'number', yesno: 'boolean', choice: 'enum', text: 'text' };
const cache = new WeakMap();

/**
 * The questions as the conversation uses them, in order:
 *   { path, type: number|boolean|enum|text, min, max, integer, maxLength, ask, choices, derived: [{ id, compute(value, config) }] }
 */
function compileQuestions(product) {
  if (cache.has(product)) return cache.get(product);
  const derivedOf = (id) => (product.derived || []).filter((d) => d.from === id).map((d) => ({
    id: d.id,
    compute: (value, config) => {
      const table = (config && config[d.lookup]) || {};
      const hit = table[normalizeKey(value)];
      if (hit !== undefined) return hit;
      if (d.fallbackKey && table[d.fallbackKey] !== undefined) return table[d.fallbackKey];
      return d.default !== undefined ? d.default : null;
    },
  }));
  const out = product.questions.map((q) => ({
    path: q.id,
    type: TYPE_FOR_FLOW[q.type],
    ...(q.type === 'number' ? { min: q.min, max: q.max, integer: !!q.integer } : {}),
    ...(q.type === 'text' ? { maxLength: q.maxLength || 60 } : {}),
    ask: q.ask,
    ...(q.type === 'choice' ? { choices: q.choices.map((c) => ({ value: c.value, labels: c.labels, keywords: c.keywords || [] })) } : {}),
    derived: derivedOf(q.id),
  }));
  cache.set(product, out);
  return out;
}

/** The questions to ask for a config (its definition, or its line's template). */
const questionsFor = (config) => compileQuestions(productOf(config));

module.exports = { TEMPLATES, TYPES, productOf, validateProduct, compileQuestions, questionsFor, normalizeKey };
