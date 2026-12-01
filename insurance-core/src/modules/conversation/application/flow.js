'use strict';

const { CASE_STATUS, ACTOR, EVENT, newEvent, caseStatusFromEngine, finalPremium } = require('../../../shared/cases');
const { questionsFor, getPath, setPath, validateValue, formatQuestion } = require('../domain/questions');
const { MESSAGES, DOC, PAY, CORRECTED, t, quoteMessage } = require('../domain/messages');
const { detectLanguage, parseBoolean, wantsHuman, wantsCorrection } = require('../domain/nlu');
const { MAX_DETOURS, sanitizeAnswer, insurerKnowledge } = require('../domain/detour');
const { offeredProducts, pickProduct, productQuestion } = require('../domain/products');
const { introOf, configFor } = require('../../../shared/product');

/**
 * Channel-agnostic conversation flow (WhatsApp, web chat, anything).
 *
 *   const handleMessage = makeFlow({ extractor, underwriting, documents, payments, assistant })
 *   handleMessage({ caseDoc, message, attachments, config, now }) -> { caseDoc, replies, events }
 *
 * What the flow needs from other modules comes through ports (application/ports.js): the rules
 * engine (underwriting), document checks (documents), payment links (payments, optional) and the
 * assistant (optional), which answers questions and redirects off-topic messages before the flow
 * asks its pending step again (see domain/detour.js).
 * It never touches Firestore or a messaging API: the caller persists caseDoc, appends events
 * to the audit trail and sends replies. That keeps the flow testable and channel-independent.
 *
 * Stages: new -> asking -> documents (if config.documents) -> quoted | review | closed ;
 *         handoff at any point ; quoted -> payment (if payments) | confirmed | closed ;
 *         payment -> issued (payment and policy modules)
 */

const MAX_RETRIES = 3;
const SYSTEM = { kind: ACTOR.SYSTEM, id: 'conversation-flow' };
const DETOUR_STAGES = ['asking', 'documents', 'quoted']; // the steps where the assistant reads the customer's intent

/** The next unanswered question of the product (the config's definition, or its line's template). */
/** Sets an answer and the fields derived from it (the city's risk zone); records both in `applied`. */
function setWithDerived(c, def, value, config, applied) {
  setPath(c.input, def.path, value);
  applied[def.path] = value;
  for (const d of def.derived) {
    const derived = d.compute(value, config);
    if (derived == null) continue;
    setPath(c.input, d.id, derived);
    applied[d.id] = derived;
  }
}

/**
 * "I meant SUV": earlier answers the customer explicitly corrects (never a silent overwrite). Only answers
 * already given, validated like any answer, and only when the value really changes. Returns the corrected
 * questions and the confirmation for the customer (null when nothing changed).
 */
function applyCorrections(c, config, corrections, questions, { pendingPath = null, applied, lang }) {
  const corrected = [];
  for (const [path, raw] of Object.entries(corrections || {})) {
    const def = questions.find((x) => x.path === path);
    if (!def || path === pendingPath || getPath(c.input, path) == null) continue;
    const check = validateValue(def, raw);
    if (!check.ok || check.value === getPath(c.input, path)) continue;
    setWithDerived(c, def, check.value, config, applied);
    corrected.push(def);
  }
  const note = corrected.length ? (CORRECTED[lang] || CORRECTED.fr)(corrected.map((def) => answerLabel(def, getPath(c.input, def.path), lang))) : null;
  return { corrected, note };
}

/** An answer as the customer reads it: the choice's label, oui/non, or the value itself. */
function answerLabel(def, value, lang) {
  if (def.type === 'enum') { const ch = def.choices.find((x) => x.value === value); return ch ? ch.labels[lang] || ch.labels.fr : String(value); }
  if (def.type === 'boolean') return ({ fr: value ? 'oui' : 'non', en: value ? 'yes' : 'no', darija: value ? 'إيه' : 'لا' })[lang] || String(value);
  return String(value);
}

const nextQuestion = (input, config) => questionsFor(config).find((q) => getPath(input, q.path) == null);

function finish(c, replies, events) {
  c.updatedAt = new Date().toISOString();
  return { caseDoc: c, replies, events };
}

function handoff(c, reason, lang, replies, events) {
  c.status = CASE_STATUS.PENDING_REVIEW;
  c.flow = { stage: 'handoff', pending: null, retries: 0 };
  c.handoff = { reason };
  events.push(newEvent({ type: EVENT.REFERRED, actor: SYSTEM, payload: { reason } }));
  replies.push(t(MESSAGES.handoff, lang));
  return finish(c, replies, events);
}

function runEngine({ underwriting }, c, config, lang, replies, events) {
  // documentConfidence comes from the document module; defaults to 1 until it exists
  const data = { ...c.input, documentConfidence: c.documentConfidence ?? 1, documentFlags: c.documentFlags || [] };
  const result = underwriting.evaluate(data, config);
  c.engineResult = result;
  c.status = caseStatusFromEngine(result.status, config);
  c.flow = { stage: 'review', pending: null, retries: 0 };

  events.push(newEvent({
    type: EVENT.ENGINE_EVALUATED,
    actor: { kind: ACTOR.SYSTEM, id: 'rules-engine' },
    payload: {
      status: result.status,
      riskScore: result.riskScore,
      riskBand: result.riskBand,
      confidence: result.confidence,
      premium: result.premium ? result.premium.total : null,
      reasonCodes: result.reasons.map((r) => r.code),
      configVersion: result.configVersion,
    },
  }));

  switch (c.status) {
    case CASE_STATUS.QUOTED:
      c.flow.stage = 'quoted';
      replies.push(quoteMessage(lang, result.premium.total, result.currency));
      break;
    case CASE_STATUS.PENDING_REVIEW:
      events.push(newEvent({ type: EVENT.REFERRED, actor: SYSTEM, payload: { reason: 'engine_' + result.status } }));
      replies.push(t(MESSAGES.review, lang)); // no price, no reasons: a human decides first
      break;
    case CASE_STATUS.DECLINED:
      c.flow.stage = 'closed';
      replies.push(t(MESSAGES.declined, lang));
      break;
    default:
      return handoff(c, 'engine_' + result.status, lang, replies, events);
  }
  return finish(c, replies, events);
}

function afterQuestions(ports, c, config, lang, replies, events) {
  const { documents } = ports;
  const required = documents.requiredTypes(config);
  if (!required.length) return runEngine(ports, c, config, lang, replies, events);
  c.flow = { stage: 'documents', pending: null, retries: 0, docRetries: 0 };
  replies.push(DOC.request(lang, required.map((type) => documents.labelOf(type, lang, config))));
  return finish(c, replies, events);
}

function makeFlow(ports) {
  const { extractor, documents, payments = null, assistant = null } = ports;
  if (!extractor || !ports.underwriting || !documents) throw new Error('makeFlow needs extractor, underwriting and documents ports.');

  /**
   * The message is not what the step expects. The assistant reads its INTENT:
   *   human     the customer asks to talk to a person -> { handoff: true } (always honoured, even past the cap)
   *   question  answered from the insurer's information -> { replies, event }, then the step is asked again
   *   off_topic polite redirect -> { replies, event }
   *   unclear   null: the usual re-ask (an advisor after 3 failed tries)
   * Questions and off-topic messages never count as failed answers, but at most MAX_DETOURS in a row.
   * If the assistant fails, a request for a human is still recognised from its words (fallback).
   */
  async function detour({ c, message, lang, config, stage, pendingQuestion }) {
    if (!assistant || !String(message).trim()) return null;
    let res;
    try {
      res = await assistant.respond({
        message, language: lang, stage, pendingQuestion,
        knowledge: insurerKnowledge(config, { language: lang, documentLabels: documents.requiredTypes(config).map((type) => documents.labelOf(type, lang, config)), paymentEnabled: !!payments }),
      });
    } catch {
      return wantsHuman(message) ? { handoff: true } : null;
    }
    if (res && res.kind === 'human') return { handoff: true };
    if ((c.flow.detours || 0) >= MAX_DETOURS) return null;
    let reply = null;
    if (res && res.kind === 'question') reply = sanitizeAnswer(res.answer);
    else if (res && res.kind === 'off_topic') reply = t(MESSAGES.offTopic, lang);
    if (!reply) return null;
    c.flow.detours = (c.flow.detours || 0) + 1;
    // the audit trail records that the customer went off the path, never what they wrote
    const event = newEvent({ type: EVENT.CUSTOMER_QUESTION, actor: { kind: ACTOR.CUSTOMER, id: c.customerId || 'customer' }, payload: { kind: res.kind, stage } });
    return { replies: [reply], event };
  }

  /** The case is for this product from now on: its rules, questions and documents. */
  function startProduct(c, product, first, replies, events) {
    c.line = product.line;
    const q = nextQuestion(c.input, product.config);
    c.flow = { stage: 'asking', pending: q.path, retries: 0 };
    replies.push(first, formatQuestion(q, c.language));
    return finish(c, replies, events);
  }

  /**
   * configs: the rules of each product the insurer sells ({ motor, home }); config: the one to use when
   * there are no configs (one product). A case keeps the product chosen at its start.
   */
  /**
   * After the questions (documents, quote): a text message may correct an earlier answer. Returns null,
   * or { note, event } once the correction is applied.
   */
  async function correctionAfterQuestions(c, message, lang, config) {
    if (!String(message).trim()) return null;
    const questions = questionsFor(config);
    let out;
    try { out = await extractor.extract({ message, language: lang, question: null, questions, answers: c.input }); } catch { return null; }
    const applied = {};
    const { corrected, note } = applyCorrections(c, config, out && out.corrections, questions, { applied, lang });
    if (!corrected.length) return null;
    const event = newEvent({ type: EVENT.INPUT_UPDATED, actor: { kind: ACTOR.CUSTOMER, id: c.customerId || 'customer' },
      payload: { fields: applied, corrected: corrected.map((def) => def.path), stage: c.flow.stage } });
    return { note, event };
  }

  return async function handleMessage({ caseDoc, message = '', attachments = [], config: oneConfig, configs = null, now = new Date() }) {
    const c = structuredClone(caseDoc);
    c.flow = c.flow || { stage: 'new', pending: null, retries: 0 };
    c.input = c.input || {};
    const replies = [];
    const events = [];
    const products = offeredProducts({ configs, config: oneConfig });
    const productIntro = (p, lang) => t(introOf(p.config) || MESSAGES.intro, lang);

    // Stage: new. Detect the language, find the product (asked when the insurer sells several), start asking.
    if (c.flow.stage === 'new') {
      c.language = c.language || detectLanguage(message);
      const named = products.length > 1 ? pickProduct(products, message) : products[0];
      if (named) return startProduct(c, named, productIntro(named, c.language), replies, events);
      c.flow = { stage: 'product', pending: 'line', retries: 0 };
      replies.push(t(MESSAGES.welcome, c.language), formatQuestion(productQuestion(products, MESSAGES.whichProduct), c.language));
      return finish(c, replies, events);
    }

    const lang = c.language || 'fr';
    const config = c.flow.stage === 'product' ? null
      : configFor({ configs, config: oneConfig }, c.line) || oneConfig; // a product no longer sold: its last rules are gone, the first one answers

    // A customer can ask for a human at any point. With an assistant, the steps that can detour
    // (questions, documents, quote) read the intent instead of words: "une autre personne peut-elle
    // conduire ?" is a question, not a request for an advisor. Elsewhere, and without an assistant,
    // the words decide.
    const intentByAssistant = !!assistant && DETOUR_STAGES.includes(c.flow.stage);
    if (!['handoff', 'closed'].includes(c.flow.stage) && !intentByAssistant && wantsHuman(message)) {
      return handoff(c, 'customer_requested_human', lang, replies, events);
    }

    switch (c.flow.stage) {
      case 'product': {
        const chosen = pickProduct(products, message, { allowNumber: true });
        if (chosen) return startProduct(c, chosen, t(MESSAGES.productChosen, lang), replies, events);
        c.flow.retries += 1;
        if (c.flow.retries >= MAX_RETRIES) return handoff(c, 'conversation_stuck', lang, replies, events);
        replies.push(t(MESSAGES.retry, lang), formatQuestion(productQuestion(products, MESSAGES.whichProduct), lang));
        return finish(c, replies, events);
      }

      case 'asking': {
        const questions = questionsFor(config);
        const q = questions.find((x) => x.path === c.flow.pending) || nextQuestion(c.input, config); // the definition may have changed
        if (!q) return afterQuestions(ports, c, config, lang, replies, events);
        const { fields, corrections } = await extractor.extract({ message, language: lang, question: q, questions, answers: c.input });

        const applied = {};
        const { corrected, note: correctedNote } = applyCorrections(c, config, corrections, questions, { pendingPath: q.path, applied, lang });

        for (const [path, raw] of Object.entries(fields || {})) {
          const def = questions.find((x) => x.path === path);
          if (!def) continue; // ignore unknown fields
          if (path !== q.path && getPath(c.input, path) != null) continue; // no silent overwrites
          const check = validateValue(def, raw);
          if (!check.ok) continue; // never trust extractor output
          setWithDerived(c, def, check.value, config, applied);
        }
        const inputEvent = () => newEvent({ type: EVENT.INPUT_UPDATED, actor: { kind: ACTOR.CUSTOMER, id: c.customerId || 'customer' },
          payload: { fields: applied, ...(corrected.length ? { corrected: corrected.map((def) => def.path) } : {}) } });

        if (getPath(c.input, q.path) == null && correctedNote) { // corrected, the pending question still open: ask it again
          events.push(inputEvent());
          c.flow.retries = 0;
          c.flow.detours = 0;
          replies.push(correctedNote, formatQuestion(q, lang));
          return finish(c, replies, events);
        }

        if (getPath(c.input, q.path) == null) {
          if (Object.keys(applied).length === 0) { // nothing usable: maybe a question, or off topic
            const d = await detour({ c, message, lang, config, stage: 'asking', pendingQuestion: formatQuestion(q, lang) });
            if (d && d.handoff) return handoff(c, 'customer_requested_human', lang, replies, events);
            if (d) {
              events.push(d.event);
              replies.push(...d.replies, formatQuestion(q, lang));
              return finish(c, replies, events);
            }
          }
          c.flow.retries += 1;
          if (c.flow.retries >= MAX_RETRIES) return handoff(c, 'conversation_stuck', lang, replies, events);
          replies.push(t(MESSAGES.retry, lang), formatQuestion(q, lang));
          return finish(c, replies, events);
        }

        events.push(inputEvent());
        c.flow.retries = 0;
        c.flow.detours = 0;
        if (correctedNote) replies.push(correctedNote);

        const nq = nextQuestion(c.input, config);
        if (nq) {
          c.flow.pending = nq.path;
          replies.push(formatQuestion(nq, lang));
          return finish(c, replies, events);
        }
        return afterQuestions(ports, c, config, lang, replies, events);
      }

      case 'documents': {
        const processor = { kind: ACTOR.AI, id: 'document-processor' };
        const labelOf = documents.labelOf;
        const missingTypes = documents.missingTypes;
        const labels = (types) => types.map((type) => labelOf(type, lang, config));
        c.documents = c.documents || {};

        if (!attachments.length) {
          const fix = await correctionAfterQuestions(c, message, lang, config);
          if (fix) { // corrected, still waiting for the documents
            events.push(fix.event);
            replies.push(fix.note, DOC.request(lang, labels(missingTypes(c, config))));
            return finish(c, replies, events);
          }
          const d = await detour({ c, message, lang, config, stage: 'documents', pendingQuestion: DOC.request(lang, labels(missingTypes(c, config))) });
          if (d && d.handoff) return handoff(c, 'customer_requested_human', lang, replies, events);
          if (d) { events.push(d.event); replies.push(...d.replies); }
          replies.push(DOC.request(lang, labels(missingTypes(c, config))));
          return finish(c, replies, events);
        }

        let hadIssue = false;
        for (const attachment of attachments) {
          const missing = missingTypes(c, config);
          const extracted = await documents.process({ attachment, expectedTypes: missing, language: lang, config });
          const res = documents.accept(extracted, config, now);

          if (!res.ok) {
            hadIssue = true;
            c.flow.docRetries = (c.flow.docRetries || 0) + 1;
            // audit: codes and confidence only, never extracted values
            events.push(newEvent({ type: EVENT.DOCUMENT_EXTRACTED, actor: processor, payload: { docType: res.type, accepted: false, issue: res.issue, confidence: res.confidence } }));
            if (c.flow.docRetries >= (config.documents.maxResubmits || 3)) return handoff(c, 'documents_failed', lang, replies, events);
            replies.push(res.issue === 'WRONG_TYPE'
              ? DOC.WRONG_TYPE(lang, labels(missing))
              : DOC[res.issue](lang, labelOf(res.type, lang, config)));
            continue;
          }

          c.documents[res.type] = { fields: res.fields, confidence: res.confidence, receivedAt: now.toISOString(), source: attachment.storagePath || null };
          events.push(newEvent({ type: EVENT.DOCUMENT_EXTRACTED, actor: processor, payload: { docType: res.type, accepted: true, confidence: res.confidence } }));
          replies.push(DOC.received(lang, labelOf(res.type, lang, config)));
        }

        const stillMissing = missingTypes(c, config);
        if (stillMissing.length) {
          if (!hadIssue) replies.push(DOC.remaining(lang, labels(stillMissing)));
          return finish(c, replies, events);
        }

        // All documents accepted: cross-check against the declared answers, then run the engine.
        c.documentFlags = documents.crossCheck(c.input, c.documents, config, now);
        c.documentConfidence = Math.min(...documents.requiredTypes(config).map((type) => c.documents[type].confidence));
        events.push(newEvent({ type: EVENT.DOCUMENT_EXTRACTED, actor: SYSTEM, payload: { crossCheck: true, flagCodes: c.documentFlags.map((f) => f.code), documentConfidence: c.documentConfidence } }));
        return runEngine(ports, c, config, lang, replies, events);
      }

      case 'quoted': {
        // "Non, je me suis trompé, c'est un SUV" is a correction, not a refusal: with correction words, a
        // correction is looked for first; without one ("yes, sorry for the delay"), the yes/no still counts
        let fix = wantsCorrection(message) ? await correctionAfterQuestions(c, message, lang, config) : null;
        const answer = fix ? undefined : parseBoolean(message);
        const customer = { kind: ACTOR.CUSTOMER, id: c.customerId || 'customer' };
        if (answer === true) {
          c.flow.stage = 'confirmed';
          events.push(newEvent({ type: EVENT.QUOTE_ACCEPTED, actor: customer, payload: { premium: finalPremium(c) } }));
          const paid = payments ? await payments.requestPayment({ caseDoc: c, config, now }) : null;
          if (!paid) { // no payment for this insurer (or deployment) yet: the insurer follows up
            replies.push(t(MESSAGES.confirmed, lang));
            return finish(c, replies, events);
          }
          return finish(paid.caseDoc, [...replies, ...paid.replies], [...events, ...paid.events]);
        }
        if (answer === false) {
          c.flow.stage = 'closed';
          events.push(newEvent({ type: EVENT.QUOTE_DECLINED_BY_CUSTOMER, actor: customer, payload: {} }));
          replies.push(t(MESSAGES.closed, lang));
        } else {
          if (!fix && !wantsCorrection(message)) fix = await correctionAfterQuestions(c, message, lang, config); // e.g. a bare "SUV" for the AI reader
          if (fix) { // the quote was based on the old answer: check the documents again, then price again
            events.push(fix.event);
            replies.push(fix.note);
            if (documents.requiredTypes(config).length) {
              c.documentFlags = documents.crossCheck(c.input, c.documents || {}, config, now);
              events.push(newEvent({ type: EVENT.DOCUMENT_EXTRACTED, actor: SYSTEM, payload: { crossCheck: true, flagCodes: c.documentFlags.map((f) => f.code), documentConfidence: c.documentConfidence } }));
            }
            return runEngine(ports, c, config, lang, replies, events);
          }
          const d = await detour({ c, message, lang, config, stage: 'quoted', pendingQuestion: t(MESSAGES.quotedReprompt, lang) });
          if (d && d.handoff) return handoff(c, 'customer_requested_human', lang, replies, events);
          if (d) { events.push(d.event); replies.push(...d.replies); }
          replies.push(t(MESSAGES.quotedReprompt, lang));
        }
        return finish(c, replies, events);
      }

      case 'payment':
        replies.push(PAY.link(lang, c.payment.url, c.payment.amount, c.payment.currency));
        return finish(c, replies, events);

      case 'issued':
        replies.push(PAY.issued(lang));
        return finish(c, replies, events);

      case 'closed':
        replies.push(t(MESSAGES.closed, lang));
        return finish(c, replies, events);

      default: // review, handoff, confirmed
        replies.push(t(MESSAGES.waiting, lang));
        return finish(c, replies, events);
    }
  };
}

module.exports = { makeFlow, nextQuestion };
