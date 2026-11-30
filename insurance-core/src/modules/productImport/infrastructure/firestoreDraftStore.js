'use strict';

/**
 * tenants/{t}/productImports/{id}: the drafts (no client access: firestore.rules denies by default; read
 * and written by the callable only). The draft rules are kept as JSON text: an imported draft may not
 * be valid yet, and may hold shapes Firestore refuses (lists inside lists) until someone fixes them.
 */
const toDoc = (d) => { const { config, ...rest } = d; return { ...rest, configJson: JSON.stringify(config === undefined ? null : config) }; };
const fromDoc = (x) => { if (!x) return null; const { configJson, ...rest } = x; return { ...rest, config: configJson ? JSON.parse(configJson) : null }; };

function createFirestoreDraftStore(db) {
  const col = (t) => db.collection(`tenants/${t}/productImports`);
  const ref = (t, id) => db.doc(`tenants/${t}/productImports/${id}`);
  return {
    async create(t, draft) { await ref(t, draft.id).set(toDoc(draft)); },
    async get(t, id) { const s = await ref(t, id).get(); return s.exists ? fromDoc(s.data()) : null; },
    async list(t, limit) {
      const snap = await col(t).orderBy('createdAt', 'desc').limit(limit).get();
      return snap.docs.map((s) => fromDoc(s.data()));
    },
    mutate(t, id, fn) {
      return db.runTransaction(async (tx) => {
        const s = await tx.get(ref(t, id));
        const next = fn(s.exists ? fromDoc(s.data()) : null);
        tx.set(ref(t, id), toDoc(next));
        return next;
      });
    },
  };
}

function createMemoryDraftStore() {
  const docs = new Map();
  const key = (t, id) => `${t}/${id}`;
  const copy = (v) => (v ? JSON.parse(JSON.stringify(v)) : null);
  return {
    docs,
    async create(t, d) { docs.set(key(t, d.id), copy(d)); },
    async get(t, id) { return copy(docs.get(key(t, id))); },
    async list(t, limit) {
      return [...docs.entries()].filter(([k]) => k.startsWith(`${t}/`)).map(([, d]) => copy(d))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit);
    },
    async mutate(t, id, fn) { const next = fn(copy(docs.get(key(t, id)))); docs.set(key(t, id), copy(next)); return copy(next); },
  };
}

module.exports = { createFirestoreDraftStore, createMemoryDraftStore };
