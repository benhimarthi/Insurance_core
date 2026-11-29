import test from 'node:test';
import assert from 'node:assert';
import { createPlatformReads, readsViaPlatform } from '../src/platformReads.js';

const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), m }; };

test('the reason is asked once per insurer per session, and only valid reasons are kept', async () => {
  const asked = [];
  let answer = 'ok';
  const reads = createPlatformReads({ ask: async (a) => { asked.push(a); return answer; }, getUid: () => 'plat', storage: memoryStorage() });
  assert.strictEqual(reads.has('acme'), false);
  assert.strictEqual(await reads.reasonFor('acme'), null, 'too short: refused');
  answer = '  Ticket support 142 ';
  assert.strictEqual(await reads.reasonFor('acme'), 'Ticket support 142');
  assert.strictEqual(await reads.reasonFor('acme'), 'Ticket support 142');
  assert.strictEqual(asked.length, 2, 'not asked again once given');
  assert.strictEqual(reads.has('acme'), true);
  assert.strictEqual(reads.has('other'), false, 'per insurer');
  answer = null;
  assert.strictEqual(await reads.reasonFor('other'), null, 'cancelled');
});

test('kept across a reload of the tab, never for another account', async () => {
  const storage = memoryStorage();
  let uid = 'plat';
  const first = createPlatformReads({ ask: async () => 'Audit trimestriel', getUid: () => uid, storage });
  await first.reasonFor('acme');
  const reloaded = createPlatformReads({ ask: async () => assert.fail('asked again'), getUid: () => uid, storage });
  assert.strictEqual(await reloaded.reasonFor('acme'), 'Audit trimestriel');
  uid = 'someone-else';
  assert.strictEqual(reloaded.has('acme'), false);
  const broken = createPlatformReads({ ask: async () => 'Audit trimestriel', storage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } });
  assert.strictEqual(await broken.reasonFor('acme'), 'Audit trimestriel', 'storage blocked: memory still works');
});

test('which reads go through the platform role', () => {
  assert.strictEqual(readsViaPlatform({ access: 'platform', platformOnly: [] }, 'config:read'), true);
  assert.strictEqual(readsViaPlatform({ access: 'member', platformOnly: ['members:read', 'tenants:manage'] }, 'members:read'), true);
  assert.strictEqual(readsViaPlatform({ access: 'member', platformOnly: ['members:read'] }, 'config:read'), false, 'own role: no reason');
  assert.strictEqual(readsViaPlatform(null, 'members:read'), false);
});
