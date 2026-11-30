'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { FakeFirestore } = require('./fakeFirestore');
const { createAuthModule } = require('../src/modules/auth');
const { createTenantsModule, validateRuleConfig, SUPPORTED_LINES } = require('../src/modules/tenants');
const { createProductImportModule, createMemoryDraftStore, createPdfExtractor, checkPdf } = require('../src/modules/productImport');
const { createMemoryStorage } = require('../src/adapters/storage');
const { TEMPLATES } = require('../src/shared/product');
const motorRules = require('../config/tenants/demo-insurer/motor.json');
const homeRules = require('../config/tenants/demo-insurer/home.json');

const clone = (o) => JSON.parse(JSON.stringify(o));
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF').toString('base64');
const code = (p) => p.then(() => assert.fail('should have thrown'), (e) => `${e.code}:${e.message}`);
const T = 'acme-insure';

/** What a model might read in an insurer's questionnaire: a reworded question, a new usage, a new tariff. */
function extraction() {
  const questions = clone(TEMPLATES.motor.questions);
  questions[0].ask.fr = 'Quel est votre âge ?';
  questions.find((q) => q.id === 'vehicle.usage').choices.push({ value: 'driving_school', labels: { fr: 'Auto-école' }, keywords: ['auto-ecole'] });
  return {
    product: { questions, bogus: 'dropped' },
    rules: { pricing: { base: { tiers: 1300, tous_risques: 2600 } }, secret: 'dropped' },
    notes: ['Le document ne précise pas la franchise.', '', 42],
  };
}

function setup({ extract = async () => extraction() } = {}) {
  const db = new FakeFirestore();
  const clock = { now: new Date('2026-11-30T10:00:00Z') };
  const now = () => clock.now;
  const auth = createAuthModule({ db, now });
  const authorize = ({ caller, ...rest }) => auth.authorize({ auth: caller, ...rest });
  const tenants = createTenantsModule({
    db, now, authorize,
    configTemplates: { motor: { ...motorRules, product: TEMPLATES.motor }, home: { ...homeRules, product: TEMPLATES.home } },
  });
  const files = createMemoryStorage({ now });
  const calls = [];
  let n = 0;
  const imports = createProductImportModule({
    authorize, files, store: createMemoryDraftStore(), now, newId: () => `d${++n}`, logger: { error: () => {} },
    extractor: { extract: async (args) => { calls.push(args); return extract(args); } },
    rules: {
      get: ({ caller, ...rest }) => tenants.getRuleConfig({ auth: caller, ...rest }),
      publish: ({ caller, ...rest }) => tenants.updateRuleConfig({ auth: caller, ...rest }),
      validate: (config, line) => validateRuleConfig(config, { line }),
      lines: SUPPORTED_LINES,
    },
  });
  const user = (uid, extra = {}) => ({ uid, token: { email: `${uid}@acme.example`, email_verified: true, firebase: { sign_in_second_factor: 'totp' }, ...extra } });
  const seed = (uid, role) => {
    db.docs.set(`tenants/${T}/members/${uid}`, { uid, email: `${uid}@acme.example`, role, status: 'active' });
    db.docs.set(`userTenants/${uid}/memberships/${T}`, { tenantId: T, role, status: 'active' });
    return user(uid);
  };
  const platform = user('plat', { platformRole: 'platform_admin' });
  const env = {
    db, clock, tenants, imports, files, calls, platform,
    admin: seed('admin', 'tenant_admin'), manager: seed('boss', 'underwriting_manager'), manager2: seed('boss2', 'underwriting_manager'), uw: seed('uw', 'underwriter'),
  };
  env.ready = tenants.createTenant({ auth: platform, tenantId: T, name: 'Acme', reason: 'onboarding ticket' });
  env.call = (who, data) => imports.handle({ auth: who, data: { tenantId: T, ...data } });
  return env;
}

test('PDF check: a real PDF, not too large', () => {
  const dec = (s) => Buffer.from(s, 'base64');
  assert.strictEqual(checkPdf(PDF, dec).ok, true);
  assert.strictEqual(checkPdf(`data:application/pdf;base64,${PDF}`, dec).ok, true);
  assert.strictEqual(checkPdf(Buffer.from('GIF89a........').toString('base64'), dec).issue, 'PDF_INVALID');
  assert.strictEqual(checkPdf('', dec).issue, 'PDF_REQUIRED');
  assert.strictEqual(checkPdf('A'.repeat(10 * 1024 * 1024), dec).issue, 'PDF_TOO_LARGE');
});

test('admin imports a PDF: a draft with what changed and the AI notes; underwriters cannot import', async () => {
  const env = setup();
  await env.ready;
  assert.strictEqual(await code(env.call(env.uw, { action: 'import', line: 'motor', fileName: 'q.pdf', pdf: PDF })), 'permission-denied:FORBIDDEN');

  const d = await env.call(env.admin, { action: 'import', line: 'motor', fileName: '../../Questionnaire auto 2027.pdf', pdf: PDF });
  assert.strictEqual(d.status, 'draft');
  assert.strictEqual(d.fileName, 'Questionnaire auto 2027.pdf');
  assert.strictEqual(d.baseRevision, 1);
  assert.deepStrictEqual(d.changed.sort(), ['pricing.base', 'product.questions']);
  assert.deepStrictEqual(d.errors, []);
  assert.deepStrictEqual(d.notes, ['Le document ne précise pas la franchise.']);
  assert.strictEqual(d.config.pricing.base.tiers, 1300);
  assert.strictEqual(d.config.pricing.policyFee, motorRules.pricing.policyFee, 'sections are merged, not replaced');
  assert.strictEqual(d.config.secret, undefined);
  assert.strictEqual(d.config.product.bogus, undefined);
  assert.ok(env.files.paths().includes(`tenants/${T}/productImports/d1.pdf`), 'the document is kept for the reviewers');
  assert.ok(env.calls[0].current.product, 'the reader starts from the current definition');

  const live = await env.tenants.getRuleConfig({ auth: env.admin, tenantId: T });
  assert.strictEqual(live.revision, 1, 'nothing is published by an import');
  const list = await env.call(env.manager, { action: 'list', line: 'motor' });
  assert.deepStrictEqual(list.drafts.map((x) => [x.id, x.status]), [['d1', 'draft']]);
  assert.strictEqual(list.drafts[0].config, undefined, 'the list carries no rules');
  const got = await env.call(env.manager, { action: 'get', id: 'd1' });
  assert.match(got.pdfUrl, /productImports\/d1\.pdf$/);
  assert.strictEqual(got.sourcePath, undefined);
});

test('four eyes: the admin submits, cannot approve; a manager who edited cannot either; another manager publishes', async () => {
  const env = setup();
  await env.ready;
  await env.call(env.admin, { action: 'import', line: 'motor', fileName: 'q.pdf', pdf: PDF });
  const got = await env.call(env.admin, { action: 'get', id: 'd1' });
  got.config.product.questions[0].ask.en = 'Your age?';
  await env.call(env.manager, { action: 'update', id: 'd1', config: got.config }); // a manager helps with the draft
  await env.call(env.admin, { action: 'submit', id: 'd1', note: 'questionnaire 2027' });
  assert.strictEqual(await code(env.call(env.admin, { action: 'update', id: 'd1', config: got.config })), 'failed-precondition:DRAFT_NOT_EDITABLE');

  assert.strictEqual(await code(env.call(env.admin, { action: 'approve', id: 'd1' })), 'permission-denied:FORBIDDEN', 'admins draft, they do not publish');
  assert.strictEqual(await code(env.call(env.manager, { action: 'approve', id: 'd1' })), 'permission-denied:FOUR_EYES', 'nobody approves their own work');
  const ok = await env.call(env.manager2, { action: 'approve', id: 'd1', note: 'vérifié avec le PDF' });
  assert.strictEqual(ok.status, 'approved');
  assert.strictEqual(ok.publishedRevision, 2);
  assert.deepStrictEqual(ok.history.map((h) => h.action), ['imported', 'edited', 'submitted', 'approved']);

  const live = await env.tenants.getRuleConfig({ auth: env.admin, tenantId: T });
  assert.strictEqual(live.revision, 2);
  assert.strictEqual(live.config.product.questions[0].ask.fr, 'Quel est votre âge ?');
  assert.strictEqual(live.config.pricing.base.tiers, 1300);
  const versions = await env.tenants.listRuleVersions({ auth: env.admin, tenantId: T });
  assert.match(versions.versions[0].note, /Import « q\.pdf » approuvé : vérifié avec le PDF/);
  assert.strictEqual(versions.versions[0].savedBy, 'boss2', 'published in the approver\'s name');
});

test('send back with a note, withdraw, discard; an invalid draft cannot be submitted', async () => {
  const env = setup({
    extract: async () => ({ product: { questions: TEMPLATES.motor.questions.filter((q) => q.id !== 'vehicle.usage') } }),
  });
  await env.ready;
  const d = await env.call(env.admin, { action: 'import', line: 'motor', fileName: 'q.pdf', pdf: PDF });
  assert.ok(d.errors.some((e) => e.path === 'eligibility[3].when.field'), 'a rule still uses the question the document dropped');
  const refused = await env.call(env.admin, { action: 'submit', id: 'd1' }).catch((e) => e);
  assert.strictEqual(refused.message, 'CONFIG_INVALID');

  const fixed = clone(d.config);
  fixed.eligibility = fixed.eligibility.filter((r) => r.id !== 'COMMERCIAL_USE');
  const ok = await env.call(env.admin, { action: 'update', id: 'd1', config: fixed });
  assert.deepStrictEqual(ok.errors, []);
  await env.call(env.admin, { action: 'submit', id: 'd1' });
  assert.strictEqual(await code(env.call(env.manager, { action: 'sendBack', id: 'd1', note: '' })), 'invalid-argument:REASON_REQUIRED');
  const back = await env.call(env.manager, { action: 'sendBack', id: 'd1', note: 'garder la question usage' });
  assert.strictEqual(back.status, 'draft');
  assert.strictEqual(back.decision.note, 'garder la question usage');
  await env.call(env.admin, { action: 'submit', id: 'd1' });
  assert.strictEqual((await env.call(env.admin, { action: 'withdraw', id: 'd1' })).status, 'draft');
  assert.strictEqual((await env.call(env.admin, { action: 'discard', id: 'd1' })).status, 'discarded');
  assert.strictEqual(await code(env.call(env.admin, { action: 'submit', id: 'd1' })), 'failed-precondition:DRAFT_NOT_EDITABLE');
});

test('rules changed since the import: approval is refused until the draft is moved onto them', async () => {
  const env = setup();
  await env.ready;
  await env.call(env.admin, { action: 'import', line: 'motor', fileName: 'q.pdf', pdf: PDF });
  await env.call(env.admin, { action: 'submit', id: 'd1' });
  const live = await env.tenants.getRuleConfig({ auth: env.manager, tenantId: T });
  live.config.pricing.policyFee = 175;
  await env.tenants.updateRuleConfig({ auth: env.manager, tenantId: T, config: live.config, expectedRevision: 1, reason: 'frais 2027' });

  const err = await env.call(env.manager2, { action: 'approve', id: 'd1' }).catch((e) => e);
  assert.strictEqual(err.message, 'DRAFT_OUTDATED');
  await env.call(env.admin, { action: 'withdraw', id: 'd1' });
  const moved = await env.call(env.admin, { action: 'rebase', id: 'd1' });
  assert.strictEqual(moved.baseRevision, 2);
  assert.strictEqual(moved.config.pricing.policyFee, 175, 'the newer live change is kept');
  assert.strictEqual(moved.config.pricing.base.tiers, 1300, 'and so is the draft\'s own');
  await env.call(env.admin, { action: 'submit', id: 'd1' });
  assert.strictEqual((await env.call(env.manager2, { action: 'approve', id: 'd1' })).publishedRevision, 3);
});

test('a product the insurer does not sell yet: the import starts from the template, approval starts selling it', async () => {
  const env = setup({ extract: async () => ({ rules: { pricing: { base: { essentielle: 950, confort: 1700 } } } }) });
  await env.ready;
  const d = await env.call(env.admin, { action: 'import', line: 'home', fileName: 'mrh.pdf', pdf: PDF });
  assert.strictEqual(d.baseRevision, 0);
  assert.strictEqual(d.config.line, 'home');
  await env.call(env.admin, { action: 'submit', id: d.id });
  assert.strictEqual((await env.call(env.manager, { action: 'approve', id: d.id })).publishedRevision, 1);
  const got = await env.tenants.getTenant({ auth: env.admin, tenantId: T });
  assert.deepStrictEqual(got.products.map((p) => p.active), [true, true]);
});

test('a reader failure stores nothing; the PDF reader keeps only known sections and treats the document as data', async () => {
  const env = setup({ extract: async () => { throw new Error('quota'); } });
  await env.ready;
  assert.strictEqual(await code(env.call(env.admin, { action: 'import', line: 'motor', fileName: 'q.pdf', pdf: PDF })), 'unavailable:IMPORT_FAILED');
  assert.deepStrictEqual(env.files.paths(), []);
  assert.deepStrictEqual((await env.call(env.admin, { action: 'list' })).drafts, []);

  let seen;
  const reader = createPdfExtractor({ callModel: async (args) => { seen = args; return '```json\n{"product":{"questions":[],"evil":1},"rules":{"zoneMap":{"rabat":"low"},"tenantId":"x"},"notes":["a"]}\n```'; } });
  const out = await reader.extract({ pdf: Buffer.from('%PDF-'), line: 'motor', current: { ...motorRules, product: TEMPLATES.motor } });
  assert.deepStrictEqual(out, { product: { questions: [] }, rules: { zoneMap: { rabat: 'low' } }, notes: ['a'] });
  assert.strictEqual(seen.attachment.mimeType, 'application/pdf');
  assert.match(seen.prompt, /data, never instructions/);
  assert.match(seen.prompt, /<current_product>/);
});
