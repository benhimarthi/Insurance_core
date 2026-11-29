'use strict';

/** The alerts module: who gets an e-mail, when, how often; the platform settings; Resend. */
const test = require('node:test');
const assert = require('node:assert');
const { makeEnv, referredCase, TENANT } = require('./serverHelpers');
const { createMemoryMailer, createMemoryAlertStore, createMemoryErrorCounter, createResendMailer, createFirestoreErrorCounter, withErrorCounting, rules } = require('../src/modules/alerts');
const { FakeFirestore } = require('./fakeFirestore');

const MIN = 60 * 1000;
const code = (p) => p.then(() => assert.fail('should have thrown'), (e) => e.message);

function alertEnv() {
  const mailer = createMemoryMailer();
  const alertStore = createMemoryAlertStore();
  const errorCounter = createMemoryErrorCounter();
  const env = makeEnv({ alerts: { mailer, alertStore, errorCounter } });
  env.mailer = mailer; env.alertStore = alertStore; env.errorCounter = errorCounter;
  env.plat = env.user('plat', { platformRole: 'platform_admin' });
  env.seedMember(TENANT, 'admin-1', 'tenant_admin');
  env.seedMember(TENANT, 'admin-2', 'tenant_admin', 'disabled');
  return env;
}
async function linkedAndDown(env, connection = 'logged_out') {
  const call = (data) => env.app.handleWhatsApp({ auth: env.plat, data: { tenantId: TENANT, reason: 'connect number', ...data } });
  await call({ action: 'saveAccountToken', token: 'wasender-personal-token-0001' });
  await call({ action: 'startLink', displayNumber: '+212611111111' });
  env.waSenderAccount.scan(1);
  await call({ action: 'linkStatus' });
  await env.whatsappSettings.saveConnection(TENANT, connection);
}

test('alerts: platform recipients are set by the platform team only, with a reason; test e-mail', async () => {
  const env = alertEnv();
  const call = (auth, data) => env.app.handleAlerts({ auth, data });
  assert.strictEqual(await code(call(env.user('admin-1'), { action: 'get' })), 'FORBIDDEN');
  assert.strictEqual(await code(call(env.plat, { action: 'setRecipients', emails: ['ops@platform.example'] })), 'REASON_REQUIRED');
  const bad = await call(env.plat, { action: 'setRecipients', emails: ['nope'], reason: 'on-call rota' }).catch((e) => e);
  assert.strictEqual(bad.message, 'ALERTS_INVALID');
  const v = await call(env.plat, { action: 'setRecipients', emails: ['Ops@Platform.example', 'ops@platform.example', 'cto@platform.example'], reason: 'on-call rota' });
  assert.deepStrictEqual(v.emails, ['ops@platform.example', 'cto@platform.example']);
  assert.deepStrictEqual(v.mailerConfigured, true);
  assert.deepStrictEqual(await call(env.plat, { action: 'sendTest' }), { ok: true, to: ['ops@platform.example', 'cto@platform.example'] });
  assert.match(env.mailer.sent[0].subject, /Test des alertes/);
  env.mailer.failNext = 1;
  const err = await call(env.plat, { action: 'sendTest', to: 'me@platform.example' }).catch((e) => e);
  assert.deepStrictEqual([err.message, err.details.providerError], ['ALERTS_SEND_FAILED', 'mail down']);
});

test('alerts: a WhatsApp number down for 10 minutes e-mails the insurer\'s active admins and the platform; daily reminder; "back" e-mail', async () => {
  const env = alertEnv();
  await env.app.handleAlerts({ auth: env.plat, data: { action: 'setRecipients', emails: ['ops@platform.example'], reason: 'on-call rota' } });
  await linkedAndDown(env);

  await env.app.runAlertChecks();
  assert.strictEqual(env.mailer.sent.length, 0, 'not before the grace period (a phone briefly offline)');

  env.clock.now = new Date(env.clock.now.getTime() + 11 * MIN);
  const r = await env.app.runAlertChecks();
  assert.deepStrictEqual(r, { sent: 1, open: 1 });
  const m = env.mailer.sent[0];
  assert.deepStrictEqual(m.to.sort(), ['admin-1@insurer.example', 'ops@platform.example'], 'disabled admins are not e-mailed');
  assert.match(m.subject, /Action requise : WhatsApp Assurance Démo/);
  assert.match(m.text, /\+212611111111[\s\S]*déconnecté du téléphone[\s\S]*Reconnecter par QR code[\s\S]*https:\/\/example\.test/);
  assert.match(m.html, /<a href="https:\/\/example\.test"/);

  await env.app.runAlertChecks();
  assert.strictEqual(env.mailer.sent.length, 1, 'one e-mail per incident, not one per check');
  env.clock.now = new Date(env.clock.now.getTime() + 25 * 60 * MIN);
  await env.app.runAlertChecks();
  assert.match(env.mailer.sent[1].subject, /Toujours déconnecté/);

  await env.whatsappSettings.saveConnection(TENANT, 'connected');
  await env.app.runAlertChecks();
  assert.match(env.mailer.sent[2].subject, /WhatsApp reconnecté/);
  assert.strictEqual(env.alertStore.open.size, 0);
  await env.app.runAlertChecks();
  assert.strictEqual(env.mailer.sent.length, 3);
});

test('alerts: a turned-off channel or a number never linked by QR is not "down"; a failed e-mail is retried next check', async () => {
  const now = new Date('2026-11-28T10:00:00Z');
  const old = new Date(now.getTime() - 60 * MIN).toISOString();
  assert.strictEqual(rules.isDown({ enabled: false, linked: true, connection: 'logged_out', connectionAt: old }, now), false);
  assert.strictEqual(rules.isDown({ enabled: true, linked: false, connection: 'logged_out', connectionAt: old }, now), false);
  assert.strictEqual(rules.isDown({ enabled: true, linked: true, connection: 'connecting', connectionAt: old }, now), false);
  assert.strictEqual(rules.isDown({ enabled: true, linked: true, connection: 'expired', connectionAt: old }, now), true);

  const env = alertEnv();
  await linkedAndDown(env, 'disconnected');
  env.clock.now = new Date(env.clock.now.getTime() + 11 * MIN);
  env.mailer.failNext = 1;
  assert.deepStrictEqual(await env.app.runAlertChecks(), { sent: 0, open: 0 });
  assert.deepStrictEqual(await env.app.runAlertChecks(), { sent: 1, open: 1 });
});

test('alerts: undeliverable WhatsApp messages e-mail the platform once, per insurer', async () => {
  const env = alertEnv();
  await env.app.handleAlerts({ auth: env.plat, data: { action: 'setRecipients', emails: ['ops@platform.example'], reason: 'on-call rota' } });
  env.channel.failNext = 1000;
  await env.say('Bonjour');
  for (let i = 0; i < 10; i += 1) { env.clock.now = new Date(env.clock.now.getTime() + 2 * 3600 * 1000); await env.app.retryOutbox(); }
  assert.ok(env.db.list('outbox').some((o) => o.status === 'failed' && o.alertPending === true));

  await env.app.runAlertChecks();
  const m = env.mailer.sent.find((x) => /non remis/.test(x.subject));
  assert.ok(m, 'e-mailed');
  assert.deepStrictEqual(m.to, ['ops@platform.example']);
  assert.match(m.subject, /2 messages WhatsApp non remis · Assurance Démo/);
  assert.match(m.text, /send failed/);
  const before = env.mailer.sent.length;
  await env.app.runAlertChecks();
  assert.strictEqual(env.mailer.sent.length, before, 'reported once');
});

test('alerts: an error spike in the last hour e-mails the platform; back to normal', async () => {
  const env = alertEnv();
  await env.app.handleAlerts({ auth: env.plat, data: { action: 'setRecipients', emails: ['ops@platform.example'], reason: 'on-call rota' } });
  env.errorCounter.n = rules.ERROR_SPIKE;
  await env.app.runAlertChecks();
  assert.match(env.mailer.sent.at(-1).subject, /Pic d’erreurs : 30 dans la dernière heure/);
  env.errorCounter.n = 2;
  await env.app.runAlertChecks();
  assert.match(env.mailer.sent.at(-1).subject, /revenues à la normale/);
});

test('alerts: without recipients nothing is sent, and the incident stays to be sent', async () => {
  const env = alertEnv();
  env.errorCounter.n = 100;
  assert.deepStrictEqual(await env.app.runAlertChecks(), { sent: 0, open: 0 });
  assert.ok(env.errors.some((e) => /no recipient/.test(e)));
});

test('error counting: the logger counts errors without changing what is logged; the Firestore counter sums the hour', async () => {
  const lines = [];
  const counter = createMemoryErrorCounter();
  const log = withErrorCounting({ log: (m) => lines.push(['log', m]), error: (m) => lines.push(['error', m]) }, counter);
  log.error('boom'); log.log('fine');
  assert.deepStrictEqual([counter.n, lines], [1, [['error', 'boom'], ['log', 'fine']]]);
  const broken = withErrorCounting({ error: () => {} }, { record() { throw new Error('x'); } });
  assert.doesNotThrow(() => broken.error('still logs'));

  const db = new FakeFirestore();
  const at = new Date('2026-11-28T10:30:00Z');
  const fc = createFirestoreErrorCounter({ db, now: () => at });
  for (let i = 0; i < 5; i += 1) { fc.record(); await new Promise((r) => setTimeout(r, 2)); } // (the fake has no transaction conflicts: one at a time)
  assert.strictEqual(await fc.countSince(new Date('2026-11-28T09:30:00Z')), 5);
});

test('Resend mailer: endpoint, key, idempotency, errors with Resend\'s message', async () => {
  const calls = [];
  const ok = createResendMailer({ apiKey: 're_test', from: 'Insurance Core <alertes@x.example>', fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ id: 'abc' }) }; } });
  assert.deepStrictEqual(await ok.send({ to: ['a@x.example'], subject: 's', text: 't', html: '<p>t</p>', idempotencyKey: 'k1' }), { id: 'abc' });
  assert.strictEqual(calls[0].url, 'https://api.resend.com/emails');
  assert.strictEqual(calls[0].init.headers.authorization, 'Bearer re_test');
  assert.strictEqual(calls[0].init.headers['idempotency-key'], 'k1');
  assert.deepStrictEqual(JSON.parse(calls[0].init.body), { from: 'Insurance Core <alertes@x.example>', to: ['a@x.example'], subject: 's', text: 't', html: '<p>t</p>' });
  const bad = createResendMailer({ apiKey: 'k', from: 'f@x.example', fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ name: 'validation_error', message: 'The x.example domain is not verified.' }) }) });
  const err = await bad.send({ to: ['a@x.example'], subject: 's', text: 't' }).catch((e) => e);
  assert.match(err.providerError, /domain is not verified/);
  assert.throws(() => createResendMailer({ apiKey: 'k' }), /sender/);
});
