'use strict';

const { FieldValue } = (() => { try { return require('firebase-admin/firestore'); } catch { return {}; } })();

/** profiles/{uid}: no client access (firestore.rules has no match); read and written by the callable only. */
function createFirestoreProfileStore(db) {
  const ref = (uid) => db.doc(`profiles/${uid}`);
  return {
    async get(uid) { const s = await ref(uid).get(); return s.exists ? s.data() : null; },
    async getMany(uids) {
      const out = {};
      for (const uid of uids) { const s = await ref(uid).get(); if (s.exists) out[uid] = s.data(); }
      return out;
    },
    async save(uid, patch, at) {
      const doc = { updatedAt: at };
      for (const [k, v] of Object.entries(patch)) doc[k] = v === null ? (FieldValue ? FieldValue.delete() : null) : v;
      await ref(uid).set(doc, { merge: true });
    },
  };
}

function createMemoryProfileStore() {
  const docs = new Map();
  return {
    docs,
    async get(uid) { return docs.has(uid) ? { ...docs.get(uid) } : null; },
    async getMany(uids) { const out = {}; for (const u of uids) if (docs.has(u)) out[u] = { ...docs.get(u) }; return out; },
    async save(uid, patch, at) {
      const d = { ...(docs.get(uid) || {}), updatedAt: at };
      for (const [k, v] of Object.entries(patch)) { if (v === null) delete d[k]; else d[k] = v; }
      docs.set(uid, d);
    },
  };
}

/** The sign-in account's display name (Firebase Auth), so the app shows it everywhere. */
function createFirebaseNameSync(authAdmin) {
  return { setDisplayName: (uid, name) => authAdmin.updateUser(uid, { displayName: name || null }) };
}

const nodeCodec = { decodeBase64: (b64) => Buffer.from(b64, 'base64') };

module.exports = { createFirestoreProfileStore, createMemoryProfileStore, createFirebaseNameSync, nodeCodec };
