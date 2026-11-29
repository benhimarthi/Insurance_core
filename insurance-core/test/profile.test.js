'use strict';

/** The profile module: optional fields, photo checks, who sees what. */
const test = require('node:test');
const assert = require('node:assert');
const { makeEnv, TENANT } = require('./serverHelpers');
const { validateProfilePatch, checkPhoto, MAX_PHOTO_BYTES } = require('../src/modules/profile');

const code = (p) => p.then(() => assert.fail('should have thrown'), (e) => e.message);
const decode = (b64) => Buffer.from(b64, 'base64');
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(200, 1)]).toString('base64')}`;
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(50, 2)]).toString('base64')}`;

function profileEnv() {
  const names = [];
  const env = makeEnv({ profile: { nameSync: { setDisplayName: async (uid, name) => { names.push([uid, name]); } } } });
  env.names = names;
  env.seedMember(TENANT, 'admin-1', 'tenant_admin');
  env.seedMember('other-insurer', 'stranger', 'underwriter');
  env.call = (auth, data) => env.app.handleProfile({ auth, data });
  return env;
}

test('profile: nothing is required; fields are trimmed, limited, cleared with an empty value', async () => {
  const env = profileEnv();
  const me = env.underwriter();
  const empty = await env.call(me, { action: 'me' });
  assert.deepStrictEqual([empty.email, empty.displayName, empty.photo, empty.phone], ['uw-1@insurer.example', null, null, null]);

  const v = await env.call(me, { action: 'update', changes: { displayName: '  Amine   Benali ', jobTitle: 'Souscripteur senior', phone: '+212 6 12 34 56 78', city: 'Rabat', language: 'fr' } });
  assert.deepStrictEqual([v.displayName, v.jobTitle, v.phone, v.city, v.language, v.addressLine], ['Amine Benali', 'Souscripteur senior', '+212 6 12 34 56 78', 'Rabat', 'fr', null]);
  assert.deepStrictEqual(env.names, [['uw-1', 'Amine Benali']], 'the sign-in account shows the name');

  const cleared = await env.call(me, { action: 'update', changes: { phone: '', city: null } });
  assert.deepStrictEqual([cleared.phone, cleared.city, cleared.displayName], [null, null, 'Amine Benali'], 'only what is sent changes');

  const bad = await env.call(me, { action: 'update', changes: { phone: 'call me', language: 'de', nickname: 'x', jobTitle: 'x'.repeat(81), city: '<b>Rabat</b>' } }).catch((e) => e);
  assert.strictEqual(bad.message, 'PROFILE_INVALID');
  assert.deepStrictEqual(bad.details.errors.map((e) => e.path).sort(), ['city', 'jobTitle', 'language', 'nickname', 'phone']);
});

test('profile: photo checked by its real content and size; removable', async () => {
  const env = profileEnv();
  const me = env.underwriter();
  assert.strictEqual((await env.call(me, { action: 'setPhoto', photo: JPEG })).photo, JPEG);
  assert.strictEqual((await env.call(me, { action: 'setPhoto', photo: PNG })).photo, PNG);
  const fakeJpeg = `data:image/jpeg;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`;
  assert.strictEqual(await code(env.call(me, { action: 'setPhoto', photo: fakeJpeg })), 'PHOTO_INVALID');
  assert.strictEqual(await code(env.call(me, { action: 'setPhoto', photo: 'data:image/svg+xml;base64,PHN2Zz4=' })), 'PHOTO_TYPE');
  assert.strictEqual(await code(env.call(me, { action: 'setPhoto', photo: 'https://evil.example/x.jpg' })), 'PHOTO_TYPE');
  const huge = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF]), Buffer.alloc(MAX_PHOTO_BYTES + 10)]).toString('base64')}`;
  assert.strictEqual(await code(env.call(me, { action: 'setPhoto', photo: huge })), 'PHOTO_TOO_LARGE');
  assert.strictEqual((await env.call(me, { action: 'setPhoto', photo: null })).photo, null);
  assert.deepStrictEqual(checkPhoto(JPEG, decode).ok, true);
});

test('profile: colleagues see photo, name and job title only, and only people of their own insurer', async () => {
  const env = profileEnv();
  await env.call(env.underwriter(), { action: 'update', changes: { displayName: 'Amine Benali', jobTitle: 'Souscripteur', phone: '+212612345678', addressLine: '1 rue X' } });
  await env.call(env.underwriter(), { action: 'setPhoto', photo: JPEG });
  await env.call(env.user('stranger'), { action: 'update', changes: { displayName: 'Hors assureur' } });

  const r = await env.call(env.user('admin-1'), { action: 'colleagues', tenantId: TENANT, uids: ['uw-1', 'admin-1', 'stranger', 'nobody'] });
  assert.deepStrictEqual(r.profiles.map((p) => p.uid), ['uw-1', 'admin-1'], 'never someone outside this insurer');
  assert.deepStrictEqual(r.profiles[0], { uid: 'uw-1', photo: JPEG, displayName: 'Amine Benali', jobTitle: 'Souscripteur' });
  assert.ok(!JSON.stringify(r).includes('+212612345678') && !JSON.stringify(r).includes('rue X'), 'phone and address stay private');

  // the member list's permission is needed (an underwriter cannot list colleagues)
  assert.strictEqual(await code(env.call(env.underwriter(), { action: 'colleagues', tenantId: TENANT, uids: ['admin-1'] })), 'FORBIDDEN');
  // platform staff: with a reason, like the member list
  const plat = env.user('plat', { platformRole: 'platform_admin' });
  assert.strictEqual(await code(env.call(plat, { action: 'colleagues', tenantId: TENANT, uids: ['uw-1'] })), 'REASON_REQUIRED');
  assert.strictEqual((await env.call(plat, { action: 'colleagues', tenantId: TENANT, uids: ['uw-1'], reason: 'Ticket support 142' })).profiles.length, 1);
});

test('profile: signed-in, verified accounts only; one person cannot change another\'s profile', async () => {
  const env = profileEnv();
  assert.strictEqual(await code(env.call(null, { action: 'me' })), 'Sign in first.');
  assert.strictEqual(await code(env.call(env.user('x', { email_verified: false }), { action: 'me' })), 'EMAIL_NOT_VERIFIED');
  await env.call(env.user('a'), { action: 'update', changes: { displayName: 'A', uid: 'b' } }).catch(() => {});
  assert.strictEqual((await env.call(env.user('b'), { action: 'me' })).displayName, null, 'the uid comes from the sign-in, never from the request');
  assert.deepStrictEqual(validateProfilePatch({ uid: 'b' }).errors, [{ path: 'uid', message: 'Unknown field.' }]);
});
