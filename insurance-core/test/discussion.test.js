'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { FakeFirestore } = require('./fakeFirestore');
const { createAuthModule } = require('../src/modules/auth');
const { createDiscussionModule, createMemoryDiscussionStore, validateComment, mentionEmail } = require('../src/modules/discussion');
const { createMemoryStorage } = require('../src/adapters/storage');

const T = 'acme-insure';
const CASE = 'case123456';
const b64 = (s) => Buffer.from(s).toString('base64');
const PDF = { name: 'expertise garage.pdf', type: 'application/pdf', data: b64('%PDF-1.4 rapport') };
const PNG = { name: '../photo.png', type: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64') };
const dec = (s) => Buffer.from(s, 'base64');
const code = (p) => p.then(() => assert.fail('should have thrown'), (e) => `${e.code}:${e.message}`);

function setup({ mailFails = false } = {}) {
  const db = new FakeFirestore();
  const now = () => new Date('2026-11-30T10:00:00Z');
  const auth = createAuthModule({ db, now });
  const user = (uid, extra = {}) => ({ uid, token: { email: `${uid}@acme.example`, email_verified: true, firebase: { sign_in_second_factor: 'totp' }, ...extra } });
  const seed = (uid, role, status = 'active') => {
    db.docs.set(`tenants/${T}/members/${uid}`, { uid, email: `${uid}@acme.example`, role, status });
    db.docs.set(`userTenants/${uid}/memberships/${T}`, { tenantId: T, role, status });
    return user(uid);
  };
  const events = [];
  const mails = [];
  const files = createMemoryStorage({ now });
  let n = 0;
  const discussion = createDiscussionModule({
    authorize: ({ caller, ...rest }) => auth.authorize({ auth: caller, ...rest }),
    cases: { exists: async (t, c) => t === T && c === CASE },
    history: { append: async (t, c, e) => { events.push({ t, c, e }); } },
    store: createMemoryDiscussionStore(),
    files,
    directory: { people: async (t) => (await auth.caseReaders(t)).map((p) => ({ ...p, name: p.uid === 'sara' ? 'Sara Idrissi' : null })) },
    mailer: { send: async (m) => { if (mailFails) throw new Error('403 testing domain'); mails.push(m); return { id: 'x' }; } },
    links: { caseUrl: (t, c) => `https://app.example/#case=${t}/${c}`, insurerName: async () => 'Acme Assurance' },
    now, newId: () => `m${++n}`, logger: { error: () => {} },
  });
  const env = {
    discussion, events, mails, files,
    sara: seed('sara', 'underwriter'), boss: seed('boss', 'underwriting_manager'), admin: seed('admin', 'tenant_admin'),
    auditor: seed('audit', 'auditor'), gone: seed('gone', 'underwriter', 'disabled'),
    platform: user('plat', { platformRole: 'platform_admin' }),
  };
  env.call = (who, data) => discussion.handle({ auth: who, data: { tenantId: T, caseId: CASE, ...data } });
  return env;
}

test('a message: text, mentions and files; it lands in the case history; mentioned colleagues get an e-mail without the text', async () => {
  const env = setup();
  const out = await env.call(env.sara, { action: 'post', text: '@boss le rapport du garage contredit la déclaration, ton avis ?', mentions: ['boss', 'gone', 'stranger', 'sara'], files: [PDF, PNG] });
  assert.deepStrictEqual(out.comment.mentions, ['boss', 'sara'], 'only colleagues who can read the case; a disabled member is not one');
  assert.deepStrictEqual(out.comment.files.map((f) => [f.name, f.type]), [['expertise garage.pdf', 'application/pdf'], ['photo.png', 'image/png']]);
  assert.strictEqual(out.comment.author.name, 'Sara Idrissi');
  assert.strictEqual(out.notified, 1, 'nobody is e-mailed about their own mention');
  assert.deepStrictEqual(env.files.paths().sort(), [`discussion/tenants/${T}/cases/${CASE}/m1-0.pdf`, `discussion/tenants/${T}/cases/${CASE}/m1-1.png`]);

  assert.strictEqual(env.events.length, 1);
  assert.deepStrictEqual(env.events[0].e.payload, { commentId: 'm1', role: 'underwriter', mentions: 2, files: 2 });
  assert.strictEqual(env.events[0].e.type, 'staff_comment');
  assert.ok(!JSON.stringify(env.events).includes('garage'), 'the history records the message, not its text');

  const [mail] = env.mails;
  assert.deepStrictEqual(mail.to, ['boss@acme.example']);
  assert.match(mail.subject, /Sara Idrissi vous a mentionné · dossier case1234 · Acme Assurance/);
  assert.match(mail.text, /https:\/\/app\.example\/#case=acme-insure\/case123456/);
  assert.ok(!mail.text.includes('garage') && !mail.html.includes('garage'), 'never the message itself');
  assert.strictEqual(mail.idempotencyKey, `mention-${T}-m1-boss`);

  const thread = await env.call(env.auditor, { action: 'list' });
  assert.strictEqual(thread.comments.length, 1, 'auditors read the discussion');
  assert.strictEqual(thread.comments[0].files[0].path, undefined, 'no storage path leaves the server');
  const link = await env.call(env.boss, { action: 'fileLink', commentId: 'm1', index: 0 });
  assert.match(link.url, /m1-0\.pdf$/);
  assert.strictEqual(link.name, 'expertise garage.pdf');
});

test('who may write: underwriters, managers and admins; not auditors, not the platform team (no case access)', async () => {
  const env = setup();
  assert.strictEqual(await code(env.call(env.auditor, { action: 'post', text: 'bonjour' })), 'permission-denied:FORBIDDEN');
  assert.strictEqual(await code(env.call(env.platform, { action: 'post', text: 'bonjour', reason: 'support ticket' })), 'permission-denied:FORBIDDEN');
  assert.strictEqual(await code(env.call(env.platform, { action: 'list', reason: 'support ticket' })), 'permission-denied:FORBIDDEN');
  for (const who of [env.admin, env.boss]) await env.call(who, { action: 'post', text: 'vu' });
  assert.strictEqual(await code(env.call(env.sara, { action: 'post', caseId: 'nope', text: 'x' })), 'not-found:CASE_NOT_FOUND');
  const people = await env.call(env.sara, { action: 'people' });
  assert.deepStrictEqual(people.people.map((p) => p.uid).sort(), ['admin', 'audit', 'boss', 'sara']);
});

test('an e-mail that fails never loses the message', async () => {
  const env = setup({ mailFails: true });
  const out = await env.call(env.sara, { action: 'post', text: 'urgent', mentions: ['boss'] });
  assert.strictEqual(out.notified, 0);
  assert.deepStrictEqual(out.notDelivered, ['boss']);
  assert.strictEqual((await env.call(env.boss, { action: 'list' })).comments.length, 1);
});

test('message rules: not empty, bounded, real files only', () => {
  assert.strictEqual(validateComment({ text: '  ' }, dec).issue, 'COMMENT_EMPTY');
  assert.strictEqual(validateComment({ text: 'x'.repeat(4001) }, dec).issue, 'COMMENT_TOO_LONG');
  assert.strictEqual(validateComment({ text: 'x', mentions: Array.from({ length: 11 }, (_, i) => `u${i}`) }, dec).issue, 'TOO_MANY_MENTIONS');
  assert.strictEqual(validateComment({ text: 'x', files: [PDF, PDF, PDF, PDF] }, dec).issue, 'TOO_MANY_FILES');
  assert.strictEqual(validateComment({ files: [{ name: 'a.pdf', type: 'application/pdf', data: b64('MZ executable') }] }, dec).issue, 'FILE_TYPE', 'the content must be what the type says');
  assert.strictEqual(validateComment({ files: [{ name: 'a.exe', type: 'application/x-msdownload', data: b64('MZ') }] }, dec).issue, 'FILE_TYPE');
  assert.strictEqual(validateComment({ files: [{ name: 'big.pdf', type: 'application/pdf', data: 'A'.repeat(8 * 1024 * 1024) }] }, dec).issue, 'FILE_TOO_LARGE');
  assert.strictEqual(validateComment({ files: [PDF] }, dec).ok, true, 'a file alone is a message');
  const en = mentionEmail({ author: { email: 'a@x' }, insurer: 'Acme <b>', caseId: 'abcdefghij', link: 'https://x/#case=a/b', lang: 'en' });
  assert.match(en.subject, /a@x mentioned you on case abcdefgh/);
  assert.ok(en.html.includes('Acme &lt;b&gt;'));
});
