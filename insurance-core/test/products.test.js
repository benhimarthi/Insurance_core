'use strict';

/** Several products per insurer: the chat finds or asks the product, and a home case runs end to end with no home code. */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { makeEnv, FRENCH_ANSWERS, img, TENANT } = require('./serverHelpers');
const motor = require('../config/tenants/demo-insurer/motor.json');
const home = require('../config/tenants/demo-insurer/home.json');
const { pickProduct, offeredProducts } = require('../src/modules/conversation/domain/products');
const { validateRuleConfig } = require('../src/modules/tenants');
const { TEMPLATES, configFor } = require('../src/shared/product');

const HAS_PDFTOTEXT = spawnSync('pdftotext', ['-v']).error === undefined;
const pdfText = (bytes) => {
  const f = path.join(os.tmpdir(), `home-${process.pid}-${Date.now()}.pdf`);
  fs.writeFileSync(f, bytes);
  const out = spawnSync('pdftotext', [f, '-'], { encoding: 'utf8' }).stdout;
  fs.unlinkSync(f);
  return out;
};

const tenant = { id: TENANT, name: 'Assurance Démo', demo: true, status: 'active', webchatKey: null };
const both = () => makeEnv({ tenants: { [TENANT]: { tenant, configs: { motor, home }, config: motor } } });
const HOME_ANSWERS = ['appartement', 'propriétaire', 'oui', '90', '12', 'Rabat', '150 000 dh', 'oui', 'aucun', 'confort'];

test('the demo home rules and the home template are valid', () => {
  assert.deepStrictEqual(validateRuleConfig(home, { line: 'home' }), { ok: true, errors: [] });
  assert.deepStrictEqual(validateRuleConfig({ ...home, product: TEMPLATES.home }, { line: 'home' }), { ok: true, errors: [] });
  assert.ok(validateRuleConfig(home, { line: 'motor' }).errors.some((e) => e.path === 'line'), 'rules of one line cannot be saved as another');
});

test('product words: whole words only, one product or none', () => {
  const products = offeredProducts({ configs: { motor, home } });
  const pick = (m, o) => (pickProduct(products, m, o) || {}).line || null;
  assert.strictEqual(pick('Bonjour, je veux assurer ma voiture'), 'motor');
  assert.strictEqual(pick('Hello, I need car insurance'), 'motor');
  assert.strictEqual(pick('Je cherche une assurance habitation pour mon appartement'), 'home');
  assert.strictEqual(pick('بغيت نأمن الدار'), 'home');
  assert.strictEqual(pick('ma carte grise'), null, '"car" is not in "carte"');
  assert.strictEqual(pick('ma voiture et ma maison'), null, 'two products named: ask');
  assert.strictEqual(pick('Bonjour'), null);
  assert.strictEqual(pick('2'), null, 'a number is only an answer to the list');
  assert.strictEqual(pick('2', { allowNumber: true }), 'home');
  assert.strictEqual(configFor({ configs: { home } }, 'motor'), null, 'a case keeps its product: no other rules are used');
  assert.strictEqual(configFor({ config: motor }, undefined), motor, 'cases from before products: motor');
});

test('an insurer selling one product: the chat starts with its questions, as before', async () => {
  const env = makeEnv();
  await env.say('Bonjour');
  assert.match(env.channel.texts()[0], /assurance auto[\s\S]*Quel âge/);
});

test('an insurer selling two products asks which one, then the home quote runs to a policy', async () => {
  const env = both();
  await env.say('Bonjour');
  assert.match(env.lastText(), /Quelle assurance souhaitez-vous \?\n1\) Assurance auto\n2\) Assurance habitation/);
  await env.say('je ne sais pas');
  assert.match(env.lastText(), /pas compris[\s\S]*Quelle assurance/);
  await env.say('2');
  assert.match(env.lastText(), /Quelques questions rapides[\s\S]*Quel type de logement/);
  assert.strictEqual(env.onlyCase().line, 'home');

  await env.sayAll([...HOME_ANSWERS, { attachments: [img('demo_id_ok'), img('demo_address_ok')] }]);
  const quoted = env.onlyCase();
  assert.strictEqual(quoted.engineResult.status, 'accept');
  assert.strictEqual(quoted.engineResult.configVersion, home.version, 'priced with the home tariff');
  assert.deepStrictEqual(quoted.input.property, { type: 'apartment', occupancy: 'owner', mainResidence: true, surface: 90, ageYears: 12, hasAlarm: true });
  assert.strictEqual(quoted.input.location.riskZone, 'low');
  assert.match(env.lastText(), /2080 MAD/);

  await env.say('oui');
  await env.pay(env.payIdFromChat(), 'POST');
  const c = env.onlyCase();
  assert.match(c.policy.policyNumber, /^POL-DEMOH-2026-/, 'home policies have their own numbers');
  if (HAS_PDFTOTEXT) {
    const text = pdfText(env.storage.get(c.policy.pdfPath).bytes);
    for (const s of ['MULTIRISQUE HABITATION', 'Amine Benali', '12 rue Ibn Sina, Agdal', 'Rabat', 'Confort', 'Vol et vandalisme']) assert.ok(text.includes(s), `PDF should contain "${s}"`);
    assert.ok(!/véhicule|immatriculation/i.test(text));
  }
});

test('the first message can name the product; a home mismatch is referred with the home check', async () => {
  const env = both();
  await env.say('Bonjour, je veux assurer ma maison');
  assert.match(env.lastText(), /assurance habitation[\s\S]*Quel type de logement/);
  await env.sayAll([...HOME_ANSWERS, { attachments: [img('demo_id_ok'), img('demo_address_other_holder')] }]);
  const c = env.onlyCase();
  assert.strictEqual(c.status, 'pending_review');
  assert.deepStrictEqual(c.documentFlags.map((f) => f.code), ['HOLDER_MISMATCH']);

  const env2 = both();
  await env2.sayAll(FRENCH_ANSWERS); // "je veux une assurance auto": the car questions, unchanged
  assert.strictEqual(env2.onlyCase().line, 'motor');
  assert.strictEqual(env2.onlyCase().flow.stage, 'documents');
});
