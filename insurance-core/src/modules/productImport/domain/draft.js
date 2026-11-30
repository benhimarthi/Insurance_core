'use strict';

const { productOf } = require('../../../shared/product');

/**
 * A drafted change to one product's rules, imported from the insurer's own document (PDF): the AI
 * proposes, people decide. Pure rules: what an import may change, what changed, who may do what.
 *
 *   draft ──submit──▶ submitted ──approve──▶ approved (published as a new rules revision)
 *     ▲  ◀──withdraw / send back──┘
 *     └──discard──▶ discarded
 *
 * Four eyes: whoever imported, edited or submitted a draft cannot approve it.
 */

const STATUS = Object.freeze({ DRAFT: 'draft', SUBMITTED: 'submitted', APPROVED: 'approved', DISCARDED: 'discarded' });

// what an import may propose: the product definition, and the rules a document usually states
const PRODUCT_SECTIONS = Object.freeze(['name', 'questions', 'derived', 'documents', 'checks', 'pricing', 'limits', 'policy']);
const RULE_SECTIONS = Object.freeze(['eligibility', 'risk', 'pricing', 'zoneMap', 'coverageInfo', 'documents', 'escalation']);
const MERGED_RULES = Object.freeze(['risk', 'pricing', 'documents', 'escalation']); // objects: the import's keys over the current ones

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** The fields the questions collect (and those derived from them): every one is needed to price. */
function collectedFields(product) {
  const asked = (product.questions || []).filter(isObj).map((q) => q.id).filter((id) => typeof id === 'string');
  const derived = (product.derived || []).filter((d) => isObj(d) && asked.includes(d.from)).map((d) => d.id);
  return [...asked, ...derived];
}

/**
 * The draft rules: the current ones, with what the document states put over them. Sections the
 * extraction did not return stay as they are. Returns { config, changed }.
 */
function mergeExtraction(current, extraction, { line }) {
  const config = clone(current) || {};
  const ext = isObj(extraction) ? extraction : {};
  const fromDoc = isObj(ext.product) ? ext.product : {};
  const product = clone(productOf({ ...config, line }));
  let productTouched = false;
  for (const k of PRODUCT_SECTIONS) {
    if (fromDoc[k] !== undefined) { product[k] = clone(fromDoc[k]); productTouched = true; }
  }
  if (productTouched) {
    for (const k of Object.keys(product)) if (k.startsWith('_')) delete product[k];
    product.line = line;
    config.product = product;
    // the fields the rules need stay required while a question still collects them (new questions are asked anyway)
    const collected = collectedFields(product);
    if (fromDoc.questions !== undefined) {
      const before = Array.isArray(config.requiredFields) ? config.requiredFields : [];
      config.requiredFields = before.length ? before.filter((f) => collected.includes(f)) : collected;
    }
  }
  const rules = isObj(ext.rules) ? ext.rules : {};
  for (const k of RULE_SECTIONS) {
    if (rules[k] === undefined) continue;
    config[k] = MERGED_RULES.includes(k) && isObj(rules[k]) && isObj(config[k]) ? { ...config[k], ...clone(rules[k]) } : clone(rules[k]);
  }
  config.line = line;
  return { config, changed: changedSections(current, config, line) };
}

/**
 * Which parts differ: "product.questions", "pricing.base", "eligibility"... The product is compared section
 * by section, the rules' objects key by key (so moving a draft onto newer rules keeps the other keys' news).
 */
function changedSections(before, after, line) {
  const out = [];
  const b = before || {};
  const a = after || {};
  const pb = productOf({ ...b, line });
  const pa = productOf({ ...a, line });
  for (const k of PRODUCT_SECTIONS) if (!same(pb[k], pa[k])) out.push(`product.${k}`);
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  for (const k of keys) {
    if (k === 'product' || k.startsWith('_') || k === 'tenantId' || k === 'line' || same(b[k], a[k])) continue;
    if (isObj(b[k]) && isObj(a[k])) {
      for (const sub of new Set([...Object.keys(b[k]), ...Object.keys(a[k])])) if (!same(b[k][sub], a[k][sub])) out.push(`${k}.${sub}`);
    } else out.push(k);
  }
  return out;
}

/** The draft moved onto newer live rules: the current rules, with the draft's own changes put over them. */
function rebase(draftConfig, changed, current, line) {
  const config = clone(current) || {};
  for (const path of changed) {
    if (path.startsWith('product.')) {
      const k = path.slice('product.'.length);
      const product = config.product || clone(productOf({ ...config, line }));
      const value = productOf({ ...draftConfig, line })[k];
      if (value === undefined) delete product[k]; else product[k] = clone(value);
      config.product = product;
    } else {
      const [k, sub] = path.split('.');
      const value = sub === undefined ? draftConfig[k] : (isObj(draftConfig[k]) ? draftConfig[k][sub] : undefined);
      if (sub === undefined) { if (value === undefined) delete config[k]; else config[k] = clone(value); continue; }
      if (!isObj(config[k])) config[k] = {};
      if (value === undefined) delete config[k][sub]; else config[k][sub] = clone(value);
    }
  }
  config.line = line;
  return config;
}

/** The AI's notes for the reviewers: short texts only. */
const cleanNotes = (notes) => (Array.isArray(notes) ? notes : [])
  .filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim().slice(0, 300)).slice(0, 30);

/** A file name as shown in the history: no path, printable, short. */
const cleanFileName = (name) => String(name || 'document.pdf').split(/[\\/]/).pop().replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 120) || 'document.pdf';

/** People who shaped the draft cannot approve it. */
const authorsOf = (draft) => new Set([...(draft.editors || []), draft.createdBy && draft.createdBy.uid, draft.submittedBy && draft.submittedBy.uid].filter(Boolean));

/** Who may do what, given the draft's status. Returns null when allowed, else the refusal reason. */
function refusal(draft, action, uid) {
  const s = draft.status;
  switch (action) {
    case 'edit': case 'submit': case 'discard': case 'rebase': return s === STATUS.DRAFT ? null : 'DRAFT_NOT_EDITABLE';
    case 'withdraw': case 'sendBack': return s === STATUS.SUBMITTED ? null : 'DRAFT_NOT_SUBMITTED';
    case 'approve':
      if (s !== STATUS.SUBMITTED) return 'DRAFT_NOT_SUBMITTED';
      return authorsOf(draft).has(uid) ? 'FOUR_EYES' : null;
    default: return 'UNKNOWN_ACTION';
  }
}

/** The list view: no rules, no file path. */
const summaryOf = (d) => ({
  id: d.id, line: d.line, status: d.status, fileName: d.fileName, baseRevision: d.baseRevision,
  changed: d.changed || [], errorCount: (d.errors || []).length, noteCount: (d.notes || []).length,
  createdBy: d.createdBy || null, createdAt: d.createdAt || null, updatedAt: d.updatedAt || null,
  submittedBy: d.submittedBy || null, submittedAt: d.submittedAt || null,
  decision: d.decision || null, publishedRevision: d.publishedRevision || null,
});

/** The full view: everything but the stored file's path. */
const detailOf = (d) => ({ ...summaryOf(d), config: d.config, notes: d.notes || [], errors: d.errors || [], history: d.history || [], authors: [...authorsOf(d)] });

module.exports = {
  STATUS, PRODUCT_SECTIONS, RULE_SECTIONS,
  mergeExtraction, changedSections, rebase, collectedFields, cleanNotes, cleanFileName, authorsOf, refusal, summaryOf, detailOf,
};
