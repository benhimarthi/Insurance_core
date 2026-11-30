'use strict';

/**
 * tenants/{t}/cases/{c}/discussion/{id}: the internal messages of a case, never edited or deleted (part of
 * the case's record). No client access (firestore.rules denies by default): read through the callable.
 */
function createFirestoreDiscussionStore(db) {
  const col = (t, c) => db.collection(`tenants/${t}/cases/${c}/discussion`);
  return {
    async list(t, c, limit) { return (await col(t, c).orderBy('at', 'asc').limit(limit).get()).docs.map((d) => d.data()); },
    async get(t, c, id) { const s = await db.doc(`tenants/${t}/cases/${c}/discussion/${id}`).get(); return s.exists ? s.data() : null; },
    async add(t, c, comment) { await db.doc(`tenants/${t}/cases/${c}/discussion/${comment.id}`).set(comment); },
  };
}

function createMemoryDiscussionStore() {
  const docs = new Map();
  const copy = (v) => JSON.parse(JSON.stringify(v));
  return {
    docs,
    async list(t, c, limit) { return [...(docs.get(`${t}/${c}`) || [])].sort((a, b) => a.at.localeCompare(b.at)).slice(0, limit).map(copy); },
    async get(t, c, id) { const hit = (docs.get(`${t}/${c}`) || []).find((x) => x.id === id); return hit ? copy(hit) : null; },
    async add(t, c, comment) { const k = `${t}/${c}`; docs.set(k, [...(docs.get(k) || []), copy(comment)]); },
  };
}

module.exports = { createFirestoreDiscussionStore, createMemoryDiscussionStore };
