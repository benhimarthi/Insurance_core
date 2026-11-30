'use strict';

const fs = require('fs');
const path = require('path');
const { TENANT_ID_RE } = require('../../../shared/ids');
const { LINES } = require('../../../shared/product');

/**
 * Loads a tenant (insurer or demo) and the rules of each product it sells, for the chat, payment and policy code.
 *   Firestore:  tenants/{id}                   { name, status, demo }
 *               tenants/{id}/configs/{line}    the rules of one product (motor, home): tariff, documents, policy
 *               tenantSecrets/{id}             { webchatKey }  (no client access)
 * Fallback for local demos: config/tenants/{id}/{line}.json (tenant treated as demo).
 * Returns { tenant, configs: { motor?, home? }, config } where `config` is the first product (motor when sold),
 * for code that needs any of them (insurer name, branding); code working on a case uses configFor(loaded, case.line).
 * Cached for 60 s so config edits apply quickly without a read on every message.
 */
const withDefault = (loaded) => ({ ...loaded, config: loaded.configs.motor || Object.values(loaded.configs)[0] });

function createTenantLoader({ db, localDir, ttlMs = 60000, now = () => Date.now() }) {
  const cache = new Map();

  async function fromFirestore(tenantId) {
    if (!db) return null;
    const [t, secrets, ...cfgs] = await Promise.all([
      db.doc(`tenants/${tenantId}`).get(),
      db.doc(`tenantSecrets/${tenantId}`).get(),
      ...LINES.map((line) => db.doc(`tenants/${tenantId}/configs/${line}`).get()),
    ]);
    const configs = {};
    cfgs.forEach((cfg, i) => { if (cfg.exists) configs[LINES[i]] = { line: LINES[i], ...cfg.data() }; });
    if (!t.exists || !Object.keys(configs).length) return null;
    const tenant = { id: tenantId, status: 'active', demo: false, ...t.data(), webchatKey: secrets.exists ? secrets.data().webchatKey : null };
    return withDefault({ tenant, configs });
  }

  function fromLocal(tenantId) {
    if (!localDir) return null;
    const configs = {};
    for (const line of LINES) {
      const file = path.join(localDir, tenantId, `${line}.json`);
      if (fs.existsSync(file)) configs[line] = { line, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    }
    const first = Object.values(configs)[0];
    if (!first) return null;
    return withDefault({ tenant: { id: tenantId, name: (first.branding && first.branding.insurerName) || tenantId, status: 'active', demo: true, webchatKey: null }, configs });
  }

  return async function loadTenant(tenantId) {
    if (!TENANT_ID_RE.test(tenantId || '')) return null; // also blocks path traversal in the local loader
    const hit = cache.get(tenantId);
    if (hit && hit.expires > now()) return hit.value;
    const value = (await fromFirestore(tenantId)) || fromLocal(tenantId);
    if (value && value.tenant.status !== 'active') return null;
    cache.set(tenantId, { value, expires: now() + ttlMs });
    return value;
  };
}

module.exports = { createTenantLoader };
