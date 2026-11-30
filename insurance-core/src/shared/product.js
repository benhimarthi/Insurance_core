'use strict';

/**
 * Product definitions: what the assistant asks for one insurance line (car, home, ...), as DATA.
 * The code is business-agnostic: it knows question TYPES, not insurance products. A definition lives
 * in the insurer's rules (`product`), or falls back to the platform's template for its line
 * (config/products/<line>.json).
 *
 * product: {
 *   line, name?: { fr, ... } (the product, as customers read it), keywords?: [] (words that pick it when an
 *   insurer offers several: "voiture", "maison"), intro?: { fr, ... } (the chat's first words),
 *   questions: [{ id, type, ask: { fr, en?, darija? }, ... }], derived?: [{ id, from, lookup, fallbackKey?, default? }]
 * }
 * question types:
 *   number  { min, max, integer? }          "38 ans", "120 000 dh", "aucun" (0)
 *   yesno   {}                              oui / non / yes / no / إيه / لا
 *   choice  { choices: [{ value, labels: { fr, en?, darija? }, keywords?: [] }] }
 *   text    { maxLength? (default 60) }
 * derived: a field computed from an answer through a table of the rules, e.g. the city's risk zone:
 *   value = rules[lookup][normalized answer] ?? rules[lookup][fallbackKey] ?? default
 * documents: the documents the insurer may ask for (which ones it requires: documents.required in the rules)
 *   [{ type, label: { fr, ... }, fields: [{ name, type: text|date|number, optional?, rule?, label? }] }]
 *   date rules: past (before today), notFuture (today at the latest), notExpired (after today: else EXPIRED)
 * checks: comparisons once every required document is accepted; a mismatch is a flag for an underwriter
 *   yearsMatch  { document, field (a date), answer (a number) , tolerance }   years since the date vs the answer
 *   namesMatch  { a: { document, field }, b: { document, field }, minSimilarity }   two names, any word order
 *   tolerance / minSimilarity: { rule: "documents.ageTolerance", default: 1 } (a value of the rules, or the default)
 *   message: what the underwriter reads; {answer} and {found} are replaced by the two values
 * pricing: which answers the premium reads (the tariff figures stay in the rules' `pricing`)
 *   { planField (a choice question: picks pricing.base[plan] and pricing.valueRate[plan]),
 *     amountField? (a number: the insured amount the plan's rate applies to), amountLabel? }
 * limits: above these, a person decides (the case is referred)
 *   [{ code, field (a number), max: { rule: "escalation.maxAutoVehicleValue", default? }, message ({limit} {currency}) }]
 * policy: what the policy shows
 *   { holder: { document, field }, subject: { title: { fr, ... }, items: [{ key, label, from: [{ document, field }], public? }] } }
 *   items marked public also appear on the QR verification page; the documents named here are needed to issue
 *
 * Every section falls back to the line's template on its own: an insurer may define only its questions.
 * Shared by the tenants module (validates a definition before it is saved) and the conversation
 * module (asks the questions). Pure: no I/O.
 */

const TEMPLATES = Object.freeze({
  motor: require('../../config/products/motor.json'),
  home: require('../../config/products/home.json'),
});
const LINES = Object.freeze(Object.keys(TEMPLATES));
const TYPES = Object.freeze(['number', 'yesno', 'choice', 'text']);
const LANGS = Object.freeze(['fr', 'en', 'darija']);
const ID = /^[a-z][A-Za-z0-9]{0,39}(\.[a-z][A-Za-z0-9]{0,39}){0,3}$/;
const VALUE = /^[a-z0-9_]{1,40}$/;
const MAX_QUESTIONS = 60;
const DOC_TYPE = /^[a-z][a-z0-9_]{1,39}$/;
const FIELD = /^[a-z][A-Za-z0-9]{0,39}$/;
const FIELD_TYPES = Object.freeze(['text', 'date', 'number']);
const DATE_RULES = Object.freeze(['past', 'notFuture', 'notExpired']);
const CHECK_TYPES = Object.freeze(['yearsMatch', 'namesMatch']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

const lineOf = (config) => (config && config.line) || 'motor'; // rules saved before lines existed are motor
const templateOf = (config) => TEMPLATES[lineOf(config)] || TEMPLATES.motor;

/** The definition used for a config: its own, else the platform's template for its line. */
function productOf(config) {
  if (config && isObj(config.product)) return config.product;
  return templateOf(config);
}

/** One section of the definition, the insurer's own if it has it, else the template's. */
function sectionOf(config, name) {
  const own = config && isObj(config.product) ? config.product[name] : undefined;
  return own !== undefined ? own : templateOf(config)[name];
}
// Defensive reads: an invalid section (never saved, since the rules are validated) is ignored, never a crash.
const documentsOf = (config) => { const d = sectionOf(config, 'documents'); return Array.isArray(d) ? d.filter((x) => isObj(x) && typeof x.type === 'string' && Array.isArray(x.fields) && isObj(x.label)) : []; };
const checksOf = (config) => { const c = sectionOf(config, 'checks'); return Array.isArray(c) ? c.filter((x) => isObj(x) && typeof x.code === 'string') : []; };
const pricingOf = (config) => { const p = sectionOf(config, 'pricing'); return isObj(p) ? p : {}; };
const limitsOf = (config) => { const l = sectionOf(config, 'limits'); return Array.isArray(l) ? l.filter((x) => isObj(x) && typeof x.code === 'string' && typeof x.field === 'string') : []; };
const policyOf = (config) => { const p = sectionOf(config, 'policy'); return isObj(p) ? p : {}; };
const labelsOf = (config, name) => { const v = sectionOf(config, name); return isObj(v) && typeof v.fr === 'string' ? v : null; };
/** How customers call the product ({ fr: 'Assurance auto', ... }), and the words that pick it. */
const nameOf = (config) => labelsOf(config, 'name') || { fr: lineOf(config), en: lineOf(config) };
const keywordsOf = (config) => { const k = sectionOf(config, 'keywords'); return Array.isArray(k) ? k.filter((w) => typeof w === 'string') : []; };
const introOf = (config) => labelsOf(config, 'intro');

/**
 * The rules of one line, from what the tenant loader returns ({ tenant, config, configs: { motor, home } }).
 * A case keeps the line it was quoted for, so payment, decisions and verification use the same rules.
 */
function configFor(loaded, line) {
  if (!loaded) return null;
  const want = line || 'motor';
  if (loaded.configs && isObj(loaded.configs)) return loaded.configs[want] || null;
  return loaded.config && lineOf(loaded.config) === want ? loaded.config : null;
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
  if (product.name !== undefined) checkLabels(product.name, 'name', err);
  if (product.intro !== undefined) checkLabels(product.intro, 'intro', err);
  if (product.keywords !== undefined && !(Array.isArray(product.keywords) && product.keywords.length <= 40 && product.keywords.every((k) => isText(k, 40)))) {
    err('keywords', 'a list of words customers use for this product (at most 40)');
  }
  if (product.line !== undefined && config.line !== undefined && product.line !== config.line) err('line', `must be "${config.line}", the line of these rules`);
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
  // documents and checks (sections that are absent fall back to the template)
  const docFields = new Map(); // type -> Map(field -> type)
  if (product.documents !== undefined) {
    if (!Array.isArray(product.documents) || product.documents.length > 20) err('documents', 'must be a list (at most 20)');
    else product.documents.forEach((d, i) => {
      const at = `documents[${i}]`;
      if (!isObj(d)) { err(at, 'must be an object'); return; }
      if (!DOC_TYPE.test(d.type || '')) err(`${at}.type`, 'lowercase letters, digits and _ (e.g. "property_deed")');
      else if (docFields.has(d.type)) err(`${at}.type`, `"${d.type}" is described twice`);
      checkLabels(d.label, `${at}.label`, err);
      const fields = new Map();
      if (!Array.isArray(d.fields) || d.fields.length === 0 || d.fields.length > 20) err(`${at}.fields`, 'from 1 to 20 fields to read');
      else d.fields.forEach((f, j) => {
        const fat = `${at}.fields[${j}]`;
        if (!isObj(f)) { err(fat, 'must be an object'); return; }
        if (!FIELD.test(f.name || '')) err(`${fat}.name`, 'a field name such as "birthDate"');
        else if (fields.has(f.name)) err(`${fat}.name`, `"${f.name}" appears twice`);
        if (!FIELD_TYPES.includes(f.type)) err(`${fat}.type`, `one of ${FIELD_TYPES.join(', ')}`);
        if (f.rule !== undefined && (f.type !== 'date' || !DATE_RULES.includes(f.rule))) err(`${fat}.rule`, `only for dates: one of ${DATE_RULES.join(', ')}`);
        if (f.optional !== undefined && typeof f.optional !== 'boolean') err(`${fat}.optional`, 'true or false');
        if (f.label !== undefined) checkLabels(f.label, `${fat}.label`, err); // the field's name for underwriters
        if (FIELD.test(f.name || '')) fields.set(f.name, f.type);
      });
      if (DOC_TYPE.test(d.type || '')) docFields.set(d.type, fields);
    });
  }
  const knownDocs = product.documents !== undefined ? docFields : new Map(documentsOf(config).map((d) => [d.type, new Map(d.fields.map((f) => [f.name, f.type]))]));
  const answerIds = new Set([...ids, ...derivedIds]);
  const docField = (ref, at, wantType) => {
    if (!isObj(ref) || !knownDocs.has(ref.document)) { err(`${at}.document`, 'must be the type of one of the documents'); return; }
    const t = knownDocs.get(ref.document).get(ref.field);
    if (!t) err(`${at}.field`, `must be a field of "${ref.document}"`);
    else if (wantType && t !== wantType) err(`${at}.field`, `must be a ${wantType} field`);
  };
  const threshold = (v, at) => {
    if (!isObj(v) || (v.rule !== undefined && typeof v.rule !== 'string') || !Number.isFinite(v.default)) err(at, 'like { "rule": "documents.ageTolerance", "default": 1 }');
  };
  if (product.checks !== undefined) {
    if (!Array.isArray(product.checks) || product.checks.length > 30) err('checks', 'must be a list (at most 30)');
    else {
      const codes = new Set();
      product.checks.forEach((c, i) => {
        const at = `checks[${i}]`;
        if (!isObj(c)) { err(at, 'must be an object'); return; }
        if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(c.code || '')) err(`${at}.code`, 'UPPER_CASE, e.g. "OWNER_MISMATCH"');
        else if (codes.has(c.code)) err(`${at}.code`, `"${c.code}" appears twice`);
        else codes.add(c.code);
        if (!CHECK_TYPES.includes(c.type)) { err(`${at}.type`, `one of ${CHECK_TYPES.join(', ')}`); return; }
        if (!isText(c.message, 300)) err(`${at}.message`, 'what the underwriter reads (1 to 300 characters)');
        if (c.type === 'yearsMatch') {
          docField({ document: c.document, field: c.field }, at, 'date');
          if (!answerIds.has(c.answer)) err(`${at}.answer`, 'must be the id of a question (a number)');
          threshold(c.tolerance, `${at}.tolerance`);
        } else {
          docField(c.a, `${at}.a`, 'text');
          docField(c.b, `${at}.b`, 'text');
          threshold(c.minSimilarity, `${at}.minSimilarity`);
        }
      });
    }
  }

  // pricing, limits, policy (absent sections fall back to the template)
  const qType = new Map(product.questions.filter(isObj).map((q) => [q.id, q.type]));
  const numberField = (id) => qType.get(id) === 'number' || derivedIds.has(id);
  if (product.pricing !== undefined) {
    const p = product.pricing;
    if (!isObj(p)) err('pricing', 'must be an object');
    else {
      if (qType.get(p.planField) !== 'choice') err('pricing.planField', 'must be the id of a choice question (the plan)');
      else if (isObj(config.pricing) && isObj(config.pricing.base)) {
        const plans = product.questions.find((q) => q.id === p.planField).choices || [];
        plans.forEach((c, j) => { if (isObj(c) && !(c.value in config.pricing.base)) err(`pricing.planField`, `the plan "${c.value}" has no base premium in the rules (pricing.base)`); });
      }
      if (p.amountField !== undefined && !numberField(p.amountField)) err('pricing.amountField', 'must be the id of a number question');
      if (p.amountLabel !== undefined && !isText(p.amountLabel, 60)) err('pricing.amountLabel', 'a short text');
    }
  }
  const getRule = (path) => String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), config);
  if (product.limits !== undefined) {
    if (!Array.isArray(product.limits) || product.limits.length > 20) err('limits', 'must be a list (at most 20)');
    else product.limits.forEach((l, i) => {
      const at = `limits[${i}]`;
      if (!isObj(l)) { err(at, 'must be an object'); return; }
      if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(l.code || '')) err(`${at}.code`, 'UPPER_CASE, e.g. "VALUE_LIMIT"');
      if (!numberField(l.field)) err(`${at}.field`, 'must be the id of a number question');
      if (!isObj(l.max) || (l.max.rule === undefined && !Number.isFinite(l.max.default))) err(`${at}.max`, 'like { "rule": "escalation.maxAutoVehicleValue" } or { "default": 400000 }');
      else if (l.max.rule !== undefined && !(Number.isFinite(getRule(l.max.rule)) && getRule(l.max.rule) > 0) && !Number.isFinite(l.max.default)) err(`${at}.max.rule`, `"${l.max.rule}" must be a positive amount in the rules`);
      if (!isText(l.message, 300)) err(`${at}.message`, 'what the underwriter reads (1 to 300 characters)');
    });
  }
  if (product.policy !== undefined) {
    const pol = product.policy;
    if (!isObj(pol)) err('policy', 'must be an object');
    else {
      docField(pol.holder, 'policy.holder', 'text');
      if (pol.documentTitle !== undefined) checkLabels(pol.documentTitle, 'policy.documentTitle', err);
      if (!isObj(pol.subject)) err('policy.subject', 'what is insured: { title, items }');
      else {
        checkLabels(pol.subject.title, 'policy.subject.title', err);
        if (!Array.isArray(pol.subject.items) || pol.subject.items.length === 0 || pol.subject.items.length > 12) err('policy.subject.items', 'from 1 to 12 lines');
        else pol.subject.items.forEach((it, i) => {
          const at = `policy.subject.items[${i}]`;
          if (!isObj(it)) { err(at, 'must be an object'); return; }
          if (!FIELD.test(it.key || '')) err(`${at}.key`, 'a short name such as "plate"');
          checkLabels(it.label, `${at}.label`, err);
          if (!Array.isArray(it.from) || it.from.length === 0 || it.from.length > 4) err(`${at}.from`, 'from 1 to 4 document fields');
          else it.from.forEach((ref, j) => docField(ref, `${at}.from[${j}]`));
          if (it.public !== undefined && typeof it.public !== 'boolean') err(`${at}.public`, 'true or false');
        });
      }
    }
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

module.exports = { TEMPLATES, LINES, TYPES, lineOf, nameOf, keywordsOf, introOf, configFor, productOf, sectionOf, documentsOf, checksOf, pricingOf, limitsOf, policyOf, validateProduct, compileQuestions, questionsFor, normalizeKey };
