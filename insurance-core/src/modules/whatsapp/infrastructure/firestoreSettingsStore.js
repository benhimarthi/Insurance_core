'use strict';

const { stripUndefined } = require('../../../shared/firestore');
const { hintsOf } = require('../domain/settings');

/**
 * tenants/{t}/channels/whatsapp   settings + encrypted keys (no client access: firestore.rules has no match)
 * tenants/{t}/adminEvents/{id}    audit of every change (who, role, reason; never a key)
 * platformSettings/whatsapp_{p}   the platform's provider account token (WaSender), encrypted (no client access)
 * Reads are cached for a minute per instance: webhooks arrive in bursts.
 */
function createFirestoreSettingsStore({ db, cipher, now = () => new Date(), cacheMs = 60000 }) {
  const ref = (t) => db.doc(`tenants/${t}/channels/whatsapp`);
  const cache = new Map();

  function decode(tenantId, doc) {
    if (!doc) return null;
    const { credentialsEnc, ...rest } = doc;
    let credentials = {};
    try { credentials = credentialsEnc ? cipher.decrypt(credentialsEnc, tenantId) : {}; } catch { credentials = {}; } // wrong master key: unusable, not fatal
    return { ...rest, credentials };
  }

  return {
    async get(tenantId) {
      const hit = cache.get(tenantId);
      if (hit && hit.until > now().getTime()) return hit.value;
      const snap = await ref(tenantId).get();
      const value = decode(tenantId, snap.exists ? snap.data() : null);
      cache.set(tenantId, { value, until: now().getTime() + cacheMs });
      return value;
    },

    async save(tenantId, { settings, credentials, replaceCredentials, actor, role, reason }) {
      const snap = await ref(tenantId).get();
      const current = decode(tenantId, snap.exists ? snap.data() : null);
      const keys = { ...(replaceCredentials || !current ? {} : current.credentials), ...credentials };
      const at = now().toISOString();
      const doc = stripUndefined({
        ...settings,
        credentialsEnc: cipher.encrypt(keys, tenantId),
        hints: hintsOf(keys),
        updatedAt: at,
        updatedBy: actor.uid,
        updatedByEmail: actor.email,
      });
      await ref(tenantId).set(doc);
      await db.collection(`tenants/${tenantId}/adminEvents`).doc().set(stripUndefined({
        type: 'whatsapp_settings_changed', at, by: actor.uid, byEmail: actor.email, role, reason,
        provider: settings.provider, enabled: settings.enabled, keysChanged: Object.keys(credentials),
      }));
      cache.delete(tenantId);
    },

    /** Every insurer's settings, keys left encrypted (for the alerts: connection states). */
    async listAll() {
      const out = [];
      for (const t of (await db.collection('tenants').get()).docs) {
        const s = await ref(t.id).get();
        if (s.exists) { const { credentialsEnc: _k, ...rest } = s.data(); out.push({ tenantId: t.id, ...rest }); }
      }
      return out;
    },

    /** The session's live state from the provider (connected, need_scan, logged_out...). Not audited. */
    async saveConnection(tenantId, connection) {
      await ref(tenantId).set({ connection, connectionAt: now().toISOString() }, { merge: true });
      cache.delete(tenantId);
    },

    async getAccount(provider) {
      const snap = await db.doc(`platformSettings/whatsapp_${provider}`).get();
      if (!snap.exists) return null;
      const d = snap.data();
      try { return { token: cipher.decrypt(d.tokenEnc, `platform:${provider}`).token, hint: d.hint, updatedAt: d.updatedAt }; } catch { return { token: null, hint: d.hint, updatedAt: d.updatedAt }; }
    },

    async saveAccount(provider, { token, actor, reason, tenantId }) {
      const at = now().toISOString();
      await db.doc(`platformSettings/whatsapp_${provider}`).set({ tokenEnc: cipher.encrypt({ token }, `platform:${provider}`), hint: hintsOf({ token }).token, updatedAt: at, updatedBy: actor.uid });
      await db.collection(`tenants/${tenantId}/adminEvents`).doc().set(stripUndefined({ type: 'whatsapp_account_token_changed', provider, at, by: actor.uid, byEmail: actor.email, reason }));
    },
  };
}

/** For tests and local demos: same behaviour, in memory. */
function createMemorySettingsStore({ now = () => new Date() } = {}) {
  const docs = new Map();
  const events = [];
  return {
    events,
    async get(tenantId) { const d = docs.get(tenantId); return d ? JSON.parse(JSON.stringify(d)) : null; },
    async save(tenantId, { settings, credentials, replaceCredentials, actor, role, reason }) {
      const current = docs.get(tenantId);
      const keys = { ...(replaceCredentials || !current ? {} : current.credentials), ...credentials };
      docs.set(tenantId, { ...settings, credentials: keys, hints: hintsOf(keys), updatedAt: now().toISOString(), updatedBy: actor.uid, updatedByEmail: actor.email });
      events.push({ tenantId, by: actor.uid, role, reason, keysChanged: Object.keys(credentials) });
    },
    async listAll() { return [...docs.entries()].map(([tenantId, d]) => { const { credentials: _k, ...rest } = d; return { tenantId, ...rest }; }); },
    async saveConnection(tenantId, connection) { const d = docs.get(tenantId); if (d) Object.assign(d, { connection, connectionAt: now().toISOString() }); },
    accounts: new Map(),
    async getAccount(provider) { return this.accounts.get(provider) || null; },
    async saveAccount(provider, { token }) { this.accounts.set(provider, { token, hint: hintsOf({ token }).token, updatedAt: now().toISOString() }); },
  };
}

module.exports = { createFirestoreSettingsStore, createMemorySettingsStore };
