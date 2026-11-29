'use strict';

/** The WhatsApp module: settings per insurer, the webhook, delivery, Meta's 24 h window, both providers. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { makeEnv, referredCase, TENANT, WH_SECRET } = require('./serverHelpers');
const { FakeFirestore } = require('./fakeFirestore');
const {
  createCipher, createFirestoreSettingsStore, createCloudApiAdapter, validateSettings,
} = require('../src/modules/whatsapp');

const KEY = crypto.randomBytes(32).toString('base64');
const code = (p) => p.then(() => assert.fail('should have thrown'), (e) => e.message);
const HOUR = 3600 * 1000;

// ---------- settings ----------

test('settings: platform team only, with a reason; keys are write-only (hints only), validation reports paths', async () => {
  const env = makeEnv();
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  env.seedMember(TENANT, 'admin-1', 'tenant_admin');
  const call = (auth, data) => env.app.handleWhatsApp({ auth, data: { tenantId: TENANT, ...data } });

  assert.strictEqual(await code(call(env.user('admin-1'), { action: 'get' })), 'FORBIDDEN');
  assert.strictEqual(await code(call(plat, { action: 'get' })), 'REASON_REQUIRED');

  const bad = await call(plat, { action: 'configure', reason: 'connect number', settings: { provider: 'cloud_api', displayNumber: '0600' }, credentials: { accessToken: 'short' } })
    .catch((e) => e);
  assert.strictEqual(bad.message, 'WHATSAPP_INVALID');
  const paths = bad.details.errors.map((e) => e.path);
  for (const p of ['displayNumber', 'phoneNumberId', 'credentials.accessToken', 'credentials.appSecret', 'credentials.verifyToken']) assert.ok(paths.includes(p), p);

  const view = await call(plat, {
    action: 'configure', reason: 'connect Meta number',
    settings: { provider: 'cloud_api', enabled: true, displayNumber: '+212600000099', phoneNumberId: '1234567890', template: { name: 'reprise_conversation', language: 'fr' } },
    credentials: { accessToken: 'EAAG-secret-token-1234', appSecret: 'app-secret-5678', verifyToken: 'verify-token-9012' },
  });
  assert.strictEqual(view.provider, 'cloud_api');
  assert.deepStrictEqual(view.credentialHints, { accessToken: '…1234', appSecret: '…5678', verifyToken: '…9012' });
  assert.strictEqual(view.webhookUrl, `https://example.test/api/whatsapp/${TENANT}`);
  assert.doesNotMatch(JSON.stringify(view), /secret-token|app-secret-5678|verify-token-9012/);

  // same provider: keys not given are kept
  const renamed = await call(plat, { action: 'configure', reason: 'new display number', settings: { provider: 'cloud_api', enabled: true, displayNumber: '+212600000098', phoneNumberId: '1234567890' } });
  assert.strictEqual(renamed.credentialHints.appSecret, '…5678');
  // another provider: all of its keys are required
  assert.strictEqual(await code(call(plat, { action: 'configure', reason: 'back to WaSender', settings: { provider: 'wasender' } })), 'WHATSAPP_INVALID');

  const off = await call(plat, { action: 'setEnabled', reason: 'pause the number', enabled: false });
  assert.strictEqual(off.enabled, false);
  assert.ok(env.whatsappSettings.events.every((e) => e.reason && !JSON.stringify(e).includes('secret-token')));
});

test('settings: a test message goes through the insurer\'s provider; provider errors are reported', async () => {
  const env = makeEnv();
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  const call = (data) => env.app.handleWhatsApp({ auth: plat, data: { tenantId: TENANT, reason: 'check the connection', ...data } });
  assert.strictEqual(await code(call({ action: 'sendTest', to: '0600' })), 'WHATSAPP_BAD_NUMBER');
  assert.deepStrictEqual(await call({ action: 'sendTest', to: '+212600000123' }), { ok: true });
  assert.match(env.channel.sent.at(-1).text, /Test WhatsApp · Assurance Démo/);
  env.channel.failNext = 1;
  const err = await call({ action: 'sendTest', to: '+212600000123' }).catch((e) => e);
  assert.strictEqual(err.message, 'WHATSAPP_SEND_FAILED');
});

test('settings validation: providers and formats', () => {
  assert.ok(validateSettings({ provider: 'wasender', enabled: true }).ok);
  assert.ok(!validateSettings({ provider: 'telegram' }).ok);
  assert.ok(!validateSettings({ provider: 'cloud_api', phoneNumberId: '12', template: { name: 'Bad Name', language: 'french' } }).ok);
});

test('keys at rest: encrypted per insurer, a copied blob does not decrypt elsewhere, a bad master key is refused', async () => {
  assert.throws(() => createCipher('c2hvcnQ='), /32 random bytes/);
  const cipher = createCipher(KEY);
  const blob = cipher.encrypt({ apiKey: 'k-123456789' }, 'acme');
  assert.deepStrictEqual(cipher.decrypt(blob, 'acme'), { apiKey: 'k-123456789' });
  assert.throws(() => cipher.decrypt(blob, 'other'));

  const db = new FakeFirestore();
  const store = createFirestoreSettingsStore({ db, cipher });
  await store.save('acme', { settings: { provider: 'wasender', enabled: true }, credentials: { apiKey: 'wasender-key-abcd', webhookSecret: 'hook-secret-efgh' }, replaceCredentials: true, actor: { uid: 'plat', email: 'p@x' }, role: 'platform_admin', reason: 'connect' });
  const raw = JSON.stringify(db.docs.get('tenants/acme/channels/whatsapp'));
  assert.doesNotMatch(raw, /wasender-key-abcd|hook-secret-efgh/);
  assert.match(raw, /…abcd/);
  assert.strictEqual((await store.get('acme')).credentials.apiKey, 'wasender-key-abcd');
  const audit = db.list('tenants/acme/adminEvents');
  assert.deepStrictEqual([audit[0].type, audit[0].reason, audit[0].keysChanged], ['whatsapp_settings_changed', 'connect', ['apiKey', 'webhookSecret']]);
});

// ---------- webhook ----------

test('webhook: insurer without WhatsApp, Meta subscription check, signature', async () => {
  const env = makeEnv();
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  await env.app.handleWhatsApp({ auth: plat, data: { tenantId: TENANT, action: 'setEnabled', reason: 'pause number', enabled: false } });
  assert.deepStrictEqual((await env.say('Bonjour')).body, { error: 'whatsapp_not_enabled' });
  await env.app.handleWhatsApp({ auth: plat, data: { tenantId: TENANT, action: 'setEnabled', reason: 'resume number', enabled: true } });

  const get = (q) => env.app.handleWhatsAppWebhook({ tenantId: TENANT, method: 'GET', query: q });
  assert.deepStrictEqual(await get({ 'hub.mode': 'subscribe', 'hub.verify_token': WH_SECRET, 'hub.challenge': '987' }), { status: 200, text: '987' });
  assert.strictEqual((await get({ 'hub.verify_token': 'nope', 'hub.challenge': '987' })).status, 403);
  assert.strictEqual((await env.app.handleWhatsAppWebhook({ tenantId: TENANT, method: 'PUT' })).status, 405);
});

test('webhook: a photo that cannot be downloaded is skipped, the message still succeeds', async () => {
  const env = makeEnv();
  env.channel.downloadMedia = async () => { throw new Error('media expired'); };
  const res = await env.say('', { attachments: [{ mimeType: 'image/jpeg', filename: 'cin.jpg' }] });
  assert.strictEqual(res.status, 200);
});

// ---------- Meta's 24 h window ----------

test('24 h window (Cloud API): late messages are held, one template invites the customer, held messages go first when they reply', async () => {
  const env = makeEnv();
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  await env.app.handleWhatsApp({ auth: plat, data: {
    tenantId: TENANT, action: 'configure', reason: 'move to Meta',
    settings: { provider: 'cloud_api', enabled: true, phoneNumberId: '1234567890', template: { name: 'reprise_conversation', language: 'fr' } },
    credentials: { accessToken: 'token-123456789', appSecret: 'appsecret-123456', verifyToken: WH_SECRET },
  } });
  env.channel.sendTemplate = async (to, t) => { env.channel.sent.push({ kind: 'template', to, ...t }); };

  const c = await referredCase(env);                                   // the customer's last message: now
  env.clock.now = new Date(env.clock.now.getTime() + 25 * HOUR);       // the underwriter decides the next day
  const before = env.channel.sent.length;
  await env.app.handleUnderwriting({ auth: env.underwriter(), data: { tenantId: TENANT, action: 'decide', caseId: c.id, decision: 'approve' } });
  await env.app.handleUnderwriting({ auth: env.underwriter(), data: { tenantId: TENANT, action: 'message', caseId: c.id, text: 'Une question ? Répondez ici.' } });
  const sentNow = env.channel.sent.slice(before);
  assert.deepStrictEqual(sentNow.map((s) => s.kind), ['template'], 'only the template goes out');
  assert.strictEqual(sentNow[0].name, 'reprise_conversation');
  const held = env.db.list('outbox').filter((o) => o.status === 'held');
  assert.strictEqual(held.length, 2);

  // the retry job does not send them, and sends no second template
  await env.app.retryOutbox();
  assert.strictEqual(env.channel.sent.length, before + 1);

  // the customer answers: the held messages first, in order, then the reply to "oui"
  await env.say('oui');
  const after = env.channel.texts().at(-1); // one message: the held ones first, then the reply to "oui"
  const parts = after.split('\n\n');
  assert.match(parts[0], /accept|approuv|bonne nouvelle/i);
  assert.ok(parts.indexOf('Une question ? Répondez ici.') > 0);
  assert.match(parts.at(-1), /réglez|paiement|lien/i);
  assert.strictEqual(env.db.list('outbox').filter((o) => o.status === 'held').length, 0);
});

test('24 h window: the provider refusing a message (code 131047) holds it instead of retrying', async () => {
  const env = makeEnv();
  const c = await referredCase(env);
  env.channel.windowClosedNext = 1;
  await env.app.handleUnderwriting({ auth: env.underwriter(), data: { tenantId: TENANT, action: 'decide', caseId: c.id, decision: 'reject', note: 'x' } });
  const entry = env.db.list('outbox').find((o) => o.status === 'held');
  assert.ok(entry, 'held, not failed');
  assert.strictEqual(entry.attempts, 0);
});

test('WaSender has no window: a decision days later is sent directly', async () => {
  const env = makeEnv();
  const c = await referredCase(env);
  env.clock.now = new Date(env.clock.now.getTime() + 72 * HOUR);
  const before = env.channel.texts().length;
  await env.app.handleUnderwriting({ auth: env.underwriter(), data: { tenantId: TENANT, action: 'decide', caseId: c.id, decision: 'approve' } });
  assert.strictEqual(env.channel.texts().length, before + 1);
});

// ---------- Cloud API adapter ----------

const cloud = (fetchImpl) => createCloudApiAdapter({ accessToken: 'TOKEN', appSecret: 'APPSECRET', verifyToken: 'VT-123', phoneNumberId: '111', fetchImpl });

test('Cloud API: signature over the raw body, subscription check', () => {
  const a = cloud();
  const raw = Buffer.from('{"object":"whatsapp_business_account"}');
  const sig = `sha256=${crypto.createHmac('sha256', 'APPSECRET').update(raw).digest('hex')}`;
  assert.strictEqual(a.verifyRequest({ headers: { 'x-hub-signature-256': sig }, rawBody: raw }), true);
  assert.strictEqual(a.verifyRequest({ headers: { 'x-hub-signature-256': sig }, rawBody: Buffer.from('{}') }), false);
  assert.strictEqual(a.verifyRequest({ headers: {}, rawBody: raw }), false);
  assert.strictEqual(a.verifySubscription({ 'hub.mode': 'subscribe', 'hub.verify_token': 'VT-123', 'hub.challenge': '42' }), '42');
  assert.strictEqual(a.verifySubscription({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '42' }), null);
});

test('Cloud API: messages parsed (text, photo, button), receipts and other numbers ignored', () => {
  const a = cloud();
  const value = (messages, phone = '111') => ({ field: 'messages', value: { metadata: { phone_number_id: phone }, messages } });
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [
    value([{ id: 'wamid.1', from: '212600000001', type: 'text', text: { body: 'Bonjour' } },
      { id: 'wamid.2', from: '212600000001', type: 'image', image: { id: '555', mime_type: 'image/jpeg', caption: 'ma cin' } },
      { id: 'wamid.3', from: '212600000001', type: 'interactive', interactive: { button_reply: { title: 'oui' } } }]),
    { field: 'messages', value: { metadata: { phone_number_id: '111' }, statuses: [{ id: 'wamid.0', status: 'read' }] } },
    value([{ id: 'wamid.9', from: '212600000002', type: 'text', text: { body: 'other number' } }], '999'),
  ] }] };
  const got = a.parseInbound(body);
  assert.deepStrictEqual(got.map((m) => [m.messageId, m.from, m.text]), [['wamid.1', '+212600000001', 'Bonjour'], ['wamid.2', '+212600000001', 'ma cin'], ['wamid.3', '+212600000001', 'oui']]);
  assert.deepStrictEqual(got[1].attachments, [{ mimeType: 'image/jpeg', filename: null, ref: { mediaId: '555' } }]);
  assert.deepStrictEqual(a.parseInbound({ object: 'page' }), []);
});

test('Cloud API: sending (text, document, template), the window error, media download with size limit', async () => {
  const calls = [];
  const a = cloud(async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/messages')) return { ok: true, json: async () => ({ messages: [{ id: 'wamid.x' }] }) };
    if (url.endsWith('/555')) return { ok: true, json: async () => ({ url: 'https://lookaside.example/media?mid=555x', file_size: 10 }) };
    return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  });
  await a.sendText('+212600000001', 'Salut');
  assert.strictEqual(calls[0].url, 'https://graph.facebook.com/v21.0/111/messages');
  assert.strictEqual(calls[0].init.headers.authorization, 'Bearer TOKEN');
  assert.deepStrictEqual(JSON.parse(calls[0].init.body), { messaging_product: 'whatsapp', recipient_type: 'individual', to: '212600000001', type: 'text', text: { body: 'Salut', preview_url: true } });
  await a.sendDocument('+212600000001', { url: 'https://s/p.pdf', filename: 'POL.pdf', caption: 'Votre contrat' });
  assert.deepStrictEqual(JSON.parse(calls[1].init.body).document, { link: 'https://s/p.pdf', filename: 'POL.pdf', caption: 'Votre contrat' });
  await a.sendTemplate('+212600000001', { name: 'reprise_conversation', language: 'fr' });
  assert.deepStrictEqual(JSON.parse(calls[2].init.body).template, { name: 'reprise_conversation', language: { code: 'fr' } });
  assert.deepStrictEqual([...await a.downloadMedia({ ref: { mediaId: '555' } })], [1, 2, 3]);
  assert.strictEqual(calls[4].init.headers.authorization, 'Bearer TOKEN');

  const closed = cloud(async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 131047, message: 'Re-engagement message' } }) }));
  const err = await closed.sendText('+1', 'x').catch((e) => e);
  assert.strictEqual(err.windowClosed, true);
  const big = cloud(async (url) => (url.endsWith('/7') ? { ok: true, json: async () => ({ url: 'https://l/7', file_size: 50 * 1024 * 1024 }) } : { ok: true }));
  await assert.rejects(big.downloadMedia({ ref: { mediaId: '7' } }), /too large/);
  await assert.rejects(cloud().downloadMedia({ ref: { mediaId: '../x' } }), /bad media id/);
});

// ---------- linking a WaSender number by QR code ----------

const { createWaSenderAccount } = require('../src/modules/whatsapp');

test('QR linking: account token once, session created with our webhook, QR shown, keys stored when the phone is linked', async () => {
  const env = makeEnv({ tenants: { 'acme-insure': { tenant: { id: 'acme-insure', name: 'Acme', demo: false, status: 'active' }, config: require('../config/tenants/demo-insurer/motor.json') } } });
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  const call = (data) => env.app.handleWhatsApp({ auth: plat, data: { tenantId: 'acme-insure', reason: 'connect Acme number', ...data } });

  assert.strictEqual(await code(call({ action: 'startLink', displayNumber: '+212611111111' })), 'WHATSAPP_ACCOUNT_MISSING');
  assert.strictEqual(await code(call({ action: 'saveAccountToken', token: 'short' })), 'WHATSAPP_INVALID');
  const v0 = await call({ action: 'saveAccountToken', token: 'wasender-personal-token-0001' });
  assert.deepStrictEqual(v0.linking.wasender, { accountConfigured: true, accountHint: '…0001' });
  assert.doesNotMatch(JSON.stringify(v0), /personal-token/);
  assert.strictEqual(await code(call({ action: 'startLink', displayNumber: '0611' })), 'WHATSAPP_BAD_NUMBER');

  // start: the session is created for us with our webhook, and a QR code comes back
  const start = await call({ action: 'startLink', displayNumber: '+212611111111' });
  assert.strictEqual(start.status, 'need_scan');
  assert.match(start.qrCode, /^2@qr-/);
  const [, options] = env.waSenderAccount.calls.find((c) => c[0] === 'create');
  assert.strictEqual(options.webhook_url, 'https://example.test/api/whatsapp/acme-insure');
  assert.deepStrictEqual(options.webhook_events, ['messages.received', 'session.status']);
  assert.deepStrictEqual([options.phone_number, options.account_protection, options.log_messages, options.ignore_groups], ['+212611111111', true, false, true]);
  assert.strictEqual(start.view.enabled, false);          // not on before the phone is linked
  assert.strictEqual(start.view.credentialHints.apiKey, '…cdef'); // the session's own keys, never shown

  // polling: still waiting, a fresh QR code
  const waiting = await call({ action: 'linkStatus' });
  assert.deepStrictEqual([waiting.status, !!waiting.qrCode], ['need_scan', true]);

  // the phone scans: the channel turns on, and messages flow with the session's secret
  env.waSenderAccount.scan(1);
  const done = await call({ action: 'linkStatus' });
  assert.deepStrictEqual([done.status, done.view.enabled, done.view.linked, done.view.connection], ['connected', true, true, 'connected']);
  const keys = (await env.whatsappSettings.get('acme-insure')).credentials; // the session's own keys, as WaSender returned them
  assert.deepStrictEqual(keys, { apiKey: 'sess-key-1-abcdef', webhookSecret: 'hook-secret-1-abcd' });
  // (here a stand-in replaces the WaSender adapter: it accepts the test secret)
  assert.strictEqual((await env.app.handleWhatsAppWebhook({ tenantId: 'acme-insure', headers: { 'x-webhook-signature': WH_SECRET }, body: { messages: [{ messageId: 'w1', from: '+212600000555', text: 'Bonjour' }] } })).status, 200);

  // a second start reuses the session (no second one at WaSender)
  await call({ action: 'startLink', displayNumber: '+212611111111' });
  assert.strictEqual(env.waSenderAccount.calls.filter((c) => c[0] === 'create').length, 1);
  // a manual edit keeps the link
  const edited = await call({ action: 'configure', settings: { provider: 'wasender', enabled: true, displayNumber: '+212611111112' } });
  assert.strictEqual(edited.linked, true);

  // unlink: logged out at WaSender, channel off
  const off = await call({ action: 'unlink' });
  assert.deepStrictEqual([off.enabled, off.connection], [false, 'disconnected']);
});

test('QR linking: WaSender errors are reported (no subscription, session limit)', async () => {
  const env = makeEnv();
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  const call = (data) => env.app.handleWhatsApp({ auth: plat, data: { tenantId: TENANT, reason: 'connect the number', ...data } });
  await call({ action: 'saveAccountToken', token: 'wasender-personal-token-0001' });
  env.waSenderAccount.failNext = 'You have reached your WhatsApp session limit.';
  const err = await call({ action: 'startLink', displayNumber: '+212611111111' }).catch((e) => e);
  assert.deepStrictEqual([err.message, err.details.providerError], ['WHATSAPP_PROVIDER_ERROR', 'You have reached your WhatsApp session limit.']);
  assert.strictEqual(await code(call({ action: 'linkStatus' })), 'WHATSAPP_NOT_LINKED');
});

test('WaSender session.status events update the connection shown to staff', async () => {
  const env = makeEnv();
  env.channel.parseStatus = (body) => (body.event === 'session.status' ? body.data.status : null);
  const res = await env.app.handleWhatsAppWebhook({ tenantId: TENANT, headers: { 'x-webhook-signature': WH_SECRET }, body: { event: 'session.status', data: { status: 'logged_out' } } });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await env.whatsappSettings.get(TENANT)).connection, 'logged_out');
});

test('WaSender account API: endpoints, Bearer token, errors with WaSender\'s message', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([init.method, url.replace('https://www.wasenderapi.com/api', ''), init.body ? JSON.parse(init.body) : null, init.headers.authorization]);
    if (url.endsWith('/connect')) return { ok: true, status: 200, json: async () => ({ success: true, data: { status: 'NEED_SCAN', qrCode: '2@abc' } }) };
    if (url.endsWith('/qrcode')) return { ok: true, status: 200, json: async () => ({ success: true, data: { qrCode: '2@def' } }) };
    return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 7, status: 'connected', api_key: 'k', webhook_secret: 's', phone_number: '+1' } }) };
  };
  const acc = createWaSenderAccount({ token: 'PAT', fetchImpl });
  assert.deepStrictEqual(await acc.createSession({ name: 'x' }), { id: 7, status: 'connected', apiKey: 'k', webhookSecret: 's', phoneNumber: '+1' });
  assert.deepStrictEqual(await acc.connect(7), { status: 'need_scan', qrCode: '2@abc' });
  assert.strictEqual(await acc.getQrCode(7), '2@def');
  await acc.getSession(7); await acc.updateSession(7, { webhook_url: 'u' }); await acc.disconnect(7);
  assert.deepStrictEqual(calls.map((c) => `${c[0]} ${c[1]}`), ['POST /whatsapp-sessions', 'POST /whatsapp-sessions/7/connect', 'GET /whatsapp-sessions/7/qrcode', 'GET /whatsapp-sessions/7', 'PUT /whatsapp-sessions/7', 'POST /whatsapp-sessions/7/disconnect']);
  assert.ok(calls.every((c) => c[3] === 'Bearer PAT'));
  await assert.rejects(acc.getSession('../x'), /bad WaSender session id/);

  const denied = createWaSenderAccount({ token: 'PAT', fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ success: false, error: 'You need to have an active subscription to connect a WhatsApp session.' }) }) });
  const err = await denied.connect(7).catch((e) => e);
  assert.match(err.providerError, /active subscription/);
});

test('the insurer\'s admin reconnects their own number by QR code, without the platform team; nothing else', async () => {
  const env = makeEnv();
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  env.seedMember(TENANT, 'admin-1', 'tenant_admin');
  const admin = env.user('admin-1');
  const as = (auth, data) => env.app.handleWhatsApp({ auth, data: { tenantId: TENANT, ...data } });

  // the platform team set the number up once
  await as(plat, { action: 'saveAccountToken', token: 'wasender-personal-token-0001', reason: 'platform account' });
  await as(plat, { action: 'startLink', displayNumber: '+212611111111', reason: 'connect the number' });
  env.waSenderAccount.scan(1);
  await as(plat, { action: 'linkStatus', reason: 'connect the number' });

  // later the phone logs out
  env.waSenderAccount.sessions.get(1).status = 'logged_out';
  await env.whatsappSettings.saveConnection(TENANT, 'logged_out');

  // the admin sees it, without keys or webhook details, and without giving a reason
  const status = await as(admin, { action: 'status' });
  assert.deepStrictEqual([status.connection, status.canReconnect, status.displayNumber], ['logged_out', true, '+212611111111']);
  assert.ok(!('credentialHints' in status) && !('webhookUrl' in status));

  // reconnect: a new QR code for the same session; once scanned, the channel is back
  const r = await as(admin, { action: 'reconnect' });
  assert.deepStrictEqual([r.status, !!r.qrCode], ['need_scan', true]);
  assert.strictEqual(env.waSenderAccount.calls.filter((c) => c[0] === 'create').length, 1, 'no new session');
  env.waSenderAccount.scan(1);
  const back = await as(admin, { action: 'linkStatus' });
  assert.deepStrictEqual([back.status, back.view.connection, back.view.enabled], ['connected', 'connected', true]);
  assert.ok(!('credentialHints' in back.view));
  assert.ok(env.whatsappSettings.events.some((e) => e.role === 'tenant_admin' && e.by === 'admin-1'), 'audited as the admin');
  assert.deepStrictEqual(await as(admin, { action: 'sendTest', to: '+212600000123' }), { ok: true });

  // setup stays with the platform team
  for (const data of [{ action: 'get' }, { action: 'configure', settings: { provider: 'wasender' } }, { action: 'startLink', displayNumber: '+212699999999' },
    { action: 'saveAccountToken', token: 'x'.repeat(20) }, { action: 'unlink' }, { action: 'setEnabled', enabled: false }]) {
    assert.strictEqual(await code(as(admin, { ...data, reason: 'trying it' })), 'FORBIDDEN', data.action);
  }
  // and other roles see nothing
  assert.strictEqual(await code(as(env.underwriter(), { action: 'status' })), 'FORBIDDEN');
});

test('reconnect needs a number linked by QR code', async () => {
  const env = makeEnv();
  env.seedMember(TENANT, 'admin-1', 'tenant_admin');
  assert.strictEqual(await code(env.app.handleWhatsApp({ auth: env.user('admin-1'), data: { tenantId: TENANT, action: 'reconnect' } })), 'WHATSAPP_NOT_LINKED');
  assert.strictEqual((await env.app.handleWhatsApp({ auth: env.user('admin-1'), data: { tenantId: TENANT, action: 'status' } })).canReconnect, false);
});

// ---------- bundling and rate limits ----------

const { toSends, failurePatch, MAX_ATTEMPTS: MAX } = require('../src/modules/whatsapp/domain/delivery');

test('bundled replies never repeat a paragraph (the screenshot case: the same question re-asked while replies waited)', () => {
  const e = (id, text) => ({ id, kind: 'text', caseId: 'c1', to: '+212600000001', text });
  const sends = toSends([
    e('1', 'Désolé, je n’ai pas compris votre réponse.\n\nQuel âge avez-vous ?'),
    e('2', 'Désolé, je n’ai pas compris votre réponse.\n\nQuel âge avez-vous ?'),
    e('3', 'Depuis combien d’années avez-vous votre permis ? (0 si moins d’un an)'),
  ]);
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(sends[0].entries.length, 3, 'every entry is marked sent');
  assert.strictEqual(sends[0].text, 'Désolé, je n’ai pas compris votre réponse.\n\nQuel âge avez-vous ?\n\nDepuis combien d’années avez-vous votre permis ? (0 si moins d’un an)');
});

test('waiting for a provider rate limit is not a failed attempt: no false "undeliverable" alert', () => {
  const now = new Date('2026-11-29T10:00:00Z');
  const limited = failurePatch({ attempts: MAX - 1 }, Object.assign(new Error('WaSender rate limit: retry in 60 s'), { retryAfterSeconds: 60 }), now);
  assert.deepStrictEqual([limited.attempts, limited.status, limited.nextAttemptAt], [undefined, undefined, '2026-11-29T10:01:00.000Z']);
  const real = failurePatch({ attempts: MAX - 1 }, new Error('HTTP 500'), now);
  assert.deepStrictEqual([real.status, real.alertPending], ['failed', true]);
});

test('a trial-plan rate limit delays the reply to the next delivery run instead of failing it', async () => {
  const env = makeEnv();
  let n = 0;
  const send = env.channel.sendText;
  env.channel.sendText = async (to, text) => { if (n++ === 0) throw Object.assign(new Error('WaSender rate limit: retry in 60 s'), { retryAfterSeconds: 60 }); return send(to, text); };
  await env.say('Bonjour');
  assert.strictEqual(env.channel.sent.length, 0);
  const waiting = env.db.list('outbox').filter((o) => o.status === 'pending');
  assert.ok(waiting.length > 0 && waiting.every((o) => o.attempts === 0 && o.rateLimited));
  env.clock.now = new Date(env.clock.now.getTime() + 61 * 1000);
  await env.app.retryOutbox();
  assert.strictEqual(env.channel.sent.length, 1);
  assert.match(env.channel.texts()[0], /^Bonjour !/);
});
