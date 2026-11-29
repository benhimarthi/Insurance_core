'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { config, NOW, FRENCH_ANSWERS, doc, converse } = require('./helpers');
const { createVisionDocumentReader, acceptDocument, nameSimilarity, yearsBetween, parseDate } = require('../src/modules/documents');
const { evaluateCase } = require('../src/modules/underwriting');
const { CASE_STATUS } = require('../src/shared/cases');

test('after the last question the agent asks for both documents', async () => {
  const { caseDoc, replies } = await converse(FRENCH_ANSWERS);
  assert.strictEqual(caseDoc.flow.stage, 'documents');
  assert.match(replies[replies.length - 1], /Carte nationale d’identité et Carte grise/);
});

test('documents can arrive one at a time; a text message gets a reminder', async () => {
  const { caseDoc, replies } = await converse([...FRENCH_ANSWERS, doc('demo_id_ok'), 'voilà', doc('demo_registration_ok')]);
  assert.ok(replies.some((r) => /Il me manque encore : Carte grise/.test(r)));
  assert.strictEqual(caseDoc.status, CASE_STATUS.QUOTED);
  assert.ok(caseDoc.documents.national_id && caseDoc.documents.vehicle_registration);
});

test('blurry photo: customer is asked to resend, then the flow continues', async () => {
  const { caseDoc, replies } = await converse([
    ...FRENCH_ANSWERS, doc('demo_id_blurry', 'demo_registration_ok'), doc('demo_id_ok'),
  ]);
  assert.ok(replies.some((r) => /pas assez lisible/.test(r)));
  assert.strictEqual(caseDoc.status, CASE_STATUS.QUOTED);
});

test('expired ID is rejected with a specific message', async () => {
  const { replies, caseDoc } = await converse([...FRENCH_ANSWERS, doc('demo_id_expired')]);
  assert.ok(replies.some((r) => /expiré/.test(r)));
  assert.strictEqual(caseDoc.flow.stage, 'documents');
  assert.strictEqual(caseDoc.documents.national_id, undefined);
});

test('unrecognised document: the agent says what it expects', async () => {
  const { replies } = await converse([...FRENCH_ANSWERS, { attachments: [{ filename: 'selfie.jpg' }] }]);
  assert.ok(replies.some((r) => /Je n’ai pas reconnu ce document/.test(r)));
});

test('three failed uploads trigger a human handoff', async () => {
  const bad = { attachments: [{ filename: 'random.jpg' }] };
  const { caseDoc } = await converse([...FRENCH_ANSWERS, bad, bad, bad]);
  assert.strictEqual(caseDoc.handoff.reason, 'documents_failed');
  assert.strictEqual(caseDoc.status, CASE_STATUS.PENDING_REVIEW);
});

test('registered owner differs from the ID holder: referred with OWNER_MISMATCH', async () => {
  const { caseDoc, replies } = await converse([...FRENCH_ANSWERS, doc('demo_id_ok', 'demo_registration_other_owner')]);
  assert.strictEqual(caseDoc.status, CASE_STATUS.PENDING_REVIEW);
  assert.ok(caseDoc.engineResult.reasons.some((r) => r.code === 'OWNER_MISMATCH'));
  assert.doesNotMatch(replies[replies.length - 1], /propriétaire|OWNER|MAD/);
});

test('declared vehicle age contradicts the registration: referred with VEHICLE_AGE_MISMATCH', async () => {
  const { caseDoc } = await converse([...FRENCH_ANSWERS, doc('demo_id_ok', 'demo_registration_old')]);
  assert.strictEqual(caseDoc.status, CASE_STATUS.PENDING_REVIEW);
  assert.ok(caseDoc.engineResult.reasons.some((r) => r.code === 'VEHICLE_AGE_MISMATCH'));
});

test('declared age contradicts the ID: referred with AGE_MISMATCH', async () => {
  const { caseDoc } = await converse([...FRENCH_ANSWERS, doc('demo_id_other_age', 'demo_registration_ok')]);
  assert.ok(caseDoc.engineResult.reasons.some((r) => r.code === 'AGE_MISMATCH'));
  assert.strictEqual(caseDoc.status, CASE_STATUS.PENDING_REVIEW);
});

test('fuzzy but acceptable document lowers confidence and forces a human review', async () => {
  const { caseDoc } = await converse([...FRENCH_ANSWERS, doc('demo_id_ok', 'demo_registration_fuzzy')]);
  assert.strictEqual(caseDoc.documentConfidence, 0.6);
  assert.ok(caseDoc.engineResult.reasons.some((r) => r.code === 'LOW_CONFIDENCE'));
  assert.strictEqual(caseDoc.status, CASE_STATUS.PENDING_REVIEW);
});

test('audit events never contain extracted personal values', async () => {
  const { events } = await converse([...FRENCH_ANSWERS, doc('demo_id_ok', 'demo_registration_ok')]);
  const log = JSON.stringify(events.filter((e) => e.type === 'document_extracted'));
  assert.ok(log.length > 0);
  assert.doesNotMatch(log, /Benali|BENALI|12345-A-6|1988/);
});

test('vision reader: valid JSON is used, failure means resend', async () => {
  const good = createVisionDocumentReader({
    callModel: async () => '```json\n{"type":"national_id","fields":{"fullName":"Amine Benali","birthDate":"1988-05-14","expiryDate":"2031-02-01"},"confidence":0.9}\n```',
  });
  const ok = await converse([...FRENCH_ANSWERS, { attachments: [{ filename: 'x.jpg' }] }], { documentReader: good });
  assert.ok(ok.caseDoc.documents.national_id);

  const down = createVisionDocumentReader({ callModel: async () => { throw new Error('API down'); } });
  const ko = await converse([...FRENCH_ANSWERS, { attachments: [{ filename: 'x.jpg' }] }], { documentReader: down });
  assert.strictEqual(ko.caseDoc.documents.national_id, undefined);
  assert.strictEqual(ko.caseDoc.flow.stage, 'documents');
});

test('acceptDocument rejects bad dates and out-of-spec data', () => {
  const bad = acceptDocument({ type: 'national_id', confidence: 0.9, fields: { fullName: 'A B', birthDate: '14/05/1988', expiryDate: '2031-02-01' } }, config, NOW);
  assert.deepStrictEqual([bad.ok, bad.issue], [false, 'ILLEGIBLE']);
  const future = acceptDocument({ type: 'vehicle_registration', confidence: 0.9, fields: { ownerName: 'A B', plate: '1-A-1', firstRegistrationDate: '2030-01-01' } }, config, NOW);
  assert.strictEqual(future.issue, 'ILLEGIBLE');
});

test('helpers: name similarity ignores order and case, years are full years', () => {
  assert.strictEqual(nameSimilarity('BENALI Amine', 'Amine Benali'), 1);
  assert.ok(nameSimilarity('Amine Benali', 'Zahra Idrissi') < 0.5);
  assert.strictEqual(yearsBetween(parseDate('1988-05-14'), NOW), 38);
  assert.strictEqual(yearsBetween(parseDate('2022-03-10'), NOW), 4);
});

test('engine: document flags force a referral even for a clean profile', () => {
  const clean = {
    driver: { age: 38, licenseYears: 15, claimsLast3Years: 0, hasSuspension: false },
    vehicle: { category: 'compact', value: 120000, ageYears: 4, usage: 'private' },
    location: { riskZone: 'medium' }, coverage: 'tous_risques', documentConfidence: 0.95,
    documentFlags: [{ code: 'OWNER_MISMATCH', message: 'test' }],
  };
  const r = evaluateCase(clean, config);
  assert.strictEqual(r.status, 'refer');
  assert.ok(r.reasons.some((x) => x.code === 'OWNER_MISMATCH' && x.type === 'document'));
});

// ---------- the documents module ----------

const { createDocumentsModule, createDemoDocumentReader, DOCUMENT_TYPE_IDS } = require('../src/modules/documents');

test('documents module: needs a reader; demo scenarios go to the demo reader, the rest to the real one', async () => {
  assert.throws(() => createDocumentsModule({}), /needs a reader/);
  assert.throws(() => createDocumentsModule({ reader: { read: async () => ({}) }, demoReader: {} }), /read\(\) method/);

  const seen = [];
  const real = { read: async ({ attachment }) => { seen.push(attachment.filename); return { type: 'national_id', fields: {}, confidence: 0.9 }; } };
  const docs = createDocumentsModule({ reader: real, demoReader: createDemoDocumentReader() });
  assert.strictEqual((await docs.process({ attachment: { demoFixture: 'demo_id_ok' }, expectedTypes: ['national_id'] })).fields.fullName, 'Amine Benali');
  await docs.process({ attachment: { filename: 'cin.jpg' }, expectedTypes: ['national_id'] });
  assert.deepStrictEqual(seen, ['cin.jpg']);

  // without a demo reader (tests, WhatsApp deployment) everything goes to the one reader
  const only = createDocumentsModule({ reader: createDemoDocumentReader() });
  assert.strictEqual((await only.process({ attachment: { demoFixture: 'demo_registration_ok' } })).type, 'vehicle_registration');
});

test('documents module: a failing or confused reader means an unreadable document, and logs no values', async () => {
  const logs = [];
  const logger = { error: (m) => logs.push(m) };
  const unreadable = { type: 'unknown', fields: {}, confidence: 0 };
  const down = createDocumentsModule({ reader: { read: async () => { throw new Error('quota exceeded'); } }, logger });
  assert.deepStrictEqual(await down.process({ attachment: { filename: 'x.jpg' } }), unreadable);
  assert.deepStrictEqual(logs, ['document reader failed: quota exceeded']);
  for (const answer of [null, [], 'text']) {
    const odd = createDocumentsModule({ reader: { read: async () => answer }, logger });
    assert.deepStrictEqual(await odd.process({ attachment: {} }), unreadable);
  }
  const noFields = createDocumentsModule({ reader: { read: async () => ({ type: 'national_id', fields: 'x', confidence: '0.8' }) }, logger });
  assert.deepStrictEqual(await noFields.process({ attachment: {} }), { type: 'national_id', fields: {}, confidence: 0.8 });
  // the result still goes through acceptance: missing fields are unreadable
  assert.strictEqual(noFields.accept(await noFields.process({ attachment: {} }), config, NOW).issue, 'ILLEGIBLE');
});

test('documents module: names match across case, accents, order and Arabic digits; no prototype tricks', async () => {
  assert.strictEqual(nameSimilarity('Bénali AMINE', 'amine benali'), 1);
  assert.strictEqual(nameSimilarity('', 'amine'), 0);
  const demo = createDemoDocumentReader();
  assert.strictEqual((await demo.read({ attachment: { filename: 'constructor.png' } })).type, 'unknown');
  assert.strictEqual(acceptDocument({ type: 'constructor', confidence: 1, fields: {} }, config, NOW).issue, 'WRONG_TYPE');
});

test('documents module: the tenants rules validator knows exactly the readable document types', () => {
  const { validateRuleConfig } = require('../src/modules/tenants');
  for (const type of DOCUMENT_TYPE_IDS) {
    const c = JSON.parse(JSON.stringify(config)); c.documents.required = [type];
    assert.ok(validateRuleConfig(c).ok, `${type} should be accepted in the rules`);
  }
  const c = JSON.parse(JSON.stringify(config)); c.documents.required = ['passport'];
  assert.ok(!validateRuleConfig(c).ok);
});

// ---------- documents and checks are data (the product definition) ----------

const { TEMPLATES: PRODUCTS } = require('../src/shared/product');
const { validateRuleConfig } = require('../src/modules/tenants');

function withDeed() {
  const product = JSON.parse(JSON.stringify(PRODUCTS.motor));
  product.documents.push({
    type: 'property_deed', label: { fr: 'Titre de propriété', en: 'Title deed' },
    fields: [{ name: 'holderName', type: 'text' }, { name: 'surface', type: 'number' }, { name: 'issuedOn', type: 'date', rule: 'past' }],
  });
  product.checks.push({ code: 'DEED_HOLDER_MISMATCH', type: 'namesMatch', a: { document: 'national_id', field: 'fullName' }, b: { document: 'property_deed', field: 'holderName' },
    minSimilarity: { default: 0.5 }, message: 'The deed holder is not the person on the ID.' });
  const cfg = JSON.parse(JSON.stringify(config));
  cfg.product = product;
  cfg.documents.required = ['national_id', 'property_deed'];
  return cfg;
}

test('an insurer adds its own document and check, without code: asked by name, read field by field, checked', async () => {
  const cfg = withDeed();
  assert.deepStrictEqual(validateRuleConfig(cfg).errors, []);
  const asked = [];
  const reader = { read: async ({ attachment, fieldSpec }) => { asked.push(fieldSpec); return attachment.filename === 'deed.jpg'
    ? { type: 'property_deed', confidence: 0.9, fields: { holderName: 'IDRISSI Zahra', surface: '84', issuedOn: '2015-06-01' } }
    : { type: 'national_id', confidence: 0.95, fields: { fullName: 'Amine Benali', birthDate: '1988-05-14', expiryDate: '2031-02-01' } }; } };
  const start = await converse(FRENCH_ANSWERS, { cfg, documentReader: reader });
  assert.match(start.replies.at(-1), /Carte nationale d’identité et Titre de propriété/, 'the document is named from the definition');
  const { caseDoc } = await converse([...FRENCH_ANSWERS, { attachments: [{ filename: 'id.jpg' }, { filename: 'deed.jpg' }] }], { cfg, documentReader: reader });
  assert.deepStrictEqual(asked[0].property_deed, ['holderName', 'surface', 'issuedOn'], 'the reader is asked exactly for the listed fields');
  assert.strictEqual(caseDoc.documents.property_deed.fields.surface, 84, 'number fields are read as numbers');
  assert.ok(caseDoc.documentFlags.some((f) => f.code === 'DEED_HOLDER_MISMATCH'), 'the custom check ran');
  assert.ok(!caseDoc.documentFlags.some((f) => f.code === 'OWNER_MISMATCH'), 'a check whose document is not required is skipped');
});

test('documents and checks in the rules are validated with paths', () => {
  const cfg = withDeed();
  cfg.product.documents[2].fields[2].rule = 'someday';
  cfg.product.documents[2].fields[1].rule = 'past';             // only dates have rules
  cfg.product.checks[3].b.field = 'noSuchField';
  cfg.product.checks[0].answer = 'driver.shoeSize';
  cfg.documents.required = ['national_id', 'passport'];
  const paths = validateRuleConfig(cfg).errors.map((e) => e.path);
  for (const p of ['product.documents[2].fields[2].rule', 'product.documents[2].fields[1].rule', 'product.checks[3].b.field', 'product.checks[0].answer', 'documents.required[1]']) {
    assert.ok(paths.includes(p), `expected ${p}, got ${paths.join(', ')}`);
  }
  const broken = JSON.parse(JSON.stringify(config)); broken.product = { questions: PRODUCTS.motor.questions, documents: 'oops' };
  assert.ok(validateRuleConfig(broken).errors.some((e) => e.path === 'product.documents'), 'refused on save...');
  const { acceptDocument: accept } = require('../src/modules/documents');
  assert.strictEqual(accept({ type: 'national_id', confidence: 1, fields: {} }, broken, NOW).issue, 'WRONG_TYPE', '...and never a crash if it got through');
});
