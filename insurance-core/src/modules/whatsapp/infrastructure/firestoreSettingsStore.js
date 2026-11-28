'use strict';

const { stripUndefined } = require('../../../shared/firestore');
const { hintsOf } = require('../domain/settings');

/**
 * tenants/{t}/channels/whatsapp   settings + encrypted keys (no client access: firestore.rules has no match)
 * tenants/{t}/adminEvents/{id}    audit of every change (who, role, reason; never a key)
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
  };
}

module.exports = { createFirestoreSettingsStore, createMemorySettingsStore };
