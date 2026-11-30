'use strict';

const { policyOf, pricingOf } = require('../../../shared/product');
const getPath = (obj, path) => String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

const { finalPremium } = require('../../../shared/cases');

/**
 * Pure policy logic: no I/O. Decides what premium is charged, whether a case may be issued,
 * and builds the policy draft that a PolicyRegistry turns into a real policy (finalPremium, the
 * premium actually charged, comes from the shared case record).
 */

/**
 * The hard rule: a policy is only ever issued for
 *   - an automatic accept (engine said "accept", nobody had to review), or
 *   - a case a HUMAN approved or adjusted.
 * Referred or refused cases without a human approval can never be paid for or issued.
 */
function isApprovedForIssuance(caseDoc) {
  const engine = caseDoc.engineResult && caseDoc.engineResult.status;
  const decision = caseDoc.review && caseDoc.review.decision;
  if (decision === 'approve' || decision === 'adjust') return true;
  return engine === 'accept' && !decision;
}

// ---------- dates (UTC, ISO yyyy-mm-dd) ----------

const isoDate = (d) => d.toISOString().slice(0, 10);

function addDays(d, n) {
  const r = new Date(d.getTime());
  r.setUTCDate(r.getUTCDate() + n);
  return r;
}

/** Adds months keeping the day, clamped to the end of shorter months. */
function addMonths(d, months) {
  const r = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return r;
}

function premiumParts(caseDoc, total) {
  const breakdown = (caseDoc.engineResult && caseDoc.engineResult.premium && caseDoc.engineResult.premium.breakdown) || [];
  const fee = breakdown.filter((b) => b.step === 'fee').reduce((s, b) => s + b.amount, 0);
  return { net: total - fee, fee, total };
}

/** The policy's subject (what is insured), from the product definition and the verified documents. */
function subjectOf(policyDef, docs) {
  const subject = policyDef.subject || {};
  const items = (subject.items || []).map((it) => ({
    key: it.key,
    label: it.label,
    value: (it.from || []).map((ref) => docs[ref.document] && docs[ref.document].fields && docs[ref.document].fields[ref.field])
      .filter((v) => v !== undefined && v !== null && v !== '').join(' ') || null,
    public: !!it.public,
  })).filter((it) => it.value !== null);
  return { title: subject.title || null, items };
}

/**
 * Builds the policy draft from verified data only, as the product definition says: the holder and
 * what is insured come from the accepted documents (for a car: the ID and the carte grise), the
 * premium from the final decision. The policy number is assigned later by the PolicyRegistry.
 */
function buildPolicyDraft({ caseDoc, config, now }) {
  const def = policyOf(config);
  const docs = caseDoc.documents || {};
  const needed = new Set([def.holder && def.holder.document, ...((def.subject && def.subject.items) || []).flatMap((it) => (it.from || []).map((r) => r.document))].filter(Boolean));
  const missingDocs = [...needed].filter((t) => !docs[t]);
  if (!def.holder || missingDocs.length) throw new Error(`Verified documents are required to issue a policy: ${missingDocs.join(', ') || 'holder'}.`);
  const holderName = docs[def.holder.document].fields[def.holder.field];
  const subject = subjectOf(def, docs);
  const byKey = Object.fromEntries(subject.items.map((it) => [it.key, it.value]));

  const total = finalPremium(caseDoc);
  if (!(total > 0)) throw new Error('No premium to issue.');

  const cfg = config.policy || {};
  const start = addDays(now, cfg.startOffsetDays || 0);
  const end = addDays(addMonths(start, cfg.durationMonths || 12), -1);

  return {
    idempotencyKey: caseDoc.id,
    numberPrefix: cfg.numberPrefix || 'POL',
    tenantId: caseDoc.tenantId,
    caseId: caseDoc.id,
    line: caseDoc.line,
    issuedAt: now.toISOString(),
    startDate: isoDate(start),
    endDate: isoDate(end),
    holder: { fullName: holderName },
    ...(def.documentTitle ? { documentTitle: def.documentTitle } : {}),
    subject, // { title, items: [{ key, label, value, public }] }: the PDF and the QR page show these
    ...(byKey.plate ? { vehicle: { plate: byKey.plate } } : {}), // kept for links and tools reading policy.vehicle.plate
    coverage: getPath(caseDoc.input, pricingOf(config).planField || 'coverage'),
    premium: { ...premiumParts(caseDoc, total), currency: config.currency },
    approvedBy: caseDoc.review ? { kind: 'human', id: caseDoc.review.reviewerId } : { kind: 'rules-engine', id: caseDoc.engineResult.configVersion },
  };
}

module.exports = { finalPremium, isApprovedForIssuance, buildPolicyDraft, premiumParts, addDays, addMonths, isoDate };
