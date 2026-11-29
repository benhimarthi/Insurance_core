'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { config, FRENCH_ANSWERS, doc, converse } = require('./helpers');
const { assertQuestionsCoverConfig, createLlmExtractor } = require('../src/modules/conversation');
const { CASE_STATUS } = require('../src/shared/cases');

test('config and question catalogue are consistent', () => {
  assertQuestionsCoverConfig(config);
});

test('French conversation: clean profile and good documents get an automatic quote', async () => {
  const { caseDoc, replies } = await converse([...FRENCH_ANSWERS, doc('demo_id_ok', 'demo_registration_ok')]);
  assert.strictEqual(caseDoc.language, 'fr');
  assert.strictEqual(caseDoc.status, CASE_STATUS.QUOTED);
  assert.strictEqual(caseDoc.engineResult.premium.total, 3696);
  assert.strictEqual(caseDoc.input.location.riskZone, 'medium');
  assert.deepStrictEqual(caseDoc.documentFlags, []);
  assert.match(replies[replies.length - 1], /3696 MAD/);
});

test('English conversation: borderline profile is referred, customer sees no price', async () => {
  const { caseDoc, replies, events } = await converse([
    'Hello, I need car insurance',
    '38', '15', '1', 'no', 'compact', '90000', '4', 'private', 'Casablanca', 'comprehensive',
    doc('demo_id_ok', 'demo_registration_ok'),
  ]);
  assert.strictEqual(caseDoc.language, 'en');
  assert.strictEqual(caseDoc.status, CASE_STATUS.QUOTED); // 1 claim + high zone = 20 points: still accepted
  assert.ok(events.some((e) => e.type === 'engine_evaluated'));

  // a genuinely borderline profile: young driver, 1 claim, high-risk zone, documents match the declaration
  const young = await converse([
    'Hello, I need car insurance',
    '23', '4', '1', 'no', 'compact', '90000', '4', 'private', 'Casablanca', 'comprehensive',
    doc('demo_id_ok', 'demo_registration_ok'),
  ]);
  // declared age 23 vs ID age 38 also raises AGE_MISMATCH: both reasons reach the underwriter
  assert.strictEqual(young.caseDoc.status, CASE_STATUS.PENDING_REVIEW);
  const last = young.replies[young.replies.length - 1];
  assert.match(last, /underwriter/);
  assert.doesNotMatch(last, /MAD|\d{3}/);
  assert.ok(young.events.some((e) => e.type === 'referred'));
  assert.ok(young.caseDoc.engineResult.reasons.some((r) => r.code === 'SCORE_REFER'));
  assert.ok(young.caseDoc.engineResult.reasons.some((r) => r.code === 'AGE_MISMATCH'));
});

test('Darija: Arabic script starts the conversation in darija', async () => {
  const { caseDoc, replies } = await converse(['سلام بغيت نأمن الطوموبيل']);
  assert.strictEqual(caseDoc.language, 'darija');
  assert.match(replies[0], /[\u0600-\u06FF]/);
  assert.match(replies[1], /شحال عندك فالعمر/);
});

test('suspended license is never auto-declined by default: it goes to a human', async () => {
  const { caseDoc } = await converse([
    'Bonjour', '38', '15', '0', 'oui', '1', '120000', '4', '1', 'Rabat', '2',
    doc('demo_id_ok', 'demo_registration_ok'),
  ]);
  assert.strictEqual(caseDoc.engineResult.status, 'refuse');
  assert.strictEqual(caseDoc.status, CASE_STATUS.PENDING_REVIEW);
});

test('customer confirms the quote and the event is logged', async () => {
  const { caseDoc, events } = await converse([...FRENCH_ANSWERS, doc('demo_id_ok', 'demo_registration_ok'), 'oui']);
  assert.strictEqual(caseDoc.flow.stage, 'confirmed');
  assert.ok(events.some((e) => e.type === 'quote_accepted'));
});

test('three misunderstood answers trigger a human handoff', async () => {
  const { caseDoc } = await converse(['Bonjour', 'euh', 'je ne sais pas', 'peut-être']);
  assert.strictEqual(caseDoc.status, CASE_STATUS.PENDING_REVIEW);
  assert.strictEqual(caseDoc.handoff.reason, 'conversation_stuck');
});

test('customer can ask for a human at any time', async () => {
  const { caseDoc, replies } = await converse(['Hello', '30', 'I want to speak to an advisor']);
  assert.strictEqual(caseDoc.handoff.reason, 'customer_requested_human');
  assert.match(replies[replies.length - 1], /advisor/);
});

test('invalid extractor output is rejected and the question is repeated', async () => {
  const badExtractor = { extract: async () => ({ fields: { 'driver.age': -5, 'not.a.field': 1 } }) };
  const { caseDoc, replies } = await converse(['Bonjour', 'whatever'], { extractor: badExtractor });
  assert.strictEqual(caseDoc.input.driver.age, undefined);
  assert.strictEqual(caseDoc.flow.retries, 1);
  assert.match(replies[replies.length - 1], /âge/);
});

test('LLM extractor can fill several fields at once and the flow skips answered questions', async () => {
  const fakeModel = async () => '```json\n{"driver.age": 30, "vehicle.category": "suv", "bogus": 1}\n```';
  const extractor = createLlmExtractor({ callModel: fakeModel });
  const { caseDoc, replies } = await converse(['Bonjour', 'I am 30 and I drive an SUV'], { extractor });
  assert.strictEqual(caseDoc.input.driver.age, 30);
  assert.strictEqual(caseDoc.input.vehicle.category, 'suv');
  assert.match(replies[replies.length - 1], /permis/);
});

test('model down (quota, timeout): simple answers are still read by the rule-based reader', async () => {
  const logs = [];
  const extractor = createLlmExtractor({ callModel: async () => { throw new Error('Gemini request failed with HTTP 429'); }, logger: { error: (m) => logs.push(m) } });
  const ok = await converse(['Bonjour', '22 ans', '2 ans', 'aucun'], { extractor });
  assert.strictEqual(ok.caseDoc.input.driver.age, 22);
  assert.strictEqual(ok.caseDoc.input.driver.licenseYears, 2);
  assert.strictEqual(ok.caseDoc.input.driver.claimsLast3Years, 0);
  assert.strictEqual(ok.caseDoc.flow.retries, 0);
  assert.ok(logs.some((l) => /rule-based reader used/.test(l)));
  // what the rules cannot read is still asked again, as before
  const unclear = await converse(['Bonjour', 'je ne sais pas trop'], { extractor });
  assert.strictEqual(unclear.caseDoc.flow.retries, 1);
  assert.strictEqual(unclear.caseDoc.flow.stage, 'asking');
});

test('model answers but misses the question asked: the rule-based reader fills it', async () => {
  const extractor = createLlmExtractor({ callModel: async () => '{}' });
  const { caseDoc } = await converse(['Bonjour', '22 ans'], { extractor });
  assert.strictEqual(caseDoc.input.driver.age, 22);
});

// ---------- questions are data (the product definition) ----------

const { TEMPLATES: PRODUCT_TEMPLATES } = require('../src/shared/product');

test('the questions come from the rules: an insurer can reword, reorder, add choices, without code', async () => {
  const product = JSON.parse(JSON.stringify(PRODUCT_TEMPLATES.motor));
  const age = product.questions.find((q) => q.id === 'driver.age');
  age.ask.fr = 'Votre âge, s’il vous plaît ?';
  const usage = product.questions.find((q) => q.id === 'vehicle.usage');
  usage.choices.push({ value: 'driving_school', labels: { fr: 'Auto-école' }, keywords: ['auto-ecole', 'auto ecole'] });
  // ask the city first
  product.questions = [product.questions.find((q) => q.id === 'location.city'), ...product.questions.filter((q) => q.id !== 'location.city')];
  const cfg = { ...config, product };

  const first = await converse(['Bonjour'], { cfg });
  assert.match(first.replies.at(-1), /Dans quelle ville/);
  const { caseDoc, replies } = await converse(['Bonjour', 'Rabat'], { cfg });
  assert.strictEqual(caseDoc.input.location.riskZone, 'medium', 'derived from the table of the rules, as before');
  assert.match(replies.at(-1), /Votre âge, s’il vous plaît/);
  const school = await converse(['Bonjour', 'Rabat', '30', '10', '0', 'non', 'citadine', '90000', '3', 'auto-école'], { cfg });
  assert.strictEqual(school.caseDoc.input.vehicle.usage, 'driving_school');
});
