'use strict';

const crypto = require('crypto');
const { stripUndefined } = require('../../../shared/firestore');
const { hourKey } = require('../domain/rules');

/**
 * alerts/{key}                open lasting alerts (deleted when resolved)
 * platformSettings/alerts     { emails } the platform team's recipients (no client access)
 * alertCounters/{hour-shard}  error counts per hour, 10 shards (TTL on expireAt: 3 days)
 */
const safeId = (key) => key.replace(/[^A-Za-z0-9_-]/g, '_');
const SHARDS = 10;

function createFirestoreAlertStore({ db, now = () => new Date() }) {
  return {
    async listOpen() {
      const snap = await db.collection('alerts').get();
      return Object.fromEntries(snap.docs.map((d) => [d.data().key, d.data()]));
    },
    saveOpen: (key, alert) => db.doc(`alerts/${safeId(key)}`).set(stripUndefined({ ...alert, key })),
    close: (key) => db.doc(`alerts/${safeId(key)}`).delete(),
    async getSettings() { const s = await db.doc('platformSettings/alerts').get(); return s.exists ? s.data() : { emails: [] }; },
    async saveSettings(settings, actor) {
      await db.doc('platformSettings/alerts').set(stripUndefined({ ...settings, updatedAt: now().toISOString(), updatedBy: actor.uid, updatedByEmail: actor.email, reason: actor.reason }));
    },
  };
}

function createFirestoreErrorCounter({ db, now = () => new Date() }) {
  return {
    /** Fire and forget: counting must never break the code that logs. */
    record() {
      const d = now();
      const ref = db.doc(`alertCounters/errors-${hourKey(d)}-${crypto.randomInt(SHARDS)}`);
      db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        tx.set(ref, { hour: hourKey(d), count: (s.exists ? s.data().count || 0 : 0) + 1, expireAt: new Date(d.getTime() + 3 * 24 * 3600 * 1000) });
      }).catch(() => {});
    },
    /** Errors since `since`, counted per whole hour (the current and the previous hour buckets). */
    async countSince(since) {
      const hours = new Set([hourKey(since), hourKey(now())]);
      let total = 0;
      for (const h of hours) {
        for (let i = 0; i < SHARDS; i += 1) {
          const s = await db.doc(`alertCounters/errors-${h}-${i}`).get();
          if (s.exists) total += s.data().count || 0;
        }
      }
      return total;
    },
  };
}

/** Same, in memory: tests and local demos. */
function createMemoryAlertStore() {
  const open = new Map();
  let settings = { emails: [] };
  return {
    open, async listOpen() { return Object.fromEntries(open); },
    async saveOpen(key, alert) { open.set(key, { ...alert, key }); },
    async close(key) { open.delete(key); },
    async getSettings() { return settings; },
    async saveSettings(s, actor) { settings = { ...s, updatedByEmail: actor.email }; },
  };
}
function createMemoryErrorCounter() {
  const c = { n: 0, record() { c.n += 1; }, async countSince() { return c.n; } };
  return c;
}
function createMemoryMailer() {
  const m = { sent: [], failNext: 0, async send(mail) { if (m.failNext > 0) { m.failNext -= 1; throw Object.assign(new Error('mail down'), { providerError: 'mail down' }); } m.sent.push(mail); return { id: `m${m.sent.length}` }; } };
  return m;
}

module.exports = { createFirestoreAlertStore, createFirestoreErrorCounter, createMemoryAlertStore, createMemoryErrorCounter, createMemoryMailer };
