import test from 'node:test';
import assert from 'node:assert';
import { createWhatsAppApi } from '../src/whatsappApi.js';

function setup(ctx) {
  const calls = []; let asked = 0;
  const api = createWhatsAppApi({ call: async (name, data) => { calls.push(data); return {}; }, askReason: async () => { asked += 1; return 'Ticket support 142'; }, getContext: () => ctx });
  return { api, calls, asked: () => asked };
}

test('an insurer admin who is also platform staff: the connection banner asks no reason (their admin role allows it)', async () => {
  const s = setup({ tenantId: 'acme', access: 'member', platformOnly: ['tenants:manage', 'config:write'] });
  await s.api.status('acme'); await s.api.linkStatus('acme'); await s.api.reconnect('acme');
  assert.strictEqual(s.asked(), 0);
  assert.ok(s.calls.every((c) => c.reason === undefined));
  await s.api.get('acme'); // the full settings are platform-only for them: reason, once
  await s.api.get('acme');
  assert.strictEqual(s.asked(), 1);
});

test('pure platform access: every read carries the reason, asked once', async () => {
  const s = setup({ tenantId: 'acme', access: 'platform', platformOnly: [] });
  await s.api.status('acme'); await s.api.get('acme');
  assert.strictEqual(s.asked(), 1);
  assert.ok(s.calls.every((c) => c.reason === 'Ticket support 142'));
});
